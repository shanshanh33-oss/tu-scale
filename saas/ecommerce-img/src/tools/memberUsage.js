// 会员用量预占/结算：处理前向后端预占免费额度或校验积分，成功后按成功张数结算，失败释放不扣。
// 后端未配置（503）或网络不通时放行，不阻断现有免费工具；已配置时未登录/积分不足会拦截并提示。
// 游客（未登录）每天免费 1 张单张放大：用量记在 localStorage，成功才计数，失败不计数；
// 批量未登录仍拦截。游客额度是软限制（清缓存可绕），目的是先体验再注册。
const GUEST_KEY = 'tu_guest_single_usage'
export const GUEST_FREE_SINGLE_PER_DAY = 1

const todayInShanghai = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

export function guestSingleUsedToday() {
  try {
    const raw = globalThis.localStorage?.getItem(GUEST_KEY)
    if (!raw) return 0
    const saved = JSON.parse(raw)
    return saved?.day === todayInShanghai() ? Number(saved.used) || 0 : 0
  } catch {
    return 0
  }
}

function recordGuestSingleUsed() {
  try {
    globalThis.localStorage?.setItem(GUEST_KEY, JSON.stringify({ day: todayInShanghai(), used: guestSingleUsedToday() + 1 }))
  } catch {
    // localStorage 不可用（隐私模式等）时不阻断处理，游客额度按软限制处理。
  }
}

const registerHint = '注册登录后送 50 积分、10 天不限量使用。'

export async function reserveMemberUsage(kind, count) {
  let response
  try {
    response = await fetch('/api/member/usage/reserve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, count }),
    })
  } catch {
    return { skipped: true }
  }
  if (response.status === 503) return { skipped: true }
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.ok) {
    if (response.status === 401) {
      if (kind === 'single' && count === 1 && guestSingleUsedToday() < GUEST_FREE_SINGLE_PER_DAY) {
        return { skipped: true, guest: true }
      }
      const message = kind === 'single' && count === 1
        ? `游客每天免费 1 张，今天已用完。${registerHint}`
        : `批量放大需要先登录会员账号。${registerHint}`
      const error = new Error(message)
      error.code = 'NOT_LOGGED_IN'
      throw error
    }
    const error = new Error(data.message || '会员额度校验失败，请稍后再试。')
    error.code = data.error
    throw error
  }
  return data
}

export async function settleMemberUsage(reservation, successCount) {
  if (reservation?.guest) {
    if (Number(successCount) >= 1) recordGuestSingleUsed()
    return { ok: true, guest: true, guestUsedToday: guestSingleUsedToday() }
  }
  if (!reservation?.usageId) return null
  try {
    const response = await fetch('/api/member/usage/settle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usageId: reservation.usageId, successCount }),
    })
    return await response.json().catch(() => null)
  } catch {
    return null
  }
}
