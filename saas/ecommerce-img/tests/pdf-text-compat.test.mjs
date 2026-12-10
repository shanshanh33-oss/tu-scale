import test from 'node:test'
import assert from 'node:assert/strict'
import { readPdfPageTextItems } from '../src/tools/pdfTextCompat.js'

test('正常浏览器仍直接读取 PDF 文字项', async () => {
  const items = [{ str: '正常文字' }]
  const result = await readPdfPageTextItems({
    getTextContent: async () => ({ items }),
    streamTextContent: () => { throw new Error('不应调用备用读取') },
  })
  assert.deepEqual(result, items)
})

test('Safari 无法异步遍历文字流时改用 getReader', async () => {
  let released = false
  const chunks = [[{ str: '第一页' }], [{ str: '文字' }]]
  const result = await readPdfPageTextItems({
    getTextContent: async () => { throw new TypeError('undefined is not a function') },
    streamTextContent: () => ({ getReader: () => ({
      read: async () => chunks.length ? { done: false, value: { items: chunks.shift() } } : { done: true },
      releaseLock: () => { released = true },
    }) }),
  })
  assert.deepEqual(result, [{ str: '第一页' }, { str: '文字' }])
  assert.equal(released, true)
})
