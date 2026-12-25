import { json, notConfigured, isValidEmail, sha256 } from '../../_lib/auth.js'

export async function onRequestPost(context) {
  const { MEMBER_DB: db, RESEND_API_KEY, MAIL_FROM } = context.env
  if (!db) return notConfigured('数据库未绑定')
  if (!RESEND_API_KEY || !MAIL_FROM) return notConfigured('发信服务未配置')
  const body = await context.request.json().catch(() => ({}))
  const email = String(body.email || '').trim().toLowerCase()
  if (!isValidEmail(email)) return json({ ok: false, error: 'INVALID_EMAIL', message: '请填写正确的邮箱。' }, 400)

  const now = Date.now()
  const existing = await db.prepare('SELECT sent_at FROM verification_codes WHERE email = ?').bind(email).first()
  if (existing && now - existing.sent_at < 60_000) {
    return json({ ok: false, error: 'TOO_FREQUENT', message: '验证码发送太频繁，请 1 分钟后再试。' }, 429)
  }
  const code = String(Math.floor(100000 + Math.random() * 900000))
  await db.prepare(
    'INSERT INTO verification_codes (email, code_hash, expires_at, attempts, sent_at) VALUES (?,?,?,?,?) ' +
    'ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0, sent_at=excluded.sent_at',
  ).bind(email, await sha256(`${email}:${code}`), now + 10 * 60_000, 0, now).run()

  const sent = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: MAIL_FROM, to: [email],
      subject: 'TU Scale 登录验证码',
      text: `你的 TU Scale 登录验证码是 ${code}，10 分钟内有效。如非本人操作请忽略。`,
    }),
  })
  if (!sent.ok) {
    await db.prepare('DELETE FROM verification_codes WHERE email = ?').bind(email).run()
    return json({ ok: false, error: 'MAIL_FAILED', message: '验证码发送失败，请稍后再试。' }, 502)
  }
  return json({ ok: true, message: '验证码已发送，请查收邮箱（含垃圾邮件）。' })
}
