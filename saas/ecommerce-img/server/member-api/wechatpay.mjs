// 微信支付 APIv3（Native 扫码充值）：签名、回调验签、资源解密、查单、退款。
// 密钥/证书只从服务器环境变量与文件路径读取，代码内不含真实密钥。
import crypto from 'node:crypto'
import fs from 'node:fs'

export const DEFAULT_PLANS = [{ id: 'p990', amountFen: 990, points: 100, label: '9.9 元 = 100 积分' }]

export function parsePlans(env = {}) {
  if (!env.WECHAT_RECHARGE_PLANS) return DEFAULT_PLANS
  try {
    const plans = JSON.parse(env.WECHAT_RECHARGE_PLANS)
    const valid = Array.isArray(plans) && plans.length > 0 && plans.every((p) =>
      typeof p.id === 'string' && /^[a-z0-9_-]{1,32}$/i.test(p.id)
      && Number.isInteger(p.amountFen) && p.amountFen > 0
      && Number.isInteger(p.points) && p.points > 0)
    if (!valid) return null
    return plans.map((p) => ({ ...p, label: p.label || `${(p.amountFen / 100).toFixed(2)} 元 = ${p.points} 积分` }))
  } catch { return null }
}

const readKeyFile = (env, inlineName, pathName) => {
  if (env[inlineName]) return env[inlineName].replace(/\\n/g, '\n')
  if (env[pathName]) {
    try { return fs.readFileSync(env[pathName], 'utf8') } catch { return null }
  }
  return null
}

// 配置齐全才算开通；缺任何一项明确报未配置，不假装能收款。
export function wechatConfig(env = {}) {
  const cfg = {
    mchid: env.WECHAT_MCH_ID || '1013573246',
    appid: env.WECHAT_APP_ID || '',
    apiV3Key: env.WECHAT_API_V3_KEY || '',
    certSerial: env.WECHAT_CERT_SERIAL || '',
    privateKey: readKeyFile(env, 'WECHAT_PRIVATE_KEY', 'WECHAT_PRIVATE_KEY_PATH'),
    // 回调验签二选一：微信支付公钥（新）或平台证书（旧）
    publicKey: readKeyFile(env, 'WECHAT_PUBLIC_KEY', 'WECHAT_PUBLIC_KEY_PATH'),
    publicKeyId: env.WECHAT_PUBLIC_KEY_ID || '',
    platformCert: readKeyFile(env, 'WECHAT_PLATFORM_CERT', 'WECHAT_PLATFORM_CERT_PATH'),
    notifyUrl: env.WECHAT_NOTIFY_URL || 'https://www.tu-scale.cn/api/member/pay/notify',
    refundNotifyUrl: env.WECHAT_REFUND_NOTIFY_URL || 'https://www.tu-scale.cn/api/member/pay/refund-notify',
    plans: parsePlans(env),
  }
  cfg.configured = Boolean(cfg.appid && cfg.apiV3Key.length === 32 && cfg.certSerial && cfg.privateKey
    && (cfg.publicKey || cfg.platformCert) && cfg.plans)
  return cfg
}

export function signRequest(cfg, method, urlPath, bodyText, timestamp, nonce) {
  const message = `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${bodyText}\n`
  const signature = crypto.createSign('RSA-SHA256').update(message).sign(cfg.privateKey, 'base64')
  return `WECHATPAY2-SHA256-RSA2048 mchid="${cfg.mchid}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${cfg.certSerial}",signature="${signature}"`
}

export function verifyCallback(cfg, headers, rawBody, nowSeconds = Math.floor(Date.now() / 1000)) {
  const timestamp = headers['wechatpay-timestamp']
  const nonce = headers['wechatpay-nonce']
  const signature = headers['wechatpay-signature']
  const serial = headers['wechatpay-serial']
  if (!timestamp || !nonce || !signature) return { ok: false, reason: 'missing_headers' }
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return { ok: false, reason: 'timestamp_expired' }
  // 公钥模式 serial 为公钥 ID；平台证书模式 serial 为平台证书序列号（配置了才比对）
  const verifyKey = cfg.publicKey || cfg.platformCert
  if (cfg.publicKey && cfg.publicKeyId && serial && serial !== cfg.publicKeyId) return { ok: false, reason: 'serial_mismatch' }
  const message = `${timestamp}\n${nonce}\n${rawBody}\n`
  let ok = false
  try {
    ok = crypto.createVerify('RSA-SHA256').update(message).verify(verifyKey, signature, 'base64')
  } catch { ok = false }
  return ok ? { ok: true } : { ok: false, reason: 'bad_signature' }
}

export function decryptResource(cfg, resource) {
  const key = Buffer.from(cfg.apiV3Key, 'utf8')
  const nonce = Buffer.from(resource.nonce, 'utf8')
  const ciphertext = Buffer.from(resource.ciphertext, 'base64')
  const authTag = ciphertext.subarray(ciphertext.length - 16)
  const data = ciphertext.subarray(0, ciphertext.length - 16)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce)
  decipher.setAuthTag(authTag)
  if (resource.associated_data) decipher.setAAD(Buffer.from(resource.associated_data, 'utf8'))
  return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'))
}

export function createWechatClient(cfg, fetchFn = fetch) {
  const call = async (method, urlPath, payload) => {
    const bodyText = payload ? JSON.stringify(payload) : ''
    const timestamp = String(Math.floor(Date.now() / 1000))
    const nonce = crypto.randomBytes(16).toString('hex')
    const response = await fetchFn(`https://api.mch.weixin.qq.com${urlPath}`, {
      method,
      headers: {
        Authorization: signRequest(cfg, method, urlPath, bodyText, timestamp, nonce),
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'TU-Scale-member-api',
      },
      body: bodyText || undefined,
    })
    const text = await response.text()
    let data = {}
    try { data = JSON.parse(text || '{}') } catch { data = {} }
    return { status: response.status, ok: response.ok, data }
  }
  return {
    // Native 下单：返回 code_url，前端渲染二维码，用户微信扫码付
    nativeOrder: ({ outTradeNo, description, amountFen, attach }) => call('POST', '/v3/pay/transactions/native', {
      appid: cfg.appid, mchid: cfg.mchid, description, out_trade_no: outTradeNo,
      notify_url: cfg.notifyUrl, attach, amount: { total: amountFen, currency: 'CNY' },
    }),
    queryOrder: (outTradeNo) => call('GET', `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${cfg.mchid}`),
    closeOrder: (outTradeNo) => call('POST', `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}/close`, { mchid: cfg.mchid }),
    refund: ({ outTradeNo, outRefundNo, refundFen, totalFen, reason }) => call('POST', '/v3/refunds/domestic/refunds', {
      out_trade_no: outTradeNo, out_refund_no: outRefundNo, reason: reason || '积分未使用部分退款',
      notify_url: cfg.refundNotifyUrl, amount: { refund: refundFen, total: totalFen, currency: 'CNY' },
    }),
    queryRefund: (outRefundNo) => call('GET', `/v3/refunds/domestic/refunds/${encodeURIComponent(outRefundNo)}`),
  }
}
