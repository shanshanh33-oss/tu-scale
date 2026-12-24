// 账号系统未开通：短信签名/模板与腾讯云后端未就绪前明确返回 503，不保存手机号、不假装发送。
export async function onRequestPost() {
  return Response.json(
    { ok: false, error: 'ACCOUNT_NOT_OPEN', message: '账号系统开通中，暂时不能发送验证码。现有工具照常免费使用。' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  )
}
