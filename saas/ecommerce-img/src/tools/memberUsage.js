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

// 结算：后端按 usageId 幂等，重复调用不重复扣分。失败返回 { ok:false, retryable:true }，
// 界面可原样重试同一预占确认结果；成功返回实际 chargedPoints/balance 供显示。
export async function settleMemberUsage(reservation, successCount) {
  if (reservation?.guest) {
    if (Number(successCount) >= 1) recordGuestSingleUsed()
    return { ok: true, guest: true, chargedPoints: 0, guestUsedToday: guestSingleUsedToday() }
  }
  if (!reservation?.usageId) return { ok: true, skipped: true, chargedPoints: 0 }
  let response
  try {
    response = await fetch('/api/member/usage/settle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usageId: reservation.usageId, successCount }),
    })
  } catch {
    return { ok: false, retryable: true, message: '网络中断，结算结果未确认。' }
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.ok) {
    return { ok: false, retryable: response.status !== 404, message: data?.message || '结算确认失败。' }
  }
  return data
}

// 预计扣点（处理前显示）：account 为 /api/auth/me 返回；拿不到或字段不全时返回 null，
// 前端只显示规则文字，不显示可能错误的数字。guest=true 表示未登录。
export function estimateMemberCost(account, kind, count, { guest = false, guestUsed = 0 } = {}) {
  const n = Number(count)
  if (!Number.isInteger(n) || n < 1) return null
  if (guest) {
    if (kind === 'single') {
      return guestUsed < GUEST_FREE_SINGLE_PER_DAY
        ? { points: 0, text: '预计扣 0 积分（游客今日免费 1 张）' }
        : { points: null, text: '游客今日免费 1 张已用完，登录后注册送 50 积分、10 天不限量' }
    }
    return { points: null, text: '批量需先登录；登录后每天首次批量免费抵扣 10 张，超出 1 积分/张，失败不扣' }
  }
  if (!account || account.ok !== true) return null
  if (account.inFreeTrial) return { points: 0, text: '免费期内不限量，预计扣 0 积分' }
  const today = account.today
  if (!today || !Number.isFinite(today.singleFreeUsed) || !Number.isFinite(today.batchFreeUsed)) return null
  if (kind === 'single') {
    return today.singleFreeUsed < 3
      ? { points: 0, text: `预计扣 0 积分（今日免费额度，还剩 ${3 - today.singleFreeUsed} 张）` }
      : { points: 2, text: '预计扣 2 积分（今日免费单张已用完，失败不扣）' }
  }
  if (n < 5) return { points: null, text: '批量至少选择 5 张图片，单张请用单张放大' }
  if (today.batchFreeUsed < 1) {
    const deduction = Math.min(n, 10)
    const points = n - deduction
    return { points, text: `预计扣 ${points} 积分（免费抵扣 ${deduction} 张，超出 1 积分/张，按成功张数扣除，失败不扣）` }
  }
  return { points: n, text: `预计扣 ${n} 积分（今日免费批量已用，按成功张数扣除，失败不扣）` }
}
