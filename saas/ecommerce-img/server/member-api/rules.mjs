// 会员收费规则（2026-12-25 用户定版）：注册送50分/30天；免费期10天不限量；
// 到期后每天单张3张、批量1次≤10张免费，失败不扣；超额单张2分/张、批量1分/张（上限50）。
export const RULES = {
  signupBonus: 50, bonusDays: 30, freeTrialDays: 10,
  freeSinglePerDay: 3, freeBatchPerDay: 1, freeBatchMaxImages: 10,
  singleCost: 2, batchCostPerImage: 1, batchMinImages: 5, batchMaxImages: 50,
}
export const RESERVATION_TTL_MS = 2 * 3600_000

export const dayInShanghai = (now = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now))

export const inFreeTrial = (user, now = Date.now()) =>
  Boolean(user?.created_at) && now < Number(user.created_at) + RULES.freeTrialDays * 86400_000

// 已确认+未过期预占共同占用免费额度，避免并发绕过；预占失败释放后额度自动回来。
export function decideReserve({ user, usagesToday, kind, count, now = Date.now() }) {
  if (!['single', 'batch'].includes(kind) || !Number.isInteger(count) || count < 1) return { ok: false, reason: 'invalid_count' }
  if (kind === 'single' && count !== 1) return { ok: false, reason: 'invalid_count' }
  if (kind === 'batch' && count < RULES.batchMinImages) return { ok: false, reason: 'too_few_images' }
  if (kind === 'batch' && count > RULES.batchMaxImages) return { ok: false, reason: 'too_many_images' }
  if (inFreeTrial(user, now)) return { ok: true, reservedPoints: 0, free: true, trial: true }
  const active = usagesToday.filter((u) =>
    u.status === 'confirmed' || (u.status === 'reserved' && now - Number(u.created_at) < RESERVATION_TTL_MS))
  if (kind === 'single') {
    const freeUsed = active.filter((u) => u.kind === 'single' && Number(u.charged_points ?? u.reserved_points ?? 0) === 0).length
    const reservedPoints = freeUsed < RULES.freeSinglePerDay ? 0 : RULES.singleCost
    return { ok: true, reservedPoints, free: reservedPoints === 0, trial: false }
  }
  const freeUsed = active.filter((u) => u.kind === 'batch' && Number(u.charged_points ?? u.reserved_points ?? 0) === 0).length
  const free = freeUsed < RULES.freeBatchPerDay && count <= RULES.freeBatchMaxImages
  return { ok: true, reservedPoints: free ? 0 : count * RULES.batchCostPerImage, free, trial: false }
}

// 结算按成功张数：失败不扣，批量部分成功只扣成功张数。
export function settleCharge(usage, successCount) {
  const success = Math.max(0, Math.min(Number(successCount) || 0, usage.image_count))
  if (success === 0) return 0
  if (Number(usage.reserved_points) === 0) return 0
  return usage.kind === 'single' ? RULES.singleCost : success * RULES.batchCostPerImage
}

// 积分批次剩余：按时间顺序入账，消费先扣最早到期的批次（赠送分先扣），过期批次不计。
export function remainingLots(entries, now = Date.now()) {
  const lots = []
  // 失败退款：refund 扣分与同 ref_id 的 refund_reversal 返分互相抵消，
  // 两条都不参与批次分配，否则返分会变成新批次、原订单批次被误扣（赠送分先扣）。
  const reversedRefs = new Set(entries.filter((e) => e.kind === 'refund_reversal').map((e) => e.ref_id))
  const effective = entries.filter((e) => !(['refund', 'refund_reversal'].includes(e.kind) && reversedRefs.has(e.ref_id)))
  const sorted = [...effective].sort((a, b) => Number(a.created_at) - Number(b.created_at))
  for (const e of sorted) {
    if (e.delta > 0) {
      lots.push({ ref: e.ref_id, kind: e.kind, remaining: e.delta, expiresAt: e.expires_at ? Number(e.expires_at) : null, createdAt: Number(e.created_at) })
    } else if (e.delta < 0) {
      let toConsume = -e.delta
      const order = lots.filter((l) => l.remaining > 0)
        .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || a.createdAt - b.createdAt)
      for (const lot of order) {
        if (toConsume <= 0) break
        const take = Math.min(lot.remaining, toConsume)
        lot.remaining -= take
        toConsume -= take
      }
    }
  }
  return lots.filter((l) => l.remaining > 0 && !(l.expiresAt && l.expiresAt <= now))
}
export const availablePoints = (entries, now = Date.now()) =>
  remainingLots(entries, now).reduce((s, l) => s + l.remaining, 0)
export const remainingByRef = (entries, ref, now = Date.now()) =>
  remainingLots(entries, now).filter((l) => l.ref === ref).reduce((s, l) => s + l.remaining, 0)

// 退款按未使用积分比例：退金额 = 订单金额 × 未用积分 / 订单积分（向下取整到分）
export function refundQuote(order, entries, now = Date.now()) {
  const unusedPoints = Math.min(order.points - (order.refunded_points || 0), remainingByRef(entries, order.out_trade_no, now))
  const refundFen = unusedPoints > 0 ? Math.floor(order.amount_fen * unusedPoints / order.points) : 0
  return { unusedPoints, refundFen }
}
