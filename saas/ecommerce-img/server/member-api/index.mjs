// TU Scale 会员后端：腾讯云同机运行（Docker），Nginx 把 /api/auth/ 转发到本服务。
// 账号/验证码/会话/积分账本存同机 MySQL；发信 Resend，Key 只走环境变量。
// 缺配置明确 503，不假装已通。零框架依赖，唯一依赖 mysql2。
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex')
const isValidEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim().toLowerCase())
const SIGNUP_BONUS = 50
const BONUS_DAYS = 30

export function createMemoryStore() {
  const users = new Map(), sessions = new Map(), codes = new Map(), ledger = []
  return {
    async getCode(email) { return codes.get(email) || null },
    async putCode(email, row) { codes.set(email, row) },
    async deleteCode(email) { codes.delete(email) },
    async bumpAttempts(email) { const r = codes.get(email); if (r) r.attempts += 1 },
    async getUserByEmail(email) { return [...users.values()].find((u) => u.email === email) || null },
    async createUserWithBonus(user, bonus, now) {
      users.set(user.id, user)
      ledger.push({ id: crypto.randomUUID(), user_id: user.id, delta: bonus, kind: 'signup_bonus', ref_id: 'signup', expires_at: now + BONUS_DAYS * 86400_000, created_at: now })
    },
    async touchUser(id, now) { const u = users.get(id); if (u) u.last_login_at = now },
    async createSession(hash, userId, expiresAt, now) { sessions.set(hash, { user_id: userId, expires_at: expiresAt, created_at: now }) },
    async deleteSession(hash) { sessions.delete(hash) },
    async userBySession(hash, now) {
      const s = sessions.get(hash)
      if (!s || s.expires_at <= now) return null
      return users.get(s.user_id) || null
    },
    async balance(userId, now) {
      return ledger.filter((e) => e.user_id === userId && !(e.delta > 0 && e.expires_at && e.expires_at <= now))
        .reduce((sum, e) => sum + e.delta, 0)
    },
  }
}

export async function createMysqlStore(env) {
  const mysql = (await import('mysql2/promise')).default
  const pool = mysql.createPool({
    host: env.MYSQL_HOST || 'member-db', port: Number(env.MYSQL_PORT || 3306),
    user: env.MYSQL_USER, password: env.MYSQL_PASSWORD, database: env.MYSQL_DATABASE || 'tu_scale_member',
    connectionLimit: 5, charset: 'utf8mb4',
  })
  const schema = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'schema.sql'), 'utf8')
  for (const stmt of schema.split(/;\s*\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('--'))) {
    await pool.query(stmt)
  }
  const one = async (sql, args) => (await pool.query(sql, args))[0][0] || null
  return {
    getCode: (email) => one('SELECT * FROM verification_codes WHERE email=?', [email]),
    async putCode(email, r) {
      await pool.query(
        'INSERT INTO verification_codes (email,code_hash,expires_at,attempts,sent_at) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE code_hash=VALUES(code_hash),expires_at=VALUES(expires_at),attempts=0,sent_at=VALUES(sent_at)',
        [email, r.code_hash, r.expires_at, 0, r.sent_at])
    },
    deleteCode: (email) => pool.query('DELETE FROM verification_codes WHERE email=?', [email]),
    bumpAttempts: (email) => pool.query('UPDATE verification_codes SET attempts=attempts+1 WHERE email=?', [email]),
    getUserByEmail: (email) => one('SELECT id,email FROM users WHERE email=?', [email]),
    async createUserWithBonus(user, bonus, now) {
      const conn = await pool.getConnection()
      try {
        await conn.beginTransaction()
        await conn.query('INSERT INTO users (id,email,created_at,last_login_at) VALUES (?,?,?,?)', [user.id, user.email, now, now])
        await conn.query('INSERT INTO points_ledger (id,user_id,delta,kind,ref_id,expires_at,created_at) VALUES (?,?,?,?,?,?,?)',
          [crypto.randomUUID(), user.id, bonus, 'signup_bonus', 'signup', now + BONUS_DAYS * 86400_000, now])
        await conn.commit()
      } catch (e) { await conn.rollback(); throw e } finally { conn.release() }
    },
    touchUser: (id, now) => pool.query('UPDATE users SET last_login_at=? WHERE id=?', [now, id]),
    createSession: (hash, userId, exp, now) => pool.query('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)', [hash, userId, exp, now]),
    deleteSession: (hash) => pool.query('DELETE FROM sessions WHERE id=?', [hash]),
    userBySession: (hash, now) => one('SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?', [hash, now]),
    async balance(userId, now) {
      const row = await one('SELECT COALESCE(SUM(delta),0) AS balance FROM points_ledger WHERE user_id=? AND NOT (delta>0 AND expires_at IS NOT NULL AND expires_at<=?)', [userId, now])
      return Number(row?.balance ?? 0)
    },
  }
}

export function createHandler({ store, env = process.env, fetchFn = fetch }) {
  const configured = () => Boolean(store && env.RESEND_API_KEY && env.MAIL_FROM)
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
    res.end(JSON.stringify(body))
  }
  const notConfigured = (res, what) => send(res, 503, { ok: false, error: 'ACCOUNT_NOT_CONFIGURED', message: `账号系统未配置完成（${what}），暂时不能登录。现有工具照常免费使用。` })
  const cookie = (token, maxAge = 30 * 86400) => `tu_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
  const tokenOf = (req) => (req.headers.cookie || '').match(/(?:^|;\s*)tu_session=([a-f0-9]{64})/)?.[1] || null

  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const route = `${req.method} ${url.pathname.replace(/\/$/, '')}`
    let body = {}
    if (req.method === 'POST') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}') } catch { body = {} }
    }
    try {
      if (route === 'GET /api/auth/health') return send(res, 200, { ok: true, configured: configured() })
      if (!store) return notConfigured(res, '数据库未配置')

      if (route === 'POST /api/auth/send-code') {
        if (!env.RESEND_API_KEY || !env.MAIL_FROM) return notConfigured(res, '发信服务未配置')
        const email = String(body.email || '').trim().toLowerCase()
        if (!isValidEmail(email)) return send(res, 400, { ok: false, error: 'INVALID_EMAIL', message: '请填写正确的邮箱。' })
        const now = Date.now()
        const existing = await store.getCode(email)
        if (existing && now - Number(existing.sent_at) < 60_000) {
          return send(res, 429, { ok: false, error: 'TOO_FREQUENT', message: '验证码发送太频繁，请 1 分钟后再试。' })
        }
        const code = String(crypto.randomInt(100000, 1000000))
        await store.putCode(email, { code_hash: sha256(`${email}:${code}`), expires_at: now + 600_000, attempts: 0, sent_at: now })
        const sent = await fetchFn('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: env.MAIL_FROM, to: [email], subject: 'TU Scale 登录验证码', text: `你的 TU Scale 登录验证码是 ${code}，10 分钟内有效。如非本人操作请忽略。` }),
        })
        if (!sent.ok) {
          await store.deleteCode(email)
          return send(res, 502, { ok: false, error: 'MAIL_FAILED', message: '验证码发送失败，请稍后再试。' })
        }
        return send(res, 200, { ok: true, message: '验证码已发送，请查收邮箱（含垃圾邮件）。' })
      }

      if (route === 'POST /api/auth/login') {
        const email = String(body.email || '').trim().toLowerCase()
        const code = String(body.code || '').trim()
        if (!isValidEmail(email) || !/^\d{6}$/.test(code)) return send(res, 400, { ok: false, error: 'INVALID_INPUT', message: '请填写正确的邮箱和 6 位验证码。' })
        const now = Date.now()
        const record = await store.getCode(email)
        if (!record || Number(record.expires_at) <= now) return send(res, 400, { ok: false, error: 'CODE_EXPIRED', message: '验证码已过期，请重新获取。' })
        if (Number(record.attempts) >= 5) return send(res, 429, { ok: false, error: 'TOO_MANY_ATTEMPTS', message: '尝试次数过多，请重新获取验证码。' })
        if (record.code_hash !== sha256(`${email}:${code}`)) {
          await store.bumpAttempts(email)
          return send(res, 400, { ok: false, error: 'CODE_WRONG', message: '验证码不正确。' })
        }
        await store.deleteCode(email)
        let user = await store.getUserByEmail(email)
        let isNew = false
        if (!user) {
          isNew = true
          user = { id: crypto.randomUUID(), email }
          await store.createUserWithBonus(user, SIGNUP_BONUS, now)
        } else {
          await store.touchUser(user.id, now)
        }
        const token = crypto.randomBytes(32).toString('hex')
        await store.createSession(sha256(token), user.id, now + 30 * 86400_000, now)
        return send(res, 200, { ok: true, email, isNew, balance: await store.balance(user.id, now), message: isNew ? '注册成功，50 积分已到账。' : '登录成功。' }, { 'Set-Cookie': cookie(token) })
      }

      if (route === 'GET /api/auth/me') {
        const token = tokenOf(req)
        const user = token ? await store.userBySession(sha256(token), Date.now()) : null
        if (!user) return send(res, 401, { ok: false, error: 'NOT_LOGGED_IN' })
        return send(res, 200, { ok: true, email: user.email, balance: await store.balance(user.id, Date.now()) })
      }

      if (route === 'POST /api/auth/logout') {
        const token = tokenOf(req)
        if (token) await store.deleteSession(sha256(token))
        return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) })
      }

      return send(res, 404, { ok: false, error: 'NOT_FOUND' })
    } catch (e) {
      console.error(e)
      return send(res, 500, { ok: false, error: 'INTERNAL', message: '服务器出错，请稍后再试。' })
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = process.env
  let store = null
  if (env.MYSQL_USER && env.MYSQL_PASSWORD) {
    store = await createMysqlStore(env)
  } else {
    console.warn('MYSQL_USER/MYSQL_PASSWORD 未配置，账号接口将返回 503')
  }
  http.createServer(createHandler({ store, env })).listen(Number(env.PORT || 8787), '0.0.0.0', () => {
    console.log(`member-api listening on ${env.PORT || 8787}`)
  })
}
