export const readImage = (src) => new Promise((resolve, reject) => {
  const img = new Image()
  img.onload = () => resolve(img)
  img.onerror = () => reject(new Error('IMAGE_DECODE_FAILED'))
  img.src = src
})

export const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result)
  reader.onerror = () => reject(new Error('FILE_READ_FAILED'))
  reader.readAsDataURL(file)
})

export const canvasToBlob = (canvas, mimeType, quality) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => {
    if (blob) resolve(blob)
    else reject(new Error('EXPORT_FAILED'))
  }, mimeType, quality)
})

export const downloadBlob = (blob, fileName) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export const getBaseName = (name) => name.replace(/\.[^.]+$/, '')

export const getOutputFileName = (originalName, extension, {
  preserveOriginalName = false,
  suffix = '',
} = {}) => {
  const baseName = getBaseName(originalName || 'image') || 'image'
  const normalizedExtension = String(extension || 'png').replace(/^\.+/, '') || 'png'
  return `${baseName}${preserveOriginalName ? '' : suffix}.${normalizedExtension}`
}

export const reserveUniqueFileName = (fileName, usedFileNames = new Set()) => {
  const normalizedName = fileName || 'image'
  const extensionMatch = normalizedName.match(/(\.[^.]*)$/)
  const extension = extensionMatch?.[1] || ''
  const baseName = extension ? normalizedName.slice(0, -extension.length) : normalizedName
  let candidate = normalizedName
  let copyNumber = 2
  while (usedFileNames.has(candidate.toLocaleLowerCase())) {
    candidate = `${baseName} (${copyNumber})${extension}`
    copyNumber += 1
  }
  usedFileNames.add(candidate.toLocaleLowerCase())
  return candidate
}

export const formatBytes = (bytes) => {
  if (!bytes) return '0 KB'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export const revokeObjectUrl = (url) => {
  if (typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url)
}

const ANALYTICS_VISITOR_KEY = 'tuscale_visitor_id'
const ANALYTICS_SESSION_KEY = 'tuscale_session_id'
// One result per tool and outcome per page load, even for large batches.
const resultKinds = new Map([
  ['process_success', 'success'],
  ['batch_item_success', 'success'],
  ['pdf_process_success', 'success'],
  ['process_error', 'error'],
  ['batch_item_error', 'error'],
])
const reportedResults = new Map()

const isLocalAnalyticsEnvironment = () => {
  if (typeof window === 'undefined') return false
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(window.location.hostname)
}

const createAnalyticsId = (prefix) => {
  const random = crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${prefix}_${random}`
}

const getStoredAnalyticsId = (storage, key, prefix) => {
  let value = storage.getItem(key)
  if (!value) {
    value = createAnalyticsId(prefix)
    storage.setItem(key, value)
  }
  return value
}

const getAnalyticsIdentity = () => {
  if (typeof window === 'undefined') return {}
  try {
    return {
      visitorId: getStoredAnalyticsId(localStorage, ANALYTICS_VISITOR_KEY, 'v'),
      sessionId: getStoredAnalyticsId(sessionStorage, ANALYTICS_SESSION_KEY, 's'),
    }
  } catch {
    return {}
  }
}

const inferTool = () => {
  if (typeof window === 'undefined') return 'unknown'
  if (window.location.pathname === '/product-image') return 'product_image'
  if (window.location.pathname === '/pdf-extractor') return 'pdf_extractor'
  if (window.location.pathname === '/contact') return 'contact'
  return window.location.pathname === '/format-converter' ? 'converter' : 'upscale'
}

const getTrafficSource = () => {
  if (typeof document === 'undefined') return 'direct'
  const referrer = document.referrer
  if (!referrer) return 'direct'
  try {
    const host = new URL(referrer).hostname.toLowerCase()
    if (/(^|\.)google\./.test(host)) return 'google'
    if (/(^|\.)baidu\.com$/.test(host)) return 'baidu'
  } catch {
    // Only a four-value source category is recorded; malformed referrers are external.
  }
  return 'external'
}

const visitDayKey = 'tuscale_last_visit_day'
const chinaDay = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)

const recordVisit = async () => {
  const day = chinaDay()
  if (localStorage.getItem(visitDayKey) === day) return
  const identity = getAnalyticsIdentity()
  if (!identity.visitorId) return
  // Reserve before sending so refreshes and route changes share one visit.
  localStorage.setItem(visitDayKey, day)
  try {
    const response = await sendEvent('page_view', {}, identity)
    if (response.ok && (await response.json()).ok) return
  } catch {
    // Retry on a later visit, never in a background loop.
  }
  if (localStorage.getItem(visitDayKey) === day) localStorage.removeItem(visitDayKey)
}

export const trackEvent = (event, data = {}) => {
  if (typeof window === 'undefined' || isLocalAnalyticsEnvironment()) return
  if (event === 'page_view') {
    const locks = window.navigator?.locks
    const visit = locks ? locks.request(visitDayKey, recordVisit) : recordVisit()
    return visit.catch(() => {})
  }
  const kind = resultKinds.get(event)
  if (!kind && event !== 'exported_image' && event !== 'pdf_export_success') return

  const tool = data.tool || inferTool()
  if (kind) {
    const key = `${tool}:${kind}`
    const day = chinaDay()
    if (reportedResults.get(key) === day) return
    reportedResults.set(key, day)
  }

  sendEvent(event, data, getAnalyticsIdentity()).catch(() => {})
}

const sendEvent = async (event, data, identity) => {
  const tool = data.tool || inferTool()
  // Send sparse events individually so the KV log metadata stays small.
  const item = {
    event,
    eventId: data.eventId || createAnalyticsId('e'),
    data: {
      source: getTrafficSource(),
      ...data,
      tool,
      ...identity,
    },
  }
  return fetch('/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ events: [item] }),
    keepalive: true,
  })
}

export const fitSize = (sourceW, sourceH, targetW, targetH, mode = 'contain', focus = 'center') => {
  const focusMap = {
    top: { x: 0.5, y: 0 },
    bottom: { x: 0.5, y: 1 },
    left: { x: 0, y: 0.5 },
    right: { x: 1, y: 0.5 },
    center: { x: 0.5, y: 0.5 },
  }
  const point = focusMap[focus] || focusMap.center

  if (mode === 'cover') {
    const ratio = Math.max(targetW / sourceW, targetH / sourceH)
    const w = Math.round(sourceW * ratio)
    const h = Math.round(sourceH * ratio)
    return {
      w,
      h,
      x: Math.round((targetW - w) * point.x),
      y: Math.round((targetH - h) * point.y),
    }
  }

  const ratio = Math.min(targetW / sourceW, targetH / sourceH)
  const w = Math.round(sourceW * ratio)
  const h = Math.round(sourceH * ratio)
  return {
    w,
    h,
    x: Math.round((targetW - w) / 2),
    y: Math.round((targetH - h) / 2),
  }
}
