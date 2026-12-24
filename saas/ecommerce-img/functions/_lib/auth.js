// 邮箱验证码登录：D1 存账号/验证码/会话/积分，Resend 发信。缺配置明确 503，不假装。
export const json = (body, status = 200, extra = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...extra } })

export const notConfigured = (what) =>
  json({ ok: false, error: 'ACCOUNT_NOT_CONFIGURED', message: `账号系统未配置完成（${what}），暂时不能登录。现有工具照常免费使用。` }, 503)

export const isValidEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim().toLowerCase())

export async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const randomToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const sessionCookie = (token, maxAge = 30 * 24 * 3600) =>
  `tu_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`

export function readSessionToken(request) {
  const cookie = request.headers.get('Cookie') || ''
  const match = cookie.match(/(?:^|;\s*)tu_session=([a-f0-9]{64})/)
  return match ? match[1] : null
}

export async function currentUser(context) {
  const db = context.env.MEMBER_DB
  const token = readSessionToken(context.request)
  if (!db || !token) return null
  const row = await db.prepare(
    'SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?',
  ).bind(await sha256(token), Date.now()).first()
  return row || null
}

export async function pointsBalance(db, userId, now = Date.now()) {
  const row = await db.prepare(
    'SELECT COALESCE(SUM(delta),0) AS balance FROM points_ledger WHERE user_id = ? AND NOT (delta > 0 AND expires_at IS NOT NULL AND expires_at <= ?)',
  ).bind(userId, now).first()
  return row?.balance ?? 0
}
