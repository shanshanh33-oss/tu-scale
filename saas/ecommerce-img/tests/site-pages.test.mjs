import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TOOL_NAV } from '../src/tools/toolNavigation.js'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

test('sitemap and nginx expose only the published tools', () => {
  const paths = TOOL_NAV.map(tool => tool.path)
  const urls = [...read('public/sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1])
  assert.deepEqual(urls.sort(), paths.map(path => 'https://www.tu-scale.cn' + path).sort())
  assert.ok(!paths.includes('/privacy'))
  const rules = read('deploy/nginx-pages.conf')
  const matches = [...rules.matchAll(/location ~ (\S+) \{/g)].map(match => new RegExp(match[1]))
  assert.equal(matches.length, 2)
  for (const path of paths.filter(path => path !== '/')) {
    assert.ok(matches[0].test(path + '/'))
    assert.ok(matches[1].test(path))
  }
  for (const path of ['/api/contact', '/api/track/', '/privacy', '/not-found', '/favicon.ico']) {
    assert.ok(matches.every(pattern => !pattern.test(path)))
  }
  assert.match(rules, /return 308 \/\$1\$is_args\$args;/)
  assert.match(rules, /error_page 404 \/404.html;/)
  assert.match(read('public/404.html'), /页面不存在[\s\S]*href="\/">返回首页/)
})

test('favicon includes a complete PNG image and the cropped logo stays small', () => {
  const icon = readFileSync('public/favicon.ico')
  assert.equal(icon.subarray(0, 6).toString('hex'), '000001000100')
  const offset = icon.readUInt32LE(18)
  assert.equal(offset + icon.readUInt32LE(14), icon.length)
  assert.equal(icon.subarray(offset, offset + 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(readFileSync('public/logo.png').length < 100000)
})
