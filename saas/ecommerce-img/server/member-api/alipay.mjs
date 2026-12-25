// 支付宝电脑网站支付（alipay.trade.page.pay）：下单跳转收银台、异步通知验签、查单、退款。
// 应用私钥/支付宝公钥只从服务器环境变量或文件路径读取，代码内不含真实密钥。签名 RSA2(SHA256withRSA)。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const DEFAULT_PLANS = [{ id: 'p990', amountFen: 990, points: 100, label: '9.9 元 = 100 积分' }]
export const ALIPAY_APP_ID = '2021007137661018'

export function parsePlans(env = {}) {
  const raw = env.ALIPAY_RECHARGE_PLANS || env.RECHARGE_PLANS
  if (!raw) return DEFAULT_PLANS
  try {
    const plans = JSON.parse(raw)
    const valid = Array.isArray(plans) && plans.length > 0 && plans.every((p) =>
      typeof p.id === 'string' && /^[a-z0-9_-]{1,32}$/i.test(p.id)
      && Number.isInteger(p.amountFen) && p.amountFen > 0
      && Number.isInteger(p.points) && p.points > 0)
    if (!valid) return null
    return plans.map((p) => ({ ...p, label: p.label || `${(p.amountFen / 100).toFixed(2)} 元 = ${p.points} 积分` }))
  } catch { return null }
}

// 密钥可填完整 PEM，也可只填开放平台给的裸 base64 串，这里自动包 PEM 头尾。
const normalizeKey = (value, kind) => {
  if (!value) return null
  const text = String(value).replace(/\\n/g, '\n').trim()
  if (text.includes('-----BEGIN')) return text
  const body = text.replace(/\s+/g, '').match(/.{1,64}/g)?.join('\n')
  return body ? `-----BEGIN ${kind}-----\n${body}\n-----END ${kind}-----` : null
}
const readKey = (env, inlineName, pathName, kind) => {
  if (env[inlineName]) return normalizeKey(env[inlineName], kind)
  if (env[pathName]) {
    try { return normalizeKey(fs.readFileSync(env[pathName], 'utf8'), kind) } catch { return null }
  }
  return null
}

// 配置齐全才算开通；缺私钥/支付宝公钥明确报未配置，不假装能收款。
export function alipayConfig(env = {}) {
  const cfg = {
    appId: env.ALIPAY_APP_ID || ALIPAY_APP_ID,
    privateKey: readKey(env, 'ALIPAY_PRIVATE_KEY', 'ALIPAY_PRIVATE_KEY_PATH', 'PRIVATE KEY'),
    publicKey: readKey(env, 'ALIPAY_PUBLIC_KEY', 'ALIPAY_PUBLIC_KEY_PATH', 'PUBLIC KEY'),
    gateway: env.ALIPAY_GATEWAY || 'https://openapi.alipay.com/gateway.do',
    notifyUrl: env.ALIPAY_NOTIFY_URL || 'https://www.tu-scale.cn/api/member/pay/notify',
    returnUrl: env.ALIPAY_RETURN_URL || 'https://www.tu-scale.cn/member',
    plans: parsePlans(env),
  }
  cfg.configured = Boolean(cfg.appId && cfg.privateKey && cfg.publicKey && cfg.plans)
  return cfg
}

// 待签串：参数按 key 升序 k=v 用 & 连接，剔除 sign（验通知时再剔 sign_type），空值不参与。
export function signContent(params, exclude = ['sign']) {
  return Object.keys(params).filter((k) => !exclude.includes(k) && params[k] !== '' && params[k] != null)
    .sort().map((k) => `${k}=${params[k]}`).join('&')
}
export const signParams = (cfg, params) =>
  crypto.createSign('RSA-SHA256').update(signContent(params), 'utf8').sign(cfg.privateKey, 'base64')

const timestamp = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ')

export function buildParams(cfg, method, bizContent, extra = {}) {
  const params = {
    app_id: cfg.appId, method, format: 'JSON', charset: 'utf-8', sign_type: 'RSA2',
    timestamp: timestamp(), version: '1.0', biz_content: JSON.stringify(bizContent), ...extra,
  }
  params.sign = signParams(cfg, params)
  return params
}

// page.pay 下单：拼好签名后的收银台跳转 URL，前端整页跳转，用户在支付宝页面扫码/登录付款。
export function pagePayUrl(cfg, { outTradeNo, subject, amountFen }) {
  const params = buildParams(cfg, 'alipay.trade.page.pay', {
    out_trade_no: outTradeNo, product_code: 'FAST_INSTANT_TRADE_PAY',
    total_amount: (amountFen / 100).toFixed(2), subject,
  }, { notify_url: cfg.notifyUrl, return_url: cfg.returnUrl })
  return `${cfg.gateway}?${new URLSearchParams(params).toString()}`
}

// 异步通知验签：剔 sign/sign_type 后按升序拼串，用支付宝公钥验 RSA2。
export function verifyNotify(cfg, params) {
  if (!params.sign) return { ok: false, reason: 'missing_sign' }
  if (params.app_id !== cfg.appId) return { ok: false, reason: 'app_id_mismatch' }
  let ok = false
  try {
    ok = crypto.createVerify('RSA-SHA256').update(signContent(params, ['sign', 'sign_type']), 'utf8')
      .verify(cfg.publicKey, params.sign, 'base64')
  } catch { ok = false }
  return ok ? { ok: true } : { ok: false, reason: 'bad_signature' }
}

// 网关响应验签：对 xxx_response 的原始 JSON 串验签（不能用重序列化结果）。
function verifyResponse(cfg, rawText, method) {
  try {
    const data = JSON.parse(rawText)
    const key = `${method.replaceAll('.', '_')}_response`
    if (!data.sign || !data[key]) return { data, verified: false }
    const start = rawText.indexOf(`"${key}"`)
    const brace = rawText.indexOf('{', start)
    let depth = 0; let end = -1; let inStr = false; let esc = false
    for (let i = brace; i < rawText.length; i++) {
      const c = rawText[i]
      if (esc) { esc = false; continue }
      if (c === '\\') { esc = true; continue }
      if (c === '"') inStr = !inStr
      if (inStr) continue
      if (c === '{') depth++
      if (c === '}' && --depth === 0) { end = i; break }
    }
    if (end < 0) return { data, verified: false }
    const verified = crypto.createVerify('RSA-SHA256').update(rawText.slice(brace, end + 1), 'utf8')
      .verify(cfg.publicKey, data.sign, 'base64')
    return { data, verified }
  } catch { return { data: {}, verified: false } }
}

export function createAlipayClient(cfg, fetchFn = fetch) {
  const call = async (method, bizContent) => {
    const params = buildParams(cfg, method, bizContent)
    const response = await fetchFn(cfg.gateway, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: new URLSearchParams(params).toString(),
    })
    const text = await response.text()
    const { data, verified } = verifyResponse(cfg, text, method)
    const result = data[`${method.replaceAll('.', '_')}_response`] || {}
    return { status: response.status, ok: response.ok && verified && result.code === '10000', verified, result }
  }
  return {
    // 查单：回调漏了时补账。trade_status TRADE_SUCCESS/TRADE_FINISHED 为已支付。
    queryOrder: (outTradeNo) => call('alipay.trade.query', { out_trade_no: outTradeNo }),
    // 退款接口保留（前端不展示，原则上不退款；法律法规要求时站长手动调用）。
    refund: ({ outTradeNo, outRefundNo, refundFen, reason }) => call('alipay.trade.refund', {
      out_trade_no: outTradeNo, out_request_no: outRefundNo,
      refund_amount: (refundFen / 100).toFixed(2), refund_reason: reason || '积分未使用部分退款',
    }),
  }
}

export const yuanToFen = (v) => Math.round(Number(v) * 100)
