import test from 'node:test'
import assert from 'node:assert/strict'
import { estimateMemberCost } from '../src/tools/memberUsage.js'

const account = (today, inFreeTrial = false) => ({ ok: true, inFreeTrial, today })

test('预计扣点：免费期/单张免费/超额', () => {
  assert.equal(estimateMemberCost(account({ singleFreeUsed: 0, batchFreeUsed: 0 }, true), 'batch', 50).points, 0)
  assert.match(estimateMemberCost(account({ singleFreeUsed: 1, batchFreeUsed: 0 }), 'single', 1).text, /预计扣 0 积分.*还剩 2 张/)
  assert.equal(estimateMemberCost(account({ singleFreeUsed: 3, batchFreeUsed: 0 }), 'single', 1).points, 2)
})

test('预计扣点：首次批量抵扣10张、后续全额、少于5张提示', () => {
  const first = account({ singleFreeUsed: 0, batchFreeUsed: 0 })
  assert.equal(estimateMemberCost(first, 'batch', 11).points, 1)
  assert.match(estimateMemberCost(first, 'batch', 11).text, /免费抵扣 10 张/)
  assert.equal(estimateMemberCost(first, 'batch', 8).points, 0)
  assert.equal(estimateMemberCost(account({ singleFreeUsed: 0, batchFreeUsed: 1 }), 'batch', 20).points, 20)
  assert.equal(estimateMemberCost(first, 'batch', 4).points, null)
})

test('预计扣点：状态拿不到不猜数字，游客口径', () => {
  assert.equal(estimateMemberCost(null, 'batch', 11), null)
  assert.equal(estimateMemberCost({ ok: true }, 'batch', 11), null)
  assert.equal(estimateMemberCost(null, 'single', 1, { guest: true, guestUsed: 0 }).points, 0)
  assert.equal(estimateMemberCost(null, 'single', 1, { guest: true, guestUsed: 1 }).points, null)
  assert.equal(estimateMemberCost(null, 'batch', 11, { guest: true }).points, null)
})
