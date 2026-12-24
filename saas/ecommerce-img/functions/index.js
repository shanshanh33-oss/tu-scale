// Keep preview deployments and the old origin's local history available.
const pages = new Set(['/', '/image-compress', '/product-image', '/pdf-tools', '/contact', '/member'])
const legacyPages = new Map([
  ['/format-converter', '/image-compress'],
  ['/pdf-extractor', '/pdf-tools'],
])

export function onRequest({ request, next }) {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/$/, '') || '/'
  if (!['GET', 'HEAD'].includes(request.method)) {
    return next()
  }
  if (legacyPages.has(path)) {
    return new Response(null, {
      status: 301,
      headers: {
        Location: 'https://www.tu-scale.cn' + legacyPages.get(path) + url.search,
      },
    })
  }
  if (url.hostname !== 'tu-scale.pages.dev' || !pages.has(path)) {
    return next()
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: 'https://www.tu-scale.cn' + url.pathname + url.search,
      'Cache-Control': 'no-store',
    },
  })
}
