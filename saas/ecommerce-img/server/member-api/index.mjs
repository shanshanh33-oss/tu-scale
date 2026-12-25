// TU Scale 会员后端：腾讯云同机运行（Docker），Nginx 把 /api/auth/ 与 /api/member/ 转发到本服务。
// 账号/积分/订单/用量存同机 MySQL；发信 Resend；微信 Native 扫码充值。密钥只走环境变量。
// 缺配置明确 503，不假装已通。零框架依赖，唯一依赖 mysql2。
import http from 'node:http'
import crypto from 'node:crypto'
import { createMemoryStore, createMysqlStore } from './store.mjs'
import { RULES, inFreeTrial } from './rules.mjs'
import { createWechatClient, decryptResource, verifyCallback, wechatConfig } from './wechatpay.mjs'

export { createMemoryStore, createMysqlStore }

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex')
const isValidEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim().toLowerCase())

export function createHandler({ store, env = process.env, fetchFn = fetch }) {
  const wx = wechatConfig(env)
  const wxClient = wx.configured ? createWechatClient(wx, fetchFn) : null
  const mailConfigured = () => Boolean(env.RESEND_API_KEY && env.MAIL_FROM)
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
    res.end(JSON.stringify(body))
  }
  const notConfigured = (res, what) => send(res, 503, { ok: false, error: 'ACCOUNT_NOT_CONFIGURED', message: `账号系统未配置完成（${what}），暂时不能使用。现有工具照常免费使用。` })
  const cookie = (token, maxAge = 30 * 86400) => `tu_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
  const tokenOf = (req) => (req.headers.cookie || '').match(/(?:^|;\s*)tu_session=([a-f0-9]{64})/)?.[1] || null
  const currentUser = async (req) => {
    const token = tokenOf(req)
    return token && store ? store.userBySession(sha256(token), Date.now()) : null
  }
  const publicOrder = (o) => o && ({
    outTradeNo: o.out_trade_no, planId: o.plan_id, amountFen: Number(o.amount_fen), points: Number(o.points),
    status: o.status, codeUrl: o.code_url || null, refundedFen: Number(o.refunded_fen || 0),
    refundedPoints: Number(o.refunded_points || 0), createdAt: Number(o.created_at), paidAt: o.paid_at ? Number(o.paid_at) : null,
  })

  // 支付成功统一入口：回调与主动查单都走这里，账本唯一键保证只到账一次。
  const settlePaidOrder = async (outTradeNo, transactionId, amountFen) => {
    const order = await store.getOrder(outTradeNo)
    if (!order) return { ok: false, reason: 'order_not_found' }
    if (Number(order.amount_fen) !== Number(amountFen)) return { ok: false, reason: 'amount_mismatch' }
    return store.markOrderPaid(outTradeNo, transactionId, Date.now())
  }

  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const pathname = url.pathname.replace(/\/$/, '') || '/'
    const route = `${req.method} ${pathname}`
    let rawBody = ''
    let body = {}
    if (req.method === 'POST') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      rawBody = Buffer.concat(chunks).toString()
      try { body = JSON.parse(rawBody || '{}') } catch { body = {} }
    }
    try {
      if (route === 'GET /api/auth/health') {
        return send(res, 200, { ok: true, configured: Boolean(store && mailConfigured()), payConfigured: wx.configured })
      }
      if (route === 'GET /api/member/plans') {
        return send(res, 200, { ok: true, payConfigured: wx.configured, plans: wx.plans || [] })
      }
      if (!store) return notConfigured(res, '数据库未配置')

      // ---- 微信支付回调（无登录态，靠签名验真）----
      if (route === 'POST /api/member/pay/notify' || route === 'POST /api/member/pay/refund-notify') {
        if (!wx.configured) return send(res, 503, { code: 'FAIL', message: '支付未配置' })
        const verified = verifyCallback(wx, req.headers, rawBody)
        if (!verified.ok) return send(res, 401, { code: 'FAIL', message: '验签失败' })
        let data
        try { data = decryptResource(wx, body.resource) } catch { return send(res, 400, { code: 'FAIL', message: '解密失败' }) }
        if (route.endsWith('refund-notify')) {
          const status = { SUCCESS: 'success', ABNORMAL: 'abnormal', CLOSED: 'closed' }[data.refund_status] || 'processing'
          await store.finalizeRefund(data.out_refund_no, status, Date.now())
          return send(res, 200, { code: 'SUCCESS', message: '成功' })
        }
        if (data.trade_state === 'SUCCESS') {
          if (data.mchid !== wx.mchid || data.appid !== wx.appid) return send(res, 400, { code: 'FAIL', message: '商户信息不符' })
          const settled = await settlePaidOrder(data.out_trade_no, data.transaction_id, data.amount?.total)
          if (!settled.ok) return send(res, 500, { code: 'FAIL', message: '订单处理失败' })
        }
        return send(res, 200, { code: 'SUCCESS', message: '成功' })
      }

      // ---- 邮箱验证码登录/注册 ----
      if (route === 'POST /api/auth/send-code') {
        if (!mailConfigured()) return notConfigured(res, '发信服务未配置')
        const email = String(body.email || '').trim().toLowerCase()
        if (!isValidEmail(email)) return send(res, 400, { ok: false, error: 'INVALID_EMAIL', message: '请填写正确的邮箱。' })
        const now = Date.now()
        const existing = await store.getCode(email)
        if (existing && now - Number(existing.sent_at) < 60_000) {
          return send(res, 429, { ok: false, error: 'TOO_FREQUENT', message: '验证码发送太频繁，请 1 分钟后再试。' })
        }
        const code = String(crypto.randomInt(100000, 1000000))
        await store.putCode(email, { code_hash: sha256(`${email}:${code}`), expires_at: now + 600_000, attempts: 0, sent_at: now })
        const sent = await fetchFn('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: env.MAIL_FROM, to: [email], subject: 'TU Scale 登录验证码', text: `你的 TU Scale 登录验证码是 ${code}，10 分钟内有效。如非本人操作请忽略。` }),
        })
        if (!sent.ok) {
          await store.deleteCode(email)
          return send(res, 502, { ok: false, error: 'MAIL_FAILED', message: '验证码发送失败，请稍后再试。' })
        }
        return send(res, 200, { ok: true, message: '验证码已发送，请查收邮箱（含垃圾邮件）。' })
      }

      if (route === 'POST /api/auth/login') {
        const email = String(body.email || '').trim().toLowerCase()
        const code = String(body.code || '').trim()
        if (!isValidEmail(email) || !/^\d{6}$/.test(code)) return send(res, 400, { ok: false, error: 'INVALID_INPUT', message: '请填写正确的邮箱和 6 位验证码。' })
        const now = Date.now()
        const record = await store.getCode(email)
        if (!record || Number(record.expires_at) <= now) return send(res, 400, { ok: false, error: 'CODE_EXPIRED', message: '验证码已过期，请重新获取。' })
        if (Number(record.attempts) >= 5) return send(res, 429, { ok: false, error: 'TOO_MANY_ATTEMPTS', message: '尝试次数过多，请重新获取验证码。' })
        if (record.code_hash !== sha256(`${email}:${code}`)) {
          await store.bumpAttempts(email)
          return send(res, 400, { ok: false, error: 'CODE_WRONG', message: '验证码不正确。' })
        }
        await store.deleteCode(email)
        let user = await store.getUserByEmail(email)
        let isNew = false
        if (!user) {
          isNew = true
          user = { id: crypto.randomUUID(), email, created_at: now }
          await store.createUserWithBonus(user, now)
        } else {
          await store.touchUser(user.id, now)
        }
        const token = crypto.randomBytes(32).toString('hex')
        await store.createSession(sha256(token), user.id, now + 30 * 86400_000, now)
        return send(res, 200, { ok: true, email, isNew, balance: await store.balance(user.id, now), message: isNew ? '注册成功，50 积分已到账。' : '登录成功。' }, { 'Set-Cookie': cookie(token) })
      }

      if (route === 'GET /api/auth/me') {
        const user = await currentUser(req)
        if (!user) return send(res, 401, { ok: false, error: 'NOT_LOGGED_IN' })
        const now = Date.now()
        const usages = await store.usageToday(user.id, now)
        const confirmed = usages.filter((u) => u.status === 'confirmed')
        return send(res, 200, {
          ok: true, email: user.email, balance: await store.balance(user.id, now),
          inFreeTrial: inFreeTrial(user, now),
          trialEndsAt: user.created_at ? Number(user.created_at) + RULES.freeTrialDays * 86400_000 : null,
          today: {
            singleFreeUsed: confirmed.filter((u) => u.kind === 'single' && Number(u.charged_points) === 0).length,
            batchFreeUsed: confirmed.filter((u) => u.kind === 'batch' && Number(u.charged_points) === 0).length,
          },
          payConfigured: wx.configured,
        })
      }

      if (route === 'POST /api/auth/logout') {
        const token = tokenOf(req)
        if (token) await store.deleteSession(sha256(token))
        return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) })
      }

      if (route === 'POST /api/auth/delete-account') {
        const user = await currentUser(req)
        if (!user) return send(res, 401, { ok: false, error: 'NOT_LOGGED_IN' })
        await store.deleteAccount(user.id, user.email)
        return send(res, 200, { ok: true, message: '账号已注销。' }, { 'Set-Cookie': cookie('', 0) })
      }

      // ---- 以下需登录 ----
      const user = await currentUser(req)
      const needLogin = () => send(res, 401, { ok: false, error: 'NOT_LOGGED_IN', message: '请先登录会员账号。' })

      // 用量预占/结算：处理前预占（免费额度或扣分校验），成功后按成功张数结算，失败释放不扣。
      if (route === 'POST /api/member/usage/reserve') {
        if (!user) return needLogin()
        const result = await store.reserveUsage(user, String(body.kind || ''), Number(body.count), Date.now())
        if (!result.ok) {
          const message = result.reason === 'insufficient_points'
            ? `积分不足（余额 ${result.balance}），请充值后再试。`
            : result.reason === 'too_many_images' ? `批量单次最多 ${RULES.batchMaxImages} 张。` : '请求参数不正确。'
          return send(res, result.reason === 'insufficient_points' ? 402 : 400, { ok: false, error: result.reason.toUpperCase(), message, balance: result.balance })
        }
        return send(res, 200, {
          ok: true, usageId: result.usage.id, free: result.free, trial: result.trial,
          reservedPoints: result.reservedPoints, balance: result.balance,
        })
      }
      if (route === 'POST /api/member/usage/settle') {
        if (!user) return needLogin()
        const result = await store.settleUsage(user.id, String(body.usageId || ''), Number(body.successCount), Date.now())
        if (!result.ok) return send(res, 404, { ok: false, error: 'USAGE_NOT_FOUND' })
        return send(res, 200, { ok: true, status: result.usage.status, chargedPoints: Number(result.usage.charged_points), balance: result.balance })
      }

      // 微信 Native 充值：下单出二维码
      if (route === 'POST /api/member/recharge') {
        if (!user) return needLogin()
        if (!wx.configured) return notConfigured(res, '微信支付未配置')
        const plan = wx.plans.find((p) => p.id === body.planId) || wx.plans[0]
        const now = Date.now()
        const outTradeNo = `TS${now}${crypto.randomBytes(4).toString('hex').toUpperCase()}`
        await store.createOrder({
          out_trade_no: outTradeNo, user_id: user.id, plan_id: plan.id,
          amount_fen: plan.amountFen, points: plan.points, status: 'created', created_at: now, updated_at: now,
        })
        const placed = await wxClient.nativeOrder({
          outTradeNo, description: `TU Scale 积分充值 ${plan.points} 分`, amountFen: plan.amountFen, attach: user.id,
        })
        if (!placed.ok || !placed.data.code_url) {
          await store.updateOrder(outTradeNo, { status: 'closed', updated_at: Date.now() })
          console.error('wechat native order failed', placed.status, placed.data?.code)
          return send(res, 502, { ok: false, error: 'PAY_ORDER_FAILED', message: '微信下单失败，请稍后再试。' })
        }
        const order = await store.updateOrder(outTradeNo, { code_url: placed.data.code_url, updated_at: Date.now() })
        return send(res, 200, { ok: true, order: publicOrder(order) })
      }

      if (route === 'GET /api/member/orders') {
        if (!user) return needLogin()
        return send(res, 200, { ok: true, orders: (await store.listOrders(user.id)).map(publicOrder) })
      }

      const orderMatch = pathname.match(/^\/api\/member\/orders\/([A-Za-z0-9_-]+)(\/refund)?$/)
      if (orderMatch && req.method === 'GET' && !orderMatch[2]) {
        if (!user) return needLogin()
        let order = await store.getOrder(orderMatch[1])
        if (!order || order.user_id !== user.id) return send(res, 404, { ok: false, error: 'ORDER_NOT_FOUND' })
        // 未支付订单主动查微信，回调漏了也能到账
        if (order.status === 'created' && wx.configured) {
          const queried = await wxClient.queryOrder(order.out_trade_no)
          if (queried.ok && queried.data.trade_state === 'SUCCESS') {
            await settlePaidOrder(order.out_trade_no, queried.data.transaction_id, queried.data.amount?.total)
            order = await store.getOrder(order.out_trade_no)
          } else if (queried.ok && ['CLOSED', 'REVOKED', 'PAYERROR'].includes(queried.data.trade_state)) {
            order = await store.updateOrder(order.out_trade_no, { status: 'closed', updated_at: Date.now() })
          }
        }
        return send(res, 200, { ok: true, order: publicOrder(order), balance: await store.balance(user.id, Date.now()) })
      }

      if (orderMatch && req.method === 'POST' && orderMatch[2]) {
        if (!user) return needLogin()
        if (!wx.configured) return notConfigured(res, '微信支付未配置')
        const begun = await store.beginRefund(user.id, orderMatch[1], Date.now())
        if (!begun.ok) {
          const message = begun.reason === 'nothing_to_refund' ? '该订单积分已使用完，没有可退金额。' : '该订单不能退款。'
          return send(res, 400, { ok: false, error: begun.reason.toUpperCase(), message })
        }
        if (begun.existing) {
          return send(res, 200, { ok: true, refund: { outRefundNo: begun.refund.out_refund_no, refundFen: Number(begun.refund.refund_fen), refundPoints: Number(begun.refund.refund_points), status: begun.refund.status }, order: publicOrder(begun.order) })
        }
        const result = await wxClient.refund({
          outTradeNo: begun.order.out_trade_no, outRefundNo: begun.refund.out_refund_no,
          refundFen: Number(begun.refund.refund_fen), totalFen: Number(begun.order.amount_fen),
        })
        if (!result.ok) {
          await store.finalizeRefund(begun.refund.out_refund_no, 'failed', Date.now())
          console.error('wechat refund failed', result.status, result.data?.code)
          return send(res, 502, { ok: false, error: 'REFUND_FAILED', message: '微信退款申请失败，积分已退回账户，请稍后再试。' })
        }
        const status = result.data.status === 'SUCCESS' ? 'success' : 'processing'
        const finalized = await store.finalizeRefund(begun.refund.out_refund_no, status, Date.now())
        const order = await store.getOrder(begun.order.out_trade_no)
        return send(res, 200, {
          ok: true,
          refund: { outRefundNo: begun.refund.out_refund_no, refundFen: Number(begun.refund.refund_fen), refundPoints: Number(begun.refund.refund_points), status: finalized.refund.status },
          order: publicOrder(order), balance: await store.balance(user.id, Date.now()),
          message: `已按未使用积分退款 ${(Number(begun.refund.refund_fen) / 100).toFixed(2)} 元，原路退回微信。`,
        })
      }

      return send(res, 404, { ok: false, error: 'NOT_FOUND' })
    } catch (e) {
      console.error(e)
      return send(res, 500, { ok: false, error: 'INTERNAL', message: '服务器出错，请稍后再试。' })
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = process.env
  let store = null
  if (env.MYSQL_USER && env.MYSQL_PASSWORD) {
    store = await createMysqlStore(env)
  } else {
    console.warn('MYSQL_USER/MYSQL_PASSWORD 未配置，账号接口将返回 503')
  }
  http.createServer(createHandler({ store, env })).listen(Number(env.PORT || 8787), '0.0.0.0', () => {
    console.log(`member-api listening on ${env.PORT || 8787}`)
  })
}
