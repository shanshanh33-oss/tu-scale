import test from 'node:test'
import assert from 'node:assert/strict'
import { MEMBER_RULES, isValidEmail } from '../src/tools/memberRules.js'
import { onRequestPost as sendCode } from '../functions/api/auth/send-code.js'
import { onRequestPost as login } from '../functions/api/auth/login.js'

test('member rules match the approved batch pricing', () => {
  assert.equal(MEMBER_RULES.freeBatchPerDay, 1)
  assert.equal(MEMBER_RULES.freeBatchMaxImages, 5)
  assert.equal(MEMBER_RULES.signupBonusPoints, 50)
  assert.equal(MEMBER_RULES.batchCostPoints, 10)
  assert.equal(MEMBER_RULES.rechargePoints, 100)
})

test('email validation', () => {
  assert.equal(isValidEmail('a@b.com'), true)
  assert.equal(isValidEmail('not-an-email'), false)
  assert.equal(isValidEmail(''), false)
})

test('auth endpoints honestly report not configured without D1/mail', async () => {
  const context = { env: {}, request: new Request('https://x.test', { method: 'POST', body: '{}' }) }
  for (const handler of [sendCode, login]) {
    const response = await handler(context)
    assert.equal(response.status, 503)
    const body = await response.json()
    assert.equal(body.ok, false)
    assert.equal(body.error, 'ACCOUNT_NOT_CONFIGURED')
  }
})

import { availablePoints, decideBatch, signupBonusEntry } from '../functions/_lib/entitlementLedger.js'

test('ledger: signup bonus expires after 30 days', () => {
  const now = 1_700_000_000_000
  const entry = signupBonusEntry('u1', now)
  assert.equal(availablePoints([entry], now), 50)
  assert.equal(availablePoints([entry], now + 31 * 24 * 3600 * 1000), 0)
})

test('ledger: first small batch free, next batch charges 10, insufficient rejected', () => {
  const now = Date.now()
  const entries = [signupBonusEntry('u1', now)]
  assert.deepEqual(decideBatch({ entries, usagesToday: [], imageCount: 5, now }).chargePoints, 0)
  const used = [{ status: 'confirmed', chargedPoints: 0 }]
  assert.equal(decideBatch({ entries, usagesToday: used, imageCount: 20, now }).chargePoints, 10)
  assert.equal(decideBatch({ entries: [], usagesToday: used, imageCount: 20, now }).reason, 'insufficient_points')
  assert.equal(decideBatch({ entries, usagesToday: used, imageCount: 21, now }).reason, 'too_many_images')
})
