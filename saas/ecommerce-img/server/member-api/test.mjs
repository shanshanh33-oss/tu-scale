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
import { availablePoints, decideReserve, refundQuote, remainingByRef } from './rules.mjs'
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
  assert.equal(decideReserve({ user: oldUser, usagesToday: [], kind: 'batch', count: 20, now }).reservedPoints, 10) // 首次抵扣10张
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

test('积分账本过期：消费只扣消费时点尚有效的批次', () => {
  const day = 86400_000
  const t = Date.UTC(2026, 0, 1)
  const gift = { delta: 50, kind: 'signup_bonus', ref_id: 'gift', expires_at: t + 30 * day, created_at: t }
  const paid = { delta: 100, kind: 'recharge', ref_id: 'TS1', expires_at: null, created_at: t + 31 * day }
  // 验收报告复现：赠送过期后充值、消费，余额应 90 不是 100
  const after = [gift, paid, { delta: -10, kind: 'usage', ref_id: 'u1', expires_at: null, created_at: t + 32 * day }]
  assert.equal(availablePoints(after, t + 33 * day), 90)
  assert.equal(remainingByRef(after, 'TS1', t + 33 * day), 90)
  assert.deepEqual(refundQuote({ out_trade_no: 'TS1', amount_fen: 990, points: 100 }, after, t + 33 * day), { unusedPoints: 90, refundFen: 891 })
  // 到期前消费：赠送先扣，过期后只剩充值
  const before = [gift, { ...paid, created_at: t + day }, { delta: -10, kind: 'usage', ref_id: 'u1', expires_at: null, created_at: t + 29 * day }]
  assert.equal(availablePoints(before, t + 29 * day), 140)
  assert.equal(availablePoints(before, t + 31 * day), 100)
  // 恰好到期时点消费：赠送已失效，扣充值
  const exact = [gift, { ...paid, created_at: t + day }, { delta: -10, kind: 'usage', ref_id: 'u1', expires_at: null, created_at: t + 30 * day }]
  assert.equal(availablePoints(exact, t + 30 * day), 90)
  // 跨多批次：赠送50（未过期）+充值100，消费80 → 赠送扣完、充值剩70
  const cross = [gift, { ...paid, created_at: t + day }, { delta: -80, kind: 'usage', ref_id: 'u1', expires_at: null, created_at: t + 2 * day }]
  assert.equal(availablePoints(cross, t + 3 * day), 70)
  assert.equal(remainingByRef(cross, 'TS1', t + 3 * day), 70)
  // 两批赠送不同到期：先扣最早到期；第一批过期后消费只扣第二批与充值
  const twoGifts = [
    { delta: 20, kind: 'signup_bonus', ref_id: 'g1', expires_at: t + 10 * day, created_at: t },
    { delta: 20, kind: 'admin_grant', ref_id: 'g2', expires_at: t + 40 * day, created_at: t + day },
    { ...paid, created_at: t + 2 * day },
    { delta: -15, kind: 'usage', ref_id: 'u1', expires_at: null, created_at: t + 20 * day },
  ]
  assert.equal(availablePoints(twoGifts, t + 21 * day), 105) // g1过期作废，g2剩5+充值100
  // 充值长期有效：一年后仍可用
  assert.equal(availablePoints([paid], t + 365 * day), 100)
  // 退款撤销抵消保留：赠送过期后失败退款不影响充值剩余
  const reversed = [gift, paid,
    { delta: -100, kind: 'refund', ref_id: 'RF1', expires_at: null, created_at: t + 32 * day },
    { delta: 100, kind: 'refund_reversal', ref_id: 'RF1', expires_at: null, created_at: t + 33 * day }]
  assert.equal(availablePoints(reversed, t + 34 * day), 100)
  assert.deepEqual(refundQuote({ out_trade_no: 'TS1', amount_fen: 990, points: 100 }, reversed, t + 34 * day), { unusedPoints: 100, refundFen: 990 })
  // 成功退款发生在赠送过期后：扣充值批次，剩余正确
  const refunded = [gift, paid, { delta: -40, kind: 'refund', ref_id: 'RF1', expires_at: null, created_at: t + 32 * day }]
  assert.equal(availablePoints(refunded, t + 33 * day), 60)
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

test('待支付订单24小时自动关闭，closed后回调仍到账', async () => {
  const store = createMemoryStore()
  const now = Date.now()
  const user = { id: 'u-autoclose', email: 'autoclose@example.com' }
  await store.createUserWithBonus(user, now) // 赠送50
  const mk = (no, created) => store.createOrder({
    out_trade_no: no, user_id: user.id, plan_id: 'p990', amount_fen: 990, points: 100,
    status: 'created', refunded_fen: 0, refunded_points: 0, created_at: created, updated_at: created,
  })
  await mk('TS-OLD', now - 25 * 3600_000)
  await mk('TS-NEW', now - 3600_000)
  await mk('TS-PAID-OLD', now - 25 * 3600_000)
  await store.markOrderPaid('TS-PAID-OLD', 'trade-old', now - 24 * 3600_000)
  const closed = await store.closeExpiredOrders(now)
  assert.equal(closed, 1)
  assert.equal((await store.getOrder('TS-OLD')).status, 'closed')
  assert.equal((await store.getOrder('TS-NEW')).status, 'created')
  assert.equal((await store.getOrder('TS-PAID-OLD')).status, 'paid')
  // listOrders 顺带清理
  await mk('TS-OLD2', now - 26 * 3600_000)
  const list = await store.listOrders(user.id, now)
  assert.equal(list.find((o) => o.out_trade_no === 'TS-OLD2').status, 'closed')
  // closed 后支付宝回调到达：积分照常入账，不吞钱
  const before = await store.balance(user.id, now)
  const paid = await store.markOrderPaid('TS-OLD', 'trade-late', now)
  assert.equal(paid.ok, true)
  assert.equal(paid.credited, true)
  assert.equal((await store.getOrder('TS-OLD')).status, 'paid')
  assert.equal(await store.balance(user.id, now), before + 100)
})

test('批量后续全额预占按成功扣除，ZIP导出失败重试不重复扣分', async () => {
  const store = createMemoryStore()
  const now = Date.now()
  // 注册超过10天免费期，避免不限量
  const user = { id: 'u-batchzip', email: 'batchzip@example.com', created_at: now - 11 * 86400_000 }
  await store.createUserWithBonus(user, now - 11 * 86400_000) // 赠送50
  // 先用掉当天免费批量额度
  const free = await store.reserveUsage(user, 'batch', 5, now)
  assert.equal(free.ok, true)
  await store.settleUsage(user.id, free.usage.id, 5, now)
  // 免费额度已用，后续上传10张全额预占10分
  const r = await store.reserveUsage(user, 'batch', 10, now)
  assert.equal(r.ok, true)
  assert.equal(r.reservedPoints, 10)
  // 成功8张：按成功张数实际扣除8分，失败2张不扣
  const s1 = await store.settleUsage(user.id, r.usage.id, 8, now)
  assert.equal(s1.usage.charged_points, 8)
  assert.equal(await store.balance(user.id, now), 42)
  // ZIP导出失败后重试：前端下载不调用settle；即使重复settle也幂等不重复扣
  const s2 = await store.settleUsage(user.id, r.usage.id, 8, now + 1000)
  assert.equal(s2.alreadySettled, true)
  assert.equal(await store.balance(user.id, now), 42)
})

test('批量首次免费抵扣10张：11张预占1、按成功结算、后续全额、预占过期额度回来', async () => {
  const now = Date.now()
  const mkUser = async (store, id) => {
    const user = { id, email: `${id}@example.com`, created_at: now - 20 * 86400_000 }
    await store.createUserWithBonus(user, now - 20 * 86400_000) // 赠送50，30天内有效
    return user
  }
  // 首次11张预占1，成功11扣1；第二次20张全额预占20
  let store = createMemoryStore(); let user = await mkUser(store, 'u-b1')
  let r = await store.reserveUsage(user, 'batch', 11, now)
  assert.equal(r.reservedPoints, 1); assert.equal(r.freeDeduction, 10)
  let s = await store.settleUsage(user.id, r.usage.id, 11, now)
  assert.equal(s.usage.charged_points, 1); assert.equal(await store.balance(user.id, now), 49)
  r = await store.reserveUsage(user, 'batch', 20, now)
  assert.equal(r.reservedPoints, 20); assert.equal(r.freeDeduction, 0)
  // 首次11张成功10扣0（成功≤抵扣），且抵扣已用、后续全额
  store = createMemoryStore(); user = await mkUser(store, 'u-b2')
  r = await store.reserveUsage(user, 'batch', 11, now)
  s = await store.settleUsage(user.id, r.usage.id, 10, now)
  assert.equal(s.usage.charged_points, 0); assert.equal(await store.balance(user.id, now), 50)
  r = await store.reserveUsage(user, 'batch', 20, now)
  assert.equal(r.reservedPoints, 20)
  // 首次50张预占40，成功40扣30
  store = createMemoryStore(); user = await mkUser(store, 'u-b3')
  await store.grantPoints({ userId: user.id, points: 100, now })
  r = await store.reserveUsage(user, 'batch', 50, now)
  assert.equal(r.reservedPoints, 40)
  s = await store.settleUsage(user.id, r.usage.id, 40, now)
  assert.equal(s.usage.charged_points, 30)
  // 首次≤10免费，第二次全额
  store = createMemoryStore(); user = await mkUser(store, 'u-b4')
  r = await store.reserveUsage(user, 'batch', 8, now)
  assert.equal(r.reservedPoints, 0); assert.equal(r.freeDeduction, 8)
  await store.settleUsage(user.id, r.usage.id, 8, now)
  r = await store.reserveUsage(user, 'batch', 8, now)
  assert.equal(r.reservedPoints, 8)
  // 预占过期未结算（>2小时）后抵扣额度回来；未过期时后续不能再抵扣
  store = createMemoryStore(); user = await mkUser(store, 'u-b5')
  r = await store.reserveUsage(user, 'batch', 11, now)
  assert.equal(r.reservedPoints, 1)
  const during = await store.reserveUsage(user, 'batch', 11, now + 60_000)
  assert.equal(during.reservedPoints, 11)
  const after = await store.reserveUsage(user, 'batch', 11, now + 2 * 3600_000 + 1000)
  assert.equal(after.reservedPoints, 1); assert.equal(after.freeDeduction, 10)
  // 首次批量全部失败释放后抵扣回来
  store = createMemoryStore(); user = await mkUser(store, 'u-b6')
  r = await store.reserveUsage(user, 'batch', 11, now)
  await store.settleUsage(user.id, r.usage.id, 0, now)
  r = await store.reserveUsage(user, 'batch', 11, now)
  assert.equal(r.reservedPoints, 1)
})

test('积分流水接口：只返回本人、类型金额与赠送到期正确', async () => {
  const store = createMemoryStore()
  const now = Date.now()
  const user = { id: 'u-ledger', email: 'ledger@example.com', created_at: now - 20 * 86400_000 }
  await store.createUserWithBonus(user, now - 20 * 86400_000)
  const other = { id: 'u-other', email: 'other@example.com', created_at: now }
  await store.createUserWithBonus(other, now)
  await store.createOrder({ out_trade_no: 'TS-LEDGER', user_id: user.id, plan_id: 'p990', amount_fen: 990, points: 100, status: 'created', created_at: now, updated_at: now })
  await store.markOrderPaid('TS-LEDGER', 'trade-1', now)
  await store.grantPoints({ userId: user.id, points: 7, now })
  const r = await store.reserveUsage(user, 'batch', 11, now) // 抵扣10，扣1
  await store.settleUsage(user.id, r.usage.id, 11, now)
  const token = 'a'.repeat(64)
  await store.createSession(crypto.createHash('sha256').update(token).digest('hex'), user.id, now + 86400_000, now)
  const server = http.createServer(createHandler({ store, env: {} }))
  await new Promise((res) => server.listen(0, res))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    let resp = await fetch(base + '/api/member/ledger')
    assert.equal(resp.status, 401)
    resp = await fetch(base + '/api/member/ledger', { headers: { Cookie: `tu_session=${token}` } })
    const data = await resp.json()
    assert.equal(data.ok, true)
    assert.equal(data.balance, 50 + 100 + 7 - 1)
    assert.equal(data.bonusRemaining, 49) // 赠送先扣1分
    assert.equal(data.bonusExpiresAt, now - 20 * 86400_000 + 30 * 86400_000)
    const kinds = data.entries.map((e) => [e.kind, e.delta, e.kindLabel])
    assert.deepEqual(kinds, [
      ['usage', -1, '处理扣分'],
      ['admin_grant', 7, '管理员赠送'],
      ['recharge', 100, '充值到账'],
      ['signup_bonus', 50, '注册赠送'],
    ])
    assert.equal(data.entries[3].expiresAt, data.bonusExpiresAt)
    // me 今日额度：首次批量抵扣已用
    resp = await fetch(base + '/api/auth/me', { headers: { Cookie: `tu_session=${token}` } })
    assert.equal((await resp.json()).today.batchFreeUsed, 1)
  } finally { server.close() }
})
