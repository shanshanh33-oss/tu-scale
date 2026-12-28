import { useEffect, useState } from 'react'
import { estimateMemberCost, guestSingleUsedToday } from './memberUsage'

// 处理按钮上方的预计扣点提示：状态拿不到时只显示规则文字，不猜数字。
const RULE_TEXT = {
  single: '免费期 10 天不限量；到期后每天单张免费 3 张，超额 2 积分/张，失败不扣。游客每天免费 1 张。',
  batch: '免费期 10 天不限量；到期后每天首次批量免费抵扣 10 张，超出 1 积分/张，按成功张数扣除，失败不扣。',
}

export default function MemberCostHint({ kind, count, refreshKey = '' }) {
  const [estimate, setEstimate] = useState(null)
  useEffect(() => {
    let alive = true
    fetch('/api/auth/me')
      .then(async (r) => {
        if (!alive) return
        if (r.status === 401) {
          setEstimate(estimateMemberCost(null, kind, count, { guest: true, guestUsed: guestSingleUsedToday() }))
          return
        }
        const data = await r.json().catch(() => null)
        if (alive) setEstimate(r.ok ? estimateMemberCost(data, kind, count) : null)
      })
      .catch(() => { if (alive) setEstimate(null) })
    return () => { alive = false }
  }, [kind, count, refreshKey])

  return (
    <p className="text-xs leading-5 text-gray-500" role="status">
      {estimate?.text || RULE_TEXT[kind]}
    </p>
  )
}
