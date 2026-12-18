// Keep preview deployments and the old origin's local history available.
const pages = new Set(['/', '/format-converter', '/product-image', '/pdf-extractor', '/contact'])

export function onRequest({ request, next }) {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/$/, '') || '/'
  if (url.hostname !== 'tu-scale.pages.dev' || !pages.has(path) ||
      !['GET', 'HEAD'].includes(request.method)) {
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
