// 会员数据存储：内存版（测试）与 MySQL 版（腾讯云同机）同一接口。
// 扣分/到账/退款都在事务内完成，账本唯一键防重复到账、重复扣分。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ORDER_TTL_MS, RULES, availablePoints, dayInShanghai, decideReserve, refundQuote, settleCharge } from './rules.mjs'

const bonusEntry = (userId, now) => ({
  id: crypto.randomUUID(), user_id: userId, delta: RULES.signupBonus, kind: 'signup_bonus',
  ref_id: 'signup', expires_at: now + RULES.bonusDays * 86400_000, created_at: now,
})

export function createMemoryStore() {
  const users = new Map(), sessions = new Map(), codes = new Map(), ledger = [], orders = new Map(), refunds = new Map(), usages = new Map()
  const entriesOf = (userId) => ledger.filter((e) => e.user_id === userId)
  const addLedger = (entry) => {
    if (entry.ref_id && ledger.some((e) => e.user_id === entry.user_id && e.kind === entry.kind && e.ref_id === entry.ref_id)) return false
    ledger.push(entry); return true
  }
  return {
    async getCode(email) { return codes.get(email) || null },
    async putCode(email, row) { codes.set(email, row) },
    async deleteCode(email) { codes.delete(email) },
    async bumpAttempts(email) { const r = codes.get(email); if (r) r.attempts += 1 },
    async getUserByEmail(email) { return [...users.values()].find((u) => u.email === email) || null },
    async createUserWithBonus(user, now) { users.set(user.id, { ...user, created_at: now }); ledger.push(bonusEntry(user.id, now)) },
    async touchUser(id, now) { const u = users.get(id); if (u) u.last_login_at = now },
    async createSession(hash, userId, expiresAt, now) { sessions.set(hash, { user_id: userId, expires_at: expiresAt, created_at: now }) },
    async deleteSession(hash) { sessions.delete(hash) },
    async deleteAccount(userId, email) {
      const u = users.get(userId); if (!u) return false
      u.email = `deleted-${userId}@deleted.invalid`; u.phone = null; u.last_login_at = null
      for (const [h, sess] of sessions) if (sess.user_id === userId) sessions.delete(h)
      codes.delete(email)
      for (const [id, usage] of usages) if (usage.user_id === userId) usages.delete(id)
      return true
    },
    async userBySession(hash, now) {
      const s = sessions.get(hash)
      return s && s.expires_at > now ? users.get(s.user_id) || null : null
    },
    async balance(userId, now) { return availablePoints(entriesOf(userId), now) },
    async ledgerEntries(userId) { return entriesOf(userId) },

    async reserveUsage(user, kind, count, now) {
      const day = dayInShanghai(now)
      const usagesToday = [...usages.values()].filter((u) => u.user_id === user.id && u.day === day)
      const decision = decideReserve({ user, usagesToday, kind, count, now })
      if (!decision.ok) return decision
      const held = usagesToday.filter((u) => u.status === 'reserved').reduce((s, u) => s + u.reserved_points, 0)
      const balance = availablePoints(entriesOf(user.id), now)
      if (balance - held < decision.reservedPoints) return { ok: false, reason: 'insufficient_points', balance }
      const usage = {
        id: crypto.randomUUID(), user_id: user.id, day, kind, image_count: count, success_count: null,
        reserved_points: decision.reservedPoints, charged_points: 0, status: 'reserved', created_at: now, settled_at: null,
      }
      usages.set(usage.id, usage)
      return { ok: true, usage, ...decision, balance }
    },
    async settleUsage(userId, usageId, successCount, now) {
      const usage = usages.get(usageId)
      if (!usage || usage.user_id !== userId) return { ok: false, reason: 'not_found' }
      if (usage.status !== 'reserved') return { ok: true, usage, alreadySettled: true, balance: availablePoints(entriesOf(userId), now) }
      const success = Math.max(0, Math.min(Number(successCount) || 0, usage.image_count))
      usage.success_count = success
      usage.settled_at = now
      if (success === 0) { usage.status = 'released'; usage.charged_points = 0 }
      else {
        usage.status = 'confirmed'
        usage.charged_points = settleCharge(usage, success)
        if (usage.charged_points > 0) {
          addLedger({ id: crypto.randomUUID(), user_id: userId, delta: -usage.charged_points, kind: 'usage', ref_id: usage.id, expires_at: null, created_at: now })
        }
      }
      return { ok: true, usage, balance: availablePoints(entriesOf(userId), now) }
    },
    async usageToday(userId, now) {
      const day = dayInShanghai(now)
      return [...usages.values()].filter((u) => u.user_id === userId && u.day === day)
    },

    async closeExpiredOrders(now = Date.now()) {
      let closed = 0
      for (const o of orders.values()) {
        if (o.status === 'created' && Number(o.created_at) < now - ORDER_TTL_MS) { o.status = 'closed'; o.updated_at = now; closed++ }
      }
      return closed
    },
    async createOrder(order) { await this.closeExpiredOrders(Number(order.created_at) || Date.now()); orders.set(order.out_trade_no, { ...order }); return orders.get(order.out_trade_no) },
    async getOrder(no) { return orders.get(no) || null },
    async listOrders(userId, now = Date.now()) { await this.closeExpiredOrders(now); return [...orders.values()].filter((o) => o.user_id === userId).sort((a, b) => b.created_at - a.created_at).slice(0, 20) },
    async updateOrder(no, patch) { const o = orders.get(no); if (o) Object.assign(o, patch); return o || null },
    async markOrderPaid(no, transactionId, now) {
      const order = orders.get(no)
      if (!order) return { ok: false, reason: 'not_found' }
      if (order.status === 'paid' || order.status === 'partial_refunded' || order.status === 'refunded') return { ok: true, order, credited: false }
      order.status = 'paid'; order.transaction_id = transactionId; order.paid_at = now; order.updated_at = now
      const credited = addLedger({ id: crypto.randomUUID(), user_id: order.user_id, delta: order.points, kind: 'recharge', ref_id: no, expires_at: null, created_at: now })
      return { ok: true, order, credited }
    },
    async beginRefund(userId, no, now) {
      const order = orders.get(no)
      if (!order || order.user_id !== userId) return { ok: false, reason: 'not_found' }
      if (!['paid', 'partial_refunded'].includes(order.status)) return { ok: false, reason: 'not_paid' }
      const existing = [...refunds.values()].find((r) => r.out_trade_no === no && ['pending', 'processing'].includes(r.status))
      if (existing) return { ok: true, refund: existing, order, existing: true }
      const quote = refundQuote(order, entriesOf(userId), now)
      if (quote.refundFen <= 0 || quote.unusedPoints <= 0) return { ok: false, reason: 'nothing_to_refund', ...quote }
      const refund = {
        out_refund_no: `RF${now}${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        out_trade_no: no, user_id: userId, refund_fen: quote.refundFen, refund_points: quote.unusedPoints,
        status: 'pending', created_at: now, updated_at: now,
      }
      refunds.set(refund.out_refund_no, refund)
      addLedger({ id: crypto.randomUUID(), user_id: userId, delta: -quote.unusedPoints, kind: 'refund', ref_id: refund.out_refund_no, expires_at: null, created_at: now })
      order.refunded_fen += quote.refundFen
      order.refunded_points += quote.unusedPoints
      order.status = order.refunded_fen >= order.amount_fen ? 'refunded' : 'partial_refunded'
      order.updated_at = now
      return { ok: true, refund, order, ...quote }
    },
    async finalizeRefund(outRefundNo, status, now) {
      const refund = refunds.get(outRefundNo)
      if (!refund) return { ok: false, reason: 'not_found' }
      if (['success', 'failed', 'closed'].includes(refund.status)) return { ok: true, refund, alreadyFinal: true }
      refund.status = status; refund.updated_at = now
      if (['failed', 'closed', 'abnormal'].includes(status)) {
        addLedger({ id: crypto.randomUUID(), user_id: refund.user_id, delta: refund.refund_points, kind: 'refund_reversal', ref_id: outRefundNo, expires_at: null, created_at: now })
        const order = orders.get(refund.out_trade_no)
        if (order) {
          order.refunded_fen -= refund.refund_fen; order.refunded_points -= refund.refund_points
          order.status = order.refunded_fen > 0 ? 'partial_refunded' : 'paid'; order.updated_at = now
        }
        refund.status = 'failed'
      }
      return { ok: true, refund }
    },
    async getRefund(no) { return refunds.get(no) || null },

    // ---- 管理后台 ----
    async adminOverview(now) {
      await this.closeExpiredOrders(now)
      const day = dayInShanghai(now)
      const liveUsers = [...users.values()].filter((u) => !String(u.email).startsWith('deleted-'))
      const paidOrders = [...orders.values()].filter((o) => ['paid', 'partial_refunded', 'refunded'].includes(o.status))
      return {
        memberCount: liveUsers.length,
        todayNew: liveUsers.filter((u) => dayInShanghai(Number(u.created_at)) === day).length,
        rechargeTotalFen: paidOrders.reduce((sum, o) => sum + Number(o.amount_fen), 0),
        rechargeRefundedFen: paidOrders.reduce((sum, o) => sum + Number(o.refunded_fen || 0), 0),
        rechargeCount: paidOrders.length,
        orders: [...orders.values()].sort((a, b) => b.created_at - a.created_at).slice(0, 50)
          .map((o) => ({ ...o, email: users.get(o.user_id)?.email || null })),
        members: liveUsers.sort((a, b) => b.created_at - a.created_at).slice(0, 100)
          .map((u) => ({ id: u.id, email: u.email, created_at: u.created_at, last_login_at: u.last_login_at || null, balance: availablePoints(entriesOf(u.id), now) })),
      }
    },
    async grantPoints({ userId, email, points, now }) {
      const user = userId ? users.get(userId) : [...users.values()].find((u) => u.email === email)
      if (!user || String(user.email).startsWith('deleted-')) return { ok: false, reason: 'user_not_found' }
      const ref = `admin-${now}-${crypto.randomBytes(4).toString('hex')}`
      addLedger({ id: crypto.randomUUID(), user_id: user.id, delta: points, kind: 'admin_grant', ref_id: ref, expires_at: null, created_at: now })
      return { ok: true, user, ref, balance: availablePoints(entriesOf(user.id), now) }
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
  for (const stmt of schema.split(/;\s*\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('--'))) await pool.query(stmt)
  const one = async (sql, args, conn = pool) => (await conn.query(sql, args))[0][0] || null
  const all = async (sql, args, conn = pool) => (await conn.query(sql, args))[0]
  const entriesOf = (userId, conn = pool) => all('SELECT * FROM points_ledger WHERE user_id=? ORDER BY created_at', [userId], conn)
  const addLedger = async (conn, e) => {
    const [r] = await conn.query(
      'INSERT IGNORE INTO points_ledger (id,user_id,delta,kind,ref_id,expires_at,created_at) VALUES (?,?,?,?,?,?,?)',
      [e.id, e.user_id, e.delta, e.kind, e.ref_id, e.expires_at, e.created_at])
    return r.affectedRows > 0
  }
  const tx = async (fn) => {
    const conn = await pool.getConnection()
    try { await conn.beginTransaction(); const r = await fn(conn); await conn.commit(); return r }
    catch (e) { await conn.rollback(); throw e } finally { conn.release() }
  }
  const lockUser = (conn, userId) => one('SELECT * FROM users WHERE id=? FOR UPDATE', [userId], conn)

  return {
    getCode: (email) => one('SELECT * FROM verification_codes WHERE email=?', [email]),
    async putCode(email, r) {
      await pool.query(
        'INSERT INTO verification_codes (email,code_hash,expires_at,attempts,sent_at) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE code_hash=VALUES(code_hash),expires_at=VALUES(expires_at),attempts=0,sent_at=VALUES(sent_at)',
        [email, r.code_hash, r.expires_at, 0, r.sent_at])
    },
    deleteCode: (email) => pool.query('DELETE FROM verification_codes WHERE email=?', [email]),
    bumpAttempts: (email) => pool.query('UPDATE verification_codes SET attempts=attempts+1 WHERE email=?', [email]),
    getUserByEmail: (email) => one('SELECT id,email,created_at FROM users WHERE email=?', [email]),
    createUserWithBonus: (user, now) => tx(async (conn) => {
      await conn.query('INSERT INTO users (id,email,created_at,last_login_at) VALUES (?,?,?,?)', [user.id, user.email, now, now])
      const e = bonusEntry(user.id, now)
      await conn.query('INSERT INTO points_ledger (id,user_id,delta,kind,ref_id,expires_at,created_at) VALUES (?,?,?,?,?,?,?)',
        [e.id, e.user_id, e.delta, e.kind, e.ref_id, e.expires_at, e.created_at])
    }),
    touchUser: (id, now) => pool.query('UPDATE users SET last_login_at=? WHERE id=?', [now, id]),
    createSession: (hash, userId, exp, now) => pool.query('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)', [hash, userId, exp, now]),
    deleteSession: (hash) => pool.query('DELETE FROM sessions WHERE id=?', [hash]),
    deleteAccount: (userId, email) => tx(async (conn) => {
      await conn.query('DELETE FROM sessions WHERE user_id=?', [userId])
      await conn.query('DELETE FROM verification_codes WHERE email=?', [email])
      await conn.query('DELETE FROM usage_records WHERE user_id=?', [userId])
      await conn.query('DELETE FROM batch_usage WHERE user_id=?', [userId])
      const [r] = await conn.query("UPDATE users SET email=CONCAT('deleted-',id,'@deleted.invalid'),phone=NULL,last_login_at=NULL WHERE id=?", [userId])
      return r.affectedRows > 0
    }),
    userBySession: (hash, now) => one('SELECT u.id,u.email,u.created_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?', [hash, now]),
    async balance(userId, now) { return availablePoints(await entriesOf(userId), now) },
    ledgerEntries: (userId) => entriesOf(userId),

    reserveUsage: (user, kind, count, now) => tx(async (conn) => {
      const locked = await lockUser(conn, user.id)
      const day = dayInShanghai(now)
      const usagesToday = await all('SELECT * FROM usage_records WHERE user_id=? AND day=?', [user.id, day], conn)
      const decision = decideReserve({ user: locked, usagesToday, kind, count, now })
      if (!decision.ok) return decision
      const held = usagesToday.filter((u) => u.status === 'reserved').reduce((s, u) => s + Number(u.reserved_points), 0)
      const balance = availablePoints(await entriesOf(user.id, conn), now)
      if (balance - held < decision.reservedPoints) return { ok: false, reason: 'insufficient_points', balance }
      const usage = {
        id: crypto.randomUUID(), user_id: user.id, day, kind, image_count: count, success_count: null,
        reserved_points: decision.reservedPoints, charged_points: 0, status: 'reserved', created_at: now, settled_at: null,
      }
      await conn.query('INSERT INTO usage_records (id,user_id,day,kind,image_count,reserved_points,charged_points,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [usage.id, usage.user_id, day, kind, count, usage.reserved_points, 0, 'reserved', now])
      return { ok: true, usage, ...decision, balance }
    }),
    settleUsage: (userId, usageId, successCount, now) => tx(async (conn) => {
      await lockUser(conn, userId)
      const usage = await one('SELECT * FROM usage_records WHERE id=? AND user_id=? FOR UPDATE', [usageId, userId], conn)
      if (!usage) return { ok: false, reason: 'not_found' }
      if (usage.status !== 'reserved') return { ok: true, usage, alreadySettled: true, balance: availablePoints(await entriesOf(userId, conn), now) }
      const success = Math.max(0, Math.min(Number(successCount) || 0, usage.image_count))
      const charged = success === 0 ? 0 : settleCharge(usage, success)
      const status = success === 0 ? 'released' : 'confirmed'
      await conn.query('UPDATE usage_records SET status=?,success_count=?,charged_points=?,settled_at=? WHERE id=?',
        [status, success, charged, now, usageId])
      if (charged > 0) {
        await addLedger(conn, { id: crypto.randomUUID(), user_id: userId, delta: -charged, kind: 'usage', ref_id: usageId, expires_at: null, created_at: now })
      }
      return { ok: true, usage: { ...usage, status, success_count: success, charged_points: charged }, balance: availablePoints(await entriesOf(userId, conn), now) }
    }),
    usageToday: (userId, now) => all('SELECT * FROM usage_records WHERE user_id=? AND day=?', [userId, dayInShanghai(now)]),

    async closeExpiredOrders(now = Date.now()) {
      const [r] = await pool.query("UPDATE recharge_orders SET status='closed', updated_at=? WHERE status='created' AND created_at<?", [now, now - ORDER_TTL_MS])
      return r.affectedRows
    },
    async createOrder(order) {
      await this.closeExpiredOrders(Number(order.created_at) || Date.now())
      await pool.query('INSERT INTO recharge_orders (out_trade_no,user_id,plan_id,amount_fen,points,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
        [order.out_trade_no, order.user_id, order.plan_id, order.amount_fen, order.points, order.status, order.created_at, order.updated_at])
      return this.getOrder(order.out_trade_no)
    },
    getOrder: (no) => one('SELECT * FROM recharge_orders WHERE out_trade_no=?', [no]),
    async listOrders(userId, now = Date.now()) {
      await this.closeExpiredOrders(now)
      return all('SELECT * FROM recharge_orders WHERE user_id=? ORDER BY created_at DESC LIMIT 20', [userId])
    },
    async updateOrder(no, patch) {
      const fields = { status: 'status', transaction_id: 'transaction_id', code_url: 'code_url', paid_at: 'paid_at', updated_at: 'updated_at' }
      const sets = [], args = []
      for (const [k, col] of Object.entries(fields)) if (k in patch) { sets.push(`${col}=?`); args.push(patch[k]) }
      if (sets.length) await pool.query(`UPDATE recharge_orders SET ${sets.join(',')} WHERE out_trade_no=?`, [...args, no])
      return this.getOrder(no)
    },
    markOrderPaid: (no, transactionId, now) => tx(async (conn) => {
      const order = await one('SELECT * FROM recharge_orders WHERE out_trade_no=? FOR UPDATE', [no], conn)
      if (!order) return { ok: false, reason: 'not_found' }
      if (['paid', 'partial_refunded', 'refunded'].includes(order.status)) return { ok: true, order, credited: false }
      await conn.query('UPDATE recharge_orders SET status=?,transaction_id=?,paid_at=?,updated_at=? WHERE out_trade_no=?',
        ['paid', transactionId, now, now, no])
      const credited = await addLedger(conn, { id: crypto.randomUUID(), user_id: order.user_id, delta: order.points, kind: 'recharge', ref_id: no, expires_at: null, created_at: now })
      return { ok: true, order: { ...order, status: 'paid', transaction_id: transactionId, paid_at: now }, credited }
    }),
    beginRefund: (userId, no, now) => tx(async (conn) => {
      await lockUser(conn, userId)
      const order = await one('SELECT * FROM recharge_orders WHERE out_trade_no=? AND user_id=? FOR UPDATE', [no, userId], conn)
      if (!order) return { ok: false, reason: 'not_found' }
      if (!['paid', 'partial_refunded'].includes(order.status)) return { ok: false, reason: 'not_paid' }
      const existing = await one("SELECT * FROM refunds WHERE out_trade_no=? AND status IN ('pending','processing') ORDER BY created_at DESC", [no], conn)
      if (existing) return { ok: true, refund: existing, order, existing: true }
      const quote = refundQuote(order, await entriesOf(userId, conn), now)
      if (quote.refundFen <= 0 || quote.unusedPoints <= 0) return { ok: false, reason: 'nothing_to_refund', ...quote }
      const refund = {
        out_refund_no: `RF${now}${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        out_trade_no: no, user_id: userId, refund_fen: quote.refundFen, refund_points: quote.unusedPoints,
        status: 'pending', created_at: now, updated_at: now,
      }
      await conn.query('INSERT INTO refunds (out_refund_no,out_trade_no,user_id,refund_fen,refund_points,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
        [refund.out_refund_no, no, userId, refund.refund_fen, refund.refund_points, 'pending', now, now])
      await addLedger(conn, { id: crypto.randomUUID(), user_id: userId, delta: -quote.unusedPoints, kind: 'refund', ref_id: refund.out_refund_no, expires_at: null, created_at: now })
      const refundedFen = Number(order.refunded_fen) + quote.refundFen
      const refundedPoints = Number(order.refunded_points) + quote.unusedPoints
      const status = refundedFen >= order.amount_fen ? 'refunded' : 'partial_refunded'
      await conn.query('UPDATE recharge_orders SET refunded_fen=?,refunded_points=?,status=?,updated_at=? WHERE out_trade_no=?',
        [refundedFen, refundedPoints, status, now, no])
      return { ok: true, refund, order: { ...order, refunded_fen: refundedFen, refunded_points: refundedPoints, status }, ...quote }
    }),
    finalizeRefund: (outRefundNo, status, now) => tx(async (conn) => {
      const refund = await one('SELECT * FROM refunds WHERE out_refund_no=? FOR UPDATE', [outRefundNo], conn)
      if (!refund) return { ok: false, reason: 'not_found' }
      if (['success', 'failed', 'closed'].includes(refund.status)) return { ok: true, refund, alreadyFinal: true }
      const finalStatus = ['failed', 'closed', 'abnormal'].includes(status) ? 'failed' : status
      await conn.query('UPDATE refunds SET status=?,updated_at=? WHERE out_refund_no=?', [finalStatus, now, outRefundNo])
      if (finalStatus === 'failed') {
        await addLedger(conn, { id: crypto.randomUUID(), user_id: refund.user_id, delta: refund.refund_points, kind: 'refund_reversal', ref_id: outRefundNo, expires_at: null, created_at: now })
        const order = await one('SELECT * FROM recharge_orders WHERE out_trade_no=? FOR UPDATE', [refund.out_trade_no], conn)
        if (order) {
          const refundedFen = Number(order.refunded_fen) - Number(refund.refund_fen)
          const refundedPoints = Number(order.refunded_points) - Number(refund.refund_points)
          await conn.query('UPDATE recharge_orders SET refunded_fen=?,refunded_points=?,status=?,updated_at=? WHERE out_trade_no=?',
            [refundedFen, refundedPoints, refundedFen > 0 ? 'partial_refunded' : 'paid', now, refund.out_trade_no])
        }
      }
      return { ok: true, refund: { ...refund, status: finalStatus } }
    }),
    getRefund: (no) => one('SELECT * FROM refunds WHERE out_refund_no=?', [no]),

    // ---- 管理后台 ----
    async adminOverview(now) {
      await this.closeExpiredOrders(now)
      const dayStart = Date.parse(`${dayInShanghai(now)}T00:00:00+08:00`)
      const counts = await one(
        "SELECT COUNT(*) AS member_count, SUM(created_at>=?) AS today_new FROM users WHERE email NOT LIKE 'deleted-%'", [dayStart])
      const totals = await one(
        "SELECT COUNT(*) AS recharge_count, COALESCE(SUM(amount_fen),0) AS recharge_total_fen, COALESCE(SUM(refunded_fen),0) AS recharge_refunded_fen FROM recharge_orders WHERE status IN ('paid','partial_refunded','refunded')", [])
      const orderRows = await all(
        'SELECT o.*, u.email FROM recharge_orders o LEFT JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 50', [])
      const memberRows = await all(
        "SELECT id,email,created_at,last_login_at FROM users WHERE email NOT LIKE 'deleted-%' ORDER BY created_at DESC LIMIT 100", [])
      const ledgerRows = memberRows.length
        ? await all(`SELECT * FROM points_ledger WHERE user_id IN (${memberRows.map(() => '?').join(',')}) ORDER BY created_at`, memberRows.map((m) => m.id))
        : []
      return {
        memberCount: Number(counts.member_count), todayNew: Number(counts.today_new || 0),
        rechargeTotalFen: Number(totals.recharge_total_fen), rechargeRefundedFen: Number(totals.recharge_refunded_fen),
        rechargeCount: Number(totals.recharge_count), orders: orderRows,
        members: memberRows.map((m) => ({ ...m, balance: availablePoints(ledgerRows.filter((e) => e.user_id === m.id), now) })),
      }
    },
    grantPoints: ({ userId, email, points, now }) => tx(async (conn) => {
      const user = userId
        ? await one('SELECT * FROM users WHERE id=? FOR UPDATE', [userId], conn)
        : await one('SELECT * FROM users WHERE email=? FOR UPDATE', [email], conn)
      if (!user || String(user.email).startsWith('deleted-')) return { ok: false, reason: 'user_not_found' }
      const ref = `admin-${now}-${crypto.randomBytes(4).toString('hex')}`
      await addLedger(conn, { id: crypto.randomUUID(), user_id: user.id, delta: points, kind: 'admin_grant', ref_id: ref, expires_at: null, created_at: now })
      return { ok: true, user, ref, balance: availablePoints(await entriesOf(user.id, conn), now) }
    }),
  }
}
