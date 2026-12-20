import test from 'node:test'
import assert from 'node:assert/strict'
import { onRequestPost, onRequestOptions } from '../functions/api/contact.js'

test('new feedback expires after 180 days without changing the record format or old keys', async () => {
  const writes = []
  const env = { TUSCALE_ANALYTICS: { put: async (...args) => writes.push(args) } }
  const submit = message => onRequestPost({
    env,
    request: new Request('https://example.test/api/contact', {
      method: 'POST', body: JSON.stringify({ message, type: 'feature', page: '/contact' }),
    }),
  })
  assert.equal((await submit('')).status, 400)
  assert.equal((await submit('test fixture')).status, 200)
  assert.equal(writes.length, 1)
  const [key, value, options] = writes[0]
  assert.match(key, /^contact:feature:/)
  assert.deepEqual(Object.keys(JSON.parse(value)).sort(), ['contact', 'createdAt', 'message', 'page', 'type', 'userAgent'])
  assert.equal(options.expirationTtl, 15552000)
  assert.equal((await onRequestOptions().json()).retentionDays, 180)
})
