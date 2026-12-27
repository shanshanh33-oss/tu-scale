import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHandler, createMemoryStore } from './index.mjs'

async function withServer(fn) {
  let mailBody = null
  const handler = createHandler({
    store: createMemoryStore(),
    env: { RESEND_API_KEY: 'test', MAIL_FROM: 'TU Scale <noreply@tu-scale.cn>' },
    fetchFn: async (_url, opts) => { mailBody = JSON.parse(opts.body); return { ok: true } },
  })
  const server = http.createServer(handler)
  await new Promise((r) => server.listen(0, r))
  const base = `http://127.0.0.1:${server.address().port}`
  try { await fn(base, () => mailBody) } finally { server.close() }
}
const post = (base, path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

test('邮箱验证码注册送50分，me查余额，logout失效', async () => {
  await withServer(async (base, mail) => {
    let r = await post(base, '/api/auth/send-code', { email: 'a@example.com' })
    assert.equal(r.status, 200)
    const code = mail().text.match(/\d{6}/)[0]
    r = await post(base, '/api/auth/login', { email: 'a@example.com', code: '000000' })
    assert.equal(r.status, 400)
    r = await post(base, '/api/auth/login', { email: 'a@example.com', code })
    const data = await r.json()
    assert.equal(data.isNew, true)
    assert.equal(data.balance, 50)
    const cookie = r.headers.get('set-cookie').split(';')[0]
    r = await fetch(base + '/api/auth/me', { headers: { Cookie: cookie } })
    assert.equal((await r.json()).balance, 50)
    await post(base, '/api/auth/logout', {}, { Cookie: cookie })
    r = await fetch(base + '/api/auth/me', { headers: { Cookie: cookie } })
    assert.equal(r.status, 401)
  })
})

test('自助注销后会话失效且原邮箱可重新注册', async () => {
  await withServer(async (base, mail) => {
    await post(base, '/api/auth/send-code', { email: 'del@example.com' })
    let code = mail().text.match(/\d{6}/)[0]
    let r = await post(base, '/api/auth/login', { email: 'del@example.com', code })
    const cookie = r.headers.get('set-cookie').split(';')[0]
    r = await post(base, '/api/auth/delete-account', {}, { Cookie: cookie })
    assert.equal(r.status, 200)
    r = await fetch(base + '/api/auth/me', { headers: { Cookie: cookie } })
    assert.equal(r.status, 401)
    await post(base, '/api/auth/send-code', { email: 'del@example.com' })
    code = mail().text.match(/\d{6}/)[0]
    r = await post(base, '/api/auth/login', { email: 'del@example.com', code })
    assert.equal((await r.json()).isNew, true)
  })
})

test('缺发信配置明确503', async () => {
  const server = http.createServer(createHandler({ store: createMemoryStore(), env: {} }))
  await new Promise((r) => server.listen(0, r))
  const r = await post(`http://127.0.0.1:${server.address().port}`, '/api/auth/send-code', { email: 'a@example.com' })
  assert.equal(r.status, 503)
  server.close()
})

import crypto from 'node:crypto'
import { decideReserve, refundQuote } from './rules.mjs'
import { alipayConfig, pagePayUrl, signContent, verifyNotify } from './alipay.mjs'

test('用量规则：免费期不限量，到期后单张3张/批量1次10张免费，超额2分/1分', () => {
  const now = Date.now()
  const oldUser = { created_at: now - 20 * 86400_000 }
  const newUser = { created_at: now }
  assert.equal(decideReserve({ user: newUser, usagesToday: [], kind: 'batch', count: 50, now }).reservedPoints, 0)
  assert.equal(decideReserve({ user: oldUser, usagesToday: [], kind: 'single', count: 1, now }).reservedPoints, 0)
  const threeFree = [1, 2, 3].map(() => ({ kind: 'single', status: 'confirmed', charged_points: 0, created_at: now }))
  assert.equal(decideReserve({ user: oldUser, usagesToday: threeFree, kind: 'single', count: 1, now }).reservedPoints, 2)
  assert.equal(decideReserve({ user: oldUser, usagesToday: [], kind: 'batch', count: 10, now }).reservedPoints, 0)
  assert.equal(decideReserve({ user: oldUser, usagesToday: [], kind: 'batch', count: 20, now }).reservedPoints, 20)
  assert.equal(decideReserve({ user: oldUser, usagesToday: [], kind: 'batch', count: 51, now }).reason, 'too_many_images')
  assert.equal(decideReserve({ user: oldUser, usagesToday: [], kind: 'batch', count: 4, now }).reason, 'too_few_images')
  assert.equal(decideReserve({ user: newUser, usagesToday: [], kind: 'batch', count: 4, now }).reason, 'too_few_images')
  assert.equal(decideReserve({ user: oldUser, usagesToday: [], kind: 'batch', count: 5, now }).ok, true)
})

test('退款按未使用积分比例，赠送分先扣', () => {
  const now = Date.now()
  const entries = [
    { delta: 50, kind: 'signup_bonus', ref_id: 'signup', expires_at: now + 86400_000, created_at: now - 3000 },
    { delta: 100, kind: 'recharge', ref_id: 'TS1', expires_at: null, created_at: now - 2000 },
    { delta: -80, kind: 'usage', ref_id: 'u1', expires_at: null, created_at: now - 1000 },
  ]
  assert.deepEqual(refundQuote({ out_trade_no: 'TS1', amount_fen: 990, points: 100 }, entries, now), { unusedPoints: 70, refundFen: 693 })
})

test('失败退款不影响批次：送50+充100未用，失败后再次退款退全额100分', () => {
  const now = Date.now()
  const entries = [
    { delta: 50, kind: 'signup_bonus', ref_id: 'signup', expires_at: now + 86400_000, created_at: now - 4000 },
    { delta: 100, kind: 'recharge', ref_id: 'TS1', expires_at: null, created_at: now - 3000 },
    { delta: -100, kind: 'refund', ref_id: 'RF1', expires_at: null, created_at: now - 2000 },
    { delta: 100, kind: 'refund_reversal', ref_id: 'RF1', expires_at: null, created_at: now - 1000 },
  ]
  assert.deepEqual(refundQuote({ out_trade_no: 'TS1', amount_fen: 990, points: 100, refunded_points: 0 }, entries, now), { unusedPoints: 100, refundFen: 990 })
})

test('已部分退款50后再次退款最多退剩余50', () => {
  const now = Date.now()
  const entries = [
    { delta: 50, kind: 'signup_bonus', ref_id: 'signup', expires_at: now + 86400_000, created_at: now - 3000 },
    { delta: 100, kind: 'recharge', ref_id: 'TS1', expires_at: null, created_at: now - 2000 },
    { delta: -50, kind: 'refund', ref_id: 'RF1', expires_at: null, created_at: now - 1000 },
  ]
  assert.deepEqual(refundQuote({ out_trade_no: 'TS1', amount_fen: 990, points: 100, refunded_points: 50 }, entries, now), { unusedPoints: 50, refundFen: 495 })
})

const aliKeys = () => {
  const app = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const ali = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  return { app, ali }
}
const aliEnv = ({ app, ali }) => ({
  RESEND_API_KEY: 'test', MAIL_FROM: 'TU Scale <noreply@tu-scale.cn>',
  ALIPAY_PRIVATE_KEY: app.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ALIPAY_PUBLIC_KEY: ali.publicKey.export({ type: 'spki', format: 'pem' }),
})

test('支付宝下单URL签名可验、通知验签篡改拒绝', () => {
  const keys = aliKeys()
  const cfg = alipayConfig(aliEnv(keys))
  assert.equal(cfg.configured, true)
  assert.equal(cfg.appId, '2021007137661018')
  const url = new URL(pagePayUrl(cfg, { outTradeNo: 'TS1', subject: 'TU Scale 积分充值 100 分', amountFen: 990 }))
  const params = Object.fromEntries(url.searchParams)
  assert.equal(params.method, 'alipay.trade.page.pay')
  assert.equal(JSON.parse(params.biz_content).total_amount, '9.90')
  assert.equal(crypto.createVerify('RSA-SHA256').update(signContent(params)).verify(keys.app.publicKey, params.sign, 'base64'), true)
  const notify = { app_id: cfg.appId, out_trade_no: 'TS1', trade_no: '2026122522001', trade_status: 'TRADE_SUCCESS', total_amount: '9.90', sign_type: 'RSA2' }
  notify.sign = crypto.createSign('RSA-SHA256').update(signContent(notify, ['sign', 'sign_type'])).sign(keys.ali.privateKey, 'base64')
  assert.equal(verifyNotify(cfg, notify).ok, true)
  assert.equal(verifyNotify(cfg, { ...notify, total_amount: '0.01' }).ok, false)
})

test('充值全流程：下单跳转、通知到账只一次、退款接口保留', async () => {
  const keys = aliKeys()
  let mailBody = null
  const fetchFn = async (url, opts) => {
    if (String(url).includes('resend')) { mailBody = JSON.parse(opts.body); return { ok: true } }
    if (String(url).includes('openapi.alipay.com')) {
      const params = Object.fromEntries(new URLSearchParams(opts.body))
      const biz = JSON.parse(params.biz_content)
      const resp = params.method === 'alipay.trade.refund'
        ? { code: '10000', msg: 'Success', out_trade_no: biz.out_trade_no, fund_change: 'Y', refund_fee: biz.refund_amount }
        : { code: '10000', msg: 'Success', out_trade_no: biz.out_trade_no, trade_status: 'WAIT_BUYER_PAY', total_amount: '9.90' }
      const key = params.method.replaceAll('.', '_') + '_response'
      const sign = crypto.createSign('RSA-SHA256').update(JSON.stringify(resp)).sign(keys.ali.privateKey, 'base64')
      return { ok: true, status: 200, text: async () => JSON.stringify({ [key]: resp, sign }) }
    }
    throw new Error('unexpected ' + url)
  }
  const handler = createHandler({ store: createMemoryStore(), env: aliEnv(keys), fetchFn })
  const server = http.createServer(handler)
  await new Promise((r) => server.listen(0, r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await post(base, '/api/auth/send-code', { email: 'pay@example.com' })
    const code = mailBody.text.match(/\d{6}/)[0]
    let r = await post(base, '/api/auth/login', { email: 'pay@example.com', code })
    const cookie = r.headers.get('set-cookie').split(';')[0]
    r = await post(base, '/api/member/recharge', { planId: 'p990' }, { Cookie: cookie })
    const { order, payUrl } = await r.json()
    assert.equal(order.amountFen, 990)
    assert.match(payUrl, /^https:\/\/openapi\.alipay\.com\/gateway\.do\?/)
    const notify = { app_id: '2021007137661018', out_trade_no: order.outTradeNo, trade_no: '2026122522001', trade_status: 'TRADE_SUCCESS', total_amount: '9.90', sign_type: 'RSA2' }
    notify.sign = crypto.createSign('RSA-SHA256').update(signContent(notify, ['sign', 'sign_type'])).sign(keys.ali.privateKey, 'base64')
    const sendNotify = (n) => fetch(base + '/api/member/pay/notify', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(n).toString(),
    })
    r = await sendNotify({ ...notify, total_amount: '0.01' }); assert.equal(r.status, 400)
    r = await sendNotify(notify); assert.equal(await r.text(), 'success')
    r = await sendNotify(notify); assert.equal(await r.text(), 'success')
    r = await fetch(base + '/api/auth/me', { headers: { Cookie: cookie } })
    assert.equal((await r.json()).balance, 150)
    r = await post(base, '/api/member/orders/' + order.outTradeNo + '/refund', {}, { Cookie: cookie })
    const refundData = await r.json()
    assert.equal(refundData.refund.refundFen, 990)
    assert.equal(refundData.balance, 50)
  } finally { server.close() }
})

test('用量预占结算：失败不扣、部分成功按张扣、余额不足拒绝', async () => {
  const store = createMemoryStore()
  const now = Date.now()
  const user = { id: 'u-old', email: 'old@example.com', created_at: now - 20 * 86400_000 }
  await store.createUserWithBonus(user, now - 40 * 86400_000) // 赠送分已过期
  let r = await store.reserveUsage(user, 'batch', 10, now)
  assert.equal(r.ok, true); assert.equal(r.reservedPoints, 0) // 每日免费批量
  await store.settleUsage(user.id, r.usage.id, 0, now) // 失败释放
  r = await store.reserveUsage(user, 'batch', 10, now)
  assert.equal(r.reservedPoints, 0) // 失败不占免费额度
  await store.settleUsage(user.id, r.usage.id, 10, now)
  r = await store.reserveUsage(user, 'batch', 20, now)
  assert.equal(r.ok, false); assert.equal(r.reason, 'insufficient_points')
})

test('管理后台：无token拒绝、overview、赠送积分、管理员退款', async () => {
  const keys = aliKeys()
  let mailBody = null
  const fetchFn = async (url, opts) => {
    if (String(url).includes('resend')) { mailBody = JSON.parse(opts.body); return { ok: true } }
    if (String(url).includes('openapi.alipay.com')) {
      const params = Object.fromEntries(new URLSearchParams(opts.body))
      const biz = JSON.parse(params.biz_content)
      const resp = { code: '10000', msg: 'Success', out_trade_no: biz.out_trade_no, fund_change: 'Y', refund_fee: biz.refund_amount }
      const sign = crypto.createSign('RSA-SHA256').update(JSON.stringify(resp)).sign(keys.ali.privateKey, 'base64')
      return { ok: true, status: 200, text: async () => JSON.stringify({ alipay_trade_refund_response: resp, sign }) }
    }
    throw new Error('unexpected ' + url)
  }
  const env = { ...aliEnv(keys), ADMIN_TOKEN: 'test-admin-token' }
  const server = http.createServer(createHandler({ store: createMemoryStore(), env, fetchFn }))
  await new Promise((r) => server.listen(0, r))
  const base = `http://127.0.0.1:${server.address().port}`
  const admin = { Authorization: 'Bearer test-admin-token' }
  try {
    // 无 token / 错 token 拒绝
    let r = await fetch(base + '/api/member/admin/overview'); assert.equal(r.status, 401)
    r = await fetch(base + '/api/member/admin/overview', { headers: { Authorization: 'Bearer wrong' } }); assert.equal(r.status, 401)
    r = await post(base, '/api/member/admin/points', { email: 'x@example.com', points: 10 }); assert.equal(r.status, 401)
    // 注册 + 充值到账
    await post(base, '/api/auth/send-code', { email: 'admin-user@example.com' })
    const code = mailBody.text.match(/\d{6}/)[0]
    r = await post(base, '/api/auth/login', { email: 'admin-user@example.com', code })
    const cookie = r.headers.get('set-cookie').split(';')[0]
    r = await post(base, '/api/member/recharge', { planId: 'p990' }, { Cookie: cookie })
    const { order } = await r.json()
    const notify = { app_id: '2021007137661018', out_trade_no: order.outTradeNo, trade_no: '2026122722001', trade_status: 'TRADE_SUCCESS', total_amount: '9.90', sign_type: 'RSA2' }
    notify.sign = crypto.createSign('RSA-SHA256').update(signContent(notify, ['sign', 'sign_type'])).sign(keys.ali.privateKey, 'base64')
    r = await fetch(base + '/api/member/pay/notify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(notify).toString() })
    assert.equal(await r.text(), 'success')
    // overview
    r = await fetch(base + '/api/member/admin/overview', { headers: admin })
    const overview = await r.json()
    assert.equal(overview.memberCount, 1)
    assert.equal(overview.todayNew, 1)
    assert.equal(overview.rechargeTotalFen, 990)
    assert.equal(overview.rechargeCount, 1)
    assert.equal(overview.orders[0].email, 'admin-user@example.com')
    assert.equal(overview.members[0].email, 'admin-user@example.com')
    assert.equal(overview.members[0].balance, 150)
    // 赠送积分（单独赠送）
    r = await post(base, '/api/member/admin/points', { email: 'admin-user@example.com', points: 30, note: '补偿' }, admin)
    const granted = await r.json()
    assert.equal(granted.balance, 180)
    r = await post(base, '/api/member/admin/points', { email: 'admin-user@example.com', points: -5 }, admin)
    assert.equal(r.status, 400)
    r = await post(base, '/api/member/admin/points', { email: 'nobody@example.com', points: 5 }, admin)
    assert.equal(r.status, 404)
    // 管理员退款（赠送分不影响订单未用积分，仍退全额）
    r = await post(base, '/api/member/admin/refund', { outTradeNo: order.outTradeNo }, admin)
    const refunded = await r.json()
    assert.equal(refunded.refund.refundFen, 990)
    assert.equal(refunded.balance, 80)
    r = await post(base, '/api/member/admin/refund', { outTradeNo: 'TS-not-exist' }, admin)
    assert.equal(r.status, 404)
  } finally { server.close() }
})

test('管理后台未配置ADMIN_TOKEN返回503不放行', async () => {
  const server = http.createServer(createHandler({ store: createMemoryStore(), env: { RESEND_API_KEY: 't', MAIL_FROM: 'x@y.cn' } }))
  await new Promise((r) => server.listen(0, r))
  const base = `http://127.0.0.1:${server.address().port}`
  const r = await fetch(base + '/api/member/admin/overview', { headers: { Authorization: 'Bearer anything' } })
  assert.equal(r.status, 503)
  server.close()
})

test('部分退款成功后可再退剩余，进行中退款重复调用幂等', async () => {
  const store = createMemoryStore()
  const now = Date.now()
  const user = { id: 'u-refund2', email: 'refund2@example.com' }
  await store.createUserWithBonus(user, now) // 赠送50
  await store.createOrder({
    out_trade_no: 'TS-REFUND2', user_id: user.id, plan_id: 'p990', amount_fen: 990, points: 100,
    status: 'created', refunded_fen: 0, refunded_points: 0, created_at: now, updated_at: now,
  })
  await store.markOrderPaid('TS-REFUND2', 'trade-1', now) // 余额150
  // 模拟已部分退款50分/495分：先按剩余上限50发起并成功，再把订单字段拨回部分退款状态
  await store.updateOrder('TS-REFUND2', { refunded_points: 50, refunded_fen: 495, status: 'partial_refunded' })
  const first = await store.beginRefund(user.id, 'TS-REFUND2', now + 1000)
  assert.equal(first.ok, true)
  assert.equal(first.refund.refund_points, 50)
  assert.equal(first.refund.refund_fen, 495)
  await store.updateOrder('TS-REFUND2', { refunded_points: 50, refunded_fen: 495, status: 'partial_refunded' })
  // 进行中重复调用幂等：返回同一退款单，不新建
  const dup = await store.beginRefund(user.id, 'TS-REFUND2', now + 2000)
  assert.equal(dup.existing, true)
  assert.equal(dup.refund.out_refund_no, first.refund.out_refund_no)
  await store.finalizeRefund(first.refund.out_refund_no, 'success', now + 3000)
  await store.updateOrder('TS-REFUND2', { refunded_points: 50, refunded_fen: 495, status: 'partial_refunded' })
  assert.equal(await store.balance(user.id, now + 4000), 100)
  // 成功历史退款不阻止退剩余50分/495分
  const second = await store.beginRefund(user.id, 'TS-REFUND2', now + 5000)
  assert.equal(second.ok, true)
  assert.notEqual(second.existing, true)
  assert.notEqual(second.refund.out_refund_no, first.refund.out_refund_no)
  assert.equal(second.refund.refund_points, 50)
  assert.equal(second.refund.refund_fen, 495)
  await store.finalizeRefund(second.refund.out_refund_no, 'success', now + 6000)
  const order = await store.getOrder('TS-REFUND2')
  assert.equal(order.refunded_fen, 990)
  assert.equal(order.status, 'refunded')
  assert.equal(await store.balance(user.id, now + 7000), 50)
})
