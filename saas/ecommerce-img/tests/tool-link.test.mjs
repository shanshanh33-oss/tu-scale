import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer } from 'vite'
import { TOOL_NAV } from '../src/tools/toolNavigation.js'

test('navigation exposes native links and only handles plain left clicks', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
  try {
    const { default: ToolNavigation } = await server.ssrLoadModule('/src/tools/ToolNavigation.jsx')
    const { default: ToolLink } = await server.ssrLoadModule('/src/tools/ToolLink.jsx')
    const html = renderToStaticMarkup(createElement(ToolNavigation, { active: 'pdf' }))
    assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map(m => m[1]), TOOL_NAV.map(item => item.path))
    assert.equal(html.match(/aria-current="page"/g).length, 1)
    const visits = []
    const link = ToolLink({ href: '/contact', navigate: path => visits.push(path) })
    const event = { button: 0, currentTarget: { hasAttribute: () => false }, preventDefault() { this.defaultPrevented = true } }
    for (const extra of [{ button: 1 }, { button: 2 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
      const native = { ...event, ...extra }
      link.props.onClick(native)
      assert.ok(!native.defaultPrevented)
    }
    assert.deepEqual(visits, [])
    link.props.onClick(event)
    assert.equal(event.defaultPrevented, true)
    assert.deepEqual(visits, ['/contact'])
  } finally {
    await server.close()
  }
})

test('each published page has one body heading, with four home links and three trial badges', () => {
  for (const file of ['App', 'tools/PdfExtractor', 'tools/ContactPage', 'tools/BackgroundTool', 'tools/FormatConverter']) {
    const source = readFileSync('src/' + file + '.jsx', 'utf8')
    assert.equal(source.match(/<h1\b/g)?.length, 1)
    assert.match(source, /<main\b[^>]*>[\s\S]*<h1\b[\s\S]*<\/main>/)
    if (file === 'App') {
      assert.deepEqual([...source.matchAll(/<ToolLink href="([^"]+)"/g)].map(m => m[1]), TOOL_NAV.slice(1).map(item => item.path))
      assert.equal(source.match(/<BetaBadge \/>/g)?.length, 3)
    }
  }
})
