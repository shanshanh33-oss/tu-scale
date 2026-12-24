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

test('缺发信配置明确503', async () => {
  const server = http.createServer(createHandler({ store: createMemoryStore(), env: {} }))
  await new Promise((r) => server.listen(0, r))
  const r = await post(`http://127.0.0.1:${server.address().port}`, '/api/auth/send-code', { email: 'a@example.com' })
  assert.equal(r.status, 503)
  server.close()
})
