import assert from 'node:assert/strict'
import test from 'node:test'
import { trackEvent } from '../src/tools/shared.js'
import { onRequestPost } from '../functions/api/track.js'

test('unavailable storage skips visits and batch outcomes stay bounded', async (t) => {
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

test('one visit per China day across routes and reloads, retry on next visit after failure', async t => {
  const storage = () => {
    const values = new Map()
    return {
      getItem: key => values.get(key),
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    }
  }
  for (const [key, value] of Object.entries({
    window: { location: { hostname: 'example.org', pathname: '/' } },
    localStorage: storage(), sessionStorage: storage(),
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  let now = Date.parse('2026-12-20T15:59:59Z')
  t.mock.method(Date, 'now', () => now)
  const writes = []
  const kv = { put: async (key, value) => writes.push([key, JSON.parse(value)]) }
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (++attempts === 1) throw new Error('offline')
    return onRequestPost({ request: new Request(new URL(url, 'https://example.org'), options), env: { TUSCALE_ANALYTICS: kv } })
  })
  await trackEvent('page_view')
  await Promise.all([trackEvent('page_view'), trackEvent('page_view')])
  globalThis.window.location.pathname = '/format-converter'
  const reload = await import('../src/tools/shared.js?reloaded')
  await reload.trackEvent('page_view')
  assert.equal(writes.length, 1)
  assert.equal(writes[0][1].event, 'page_view')
  assert.match(writes[0][1].visitorId, /^v_/)
  now += 1000
  await reload.trackEvent('page_view')
  assert.equal(writes.length, 2)
  assert.equal(writes[0][1].visitorId, writes[1][1].visitorId)
  assert.match(writes[1][0], /^event:2026-12-21:/)
  assert.equal(attempts, 3)
})
