import assert from 'node:assert/strict'
import test from 'node:test'
import { trackEvent } from '../src/tools/shared.js'
import { onRequestPost } from '../functions/api/track.js'

test('passive visits cost zero and batch outcomes stay bounded', async (t) => {
  globalThis.window = { location: { hostname: 'example.org', pathname: '/' } }
  t.after(() => { delete globalThis.window })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(new Request(new URL(url, 'https://example.org'), options))
  })
  for (const event of ['page_view', 'session_start', 'feature_click', 'image_uploaded',
    'crop_preset_selected', 'ai_enabled', 'batch_start', 'process_start', 'pdf_source_uploaded']) {
    trackEvent(event)
  }
  assert.equal(requests.length, 0)
  for (let i = 0; i < 100; i++) trackEvent('batch_item_success')
  trackEvent('process_success')
  assert.equal(requests.length, 1)
  trackEvent('download_success')
  const zip = { count: 100, eventId: 'e_12345678-images' }
  trackEvent('exported_image', zip)
  trackEvent('exported_image', zip)
  assert.equal(requests.length, 3)

  const writes = []
  const kv = {
    get: async key => writes.find(entry => entry.key === key)?.value,
    put: async (key, value) => writes.push({ key, value }),
  }
  for (const request of requests) {
    const response = await onRequestPost({ request, env: { TUSCALE_ANALYTICS: kv } })
    assert.equal(response.status, 200)
  }
  assert.equal(writes.length, 3)
  assert.equal(JSON.parse(writes[2].value).amount, 100)

  trackEvent('process_error')
  trackEvent('batch_item_error')
  trackEvent('process_success', { tool: 'converter' })
  trackEvent('pdf_process_success', { tool: 'pdf_extractor' })
  trackEvent('pdf_export_success', { tool: 'pdf_extractor' })
  assert.equal(requests.length, 7)
  globalThis.window.location.hostname = 'localhost'
  trackEvent('exported_image', zip)
  assert.equal(requests.length, 7)
})
