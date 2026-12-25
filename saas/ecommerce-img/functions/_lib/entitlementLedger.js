// 积分账本状态机（适配旧会员预览 entitlementLedger 思路，按今日批量收费规则重写）
// 纯函数：后端在事务内读流水 -> 本模块决策 -> 写流水，避免并发超扣。
import { MEMBER_RULES } from '../../src/tools/memberRules.js'

export const availablePoints = (entries, now = Date.now()) =>
  entries.reduce((sum, e) => {
    if (e.delta > 0 && e.expiresAt && e.expiresAt <= now) return sum
    return sum + e.delta
  }, 0)

export const freeBatchesUsedToday = (usages) =>
  usages.filter((u) => u.status === 'confirmed' && u.chargedPoints === 0).length

// 决策一次批量：免费额度内放行；超额需扣分；余额不足拒绝。
export function decideBatch({ entries, usagesToday, imageCount, now = Date.now() }) {
  if (!Number.isInteger(imageCount) || imageCount < 1) return { ok: false, reason: 'invalid_count' }
  if (freeBatchesUsedToday(usagesToday) < MEMBER_RULES.freeBatchPerDay && imageCount <= MEMBER_RULES.freeBatchMaxImages) {
    return { ok: true, chargePoints: 0, free: true }
  }
  if (imageCount > MEMBER_RULES.batchMaxImages) return { ok: false, reason: 'too_many_images' }
  const chargePoints = imageCount * MEMBER_RULES.batchPointsPerImage
  const balance = availablePoints(entries, now)
  if (balance < chargePoints) return { ok: false, reason: 'insufficient_points', balance }
  return { ok: true, chargePoints, free: false, balance }
}

export const signupBonusEntry = (userId, now = Date.now()) => ({
  userId,
  delta: MEMBER_RULES.signupBonusPoints,
  kind: 'signup_bonus',
  refId: 'signup',
  expiresAt: now + MEMBER_RULES.signupBonusDays * 24 * 60 * 60 * 1000,
  createdAt: now,
})
