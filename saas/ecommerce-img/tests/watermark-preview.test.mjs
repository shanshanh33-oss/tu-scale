import assert from 'node:assert/strict'
import test from 'node:test'
import { watermarkLayout } from '../src/tools/watermarkPreview.js'

test('水印布局淡淡斜排、字号随图缩放', () => {
  const big = watermarkLayout(4000, 3000)
  const small = watermarkLayout(400, 300)
  assert.equal(big.alpha, 0.08)
  assert.ok(big.angle < 0)
  assert.ok(big.fontSize > small.fontSize)
  assert.ok(small.fontSize >= 18)
  assert.ok(big.stepX > big.fontSize && big.stepY > big.fontSize)
})
