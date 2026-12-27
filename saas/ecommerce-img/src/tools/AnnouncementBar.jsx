import { MEMBER_RULES } from './memberRules'

export default function AnnouncementBar() {
  return (
    <section aria-label="会员收费通告" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
      <p className="text-sm font-semibold text-amber-900">
        通告：会员积分已开通。注册送 {MEMBER_RULES.signupBonusPoints} 积分（{MEMBER_RULES.signupBonusDays} 天有效），注册后免费期 {MEMBER_RULES.freeTrialDays} 天不限量。
      </p>
      <p className="mt-1 text-xs leading-5 text-amber-800">
        到期后每天单张放大 {MEMBER_RULES.freeSinglePerDay} 张、批量 {MEMBER_RULES.freeBatchPerDay} 次（≤{MEMBER_RULES.freeBatchMaxImages} 张）免费，失败不扣次数；超额单张 {MEMBER_RULES.singleCostPoints} 分/张、批量 {MEMBER_RULES.batchPointsPerImage} 分/张（按上传数量算，单次至少 {MEMBER_RULES.batchMinImages} 张、上限 {MEMBER_RULES.batchMaxImages} 张）。充值 {MEMBER_RULES.rechargeYuan} 元 = {MEMBER_RULES.rechargePoints} 积分。账号开通前现有功能照常使用。
      </p>
    </section>
  )
}
