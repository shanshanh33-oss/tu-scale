// 会员用量预占/结算：处理前向后端预占免费额度或校验积分，成功后按成功张数结算，失败释放不扣。
// 后端未配置（503）或网络不通时放行，不阻断现有免费工具；已配置时未登录/积分不足会拦截并提示。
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
    const error = new Error(data.message || '会员额度校验失败，请稍后再试。')
    error.code = data.error
    throw error
  }
  return data
}

export async function settleMemberUsage(reservation, successCount) {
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
