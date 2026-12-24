// 账号系统未开通：后端账号/积分账本落地前明确返回 503，不创建假会话。
export async function onRequestPost() {
  return Response.json(
    { ok: false, error: 'ACCOUNT_NOT_OPEN', message: '账号系统开通中，暂时不能登录。现有工具照常免费使用。' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  )
}
