import { json, readSessionToken, sha256, sessionCookie } from '../../_lib/auth.js'

export async function onRequestPost(context) {
  const token = readSessionToken(context.request)
  if (token && context.env.MEMBER_DB) {
    await context.env.MEMBER_DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(token)).run()
  }
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) })
}
