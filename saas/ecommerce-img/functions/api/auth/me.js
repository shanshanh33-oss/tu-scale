import { json, notConfigured, currentUser, pointsBalance } from '../../_lib/auth.js'

export async function onRequestGet(context) {
  if (!context.env.MEMBER_DB) return notConfigured('数据库未绑定')
  const user = await currentUser(context)
  if (!user) return json({ ok: false, error: 'NOT_LOGGED_IN' }, 401)
  return json({ ok: true, email: user.email, balance: await pointsBalance(context.env.MEMBER_DB, user.id) })
}
