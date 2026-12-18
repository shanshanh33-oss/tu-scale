import test from 'node:test'
import assert from 'node:assert/strict'
import { TOOL_NAV } from '../src/tools/toolNavigation.js'
import { onRequest } from '../functions/index.js'

const old = 'https://tu-scale.pages.dev'
const query = '?a=1&a=2&name=%E5%9B%BE%2B%20&next=https%3A%2F%2Fexample.org'
const next = () => 'pass'

test('old public page links keep paths and query parameters', async () => {
  for (const { path } of TOOL_NAV) {
    const file = path === '/' ? '/index' : path
    const route = await import('../functions' + file + '.js')
    for (const method of ['GET', 'HEAD']) {
      for (const suffix of path === '/' ? [''] : ['', '/']) {
        const target = path + suffix + query
        const response = route.onRequest({ request: new Request(old + target, { method }), next })
        assert.equal(response.status, 302)
        assert.equal(response.headers.get('Location'), 'https://www.tu-scale.cn' + target)
        assert.equal(response.headers.get('Cache-Control'), 'no-store')
      }
    }
  }
})

test('keep APIs, old history, assets, other hosts and non-navigation methods untouched', () => {
  for (const path of ['/api/track', '/api/contact', '/api/admin', '/api/stats',
    '/api/stats-data', '/api/contact-results', '/old-history', '/assets/app.js',
    '/models/waifu2x.onnx', '//example.org', '/contact/extra']) {
    assert.equal(onRequest({ request: new Request(old + path), next }), 'pass')
  }
  for (const host of ['preview.tu-scale.pages.dev', 'www.tu-scale.cn']) {
    assert.equal(onRequest({ request: new Request('https://' + host + '/'), next }), 'pass')
  }
  for (const method of ['POST', 'PUT', 'OPTIONS']) {
    assert.equal(onRequest({ request: new Request(old + '/', { method }), next }), 'pass')
  }
})
