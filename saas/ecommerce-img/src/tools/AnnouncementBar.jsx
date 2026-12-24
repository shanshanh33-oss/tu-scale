import ToolLink from './ToolLink.jsx'
import { MEMBER_RULES } from './memberRules'

export default function AnnouncementBar({ navigate }) {
  return (
    <section aria-label="会员收费通告" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
      <p className="text-sm font-semibold text-amber-900">
        通告：会员积分即将开通。单张处理继续免费不限；批量每天免费 {MEMBER_RULES.freeBatchPerDay} 批（每批≤{MEMBER_RULES.freeBatchMaxImages} 张），超额每批扣 {MEMBER_RULES.batchCostPoints} 积分。
      </p>
      <p className="mt-1 text-xs leading-5 text-amber-800">
        注册送 {MEMBER_RULES.signupBonusPoints} 积分（{MEMBER_RULES.signupBonusDays} 天有效），充值 {MEMBER_RULES.rechargeYuan} 元 = {MEMBER_RULES.rechargePoints} 积分。账号开通前现有功能照常使用。
        {' '}<ToolLink href="/member" navigate={navigate} className="font-semibold text-indigo-700 underline">查看会员规则</ToolLink>
      </p>
    </section>
  )
}
