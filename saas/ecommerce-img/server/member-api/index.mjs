// TU Scale 会员后端：腾讯云同机运行（Docker），Nginx 把 /api/auth/ 与 /api/member/ 转发到本服务。
// 账号/积分/订单/用量存同机 MySQL；发信 Resend；支付宝电脑网站支付充值。密钥只走环境变量。
// 缺配置明确 503，不假装已通。零框架依赖，唯一依赖 mysql2。
import http from 'node:http'
import crypto from 'node:crypto'
import { createMemoryStore, createMysqlStore } from './store.mjs'
import { RESERVATION_TTL_MS, RULES, availablePoints, batchFreeDeduction, inFreeTrial, remainingLots } from './rules.mjs'
import { alipayConfig, createAlipayClient, pagePayUrl, verifyNotify, yuanToFen } from './alipay.mjs'

export { createMemoryStore, createMysqlStore }

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex')
const isValidEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim().toLowerCase())

export function createHandler({ store, env = process.env, fetchFn = fetch }) {
  const ali = alipayConfig(env)
  const aliClient = ali.configured ? createAlipayClient(ali, fetchFn) : null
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

  // 管理后台鉴权：Bearer ADMIN_TOKEN，常量时间比较（先哈希等长）；未配置不放行。
  const isAdmin = (req) => {
    if (!env.ADMIN_TOKEN) return false
    const given = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/)?.[1] || ''
    return crypto.timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(env.ADMIN_TOKEN)))
  }
  const adminGuard = (req, res) => {
    if (!env.ADMIN_TOKEN) { notConfigured(res, '管理后台未配置'); return false }
    if (!isAdmin(req)) { send(res, 401, { ok: false, error: 'ADMIN_UNAUTHORIZED' }); return false }
    return true
  }
  const publicMember = (m) => ({
    userId: m.id, email: m.email, memberNo: null,
    createdAt: Number(m.created_at), lastLoginAt: m.last_login_at ? Number(m.last_login_at) : null,
    balance: Number(m.balance),
  })

  // 退款统一入口：用户自助与管理员退款共用（按订单所属用户扣回未用积分）。
  const doRefund = async (res, userId, outTradeNo) => {
    if (!ali.configured) return notConfigured(res, '支付宝支付未配置')
    const begun = await store.beginRefund(userId, outTradeNo, Date.now())
    if (!begun.ok) {
      const message = begun.reason === 'nothing_to_refund' ? '该订单积分已使用完，没有可退金额。' : '该订单不能退款。'
      return send(res, 400, { ok: false, error: begun.reason.toUpperCase(), message })
    }
    if (begun.existing) {
      return send(res, 200, { ok: true, refund: { outRefundNo: begun.refund.out_refund_no, refundFen: Number(begun.refund.refund_fen), refundPoints: Number(begun.refund.refund_points), status: begun.refund.status }, order: publicOrder(begun.order) })
    }
    const result = await aliClient.refund({
      outTradeNo: begun.order.out_trade_no, outRefundNo: begun.refund.out_refund_no,
      refundFen: Number(begun.refund.refund_fen),
    })
    if (!result.ok) {
      await store.finalizeRefund(begun.refund.out_refund_no, 'failed', Date.now())
      console.error('alipay refund failed', result.status, result.result?.sub_code)
      return send(res, 502, { ok: false, error: 'REFUND_FAILED', message: '支付宝退款申请失败，积分已退回账户，请稍后再试。' })
    }
    const status = result.result.fund_change === 'Y' ? 'success' : 'processing'
    const finalized = await store.finalizeRefund(begun.refund.out_refund_no, status, Date.now())
    const order = await store.getOrder(begun.order.out_trade_no)
    return send(res, 200, {
      ok: true,
      refund: { outRefundNo: begun.refund.out_refund_no, refundFen: Number(begun.refund.refund_fen), refundPoints: Number(begun.refund.refund_points), status: finalized.refund.status },
      order: publicOrder(order), balance: await store.balance(userId, Date.now()),
      message: `已按未使用积分退款 ${(Number(begun.refund.refund_fen) / 100).toFixed(2)} 元，原路退回支付宝。`,
    })
  }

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
        return send(res, 200, { ok: true, configured: Boolean(store && mailConfigured()), payConfigured: ali.configured })
      }
      if (route === 'GET /api/member/plans') {
        return send(res, 200, { ok: true, payConfigured: ali.configured, plans: ali.plans || [] })
      }
      if (!store) return notConfigured(res, '数据库未配置')

      // ---- 支付宝异步通知（无登录态，靠 RSA2 验签；须回纯文本 success）----
      if (route === 'POST /api/member/pay/notify') {
        if (!ali.configured) return send(res, 503, { ok: false })
        const params = Object.fromEntries(new URLSearchParams(rawBody))
        const verified = verifyNotify(ali, params)
        if (!verified.ok) { console.error('alipay notify verify failed', verified.reason); return send(res, 400, { ok: false }) }
        if (['TRADE_SUCCESS', 'TRADE_FINISHED'].includes(params.trade_status)) {
          const settled = await settlePaidOrder(params.out_trade_no, params.trade_no, yuanToFen(params.total_amount))
          if (!settled.ok) return send(res, 500, { ok: false })
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('success')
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
        // 已确认+未过期预占都占用今日免费额度，与 decideReserve 口径一致（预计扣点显示用）
        const active = usages.filter((u) => u.status === 'confirmed'
          || (u.status === 'reserved' && now - Number(u.created_at) < RESERVATION_TTL_MS))
        return send(res, 200, {
          ok: true, email: user.email, balance: await store.balance(user.id, now),
          inFreeTrial: inFreeTrial(user, now),
          trialEndsAt: user.created_at ? Number(user.created_at) + RULES.freeTrialDays * 86400_000 : null,
          today: {
            singleFreeUsed: active.filter((u) => u.kind === 'single' && Number(u.reserved_points ?? u.charged_points ?? 0) === 0).length,
            // 首次批量抵扣10张（哪怕预占/扣了1分）也算今日免费批量已用
            batchFreeUsed: active.some((u) => u.kind === 'batch' && batchFreeDeduction(u) > 0) ? 1 : 0,
          },
          payConfigured: ali.configured,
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

      // ---- 管理后台（Bearer ADMIN_TOKEN，供数据空间后台页调用）----
      if (route === 'GET /api/member/admin/overview') {
        if (!adminGuard(req, res)) return
        const o = await store.adminOverview(Date.now())
        return send(res, 200, {
          ok: true, memberCount: o.memberCount, todayNew: o.todayNew,
          rechargeTotalFen: o.rechargeTotalFen, rechargeRefundedFen: o.rechargeRefundedFen,
          rechargeNetFen: o.rechargeTotalFen - o.rechargeRefundedFen, rechargeCount: o.rechargeCount,
          orders: o.orders.map((order) => ({ ...publicOrder(order), email: order.email || null, userId: order.user_id })),
          members: o.members.map(publicMember),
        })
      }
      if (route === 'POST /api/member/admin/points') {
        if (!adminGuard(req, res)) return
        const points = Number(body.points)
        if (!Number.isInteger(points) || points <= 0 || points > 100000) {
          return send(res, 400, { ok: false, error: 'INVALID_POINTS', message: '赠送积分须为正整数。' })
        }
        const email = String(body.email || '').trim().toLowerCase()
        const userId = String(body.userId || '').trim()
        if (!userId && !isValidEmail(email)) return send(res, 400, { ok: false, error: 'INVALID_USER', message: '请填写会员邮箱或 userId。' })
        const granted = await store.grantPoints({ userId: userId || null, email: email || null, points, now: Date.now() })
        if (!granted.ok) return send(res, 404, { ok: false, error: 'USER_NOT_FOUND', message: '没有这个会员。' })
        return send(res, 200, {
          ok: true, email: granted.user.email, userId: granted.user.id, grantedPoints: points,
          balance: granted.balance, ref: granted.ref, note: body.note ? String(body.note).slice(0, 200) : null,
        })
      }
      if (route === 'POST /api/member/admin/refund') {
        if (!adminGuard(req, res)) return
        const outTradeNo = String(body.outTradeNo || '').trim()
        const order = outTradeNo ? await store.getOrder(outTradeNo) : null
        if (!order) return send(res, 404, { ok: false, error: 'ORDER_NOT_FOUND', message: '没有这笔订单。' })
        return doRefund(res, order.user_id, outTradeNo)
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
            : result.reason === 'too_few_images' ? `批量至少选择 ${RULES.batchMinImages} 张图片，单张请用单张放大。`
            : result.reason === 'too_many_images' ? `批量单次最多 ${RULES.batchMaxImages} 张。` : '请求参数不正确。'
          return send(res, result.reason === 'insufficient_points' ? 402 : 400, { ok: false, error: result.reason.toUpperCase(), message, balance: result.balance })
        }
        return send(res, 200, {
          ok: true, usageId: result.usage.id, free: result.free, trial: result.trial,
          reservedPoints: result.reservedPoints, freeDeduction: result.freeDeduction || 0, balance: result.balance,
        })
      }
      if (route === 'POST /api/member/usage/settle') {
        if (!user) return needLogin()
        const result = await store.settleUsage(user.id, String(body.usageId || ''), Number(body.successCount), Date.now())
        if (!result.ok) return send(res, 404, { ok: false, error: 'USAGE_NOT_FOUND' })
        return send(res, 200, { ok: true, status: result.usage.status, chargedPoints: Number(result.usage.charged_points), balance: result.balance, alreadySettled: Boolean(result.alreadySettled) })
      }

      // 支付宝电脑网站支付充值：下单返回收银台跳转 URL
      if (route === 'POST /api/member/recharge') {
        if (!user) return needLogin()
        if (!ali.configured) return notConfigured(res, '支付宝支付未配置')
        const plan = ali.plans.find((p) => p.id === body.planId) || ali.plans[0]
        const now = Date.now()
        const outTradeNo = `TS${now}${crypto.randomBytes(4).toString('hex').toUpperCase()}`
        const order = await store.createOrder({
          out_trade_no: outTradeNo, user_id: user.id, plan_id: plan.id,
          amount_fen: plan.amountFen, points: plan.points, status: 'created', created_at: now, updated_at: now,
        })
        const payUrl = pagePayUrl(ali, { outTradeNo, subject: `TU Scale 积分充值 ${plan.points} 分`, amountFen: plan.amountFen })
        return send(res, 200, { ok: true, order: publicOrder(order), payUrl })
      }

      // 积分流水：只查本人最近50条，含余额与注册赠送剩余/到期
      if (route === 'GET /api/member/ledger') {
        if (!user) return needLogin()
        const now = Date.now()
        const entries = await store.ledgerEntries(user.id)
        const kindLabels = {
          signup_bonus: '注册赠送', recharge: '充值到账', usage: '处理扣分',
          refund: '退款扣回', refund_reversal: '退款失败返还', admin_grant: '管理员赠送',
        }
        const bonusLots = remainingLots(entries, now).filter((l) => l.kind === 'signup_bonus')
        return send(res, 200, {
          ok: true,
          balance: availablePoints(entries, now),
          bonusRemaining: bonusLots.reduce((sum, l) => sum + l.remaining, 0),
          bonusExpiresAt: bonusLots.length ? Math.min(...bonusLots.map((l) => l.expiresAt).filter(Boolean)) : null,
          entries: entries.map((e, i) => [e, i]).sort((a, b) => Number(b[0].created_at) - Number(a[0].created_at) || b[1] - a[1]).slice(0, 50).map(([e]) => ({
            delta: Number(e.delta), kind: e.kind, kindLabel: kindLabels[e.kind] || e.kind,
            createdAt: Number(e.created_at), expiresAt: e.expires_at ? Number(e.expires_at) : null,
          })),
        })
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
        // 未支付订单主动查支付宝，回调漏了也能到账
        if (order.status === 'created' && ali.configured) {
          const queried = await aliClient.queryOrder(order.out_trade_no)
          if (queried.ok && ['TRADE_SUCCESS', 'TRADE_FINISHED'].includes(queried.result.trade_status)) {
            await settlePaidOrder(order.out_trade_no, queried.result.trade_no, yuanToFen(queried.result.total_amount))
            order = await store.getOrder(order.out_trade_no)
          } else if (queried.ok && queried.result.trade_status === 'TRADE_CLOSED') {
            order = await store.updateOrder(order.out_trade_no, { status: 'closed', updated_at: Date.now() })
          }
        }
        return send(res, 200, { ok: true, order: publicOrder(order), balance: await store.balance(user.id, Date.now()) })
      }

      if (orderMatch && req.method === 'POST' && orderMatch[2]) {
        if (!user) return needLogin()
        return doRefund(res, user.id, orderMatch[1])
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
