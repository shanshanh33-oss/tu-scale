import test from 'node:test'
import assert from 'node:assert/strict'

// 游客每天免费 1 张单张放大：mock fetch（未登录 401）与 localStorage。
const storage = new Map()
globalThis.localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
}
globalThis.fetch = async () => ({
  status: 401,
  ok: false,
  json: async () => ({ ok: false, error: 'NOT_LOGGED_IN', message: '请先登录会员账号。' }),
})

const { reserveMemberUsage, settleMemberUsage, guestSingleUsedToday } = await import('../src/tools/memberUsage.js')

test('游客单张免费1张：成功计数、用完提示注册、失败不计数、批量拦截', async () => {
  storage.clear()
  // 第一次：放行，失败不计数
  let reservation = await reserveMemberUsage('single', 1)
  assert.equal(reservation.guest, true)
  await settleMemberUsage(reservation, 0)
  assert.equal(guestSingleUsedToday(), 0)
  // 再次放行，成功计数
  reservation = await reserveMemberUsage('single', 1)
  assert.equal(reservation.guest, true)
  await settleMemberUsage(reservation, 1)
  assert.equal(guestSingleUsedToday(), 1)
  // 用完：拦截并提示注册送分
  await assert.rejects(() => reserveMemberUsage('single', 1), /游客每天免费 1 张.*注册登录后送 50 积分/)
  // 批量未登录仍拦截
  await assert.rejects(() => reserveMemberUsage('batch', 5), /批量放大需要先登录/)
})

test('结算失败可重试确认，成功返回实际扣分', async () => {
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    if (calls === 1) throw new Error('network down')
    return { status: 200, ok: true, json: async () => ({ ok: true, status: 'confirmed', chargedPoints: 3, balance: 47, alreadySettled: calls > 2 }) }
  }
  const reservation = { usageId: 'u-settle-1' }
  const failed = await settleMemberUsage(reservation, 13)
  assert.equal(failed.ok, false)
  assert.equal(failed.retryable, true)
  const retried = await settleMemberUsage(reservation, 13)
  assert.equal(retried.ok, true)
  assert.equal(retried.chargedPoints, 3)
  assert.equal(retried.balance, 47)
})
