// 会员收费规则（2026-12-25 用户最新定版）：只卖已有功能额度，批量单价低于单张。
export const MEMBER_RULES = {
  signupBonusPoints: 50,
  signupBonusDays: 30,
  // 注册后免费期天数（不限量），待用户最终确认
  freeTrialDays: 10,
  // 免费期到期后每日免费额度，失败不扣次数
  freeSinglePerDay: 3,
  freeBatchPerDay: 1,
  freeBatchMaxImages: 10,
  // 超额扣分：单张 2 分/张；批量每天首次免费抵扣10张，超出1分/张按成功结算，单次上限50张
  singleCostPoints: 2,
  batchPointsPerImage: 1,
  batchMinImages: 5,
  batchMaxImages: 50,
  rechargeYuan: 9.9,
  rechargePoints: 100,
}

export const isValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim().toLowerCase())
