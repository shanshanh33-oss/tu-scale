export const readPdfPageTextItems = async (page) => {
  try {
    const content = await page.getTextContent({ includeMarkedContent: false })
    return content.items
  } catch (originalError) {
    if (typeof page.streamTextContent !== 'function') throw originalError
    const stream = page.streamTextContent({ includeMarkedContent: false })
    if (typeof stream?.getReader !== 'function') throw originalError
    const reader = stream.getReader()
    const items = []
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value?.items) items.push(...value.items)
      }
      return items
    } finally {
      reader.releaseLock()
    }
  }
}
