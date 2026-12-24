// 会员收费规则（2026-12-24 用户拍板）：只卖已有功能的批量额度。
export const MEMBER_RULES = {
  freeBatchPerDay: 1,
  freeBatchMaxImages: 5,
  signupBonusPoints: 50,
  signupBonusDays: 30,
  batchCostPoints: 10,
  batchMaxImages: 20,
  rechargeYuan: 9.9,
  rechargePoints: 100,
}

export const isValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim().toLowerCase())
