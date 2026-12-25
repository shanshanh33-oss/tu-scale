import { json, notConfigured, isValidEmail, sha256, randomToken, sessionCookie, pointsBalance } from '../../_lib/auth.js'
import { signupBonusEntry } from '../../_lib/entitlementLedger.js'

export async function onRequestPost(context) {
  const db = context.env.MEMBER_DB
  if (!db) return notConfigured('数据库未绑定')
  const body = await context.request.json().catch(() => ({}))
  const email = String(body.email || '').trim().toLowerCase()
  const code = String(body.code || '').trim()
  if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
    return json({ ok: false, error: 'INVALID_INPUT', message: '请填写正确的邮箱和 6 位验证码。' }, 400)
  }
  const now = Date.now()
  const record = await db.prepare('SELECT * FROM verification_codes WHERE email = ?').bind(email).first()
  if (!record || record.expires_at <= now) return json({ ok: false, error: 'CODE_EXPIRED', message: '验证码已过期，请重新获取。' }, 400)
  if (record.attempts >= 5) return json({ ok: false, error: 'TOO_MANY_ATTEMPTS', message: '尝试次数过多，请重新获取验证码。' }, 429)
  if (record.code_hash !== await sha256(`${email}:${code}`)) {
    await db.prepare('UPDATE verification_codes SET attempts = attempts + 1 WHERE email = ?').bind(email).run()
    return json({ ok: false, error: 'CODE_WRONG', message: '验证码不正确。' }, 400)
  }
  await db.prepare('DELETE FROM verification_codes WHERE email = ?').bind(email).run()

  let user = await db.prepare('SELECT id, email FROM users WHERE email = ?').bind(email).first()
  let isNew = false
  if (!user) {
    isNew = true
    user = { id: crypto.randomUUID(), email }
    const bonus = signupBonusEntry(user.id, now)
    await db.batch([
      db.prepare('INSERT INTO users (id, email, created_at, last_login_at) VALUES (?,?,?,?)').bind(user.id, email, now, now),
      db.prepare('INSERT INTO points_ledger (id, user_id, delta, kind, ref_id, expires_at, created_at) VALUES (?,?,?,?,?,?,?)')
        .bind(crypto.randomUUID(), user.id, bonus.delta, bonus.kind, bonus.refId, bonus.expiresAt, now),
    ])
  } else {
    await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now, user.id).run()
  }
  const token = randomToken()
  await db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,?)')
    .bind(await sha256(token), user.id, now + 30 * 24 * 3600_000, now).run()
  return json(
    { ok: true, email, isNew, balance: await pointsBalance(db, user.id, now), message: isNew ? '注册成功，50 积分已到账。' : '登录成功。' },
    200, { 'Set-Cookie': sessionCookie(token) },
  )
}
