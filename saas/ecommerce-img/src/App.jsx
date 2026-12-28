import ToolLink from './tools/ToolLink.jsx'
import { lazy, Suspense, useState, useRef, useMemo, useCallback, useEffect, useSyncExternalStore } from 'react'
import { Upload, Download, ZoomIn, Maximize2, Loader2, Sparkles, X, Image as ImageIcon, FolderOpen, CheckCircle, AlertCircle, FileDown, FileImage, FileText, Crop, MessageSquare, Copy, Clock3 } from 'lucide-react'
import { canStreamAiPngExport, loadModel, processWithAI, upscaleWithAIToPng, isModelLoaded, getModelStatus } from './ai/waifu2x'
import { BROWSER_AI_INPUT_LIMITS, BROWSER_AI_OUTPUT_LIMITS, canUseDesktopAiService, getAiBackendLabel, getAiModelInputDimensions, getAiOutputMode, getAiRuntimeErrorMessage } from './ai/runtimePolicy'
import FormatConverter from './tools/FormatConverter'
import ContactPage from './tools/ContactPage'
import MemberPage from './tools/MemberPage'
import LoginPage from './tools/LoginPage'
import AnnouncementBar from './tools/AnnouncementBar.jsx'
import RewardButton from './tools/RewardButton'
import BackgroundTool from './tools/BackgroundTool'
import MoireMaskEditor from './tools/MoireMaskEditor'
import HistoryPanel from './tools/HistoryPanel'
import HistoryButton from './tools/HistoryButton'
import ToolNavigation from './tools/ToolNavigation.jsx'
import { runSequentialBatch } from './tools/batchQueue'
import { reserveMemberUsage, settleMemberUsage } from './tools/memberUsage'
import MemberCostHint from './tools/MemberCostHint.jsx'
import { getOutputFileName, trackEvent } from './tools/shared'
import { decodeInputImage, getInputDecodeErrorMessage, isHeicFile } from './tools/heic'
import { createImageZipBlob } from './tools/imageZip'
import { makeWatermarkedPreviewUrl } from './tools/watermarkPreview'
import { createFileFromHistoryEntry, createHistoryThumbnail, getHistoryEntry, getHistoryPreferences, purgeExpiredHistoryEntries, saveHistoryEntry, setHistoryPreferences } from './tools/localHistory'
import { pdfTaskStore } from './tools/pdfTaskStore'

const PdfExtractor = lazy(() => import('./tools/PdfExtractor'))

const QUALITY_PRESETS = [
  { edge: 1080, label: '1080级', desc: '最长边 1080 px' },
  { edge: 2560, label: '2K级', desc: '最长边 2560 px' },
  { edge: 3840, label: '4K级', desc: '最长边 3840 px' },
  { edge: 7680, label: '8K级', desc: '最长边 7680 px' },
]

const trackUpscaleFeature = (feature) => trackEvent('feature_click', { tool: 'upscale', feature })

const CROP_PRESETS = [
  { id: 'free', label: '自由', ratio: null, w: null, h: null },
  { id: '1-1', label: '1:1 方图', ratio: 1, w: 1080, h: 1080 },
  { id: '4-5', label: '4:5 竖图', ratio: 4 / 5, w: 1080, h: 1350 },
  { id: '3-4', label: '3:4 封面', ratio: 3 / 4, w: 1080, h: 1440 },
  { id: '16-9', label: '16:9 横图', ratio: 16 / 9, w: 1920, h: 1080 },
  { id: '9-16', label: '9:16 竖屏', ratio: 9 / 16, w: 1080, h: 1920 },
  { id: '2-3', label: '2:3 海报', ratio: 2 / 3, w: 1200, h: 1800 },
  { id: 'wechat', label: '公众号头图', ratio: 900 / 383, w: 900, h: 383 },
]

const FORMAT_OPTIONS = [
  { value: 'png', label: 'PNG', tip: '保留透明背景，适合截图、图标和线稿；体积通常更大。' },
  { value: 'jpeg', label: 'JPEG', tip: '适合照片、电商图和证件照；体积小，不保留透明背景。' },
  { value: 'webp', label: 'WebP', tip: '适合网页展示，画质和体积平衡好；部分平台兼容性略弱。' },
]

 let batchIdCounter = 0
 const MAX_BATCH = 50
 const STORAGE_KEY = 'tuscale_settings'
const INTERFACE_MODE_KEY = 'tuscale_interface_mode'
const IMAGE_EXTS = ['.jpg','.jpeg','.png','.gif','.webp','.bmp','.tiff','.tif','.svg','.ico','.avif','.heic','.heif']
const WARN_OUTPUT_PIXELS = 45_000_000
const MAX_OUTPUT_PIXELS = 80_000_000
const MOBILE_MAX_AI_INPUT_EDGE = 2048
const MOBILE_MAX_AI_INPUT_PIXELS = 4_200_000
const createExportId = () => crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

const getAiInputLimits = () => {
  if (typeof navigator === 'undefined') {
    return { ...BROWSER_AI_INPUT_LIMITS, mobile: false }
  }
  const userAgent = navigator.userAgent || ''
  const mobile = /Android|iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && navigator.maxTouchPoints > 1)
  return mobile
    ? { edge: MOBILE_MAX_AI_INPUT_EDGE, pixels: MOBILE_MAX_AI_INPUT_PIXELS, mobile: true }
    : { ...BROWSER_AI_INPUT_LIMITS, mobile: false }
}

const revokeObjectUrl = (url) => {
  if (typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url)
}

const formatMegapixels = (pixels) => `${(pixels / 1_000_000).toFixed(pixels >= 10_000_000 ? 0 : 1)} MP`

const revokeBatchResultUrls = (items) => {
  items.forEach(item => revokeObjectUrl(item.result))
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const getPresetRatio = (presetId) => CROP_PRESETS.find(item => item.id === presetId)?.ratio || null

const formatRatio = (ratio) => {
  if (!ratio) return '自由比例'
  const candidates = [
    [1, 1], [4, 5], [3, 4], [16, 9], [9, 16], [2, 3], [900, 383],
  ]
  const match = candidates.find(([w, h]) => Math.abs((w / h) - ratio) < 0.01)
  if (match) return `${match[0]}:${match[1]}`
  return `${ratio.toFixed(2)}:1`
}

const getNormalizedCropRatio = (outputRatio, imageWidth, imageHeight) => {
  if (!outputRatio || !imageWidth || !imageHeight) return null
  return outputRatio / (imageWidth / imageHeight)
}

const fitEdgeToRatio = (edge, ratio = 1) => {
  if (!edge || !ratio) return { w: edge || 0, h: edge || 0 }
  if (ratio >= 1) return { w: edge, h: Math.round(edge / ratio) }
  return { w: Math.round(edge * ratio), h: edge }
}

const getDefaultCropRect = (width, height, presetId = 'free') => {
  const ratio = getPresetRatio(presetId)
  if (!ratio || !width || !height) return { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }
  const imageRatio = width / height
  if (imageRatio > ratio) {
    const cropW = clamp((height * ratio) / width, 0.1, 1)
    return { x: (1 - cropW) / 2, y: 0, w: cropW, h: 1 }
  }
  const cropH = clamp(width / ratio / height, 0.1, 1)
  return { x: 0, y: (1 - cropH) / 2, w: 1, h: cropH }
}

const normalizeCropRect = (rect, ratio = null) => {
  let next = {
    x: clamp(rect.x, 0, 0.98),
    y: clamp(rect.y, 0, 0.98),
    w: clamp(rect.w, 0.02, 1),
    h: clamp(rect.h, 0.02, 1),
  }
  if (ratio) {
    const currentRatio = next.w / next.h
    if (currentRatio > ratio) next.w = next.h * ratio
    else next.h = next.w / ratio
  }
  if (next.x + next.w > 1) next.x = 1 - next.w
  if (next.y + next.h > 1) next.y = 1 - next.h
  return next
}

const getSourceDims = (dims, cropEnabled, rect) => {
  if (!cropEnabled || !dims) return dims
  return {
    w: Math.max(1, Math.round(dims.w * rect.w)),
    h: Math.max(1, Math.round(dims.h * rect.h)),
  }
}

const resizeCropRect = (rect, dx, dy, ratio = null) => {
  if (!ratio) {
    return normalizeCropRect({
      ...rect,
      w: rect.w + dx,
      h: rect.h + dy,
    })
  }

  const maxW = 1 - rect.x
  const maxH = 1 - rect.y
  const maxWByRatio = Math.min(maxW, maxH * ratio)
  const proposedW = Math.abs(dx) >= Math.abs(dy) ? rect.w + dx : (rect.h + dy) * ratio
  const nextW = clamp(proposedW, 0.02, maxWByRatio)

  return {
    x: rect.x,
    y: rect.y,
    w: nextW,
    h: nextW / ratio,
  }
}

const PAGE_META = {
  '/': {
    title: '免费图片放大与批量处理工具 - 本地处理不上传 | TU Scale',
    description: 'TU Scale 在线图片放大工具：游客每天免费放大 1 张，注册送 50 积分、10 天不限量。支持单图/批量放大、裁切比例、图片清晰化和图片压缩，浏览器本地处理，不上传服务器。',
  },
  '/image-compress': {
    title: '免费图片压缩与尺寸处理 - 批量压缩/证件照预设 | TU Scale',
    description: 'TU Scale 免费图片压缩工具，支持批量压缩、目标 KB、尺寸预设、自定义裁切和证件照参考线。图片本地处理，不上传服务器。',
  },
  '/product-image': {
    title: '商品图规范化工具 - TU Scale',
    description: 'TU Scale 商品图规范化工具，支持白底图、平台尺寸、主体占比、留白和批量导出。',
  },
  '/pdf-tools': {
    title: 'PDF/PPT 压缩、PDF 与图片 OCR、转 PPT - TU Scale',
    description: 'TU Scale 本地 PDF/PPTX 压缩与 OCR 工具，支持提取 PDF 图片和文字、批量图片识别、统一图片比例、每图一页 PPT 和图片合集自动排版。',
  },
  '/contact': {
    title: '反馈与联系 - TU Scale 本地图片工具箱',
    description: '向 TU Scale 提交功能建议、问题反馈、格式支持请求、批量图片处理需求或合作意向。',
  },
  '/login': {
    title: '登录 / 注册 - TU Scale 会员',
    description: 'TU Scale 邮箱验证码登录注册：新邮箱注册送 50 积分，注册后 10 天不限量。',
  },
  '/member': {
    title: '会员中心 - TU Scale 批量积分与收费规则',
    description: 'TU Scale 会员中心：注册送 50 积分、10 天不限量；免费期后每天单张免费 3 张、首次批量免费抵扣 10 张，超额单张 2 分/张、批量 1 分/张，失败不扣。',
  },
}

 function App() {
  const [route, setRoute] = useState(() => {
    const legacy = { '/format-converter': '/image-compress', '/pdf-extractor': '/pdf-tools' }
    const path = window.location.pathname.replace(/\/$/, '') || '/'
    if (legacy[path]) {
      window.history.replaceState({}, '', legacy[path] + window.location.search)
      return legacy[path]
    }
    return window.location.pathname
  })
  const [interfaceMode, setInterfaceMode] = useState(() => {
    try {
      const savedMode = localStorage.getItem(INTERFACE_MODE_KEY)
      if (savedMode === 'basic' || savedMode === 'professional') return savedMode
      return localStorage.getItem(STORAGE_KEY) ? 'professional' : 'basic'
    } catch {
      return 'basic'
    }
  })
  const pdfTask = useSyncExternalStore(pdfTaskStore.subscribe, pdfTaskStore.getSnapshot, pdfTaskStore.getSnapshot)

  useEffect(() => {
    try {
      localStorage.setItem(INTERFACE_MODE_KEY, interfaceMode)
    } catch {
      // The interface still works when browser storage is unavailable.
    }
  }, [interfaceMode])

  const navigate = useCallback((path) => {
    const [pathname, hash] = path.split('#')
    window.history.pushState({}, '', path)
    setRoute(pathname || '/')
    if (hash) {
      // 目标页可能刚渲染，下一帧再滚到锚点（如 /member#member-rules）
      requestAnimationFrame(() => {
        document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }, [])

  useEffect(() => {
    const onPopState = () => setRoute(window.location.pathname)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    const meta = PAGE_META[route] || PAGE_META['/']
    document.title = meta.title
    let description = document.querySelector('meta[name="description"]')
    if (!description) {
      description = document.createElement('meta')
      description.setAttribute('name', 'description')
      document.head.appendChild(description)
    }
    description.setAttribute('content', meta.description)
  }, [route])

  // --- 单图模式状态 ---
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [origDims, setOrigDims] = useState(null)
  const [inputDecoding, setInputDecoding] = useState(false)
  const inputDecodeIdRef = useRef(0)

  // --- 公共控制参数 ---
  const [scaleMode, setScaleMode] = useState('scale')
  const [scale, setScale] = useState(2)
  const [targetMode, setTargetMode] = useState('preset')
  const [targetIdx, setTargetIdx] = useState(2)
  const [customW, setCustomW] = useState(2048)
  const [customH, setCustomH] = useState(2048)
  const [format, setFormat] = useState('png')
  const [contentType, setContentType] = useState('photo')
  const [keepRatio, setKeepRatio] = useState(true)
  const [smartSharpen, setSmartSharpen] = useState(true)
  const [sharpenAmount, setSharpenAmount] = useState(1.2)
  const [aiUpscale, setAiUpscale] = useState(false)
  const [aiDetailMode, setAiDetailMode] = useState('preserve')
  const [reduceArtifacts, setReduceArtifacts] = useState(false)
  const [localizedChromaMoire, setLocalizedChromaMoire] = useState(false)
  const [hasLocalizedMoireMask, setHasLocalizedMoireMask] = useState(false)
  const [repairColorFringes, setRepairColorFringes] = useState(false)
  const [colorFringeStrength, setColorFringeStrength] = useState('standard')
  const [faceAwareProtection, setFaceAwareProtection] = useState(true)
  const [faceSkinStrength, setFaceSkinStrength] = useState(60)
  const [deblur, setDeblur] = useState(false)
  const [autoLevels, setAutoLevels] = useState(false)
  const [vibrance, setVibrance] = useState(false)
  const [clahe] = useState(false)
  const [smartDenoise, setSmartDenoise] = useState(false)
  const [denoiseStrength, setDenoiseStrength] = useState(75)
  const [denoiseModel, setDenoiseModel] = useState('scunet')
  const [edgeInterpolation, setEdgeInterpolation] = useState(false)
  const [antiAlias, setAntiAlias] = useState(false)
  const [aiModelLoading, setAiModelLoading] = useState(false)
  const [aiModelReady, setAiModelReady] = useState(false)
  const [cropEnabled, setCropEnabled] = useState(false)
  const [cropPreset, setCropPreset] = useState('free')
  const [cropRect, setCropRect] = useState({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 })
  const [cropDrag, setCropDrag] = useState(null)

  // --- 单图处理状态 ---
  const [processing, setProcessing] = useState(false)
    const [progress, setProgress] = useState(0)
    const [processStage, setProcessStage] = useState('')
  const [result, setResult] = useState(null)
  const [resultBlob, setResultBlob] = useState(null)
  const [resultPreview, setResultPreview] = useState(null)
  const [batchPreviews, setBatchPreviews] = useState({})
  const [resultIsPreview, setResultIsPreview] = useState(false)
    const [resultDims, setResultDims] = useState(null)
  const [resultSize, setResultSize] = useState(null)
  const [compareSource, setCompareSource] = useState(null)
  const [compareSourceDims, setCompareSourceDims] = useState(null)
  const [error, setError] = useState(null)
  const [dragOver, setDragOver] = useState(false)
  const [showModal, setShowModal] = useState(false)
  const [modalMode, setModalMode] = useState('compare')
  const [compareZoom, setCompareZoom] = useState(1)
  const [, setImgZoom] = useState(1)
  const [, setImgPan] = useState({ x: 0, y: 0 })
  const [shareNotice, setShareNotice] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const [historyPreferences, setHistoryPreferencesState] = useState(() => getHistoryPreferences())
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0)
  const [historyNotice, setHistoryNotice] = useState('')
    // --- 预加载 AI 模型 ---
    useEffect(() => {
      if (!aiUpscale) {
        setAiModelLoading(false)
        return
      }
      if (isModelLoaded()) {
        setAiModelReady(true)
        return
      }
      let cancelled = false
      setAiModelLoading(true)
      loadModel()
        .then((ok) => { if (!cancelled) setAiModelReady(!!ok) })
        .catch(() => { if (!cancelled) setAiModelReady(false) })
        .finally(() => { if (!cancelled) setAiModelLoading(false) })
      return () => { cancelled = true }
    }, [aiUpscale])

  const ensureAiModel = useCallback(async () => {
    if (!aiUpscale || aiModelReady) return
    setAiModelLoading(true)
    try {
        const ok = await loadModel()
        setAiModelReady(!!ok)
        if (!ok) {
          setAiUpscale(false)
          throw new Error('AI_MODEL_LOAD_FAILED')
        }
    } finally {
      setAiModelLoading(false)
    }
  }, [aiUpscale, aiModelReady])

  const getProcessErrorMessage = useCallback((err) => {
      const msg = err?.message || ''
      const aiRuntimeMessage = getAiRuntimeErrorMessage(msg)
      if (aiRuntimeMessage) return aiRuntimeMessage
      if (msg.startsWith('当前设备的 AI 输入上限')) return msg
      if (/PNG_(COMPRESSION_FAILED|ROW_DATA|ROWS)|INCOMPLETE_(PNG|STREAM)|STREAMING_PNG/.test(msg)) {
        return '分块 PNG 导出失败，请刷新页面后重试，或降低输出尺寸。'
      }
      if (msg === 'EXPORT_FAILED') return '图片导出失败，请换成 PNG 或降低输出尺寸后重试。'
      return msg || '处理失败，请换一张图片或降低输出尺寸后重试。'
    }, [])

  // --- 批量模式状态 ---
  const [batchMode, setBatchMode] = useState(false)
  const [batchItems, setBatchItems] = useState([])
  const [batchProcessing, setBatchProcessing] = useState(false)
  const [zipDownloading, setZipDownloading] = useState(false)
  const [zipError, setZipError] = useState('')
  const [settleNotice, setSettleNotice] = useState(null) // {phase, text, reservation, successCount}
  const [batchToast, setBatchToast] = useState('')
  const [fileNameTemplate, setFileNameTemplate] = useState('{name}_{w}x{h}')
  const [preserveOriginalFileName, setPreserveOriginalFileName] = useState(false)
  const [dragOverIdx, setDragOverIdx] = useState(null)

  // 预览水印：原尺寸合成淡淡斜纹，下载仍用无水印原图
  useEffect(() => {
    if (!result) { setResultPreview(null); return }
    let cancelled = false
    let url = null
    makeWatermarkedPreviewUrl(result)
      .then((u) => { if (cancelled) { URL.revokeObjectURL(u) } else { url = u; setResultPreview(u) } })
      .catch(() => { if (!cancelled) setResultPreview(result) })
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url) }
  }, [result])
  useEffect(() => {
    const missing = batchItems.filter((it) => it.status === 'done' && it.result && !batchPreviews[it.id])
    if (!missing.length) return
    let cancelled = false
    ;(async () => {
      for (const item of missing) {
        try {
          const url = await makeWatermarkedPreviewUrl(item.result)
          if (cancelled) { URL.revokeObjectURL(url); return }
          setBatchPreviews((prev) => ({ ...prev, [item.id]: url }))
        } catch {
          if (!cancelled) setBatchPreviews((prev) => ({ ...prev, [item.id]: item.result }))
        }
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchItems])

  const fileRef = useRef(null)
  const localizedMoireMaskCanvasRef = useRef(null)
  const folderRef = useRef(null)
  const cropStageRef = useRef(null)

  // 用 DOM 方式设置 webkitdirectory，确保浏览器识别为文件夹选择器
  useEffect(() => {
    if (folderRef.current) {
      folderRef.current.setAttribute('webkitdirectory', '')
    }
  }, [batchMode])
   const batchCancelRef = useRef(false)
const pendingCountRef = useRef(0)
const doneCountRef = useRef(0)
const keyRefs = useRef({})
const batchItemsRef = useRef([])
const singleExportIdRef = useRef('')
const batchExportRef = useRef({ signature: '', id: '' })
const zipDownloadLockRef = useRef(false)

 const leftScrollRef = useRef(null)
  const rightScrollRef = useRef(null)
  const syncingRef = useRef(false)
  const [syncedScroll, setSyncedScroll] = useState(true)
  const singleViewer = useRef({ z:1, x:0, y:0, drag:false, mx:0, my:0, sx:0, sy:0 })
  const singleImgRef = useRef(null)
  const fsLeftScrollRef = useRef(null)
  const fsRightScrollRef = useRef(null)
  const fsSyncingRef = useRef(false)

  useEffect(() => {
    return () => revokeObjectUrl(result)
  }, [result])

  useEffect(() => {
    return () => revokeObjectUrl(compareSource)
  }, [compareSource])

  useEffect(() => {
    batchItemsRef.current = batchItems
  }, [batchItems])

  useEffect(() => {
    return () => revokeBatchResultUrls(batchItemsRef.current)
  }, [])

  useEffect(() => {
    trackEvent('page_view', { path: route })
    if (!sessionStorage.getItem('tuscale_session_tracked')) {
      sessionStorage.setItem('tuscale_session_tracked', '1')
      trackEvent('session_start', { path: route })
    }
  }, [route])

  useEffect(() => {
    void purgeExpiredHistoryEntries()
      .then(() => setHistoryRefreshToken(token => token + 1))
      .catch(() => {})
  }, [])

 // --- 键盘快捷键 ---
 useEffect(() => {
   const handler = (e) => {
     const isMac = navigator.platform.includes('Mac')
     const mod = isMac ? e.metaKey : e.ctrlKey
     const tag = document.activeElement?.tagName
     if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      const k = keyRefs.current
      if (mod && e.key === 'o') { e.preventDefault(); fileRef.current?.click() }
      if (mod && e.key === 'Enter') {
        e.preventDefault()
        if (k.batchMode) { if (pendingCountRef.current > 0 && !k.batchProcessing) k.handleBatchProcess?.() }
        else if (k.preview && !k.processing) k.handleProcess?.()
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (k.batchMode && doneCountRef.current > 0) k.downloadAllAsZip?.()
        else if (k.result) k.handleDownload?.()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

 // --- 从 localStorage 读取上次设置 ---
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const s = JSON.parse(saved)
        if (s.scale) setScale(s.scale)
        if (s.format) setFormat(s.format)
        if (s.contentType === 'photo' || s.contentType === 'text') setContentType(s.contentType)
        if (s.smartSharpen !== undefined) setSmartSharpen(s.smartSharpen)
        if (s.sharpenAmount !== undefined) setSharpenAmount(s.sharpenAmount)
        if (s.aiUpscale !== undefined) setAiUpscale(s.aiUpscale)
        if (s.aiDetailMode === 'strong' || s.aiDetailMode === 'preserve') setAiDetailMode(s.aiDetailMode)
        if (s.reduceArtifacts !== undefined) setReduceArtifacts(s.reduceArtifacts)
        if (s.repairColorFringes !== undefined) setRepairColorFringes(s.repairColorFringes)
        if (['light', 'standard', 'strong'].includes(s.colorFringeStrength)) setColorFringeStrength(s.colorFringeStrength)
        if (s.faceAwareProtection !== undefined) setFaceAwareProtection(s.faceAwareProtection)
        if (Number.isFinite(s.faceSkinStrength)) setFaceSkinStrength(Math.max(0, Math.min(100, s.faceSkinStrength)))
        if (s.deblur !== undefined) setDeblur(s.deblur)
        if (s.autoLevels !== undefined) setAutoLevels(s.autoLevels)
        if (s.vibrance !== undefined) setVibrance(s.vibrance)
        if (s.smartDenoise !== undefined) setSmartDenoise(s.smartDenoise)
        if (Number.isFinite(s.denoiseStrength)) setDenoiseStrength(Math.max(35, Math.min(100, s.denoiseStrength)))
        if (s.denoiseModel === 'scunet' || s.denoiseModel === 'drunet') setDenoiseModel(s.denoiseModel)
        if (s.edgeInterpolation !== undefined) setEdgeInterpolation(s.edgeInterpolation)
        if (s.antiAlias !== undefined) setAntiAlias(s.antiAlias)
        if (s.scaleMode) setScaleMode(s.scaleMode)
        if (s.targetMode) setTargetMode(s.targetMode)
        if (s.targetIdx !== undefined) setTargetIdx(s.targetIdx)
        if (s.keepRatio !== undefined) setKeepRatio(s.keepRatio)
        if (s.customW) setCustomW(s.customW)
        if (s.customH) setCustomH(s.customH)
        if (s.fileNameTemplate) setFileNameTemplate(s.fileNameTemplate)
        if (s.preserveOriginalFileName !== undefined) setPreserveOriginalFileName(Boolean(s.preserveOriginalFileName))
      }
    } catch {
      // Ignore malformed saved settings and continue with defaults.
    }
  }, [])

  // --- 保存设置到 localStorage ---
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      scale, format, contentType, smartSharpen, sharpenAmount, aiUpscale, aiDetailMode, reduceArtifacts, repairColorFringes, colorFringeStrength, faceAwareProtection, faceSkinStrength, deblur, autoLevels, vibrance, clahe, smartDenoise, denoiseStrength, denoiseModel, edgeInterpolation, antiAlias, scaleMode, targetMode, targetIdx,
      keepRatio, customW, customH, fileNameTemplate, preserveOriginalFileName
    }))
  }, [scale, format, contentType, smartSharpen, sharpenAmount, aiUpscale, aiDetailMode, reduceArtifacts, repairColorFringes, colorFringeStrength, faceAwareProtection, faceSkinStrength, deblur, autoLevels, vibrance, clahe, smartDenoise, denoiseStrength, denoiseModel, edgeInterpolation, antiAlias, scaleMode, targetMode, targetIdx, keepRatio, customW, customH, fileNameTemplate, preserveOriginalFileName])

  // --- 单图模式 effect ---
  useEffect(() => {
    singleExportIdRef.current = ''
    setResult(null)
    setResultBlob(null)
    setResultIsPreview(false)
    setResultDims(null)
    setResultSize(null)
    setCompareSource(prev => {
      revokeObjectUrl(prev)
      return null
    })
    setCompareSourceDims(null)
    setProcessStage('')
  }, [scaleMode, scale, targetMode, targetIdx, customW, customH, format, contentType, keepRatio, smartSharpen, sharpenAmount, aiUpscale, aiDetailMode, reduceArtifacts, localizedChromaMoire, repairColorFringes, colorFringeStrength, faceAwareProtection, faceSkinStrength, deblur, autoLevels, vibrance, clahe, smartDenoise, denoiseStrength, denoiseModel, edgeInterpolation, antiAlias, cropEnabled, cropRect])

  // --- 单图文件处理 ---
  const handleFile = useCallback(async (f) => {
    if (!f) return
      const decodeId = ++inputDecodeIdRef.current
      trackEvent('image_uploaded', { mode: 'single', count: 1 })
      setFile(f)
      setPreview(null)
      setOrigDims(null)
      localizedMoireMaskCanvasRef.current = null
      setHasLocalizedMoireMask(false)
      setInputDecoding(isHeicFile(f))
      setResult(null)
      setResultBlob(null)
      setResultIsPreview(false)
      setResultDims(null)
      setResultSize(null)
      revokeObjectUrl(compareSource)
      setCompareSource(null)
      setCompareSourceDims(null)
      setError(null)
    try {
      const decoded = await decodeInputImage(f)
      if (decodeId !== inputDecodeIdRef.current) return
      setOrigDims({ w: decoded.width, h: decoded.height })
      setCustomW(decoded.width)
      setCustomH(decoded.height)
      setCropRect(getDefaultCropRect(decoded.width, decoded.height, cropPreset))
      setPreview(decoded.preview)
    } catch (decodeError) {
      if (decodeId !== inputDecodeIdRef.current) return
      setFile(null)
      setError(getInputDecodeErrorMessage(decodeError))
    } finally {
      if (decodeId === inputDecodeIdRef.current) setInputDecoding(false)
    }
  }, [cropPreset, compareSource])

    const handleRemove = useCallback((e) => {
      e.stopPropagation()
      inputDecodeIdRef.current += 1
      setInputDecoding(false)
      setFile(null); setPreview(null); setOrigDims(null)
      localizedMoireMaskCanvasRef.current = null
      setHasLocalizedMoireMask(false)
      setResult(null); setResultBlob(null); setResultIsPreview(false); setResultDims(null); setResultSize(null); setCompareSource(null); setCompareSourceDims(null); setProcessStage(''); setError(null)
    }, [])

  // --- 批量文件处理（含上限检查）---
 const addFilesWithLimit = useCallback((fileList) => {
   const validFiles = []
   for (let i = 0; i < fileList.length; i++) {
     const f = fileList[i]
     // 排除隐藏文件（.DS_Store 等）
     if (f.name.startsWith('.') || f.name.startsWith('_')) continue
     // 同时检查 MIME type 和扩展名
     const ext = '.' + f.name.split('.').pop().toLowerCase()
      if (IMAGE_EXTS.includes(ext) && (!f.type || f.type.startsWith('image/') || isHeicFile(f))) validFiles.push(f)
   }
    if (validFiles.length === 0) return
    trackEvent('image_uploaded', { mode: 'batch', count: validFiles.length })

    setBatchItems(prev => {
      const remaining = MAX_BATCH - prev.length
      if (remaining <= 0) {
        setBatchToast(`最多同时选择 ${MAX_BATCH} 张图片，已达上限`)
        setTimeout(() => setBatchToast(''), 3500)
        return prev
      }
      const toAdd = validFiles.slice(0, remaining)
      if (validFiles.length > remaining) {
        setBatchToast(`最多同时选择 ${MAX_BATCH} 张图片，已忽略 ${validFiles.length - remaining} 张`)
        setTimeout(() => setBatchToast(''), 3500)
      }
      const newItems = toAdd.map(f => {
        const id = ++batchIdCounter
        decodeInputImage(f)
          .then(decoded => {
            setBatchItems(p => p.map(it => it.id === id ? {
              ...it,
              preview: decoded.preview,
              origDims: { w: decoded.width, h: decoded.height },
              status: 'pending',
              stage: '',
            } : it))
          })
          .catch(decodeError => {
            setBatchItems(p => p.map(it => it.id === id ? {
              ...it,
              status: 'error',
              stage: '',
              error: getInputDecodeErrorMessage(decodeError),
            } : it))
          })
          return { id, file: f, preview: null, origDims: null, result: null, resultBlob: null, resultDims: null, resultSize: null, status: 'loading', progress: 0, stage: isHeicFile(f) ? '正在本地读取 HEIC' : '正在读取图片', error: null }
      })
      return [...prev, ...newItems]
    })
  }, [])

  // --- 单图拖拽 ---
  const handleDrop = useCallback((e) => {
    e.preventDefault()
    setDragOver(false)
    if (batchMode) {
      addFilesWithLimit(e.dataTransfer.files)
      return
    }
    const f = e.dataTransfer.files[0]
    if (f) {
      const fext = '.' + f.name.split('.').pop().toLowerCase()
      if (IMAGE_EXTS.includes(fext)) handleFile(f)
    }
  }, [addFilesWithLimit, batchMode, handleFile])

  const handleFileInputChange = useCallback((e) => {
    if (batchMode) {
      addFilesWithLimit(e.target.files)
    } else {
      handleFile(e.target.files[0])
    }
    e.target.value = ''
  }, [batchMode, handleFile, addFilesWithLimit])

    const removeBatchItem = useCallback((id) => {
      setBatchItems(prev => {
        const removed = prev.find(it => it.id === id)
        if (removed) revokeObjectUrl(removed.result)
        return prev.filter(it => it.id !== id)
      })
    }, [])

  const clearAllBatch = useCallback(() => {
    setBatchItems(prev => {
      revokeBatchResultUrls(prev)
      return []
    })
  }, [])

  const resetResultState = useCallback(() => {
    setResult(null)
    setResultBlob(null)
    setResultIsPreview(false)
    setResultDims(null)
    setResultSize(null)
    setCompareSource(previous => {
      revokeObjectUrl(previous)
      return null
    })
    setCompareSourceDims(null)
    setProcessStage('')
    setError(null)
  }, [])

  const handleLocalizedMoireMaskChange = useCallback((hasMask) => {
    setHasLocalizedMoireMask(hasMask)
    resetResultState()
  }, [resetResultState])

  const applyCropPreset = useCallback((presetId) => {
    const preset = CROP_PRESETS.find(item => item.id === presetId) || CROP_PRESETS[0]
    resetResultState()
    setCropPreset(preset.id)
    setCropEnabled(true)
    if (origDims) setCropRect(getDefaultCropRect(origDims.w, origDims.h, preset.id))
    if (preset.w && preset.h) {
      setScaleMode('target')
      setTargetMode('custom')
      setCustomW(preset.w)
      setCustomH(preset.h)
      setKeepRatio(false)
      setFormat(preset.id === 'wechat' ? 'jpeg' : format)
    }
    trackEvent('crop_preset_selected', { id: preset.id })
  }, [format, origDims, resetResultState])

  const setToolMode = useCallback((nextBatchMode) => {
    if (nextBatchMode === batchMode) return
    setBatchMode(nextBatchMode)
    inputDecodeIdRef.current += 1
    setInputDecoding(false)
    clearAllBatch()
    setFile(null)
    setPreview(null)
    setOrigDims(null)
    localizedMoireMaskCanvasRef.current = null
    setHasLocalizedMoireMask(false)
    setResult(null)
    setResultBlob(null)
    setResultIsPreview(false)
    setResultDims(null)
    setResultSize(null)
    revokeObjectUrl(compareSource)
    setCompareSource(null)
    setCompareSourceDims(null)
    setProcessStage('')
    setError(null)
  }, [batchMode, clearAllBatch, compareSource])

  const applyHistorySettings = useCallback((settings = {}) => {
    if (settings.scaleMode === 'scale' || settings.scaleMode === 'target') setScaleMode(settings.scaleMode)
    if (Number.isFinite(settings.scale)) setScale(clamp(settings.scale, 1, 8))
    if (settings.targetMode === 'preset' || settings.targetMode === 'custom') setTargetMode(settings.targetMode)
    if (Number.isInteger(settings.targetIdx)) setTargetIdx(clamp(settings.targetIdx, 0, QUALITY_PRESETS.length - 1))
    if (Number.isFinite(settings.customW)) setCustomW(clamp(Math.round(settings.customW), 1, 10000))
    if (Number.isFinite(settings.customH)) setCustomH(clamp(Math.round(settings.customH), 1, 10000))
    if (['png', 'jpeg', 'webp'].includes(settings.format)) setFormat(settings.format)
    if (settings.contentType === 'photo' || settings.contentType === 'text') setContentType(settings.contentType)
    if (typeof settings.keepRatio === 'boolean') setKeepRatio(settings.keepRatio)
    if (typeof settings.smartSharpen === 'boolean') setSmartSharpen(settings.smartSharpen)
    if (Number.isFinite(settings.sharpenAmount)) setSharpenAmount(clamp(settings.sharpenAmount, 0, 3))
    if (typeof settings.aiUpscale === 'boolean') setAiUpscale(settings.aiUpscale)
    if (settings.aiDetailMode === 'strong' || settings.aiDetailMode === 'preserve') setAiDetailMode(settings.aiDetailMode)
    if (typeof settings.reduceArtifacts === 'boolean') setReduceArtifacts(settings.reduceArtifacts)
    if (typeof settings.repairColorFringes === 'boolean') setRepairColorFringes(settings.repairColorFringes)
    if (['light', 'standard', 'strong'].includes(settings.colorFringeStrength)) setColorFringeStrength(settings.colorFringeStrength)
    if (typeof settings.faceAwareProtection === 'boolean') setFaceAwareProtection(settings.faceAwareProtection)
    if (Number.isFinite(settings.faceSkinStrength)) setFaceSkinStrength(clamp(settings.faceSkinStrength, 0, 100))
    if (typeof settings.deblur === 'boolean') setDeblur(settings.deblur)
    if (typeof settings.autoLevels === 'boolean') setAutoLevels(settings.autoLevels)
    if (typeof settings.vibrance === 'boolean') setVibrance(settings.vibrance)
    if (typeof settings.smartDenoise === 'boolean') setSmartDenoise(settings.smartDenoise)
    if (Number.isFinite(settings.denoiseStrength)) setDenoiseStrength(clamp(settings.denoiseStrength, 35, 100))
    if (settings.denoiseModel === 'scunet' || settings.denoiseModel === 'drunet') setDenoiseModel(settings.denoiseModel)
    if (typeof settings.edgeInterpolation === 'boolean') setEdgeInterpolation(settings.edgeInterpolation)
    if (typeof settings.antiAlias === 'boolean') setAntiAlias(settings.antiAlias)
    if (typeof settings.cropEnabled === 'boolean') setCropEnabled(settings.cropEnabled)
    if (typeof settings.preserveOriginalFileName === 'boolean') setPreserveOriginalFileName(settings.preserveOriginalFileName)
    if (CROP_PRESETS.some(item => item.id === settings.cropPreset)) setCropPreset(settings.cropPreset)
    if (settings.cropRect && ['x', 'y', 'w', 'h'].every(key => Number.isFinite(settings.cropRect[key]))) {
      setCropRect(normalizeCropRect(settings.cropRect))
    }
    localizedMoireMaskCanvasRef.current = null
    setLocalizedChromaMoire(false)
    setHasLocalizedMoireMask(false)
  }, [])

  const restoreHistoryEntry = useCallback(async (id) => {
    const entry = await getHistoryEntry(id)
    if (!entry) throw new Error('HISTORY_SOURCE_MISSING')
    const sourceFile = createFileFromHistoryEntry(entry)
    if (batchMode) setToolMode(false)
    if (route !== '/') navigate('/')
    await handleFile(sourceFile)
    applyHistorySettings(entry.settings)
    setShowHistory(false)
    setHistoryNotice('已载入原图和上次参数，请确认后重新处理')
    window.setTimeout(() => setHistoryNotice(''), 3500)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [applyHistorySettings, batchMode, handleFile, navigate, route, setToolMode])

  const updateCropFromPointer = useCallback((event) => {
    if (!cropDrag || !cropStageRef.current) return
    const bounds = cropStageRef.current.getBoundingClientRect()
    const dx = (event.clientX - cropDrag.startX) / bounds.width
    const dy = (event.clientY - cropDrag.startY) / bounds.height
    const ratio = getNormalizedCropRatio(getPresetRatio(cropPreset), origDims?.w, origDims?.h)
    if (cropDrag.type === 'move') {
      setCropRect(normalizeCropRect({
        ...cropDrag.startRect,
        x: cropDrag.startRect.x + dx,
        y: cropDrag.startRect.y + dy,
      }, ratio))
      return
    }
    setCropRect(resizeCropRect(cropDrag.startRect, dx, dy, ratio))
  }, [cropDrag, cropPreset, origDims])

  useEffect(() => {
    if (!cropDrag) return undefined
    const handleMove = (event) => updateCropFromPointer(event)
    const handleUp = () => setCropDrag(null)
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    return () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }
  }, [cropDrag, updateCropFromPointer])


  const handleFolderSelect = useCallback(async () => {
    try {
      if (typeof window !== 'undefined' && 'showDirectoryPicker' in window) {
        const dirHandle = await window.showDirectoryPicker()
        const allFiles = []
        const collectFiles = async (handle) => {
          for await (const entry of handle.values()) {
            if (entry.kind === 'file') {
              allFiles.push(await entry.getFile())
            } else if (entry.kind === 'directory') {
              await collectFiles(entry)
            }
          }
        }
        await collectFiles(dirHandle)
        if (allFiles.length > 0) {
          const dt = new DataTransfer()
          allFiles.forEach(f => dt.items.add(f))
          addFilesWithLimit(dt.files)
        }
      } else {
        folderRef.current?.click()
      }
    } catch(e) {
      if (e.name !== 'AbortError') {
        console.warn('Folder picker error')
        folderRef.current?.click()
      }
    }
  }, [addFilesWithLimit])

  const handleFolderUpload = useCallback((e) => {
    if (e.target.files && e.target.files.length > 0) {
      addFilesWithLimit(e.target.files)
    }
    e.target.value = ''
  }, [addFilesWithLimit])

  // --- 智能检测（分析图片并自动推荐增强选项）---
  const handleSmartDetect = useCallback(() => {
    trackUpscaleFeature('smart_detect')
    let items = []
    if (batchMode) {
      items = batchItems.filter(it => it.preview && it.origDims)
    } else if (preview) {
      items = [{ preview, origDims: { w: 1, h: 1 } }]
    }
    if (items.length === 0) {
      setBatchToast('请先选择图片')
      setTimeout(() => setBatchToast(''), 3000)
      return
    }

    const analyze = (dataUrl) => new Promise(resolve => {
      const img = new Image()
      img.onload = () => {
        const c = document.createElement('canvas')
        const ctx = c.getContext('2d')
        const ms = 200, s = Math.min(ms / img.width, ms / img.height)
        c.width = Math.round(img.width * s)
        c.height = Math.round(img.height * s)
        ctx.drawImage(img, 0, 0, c.width, c.height)
        const d = ctx.getImageData(0, 0, c.width, c.height).data
        const w = c.width, h = c.height

        // 模糊检测：Laplacian 方差
        let lapSum = 0
        for (let y = 1; y < h - 1; y++)
          for (let x = 1; x < w - 1; x++) {
            const i = (y * w + x) * 4
            lapSum += Math.abs(d[i] * 4 - d[(y-1)*w*4+x*4] - d[(y+1)*w*4+x*4] - d[y*w*4+(x-1)*4] - d[y*w*4+(x+1)*4])
          }
        const lapVar = lapSum / ((w-2) * (h-2))

        // 对比度检测：直方图范围
        let mn = 255, mx = 0
        for (let i = 0; i < d.length; i += 4) {
          const g = Math.round(d[i] * 0.299 + d[i+1] * 0.587 + d[i+2] * 0.114)
          if (g < mn) mn = g
          if (g > mx) mx = g
        }

        // 饱和度检测
        let satSum = 0, satN = 0
        for (let i = 0; i < d.length; i += 8) {
          const r = d[i]/255, g = d[i+1]/255, b = d[i+2]/255
          const M = Math.max(r,g,b), mm = Math.min(r,g,b)
          satSum += M === 0 ? 0 : (M-mm)/M
          satN++
        }

        resolve({
          blurry: lapVar < 12,
          lowContrast: (mx - mn) < 100,
          lowSat: (satSum / satN) < 0.12
        })
      }
      img.src = dataUrl
    })

    ;(async () => {
      const results = await Promise.all(items.map(it => analyze(it.preview)))
      const t = results.length
      const willDeblur = results.filter(r => r.blurry).length > t / 2
      const willAutoLevels = results.filter(r => r.lowContrast).length > t / 2
      const willVibrance = results.filter(r => r.lowSat).length > t / 2
      setDeblur(willDeblur)
      setAutoLevels(willAutoLevels)
      setVibrance(willVibrance)
      setSmartSharpen(true)

      // Toast feedback
      const msgs = []
      msgs.push('\u667a\u80fd\u68c0\u6d4b\u5b8c\u6210\uff1a')
      if (willDeblur) msgs.push(' \u2714\u53bb\u6a21\u7cca')
      if (willAutoLevels) msgs.push(' \u2714\u81ea\u52a8\u8272\u9636')
      if (willVibrance) msgs.push(' \u2714\u81ea\u7136\u9971\u548c\u5ea6')
      if (!willDeblur && !willAutoLevels && !willVibrance) msgs.push(' \u56fe\u7247\u8d28\u91cf\u826f\u597d\uff0c\u4ec5\u5f00\u542f\u667a\u80fd\u9510\u5316')
      setBatchToast(msgs.join(''))
      setTimeout(() => setBatchToast(''), 4000)
    })()
  }, [batchMode, batchItems, preview])

  // --- 批量拖拽排序 ---
  const moveBatchItem = useCallback((from, to) => {
    if (from === to) return
    setBatchItems(prev => {
      const arr = [...prev]
      const [moved] = arr.splice(from, 1)
      arr.splice(to, 0, moved)
      return arr
    })
  }, [])

  // --- 目标尺寸计算 ---
  const activeCropRatio = useMemo(() => (
    cropEnabled ? getPresetRatio(cropPreset) : null
  ), [cropEnabled, cropPreset])

  const activeOutputRatio = useMemo(() => {
    if (activeCropRatio) return activeCropRatio
    const sourceDims = getSourceDims(origDims, cropEnabled, cropRect)
    return sourceDims ? sourceDims.w / sourceDims.h : 16 / 9
  }, [activeCropRatio, origDims, cropEnabled, cropRect])

  const targetDims = useMemo(() => {
    if (scaleMode === 'scale') return null
    if (targetMode === 'custom') return { w: parseInt(customW) || 0, h: parseInt(customH) || 0 }
    const preset = QUALITY_PRESETS[targetIdx]
    return fitEdgeToRatio(preset.edge, activeOutputRatio)
  }, [scaleMode, targetMode, targetIdx, customW, customH, activeOutputRatio])

  const previewTargetPreset = useCallback((preset) => (
    fitEdgeToRatio(preset.edge, activeOutputRatio)
  ), [activeOutputRatio])

  const handleCustomWidthChange = useCallback((value) => {
    setCustomW(value)
    const width = parseInt(value)
    if (activeOutputRatio && !Number.isNaN(width) && width > 0) {
      setCustomH(String(Math.max(1, Math.round(width / activeOutputRatio))))
    }
  }, [activeOutputRatio])

  const handleCustomHeightChange = useCallback((value) => {
    setCustomH(value)
    const height = parseInt(value)
    if (activeOutputRatio && !Number.isNaN(height) && height > 0) {
      setCustomW(String(Math.max(1, Math.round(height * activeOutputRatio))))
    }
  }, [activeOutputRatio])

  const expectedOutput = useMemo(() => {
    if (!origDims) return null
    const sourceDims = getSourceDims(origDims, cropEnabled, cropRect)
    let w, h
    if (scaleMode === 'scale') {
      w = Math.round(sourceDims.w * scale)
      h = Math.round(sourceDims.h * scale)
    } else if (targetDims) {
      if (keepRatio && !cropEnabled) {
        const r = Math.min(targetDims.w / sourceDims.w, targetDims.h / sourceDims.h)
        w = Math.round(sourceDims.w * r)
        h = Math.round(sourceDims.h * r)
      } else {
        w = targetDims.w; h = targetDims.h
      }
    } else return null
    if (w > 10000 || h > 10000) {
      const r = Math.min(10000 / w, 10000 / h)
      w = Math.round(w * r); h = Math.round(h * r)
    }
    if (format === 'jpeg') { w += w & 1; h += h & 1 }
    const capped = !!(sourceDims && (Math.round(sourceDims.w * scale) > 10000 || Math.round(sourceDims.h * scale) > 10000))
    const effectiveScale = sourceDims ? Math.max(w / sourceDims.w, h / sourceDims.h) : scale
    return { w, h, capped, effectiveScale }
  }, [origDims, scaleMode, scale, targetDims, keepRatio, format, cropEnabled, cropRect])

  const aiInputLimits = useMemo(() => getAiInputLimits(), [])

  const processEstimate = useMemo(() => {
      if (!origDims || !expectedOutput) return null
      const outputPixels = expectedOutput.w * expectedOutput.h
      const estimateSourceDims = getSourceDims(origDims, cropEnabled, cropRect)
      const inputPixels = estimateSourceDims.w * estimateSourceDims.h
      const inputEdge = Math.max(estimateSourceDims.w, estimateSourceDims.h)
      const aiOutputMode = aiUpscale ? getAiOutputMode(outputPixels) : 'normal'
      const warnings = []
      let blockReason = ''

      if (aiOutputMode === 'blocked') {
        blockReason = `AI 输出预计 ${formatMegapixels(outputPixels)}，超过浏览器安全上限 ${formatMegapixels(BROWSER_AI_OUTPUT_LIMITS.maxPixels)}。请降低倍数、先裁切图片或关闭 AI 放大。`
      } else if (outputPixels > MAX_OUTPUT_PIXELS) {
        blockReason = `输出预计 ${formatMegapixels(outputPixels)}，浏览器端处理风险太高。请降低倍数或分辨率。`
      } else if (aiOutputMode === 'confirm') {
        warnings.push(format === 'png'
          ? `AI 输出预计 ${formatMegapixels(outputPixels)}，PNG 将使用分块导出；开始前仍需确认大图处理风险。`
          : `AI 输出预计 ${formatMegapixels(outputPixels)}，将启用大图安全模式；${format.toUpperCase()} 仍需完整画布导出。`)
      } else if (aiOutputMode === 'safe') {
        warnings.push(format === 'png'
          ? `AI 输出预计 ${formatMegapixels(outputPixels)}，将自动分块处理并导出 PNG，页面仅加载轻量预览。`
          : `AI 输出预计 ${formatMegapixels(outputPixels)}，将启用大图安全模式，但 ${format.toUpperCase()} 仍需完整画布导出。`)
      } else if (outputPixels > WARN_OUTPUT_PIXELS) {
        warnings.push(`输出预计 ${formatMegapixels(outputPixels)}，处理会更慢，也会占用更多内存。`)
      }

      if (aiUpscale && (inputEdge > aiInputLimits.edge || inputPixels > aiInputLimits.pixels)) {
        blockReason = `当前设备的 AI 输入上限为长边 ${aiInputLimits.edge} px、约 ${formatMegapixels(aiInputLimits.pixels)}。请裁切、降低尺寸或关闭 AI 放大。`
      } else if (aiUpscale && inputEdge > MOBILE_MAX_AI_INPUT_EDGE) {
        warnings.push('大图 AI 将分块顺序处理，耗时会明显增加，请保持页面开启。')
      }

      return { outputPixels, inputPixels, inputEdge, aiOutputMode, warnings, blockReason }
    }, [origDims, expectedOutput, aiUpscale, aiInputLimits, cropEnabled, cropRect, format])

  const sourceDimsForPreview = useMemo(() => (
    getSourceDims(origDims, cropEnabled, cropRect)
  ), [origDims, cropEnabled, cropRect])

  const maxScale = sourceDimsForPreview
    ? Math.min(20, Math.floor(Math.min(10000 / sourceDimsForPreview.w, 10000 / sourceDimsForPreview.h) * 2) / 2)
    : 20

  const createCompareSourceImage = (imageUrl, cropOptions = null) => {
    return new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = async () => {
        try {
          let sourceX = 0
          let sourceY = 0
          let sourceW = img.width
          let sourceH = img.height
          if (cropOptions?.enabled) {
            const rect = cropOptions.rect || getDefaultCropRect(img.width, img.height, cropOptions.presetId)
            sourceX = Math.round(clamp(rect.x, 0, 1) * img.width)
            sourceY = Math.round(clamp(rect.y, 0, 1) * img.height)
            sourceW = Math.round(clamp(rect.w, 0.02, 1) * img.width)
            sourceH = Math.round(clamp(rect.h, 0.02, 1) * img.height)
            if (sourceX + sourceW > img.width) sourceW = img.width - sourceX
            if (sourceY + sourceH > img.height) sourceH = img.height - sourceY
          }
          const canvas = document.createElement('canvas')
          canvas.width = sourceW
          canvas.height = sourceH
          canvas.getContext('2d').drawImage(img, sourceX, sourceY, sourceW, sourceH, 0, 0, sourceW, sourceH)
          const blob = await new Promise((resolveBlob) => canvas.toBlob(resolveBlob, 'image/png'))
          if (!blob) throw new Error('EXPORT_FAILED')
          resolve({ dataUrl: URL.createObjectURL(blob), width: sourceW, height: sourceH })
        } catch (error) {
          reject(error)
        }
      }
      img.onerror = () => reject(new Error('Failed to load image'))
      img.src = imageUrl
    })
  }

  // 人脸皮肤在高倍放大时降低锐化混合，避免放大前净化过的细纹再次变成摩尔纹；五官已从掩膜中排除。
  const protectFaceSkinFromSharpening = (sourceData, sharpenedData, faceSkinMask, skinStrength = 0.6) => {
    if (!faceSkinMask) return sharpenedData
    const { width, height } = sourceData
    const output = new Uint8ClampedArray(sharpenedData.data)
    const response = Math.pow(Math.max(0, Math.min(1, skinStrength)), 1.35)
    const maxProtection = response * 0.9
    if (maxProtection <= 0.01) return sharpenedData

    for (let y = 0; y < height; y++) {
      const maskY = Math.min(faceSkinMask.height - 1, Math.floor(y * faceSkinMask.height / height))
      for (let x = 0; x < width; x++) {
        const maskX = Math.min(faceSkinMask.width - 1, Math.floor(x * faceSkinMask.width / width))
        const protection = (faceSkinMask.data[maskY * faceSkinMask.width + maskX] / 255) * maxProtection
        if (protection <= 0.01) continue
        const idx = (y * width + x) * 4
        for (let c = 0; c < 3; c++) {
          output[idx + c] = Math.round(sharpenedData.data[idx + c] * (1 - protection) + sourceData.data[idx + c] * protection)
        }
      }
    }
    return new ImageData(output, width, height)
  }

  // --- Canvas 放大处理（单图和批量共用）---
  const processImageWithCanvas = (imageUrl, targetW, targetH, doEnhance, fmt, cropOptions = null, onStage = null) => {
    return new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = async () => {
        try {
          let sourceX = 0
          let sourceY = 0
          let sourceW = img.width
          let sourceH = img.height

          if (cropOptions?.enabled) {
            const ratio = cropOptions.ratio
            const rect = cropOptions.rect || getDefaultCropRect(img.width, img.height, cropOptions.presetId)
            if (rect) {
              sourceX = Math.round(clamp(rect.x, 0, 1) * img.width)
              sourceY = Math.round(clamp(rect.y, 0, 1) * img.height)
              sourceW = Math.round(clamp(rect.w, 0.02, 1) * img.width)
              sourceH = Math.round(clamp(rect.h, 0.02, 1) * img.height)
            } else if (ratio) {
              const centerRect = getDefaultCropRect(img.width, img.height, cropOptions.presetId)
              sourceX = Math.round(centerRect.x * img.width)
              sourceY = Math.round(centerRect.y * img.height)
              sourceW = Math.round(centerRect.w * img.width)
              sourceH = Math.round(centerRect.h * img.height)
            }
            if (sourceX + sourceW > img.width) sourceW = img.width - sourceX
            if (sourceY + sourceH > img.height) sourceH = img.height - sourceY
          }

          const avgScale = Math.max(targetW / sourceW, targetH / sourceH)
          const isActualUpscale = avgScale > 1.05
          const passes = avgScale >= 8 ? 3 : avgScale >= 4 ? 2 : avgScale >= 2.5 ? 2 : 1
          const isTextMode = doEnhance.contentType === 'text'
          const useFaceProtection = !isTextMode && doEnhance.faceAwareProtection
          const largeOutputSafeMode = !!doEnhance.largeOutputSafeMode
          const shouldOutputSharpen = !largeOutputSafeMode && doEnhance.smartSharpen && (!doEnhance.smartDenoise || isActualUpscale)
          const outputSharpenAmount = doEnhance.smartDenoise
            ? Math.min(sharpenAmount * 0.16, 0.2)
            : sharpenAmount
          const outputSharpenOptions = doEnhance.smartDenoise
            ? { noiseThreshold: 3.5, protectDarkNoise: true }
            : undefined

          let srcCanvas = document.createElement('canvas')
          srcCanvas.width = sourceW
          srcCanvas.height = sourceH
          let srcCtx = srcCanvas.getContext('2d')
          srcCtx.drawImage(img, sourceX, sourceY, sourceW, sourceH, 0, 0, sourceW, sourceH)

          // Apply pre-process enhancements to original image
          if (doEnhance.autoLevels || doEnhance.vibrance || isTextMode) {
            const origData = srcCtx.getImageData(0, 0, sourceW, sourceH)
            let processed = origData
            if (doEnhance.autoLevels) processed = autoLevelsFilter(processed)
            if (doEnhance.vibrance) processed = vibranceFilter(processed)
            if (isTextMode) {
              onStage?.('清理文字背景与压缩噪点')
              processed = textSourceCleanupFilter(processed)
            }
            // Create a temporary canvas to put processed data
            const tempCanvas = document.createElement('canvas')
            tempCanvas.width = sourceW
            tempCanvas.height = sourceH
            tempCanvas.getContext('2d').putImageData(processed, 0, 0)
            srcCtx.drawImage(tempCanvas, 0, 0)
          }

          if (!isTextMode && doEnhance.localizedChromaMoire && doEnhance.localizedMoireMask) {
            const sourceData = srcCtx.getImageData(0, 0, sourceW, sourceH)
            onStage?.('修复涂抹区域的彩色摩尔纹')
            const sourceMask = doEnhance.localizedMoireMask
            const maskCanvas = document.createElement('canvas')
            maskCanvas.width = sourceW
            maskCanvas.height = sourceH
            const maskCtx = maskCanvas.getContext('2d')
            const maskX = sourceX / img.width * sourceMask.width
            const maskY = sourceY / img.height * sourceMask.height
            const maskW = sourceW / img.width * sourceMask.width
            const maskH = sourceH / img.height * sourceMask.height
            maskCtx.drawImage(sourceMask, maskX, maskY, maskW, maskH, 0, 0, sourceW, sourceH)
            const maskData = maskCtx.getImageData(0, 0, sourceW, sourceH)
            const { applyLocalizedChromaMoireFilter } = await import('./ai/localizedChromaMoire')
            const repaired = applyLocalizedChromaMoireFilter(
              sourceData,
              maskData,
            )
            srcCtx.putImageData(repaired, 0, 0)
          }

          // 照片模式可选地减少 JPEG 色块或夜景噪点；文字模式保持其内置文字清理流程。
          let faceSkinMask = null
          if (!isTextMode && (doEnhance.reduceArtifacts || doEnhance.smartDenoise)) {
            let localDenoiseApplied = false
            if (doEnhance.smartDenoise && canUseDesktopAiService()) {
              const localModelLabel = doEnhance.denoiseModel === 'drunet' ? 'DRUNet' : 'SCUNet'
              onStage?.(`使用本地 ${localModelLabel} 夜景降噪`)
              try {
                const { denoiseCanvasWithLocalAI } = await import('./ai/localDenoise')
                const denoisedCanvas = await denoiseCanvasWithLocalAI(srcCanvas, {
                  model: doEnhance.denoiseModel,
                  strength: doEnhance.denoiseStrength,
                  clarity: doEnhance.smartSharpen
                    ? Math.min(0.6, Math.max(0.2, 0.2 + sharpenAmount * 0.22))
                    : 0,
                })
                srcCtx.clearRect(0, 0, sourceW, sourceH)
                srcCtx.drawImage(denoisedCanvas, 0, 0, sourceW, sourceH)
                denoisedCanvas.width = 0
                denoisedCanvas.height = 0
                localDenoiseApplied = true
              } catch (localDenoiseError) {
                console.warn('Local denoise model unavailable, using browser denoise fallback.', localDenoiseError)
              }
            }
            let sourceData = srcCtx.getImageData(0, 0, sourceW, sourceH)
            if (useFaceProtection) {
              onStage?.('检测人脸与皮肤区域')
              try {
                const { createFaceSkinMask } = await import('./ai/faceLandmarker')
                faceSkinMask = await createFaceSkinMask(srcCanvas, doEnhance.faceSkinStrength)
              } catch (faceError) {
                console.warn('Face Landmarker unavailable, using standard photo cleanup.', faceError)
              }
            }
            if (doEnhance.reduceArtifacts) {
              const { faceAwareArtifactFilter } = await import('./ai/faceAwareArtifacts')
              sourceData = faceAwareArtifactFilter(
                sourceData,
                useFaceProtection ? faceSkinMask : null,
                doEnhance.faceSkinStrength,
              )
            }
            if (doEnhance.smartDenoise && !localDenoiseApplied) {
              const { applyNightDenoiseFilter, getNightDenoisePassStrengths, recoverNightDenoiseDetails } = await import('./ai/nightDenoise')
              const denoiseSourceData = sourceData
              const passStrengths = getNightDenoisePassStrengths(doEnhance.denoiseStrength)
              for (let passIndex = 0; passIndex < passStrengths.length; passIndex++) {
                onStage?.(passStrengths.length > 1
                  ? `深度减少夜景噪点 ${passIndex + 1}/${passStrengths.length}`
                  : '分析并减少夜景噪点')
                sourceData = applyNightDenoiseFilter(sourceData, {
                  faceSkinMask: useFaceProtection ? faceSkinMask : null,
                  skinStrength: doEnhance.faceSkinStrength,
                  strength: passStrengths[passIndex],
                  strengthScale: doEnhance.aiUpscale ? 0.82 : 1,
                  lumaStrengthScale: passIndex === 0 ? 0.72 : 0,
                  chromaStrengthScale: passIndex === 0 ? 1 : 0.82,
                })
              }
              if (doEnhance.smartSharpen) {
                onStage?.('恢复降噪后的边缘细节')
                sourceData = recoverNightDenoiseDetails(sourceData, {
                  sourceImageData: denoiseSourceData,
                  strength: doEnhance.denoiseStrength,
                  amount: 0.56,
                })
              }
            }
            srcCtx.putImageData(sourceData, 0, 0)
          }

          onStage?.('放大图片')

          const useStreamingPng = doEnhance.aiUpscale
            && doEnhance.largeOutputSafeMode
            && fmt === 'png'
            && canStreamAiPngExport()

          // Pre-sharpen original image before upscaling
          if (!largeOutputSafeMode && doEnhance.smartSharpen && passes > 0 && !isTextMode && !doEnhance.smartDenoise) {
            const preData = srcCtx.getImageData(0, 0, sourceW, sourceH)
            const preSharp = unsharpMask(preData, sharpenAmount * 0.8)
            const protectedPreSharp = protectFaceSkinFromSharpening(preData, preSharp, faceSkinMask, doEnhance.faceSkinStrength)
            const tempPre = document.createElement('canvas')
            tempPre.width = sourceW
            tempPre.height = sourceH
            tempPre.getContext('2d').putImageData(protectedPreSharp, 0, 0)
            srcCtx.drawImage(tempPre, 0, 0)
          }

          if (doEnhance.aiUpscale) {
            // AI放大：使用 waifu2x 模型
            // 大图只运行一轮 AI，再用高质量重采样达到目标尺寸；避免第二轮把中间图再次放大到超大张量。
            const canRunSecondAiPass = sourceW <= 1024 && sourceH <= 1024 && sourceW * sourceH <= 1_000_000
            const aiPasses = avgScale >= 4 && canRunSecondAiPass ? 2 : 1
            let aiCanvas = srcCanvas
            for (let i = 0; i < aiPasses; i++) {
              if (i === 0 && aiPasses === 1 && (aiCanvas.width * 2 > targetW || aiCanvas.height * 2 > targetH)) {
                const modelInputDims = getAiModelInputDimensions(aiCanvas.width, aiCanvas.height, targetW, targetH)
                const modelInputCanvas = document.createElement('canvas')
                modelInputCanvas.width = modelInputDims.width
                modelInputCanvas.height = modelInputDims.height
                const modelInputContext = modelInputCanvas.getContext('2d')
                modelInputContext.imageSmoothingEnabled = true
                modelInputContext.imageSmoothingQuality = 'high'
                modelInputContext.drawImage(aiCanvas, 0, 0, modelInputCanvas.width, modelInputCanvas.height)
                aiCanvas = modelInputCanvas
                if (largeOutputSafeMode) await new Promise(resolveFrame => requestAnimationFrame(resolveFrame))
              }
              if (useStreamingPng && i === aiPasses - 1) {
                const aiData = aiCanvas.getContext('2d').getImageData(0, 0, aiCanvas.width, aiCanvas.height)
                onStage?.('AI 分块处理并导出 PNG')
                const streamed = await upscaleWithAIToPng(aiData, targetW, targetH, {
                  detailMode: doEnhance.aiDetailMode || 'preserve',
                  previewMaxEdge: 1600,
                  onProgress: ({ completed, total }) => {
                    if (total > 1) onStage?.(`AI 分块导出 ${completed}/${total}`)
                  },
                })
                const previewUrl = URL.createObjectURL(streamed.previewBlob)
                aiData.data.fill(0)
                if (aiCanvas !== srcCanvas) {
                  aiCanvas.width = 0
                  aiCanvas.height = 0
                }
                srcCanvas.width = 0
                srcCanvas.height = 0
                resolve({
                  dataUrl: previewUrl,
                  blob: streamed.blob,
                  width: streamed.width,
                  height: streamed.height,
                  size: streamed.size,
                  streaming: true,
                })
                return
              }
              const previousAiCanvas = aiCanvas
              let aiData = aiCanvas.getContext('2d').getImageData(0, 0, aiCanvas.width, aiCanvas.height)
              let aiResult = await processWithAI(aiData, 2, {
                detailMode: doEnhance.aiDetailMode || 'preserve',
                onProgress: ({ completed, total }) => {
                  if (total > 1) onStage?.(`AI 分块处理 ${completed}/${total}`)
                },
              })
              const nextAiCanvas = document.createElement('canvas')
              nextAiCanvas.width = aiResult.width
              nextAiCanvas.height = aiResult.height
              nextAiCanvas.getContext('2d').putImageData(aiResult, 0, 0)
              aiCanvas = nextAiCanvas
              aiData = null
              aiResult = null
              if (largeOutputSafeMode && previousAiCanvas !== srcCanvas) {
                previousAiCanvas.width = 0
                previousAiCanvas.height = 0
              }
              if (largeOutputSafeMode) await new Promise(resolveFrame => requestAnimationFrame(resolveFrame))
            }
            const dstCanvas = document.createElement('canvas')
            dstCanvas.width = targetW
            dstCanvas.height = targetH
            const dstCtx = dstCanvas.getContext('2d')
            dstCtx.imageSmoothingEnabled = true
            dstCtx.imageSmoothingQuality = 'high'
            dstCtx.drawImage(aiCanvas, 0, 0, targetW, targetH)

            if (!largeOutputSafeMode && !isTextMode && doEnhance.repairColorFringes) {
              onStage?.('修复放大色边')
              const { repairUpscaleColorFringes } = await import('./ai/edgeChromaCleanup')
              const repairStrength = doEnhance.colorFringeStrength === 'strong'
                ? 0.78
                : doEnhance.colorFringeStrength === 'light' ? 0.35 : 0.55
              const repaired = repairUpscaleColorFringes(
                dstCtx.getImageData(0, 0, targetW, targetH),
                repairStrength,
              )
              dstCtx.putImageData(repaired, 0, 0)
            }

            if (shouldOutputSharpen) {
              const imageData = dstCtx.getImageData(0, 0, targetW, targetH)
              const enhanced = unsharpMask(imageData, outputSharpenAmount, outputSharpenOptions)
              const protectedEnhanced = protectFaceSkinFromSharpening(imageData, enhanced, faceSkinMask, doEnhance.faceSkinStrength)
              dstCtx.putImageData(protectedEnhanced, 0, 0)
            }
            if (largeOutputSafeMode) {
              if (aiCanvas !== srcCanvas) {
                aiCanvas.width = 0
                aiCanvas.height = 0
              }
              srcCanvas.width = 0
              srcCanvas.height = 0
            }
            srcCanvas = dstCanvas
          } else {
            for (let i = 0; i < passes; i++) {
            const progress = (i + 1) / passes
            const stepW = Math.round(sourceW * Math.pow(targetW / sourceW, progress))
            const stepH = Math.round(sourceH * Math.pow(targetH / sourceH, progress))

            const dstCanvas = document.createElement('canvas')
            dstCanvas.width = stepW
            dstCanvas.height = stepH
            const dstCtx = dstCanvas.getContext('2d')
            dstCtx.imageSmoothingEnabled = true
            dstCtx.imageSmoothingQuality = 'high'

            dstCtx.drawImage(srcCanvas, 0, 0, stepW, stepH)

            if (shouldOutputSharpen || i > 0) {
              const imageData = dstCtx.getImageData(0, 0, stepW, stepH)
              let enhanced = imageData
              if (shouldOutputSharpen && (!isTextMode || i === passes - 1)) {
                const sharpened = unsharpMask(enhanced, outputSharpenAmount, outputSharpenOptions)
                enhanced = protectFaceSkinFromSharpening(imageData, sharpened, faceSkinMask, doEnhance.faceSkinStrength)
              }
              dstCtx.putImageData(enhanced, 0, 0)
            }
            srcCanvas = dstCanvas
          }
          }

          // Apply anti-aliasing as final step
          if (!doEnhance.largeOutputSafeMode && doEnhance.antiAlias) {
            const finalCtx = srcCanvas.getContext('2d')
            const finalData = finalCtx.getImageData(0, 0, srcCanvas.width, srcCanvas.height)
            const aaResult = antiAliasingFilter(finalData)
            finalCtx.putImageData(aaResult, 0, 0)
          }

          if (!doEnhance.largeOutputSafeMode && isTextMode) {
            onStage?.('增强文字边缘与对比度')
            const finalCtx = srcCanvas.getContext('2d')
            const finalData = finalCtx.getImageData(0, 0, srcCanvas.width, srcCanvas.height)
            finalCtx.putImageData(textClarityFilter(finalData, doEnhance.smartSharpen ? 0.55 : 1), 0, 0)
          }

          const mimeType = fmt === 'jpeg' ? 'image/jpeg' : fmt === 'webp' ? 'image/webp' : 'image/png'
          const quality = fmt === 'png' ? undefined : fmt === 'jpeg' ? 0.96 : 0.92
            const blob = await new Promise((resolve) => srcCanvas.toBlob(resolve, mimeType, quality))
            if (!blob) throw new Error('EXPORT_FAILED')
            const dataUrl = URL.createObjectURL(blob)
            const sizeBytes = blob.size

            resolve({ dataUrl, blob, width: srcCanvas.width, height: srcCanvas.height, size: sizeBytes })
        } catch (e) { reject(e) }
      }
      img.onerror = () => reject(new Error('Failed to load image'))
      img.src = imageUrl
    })
  }

  // --- 文字/截图源图清理：只平滑中性色平坦区，保留字形边缘和彩色图标 ---
  const textSourceCleanupFilter = (imageData) => {
    const { data, width, height } = imageData
    const output = new Uint8ClampedArray(data)
    const clamp01 = value => Math.max(0, Math.min(1, value))
    const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = (y * width + x) * 4
        const centerR = data[idx]
        const centerG = data[idx + 1]
        const centerB = data[idx + 2]
        const centerY = luma(centerR, centerG, centerB)
        const chroma = Math.max(centerR, centerG, centerB) - Math.min(centerR, centerG, centerB)
        const neutralWeight = clamp01((34 - chroma) / 34)

        const left = idx - 4
        const right = idx + 4
        const top = idx - width * 4
        const bottom = idx + width * 4
        const leftY = luma(data[left], data[left + 1], data[left + 2])
        const rightY = luma(data[right], data[right + 1], data[right + 2])
        const topY = luma(data[top], data[top + 1], data[top + 2])
        const bottomY = luma(data[bottom], data[bottom + 1], data[bottom + 2])
        const localRange = Math.max(centerY, leftY, rightY, topY, bottomY) - Math.min(centerY, leftY, rightY, topY, bottomY)
        const flatWeight = clamp01((15 - localRange) / 15)
        const smoothBlend = neutralWeight * flatWeight * 0.28

        const meanR = (data[left] + data[right] + data[top] + data[bottom]) / 4
        const meanG = (data[left + 1] + data[right + 1] + data[top + 1] + data[bottom + 1]) / 4
        const meanB = (data[left + 2] + data[right + 2] + data[top + 2] + data[bottom + 2]) / 4
        const baseR = centerR + (meanR - centerR) * smoothBlend
        const baseG = centerG + (meanG - centerG) * smoothBlend
        const baseB = centerB + (meanB - centerB) * smoothBlend
        const baseY = luma(baseR, baseG, baseB)

        const paperWeight = neutralWeight * clamp01((baseY - 145) / 110)
        const inkWeight = neutralWeight * clamp01((150 - baseY) / 120)
        const backgroundLift = (255 - baseY) * paperWeight * 0.34
        const inkDeepen = baseY * inkWeight * 0.045
        const delta = backgroundLift - inkDeepen

        output[idx] = Math.max(0, Math.min(255, Math.round(baseR + delta)))
        output[idx + 1] = Math.max(0, Math.min(255, Math.round(baseG + delta)))
        output[idx + 2] = Math.max(0, Math.min(255, Math.round(baseB + delta)))
      }
    }
    return new ImageData(output, width, height)
  }

  // --- 文字/截图最终增强：一次性提升局部边缘与黑白对比，避免多轮锐化产生光晕 ---
  const textClarityFilter = (imageData, edgeAmount = 1) => {
    const { data, width, height } = imageData
    const output = new Uint8ClampedArray(data)
    const clamp01 = value => Math.max(0, Math.min(1, value))
    const lumaAt = (x, y) => {
      const idx = (y * width + x) * 4
      return 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]
    }

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = (y * width + x) * 4
        const centerY = lumaAt(x, y)
        const blurredY = (
          centerY * 4 +
          (lumaAt(x - 1, y) + lumaAt(x + 1, y) + lumaAt(x, y - 1) + lumaAt(x, y + 1)) * 2 +
          lumaAt(x - 1, y - 1) + lumaAt(x + 1, y - 1) + lumaAt(x - 1, y + 1) + lumaAt(x + 1, y + 1)
        ) / 16
        const edge = centerY - blurredY
        const edgeWeight = clamp01((Math.abs(edge) - 0.8) / 18)
        const chroma = Math.max(data[idx], data[idx + 1], data[idx + 2]) - Math.min(data[idx], data[idx + 1], data[idx + 2])
        const neutralWeight = clamp01((52 - chroma) / 52)
        const edgeDelta = edge * (0.62 + edgeWeight * 0.38) * (0.72 + neutralWeight * 0.28) * edgeAmount
        const contrastDelta = centerY >= 150
          ? (centerY - 150) * 0.065 * neutralWeight
          : -(150 - centerY) * 0.05 * neutralWeight
        const delta = Math.max(-38, Math.min(38, edgeDelta + contrastDelta))

        output[idx] = Math.max(0, Math.min(255, Math.round(data[idx] + delta)))
        output[idx + 1] = Math.max(0, Math.min(255, Math.round(data[idx + 1] + delta)))
        output[idx + 2] = Math.max(0, Math.min(255, Math.round(data[idx + 2] + delta)))
      }
    }
    return new ImageData(output, width, height)
  }

  // --- Unsharp Mask（反锐化掩模，比简单卷积锐化效果好得多）---
  const unsharpMask = (imageData, amount = 0.8, options = {}) => {
    const { data, width, height } = imageData
    const luma = new Float32Array(width * height)
    const blurred = new Float32Array(width * height)
    const gaussKernel = [2, 4, 2, 4, 8, 4, 2, 4, 2]
    let kernelSum = 0
    for (const v of gaussKernel) kernelSum += v

    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      luma[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
      blurred[p] = luma[p]
    }

    // Gaussian blur on luminance only, so sharpening cannot shift hue/saturation.
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        let sum = 0
        for (let ky = -1; ky <= 1; ky++)
          for (let kx = -1; kx <= 1; kx++)
            sum += luma[(y + ky) * width + (x + kx)] * gaussKernel[(ky + 1) * 3 + (kx + 1)]
        blurred[y * width + x] = sum / kernelSum
      }
    }

    const output = new Uint8ClampedArray(data)
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const originalY = Math.max(1, luma[p])
      const detail = originalY - blurred[p]
      const noiseThreshold = Math.max(0, options.noiseThreshold || 0)
      const thresholdedDetail = Math.sign(detail) * Math.max(0, Math.abs(detail) - noiseThreshold)
      const darkProtection = options.protectDarkNoise
        ? 0.18 + 0.82 * clamp((originalY - 24) / 126, 0, 1)
        : 1
      const targetY = originalY + amount * thresholdedDetail * darkProtection
      const ratio = Math.max(0.75, Math.min(1.35, targetY / originalY))
      output[i] = Math.max(0, Math.min(255, Math.round(data[i] * ratio)))
      output[i + 1] = Math.max(0, Math.min(255, Math.round(data[i + 1] * ratio)))
      output[i + 2] = Math.max(0, Math.min(255, Math.round(data[i + 2] * ratio)))
      output[i + 3] = data[i + 3]
    }
    return new ImageData(output, width, height)
  }

  // --- 自动色阶 / 对比度拉伸 ---
  const autoLevelsFilter = (imageData, percent = 0.5) => {
    const { data, width, height } = imageData
    const output = new Uint8ClampedArray(data)
    let minVal = 255, maxVal = 0
    const hist = new Array(256).fill(0)
    const total = width * height

    // Build histogram
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        hist[data[i + c]]++
      }
    }

    // Find min/max excluding extreme percent
    let count = 0
    const clipPixels = total * 3 * percent / 100
    for (let i = 0; i < 256; i++) {
      count += hist[i]
      if (count > clipPixels) { minVal = i; break }
    }
    count = 0
    for (let i = 255; i >= 0; i--) {
      count += hist[i]
      if (count > clipPixels) { maxVal = i; break }
    }

    if (maxVal <= minVal) return imageData

    // Stretch
    const range = maxVal - minVal
    for (let i = 0; i < data.length; i++) {
      if (i % 4 === 3) { output[i] = data[i]; continue }
      output[i] = Math.max(0, Math.min(255, Math.round((data[i] - minVal) / range * 255)))
    }
    return new ImageData(output, width, height)
  }

  // --- 自然饱和度（Vibrance）---
  const vibranceFilter = (imageData, amount = 0.4) => {
    const { data, width, height } = imageData
    const output = new Uint8ClampedArray(data)

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const avg = (r + g + b) / 3
      const saturation = max === 0 ? 0 : (max - min) / max

      // Boost more for less saturated pixels
      const boost = (1 - saturation) * amount
      for (let c = 0; c < 3; c++) {
        const diff = data[i + c] - avg
        output[i + c] = Math.max(0, Math.min(255, Math.round(data[i + c] + diff * boost)))
      }
      output[i + 3] = 255
    }
    return new ImageData(output, width, height)
  }

  // --- 抗锯齿过滤（针对楼梯状锯齿边缘做定向平滑）---
  const antiAliasingFilter = (imageData, strength = 0.6) => {
    const { data, width, height } = imageData
    const output = new Uint8ClampedArray(data)

    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const idx = (y * width + x) * 4
        for (let c = 0; c < 3; c++) {
          const gx = Math.abs(data[((y) * width + (x + 1)) * 4 + c] - data[((y) * width + (x - 1)) * 4 + c])
          const gy = Math.abs(data[((y + 1) * width + (x)) * 4 + c] - data[((y - 1) * width + (x)) * 4 + c])
          const grad = Math.max(gx, gy)

          if (grad > 25) {
            // Edge pixel - smooth along edge direction
            const v = data[idx + c]
            if (gx > gy * 1.8) {
              // Strong horizontal edge - smooth vertically
              const t = data[((y - 1) * width + x) * 4 + c]
              const b = data[((y + 1) * width + x) * 4 + c]
              output[idx + c] = Math.round(v + (t + b - 2 * v) * 0.25 * strength)
            } else if (gy > gx * 1.8) {
              // Strong vertical edge - smooth horizontally
              const l = data[(y * width + x - 1) * 4 + c]
              const r = data[(y * width + x + 1) * 4 + c]
              output[idx + c] = Math.round(v + (l + r - 2 * v) * 0.25 * strength)
            } else {
              // Diagonal edge - check for stair-step pattern
              const d1 = data[((y + 1) * width + x - 1) * 4 + c]
              const d2 = data[((y - 1) * width + x + 1) * 4 + c]
              const d3 = data[((y + 1) * width + x + 1) * 4 + c]
              const d4 = data[((y - 1) * width + x - 1) * 4 + c]
              const diag1 = Math.abs(v - d1) + Math.abs(v - d2)
              const diag2 = Math.abs(v - d3) + Math.abs(v - d4)
              if (diag1 < diag2) {
                output[idx + c] = Math.round(v + (d1 + d2 - 2 * v) * 0.2 * strength)
              } else {
                output[idx + c] = Math.round(v + (d3 + d4 - 2 * v) * 0.2 * strength)
              }
            }
          }
        }
        output[idx + 3] = 255
      }
    }
    return new ImageData(output, width, height)
  }

  // --- 智能文字去屏纹：检测固定周期和方向，只从净化层恢复文字结构，避免把栅格重新锐化回来 ---
  // Kept private while the text-only control is retired, so this large legacy
  // routine can be removed separately without touching the active image path.
  // eslint-disable-next-line no-unused-vars
  const smartTextDescreenFilter = (imageData) => {
    const { data, width, height } = imageData
    const clamp01 = value => Math.max(0, Math.min(1, value))
    const lumaAt = idx => 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]

    const analyzeAxis = (axis) => {
      const along = axis === 'x' ? width : height
      const across = axis === 'x' ? height : width
      const maxLag = Math.min(18, along - 3)
      if (maxLag < 4) return { period: 0, confidence: 0 }

      const alongStep = Math.max(2, Math.floor(along / 900))
      const acrossStep = Math.max(6, Math.floor(across / 360))
      const scores = []

      for (let lag = 3; lag <= maxLag; lag++) {
        let correlation = 0
        let energyA = 0
        let energyB = 0
        let active = 0
        let sampled = 0

        for (let cross = 1; cross < across - 1; cross += acrossStep) {
          for (let pos = 1; pos < along - lag - 1; pos += alongStep) {
            let beforeA
            let afterA
            let beforeB
            let afterB
            if (axis === 'x') {
              beforeA = (cross * width + pos - 1) * 4
              afterA = (cross * width + pos + 1) * 4
              beforeB = (cross * width + pos + lag - 1) * 4
              afterB = (cross * width + pos + lag + 1) * 4
            } else {
              beforeA = ((pos - 1) * width + cross) * 4
              afterA = ((pos + 1) * width + cross) * 4
              beforeB = ((pos + lag - 1) * width + cross) * 4
              afterB = ((pos + lag + 1) * width + cross) * 4
            }
            const gradientA = lumaAt(afterA) - lumaAt(beforeA)
            const gradientB = lumaAt(afterB) - lumaAt(beforeB)
            sampled++
            if (Math.abs(gradientA) + Math.abs(gradientB) < 10) continue
            correlation += gradientA * gradientB
            energyA += gradientA * gradientA
            energyB += gradientB * gradientB
            active++
          }
        }

        const score = energyA > 0 && energyB > 0 ? correlation / Math.sqrt(energyA * energyB) : 0
        scores.push({ lag, score, coverage: sampled > 0 ? active / sampled : 0 })
      }

      let best = null
      for (let i = 1; i < scores.length - 1; i++) {
        const current = scores[i]
        const prominence = current.score - (scores[i - 1].score + scores[i + 1].score) / 2
        if (current.score < 0.08 || prominence < 0.012) continue
        const rank = current.score + prominence * 1.6
        if (!best || rank > best.rank * 1.04 || (rank >= best.rank * 0.96 && current.lag < best.lag)) {
          best = { ...current, prominence, rank }
        }
      }

      if (!best) return { period: 0, confidence: 0 }
      const correlationConfidence = clamp01((best.score - 0.08) / 0.42)
      const peakConfidence = clamp01(best.prominence / 0.12)
      const coverageConfidence = clamp01((best.coverage - 0.025) / 0.22)
      return {
        period: best.lag,
        confidence: correlationConfidence * (0.35 + peakConfidence * 0.65) * coverageConfidence,
      }
    }

    const horizontalPattern = analyzeAxis('x')
    const verticalPattern = analyzeAxis('y')
    const dominantConfidence = Math.max(horizontalPattern.confidence, verticalPattern.confidence)

    // 找不到稳定周期时退回原有强力处理，避免对普通截图凭空制造结构。
    if (dominantConfidence < 0.12) return screenMoireReductionFilter(imageData, 'strong')

    const removePeriodicAxis = (input, axis, pattern) => {
      if (pattern.confidence < 0.12 || pattern.period < 3) return input
      const output = new Uint8ClampedArray(input)
      const along = axis === 'x' ? width : height
      const across = axis === 'x' ? height : width
      const period = pattern.period
      const radius = Math.max(2, Math.round(period / 2))
      const bandSize = Math.max(48, Math.min(96, Math.round(across / 28)))
      const gain = Math.min(0.98, 0.78 + pattern.confidence * 0.22)
      const prefix = [new Float64Array(along + 1), new Float64Array(along + 1), new Float64Array(along + 1)]

      for (let bandStart = 0; bandStart < across; bandStart += bandSize) {
        const bandEnd = Math.min(across, bandStart + bandSize)
        const sums = [new Float64Array(period), new Float64Array(period), new Float64Array(period)]
        const counts = new Uint32Array(period)

        // 先估计每个周期相位相对局部背景的偏差。文字只占少量像素，跨条带平均后会被削弱。
        for (let cross = bandStart; cross < bandEnd; cross++) {
          prefix[0].fill(0)
          prefix[1].fill(0)
          prefix[2].fill(0)
          for (let pos = 0; pos < along; pos++) {
            const idx = axis === 'x' ? (cross * width + pos) * 4 : (pos * width + cross) * 4
            prefix[0][pos + 1] = prefix[0][pos] + input[idx]
            prefix[1][pos + 1] = prefix[1][pos] + input[idx + 1]
            prefix[2][pos + 1] = prefix[2][pos] + input[idx + 2]
          }
          for (let pos = 0; pos < along; pos++) {
            const idx = axis === 'x' ? (cross * width + pos) * 4 : (pos * width + cross) * 4
            const from = Math.max(0, pos - radius)
            const to = Math.min(along, pos + radius + 1)
            const count = to - from
            const phase = pos % period
            for (let channel = 0; channel < 3; channel++) {
              const localMean = (prefix[channel][to] - prefix[channel][from]) / count
              const residual = Math.max(-48, Math.min(48, input[idx + channel] - localMean))
              sums[channel][phase] += residual
            }
            counts[phase]++
          }
        }

        const phaseOffsets = [new Float64Array(period), new Float64Array(period), new Float64Array(period)]
        for (let phase = 0; phase < period; phase++) {
          if (!counts[phase]) continue
          for (let channel = 0; channel < 3; channel++) {
            phaseOffsets[channel][phase] = sums[channel][phase] / counts[phase]
          }
        }

        for (let cross = bandStart; cross < bandEnd; cross++) {
          for (let pos = 0; pos < along; pos++) {
            const idx = axis === 'x' ? (cross * width + pos) * 4 : (pos * width + cross) * 4
            const phase = pos % period
            for (let channel = 0; channel < 3; channel++) {
              output[idx + channel] = Math.round(input[idx + channel] - phaseOffsets[channel][phase] * gain)
            }
            output[idx + 3] = input[idx + 3]
          }
        }
      }
      return output
    }

    let suppressed = new Uint8ClampedArray(data)
    suppressed = removePeriodicAxis(suppressed, 'x', horizontalPattern)
    suppressed = removePeriodicAxis(suppressed, 'y', verticalPattern)

    // 相位扣除后再把检测到的周期压到约 1.6 个采样点，消除轻微透视或相位漂移留下的残纹。
    const residualScaleFor = pattern => pattern.confidence >= 0.12
      ? Math.max(0.14, Math.min(0.65, 1.6 / pattern.period))
      : 1
    const residualScaleX = residualScaleFor(horizontalPattern)
    const residualScaleY = residualScaleFor(verticalPattern)
    const correctedCanvas = document.createElement('canvas')
    correctedCanvas.width = width
    correctedCanvas.height = height
    correctedCanvas.getContext('2d').putImageData(new ImageData(suppressed, width, height), 0, 0)
    const residualCanvas = document.createElement('canvas')
    residualCanvas.width = Math.max(1, Math.round(width * residualScaleX))
    residualCanvas.height = Math.max(1, Math.round(height * residualScaleY))
    const residualContext = residualCanvas.getContext('2d')
    residualContext.imageSmoothingEnabled = true
    residualContext.imageSmoothingQuality = 'high'
    residualContext.drawImage(correctedCanvas, 0, 0, residualCanvas.width, residualCanvas.height)

    const restoredCanvas = document.createElement('canvas')
    restoredCanvas.width = width
    restoredCanvas.height = height
    const restoredContext = restoredCanvas.getContext('2d')
    restoredContext.imageSmoothingEnabled = true
    restoredContext.imageSmoothingQuality = 'high'
    restoredContext.drawImage(residualCanvas, 0, 0, width, height)
    suppressed = restoredContext.getImageData(0, 0, width, height).data
    correctedCanvas.width = correctedCanvas.height = 1
    residualCanvas.width = residualCanvas.height = 1

    // 从已经去纹的结构层生成文字轮廓，之后只增强这层，不再混回原始高频栅格。
    const structureCanvas = document.createElement('canvas')
    structureCanvas.width = Math.max(1, Math.round(width * 0.82))
    structureCanvas.height = Math.max(1, Math.round(height * 0.82))
    const structureContext = structureCanvas.getContext('2d')
    structureContext.imageSmoothingEnabled = true
    structureContext.imageSmoothingQuality = 'high'
    structureContext.drawImage(restoredCanvas, 0, 0, structureCanvas.width, structureCanvas.height)
    restoredCanvas.width = restoredCanvas.height = 1

    const softCanvas = document.createElement('canvas')
    softCanvas.width = width
    softCanvas.height = height
    const softContext = softCanvas.getContext('2d')
    softContext.imageSmoothingEnabled = true
    softContext.imageSmoothingQuality = 'high'
    softContext.drawImage(structureCanvas, 0, 0, width, height)
    const soft = softContext.getImageData(0, 0, width, height).data
    structureCanvas.width = structureCanvas.height = 1
    softCanvas.width = softCanvas.height = 1

    const output = new Uint8ClampedArray(data.length)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4
        const left = (y * width + Math.max(0, x - 2)) * 4
        const right = (y * width + Math.min(width - 1, x + 2)) * 4
        const top = (Math.max(0, y - 2) * width + x) * 4
        const bottom = (Math.min(height - 1, y + 2) * width + x) * 4
        const suppressedY = 0.299 * suppressed[idx] + 0.587 * suppressed[idx + 1] + 0.114 * suppressed[idx + 2]
        const softY = 0.299 * soft[idx] + 0.587 * soft[idx + 1] + 0.114 * soft[idx + 2]
        const gradientX = Math.abs(
          (0.299 * suppressed[right] + 0.587 * suppressed[right + 1] + 0.114 * suppressed[right + 2])
          - (0.299 * suppressed[left] + 0.587 * suppressed[left + 1] + 0.114 * suppressed[left + 2]),
        )
        const gradientY = Math.abs(
          (0.299 * suppressed[bottom] + 0.587 * suppressed[bottom + 1] + 0.114 * suppressed[bottom + 2])
          - (0.299 * suppressed[top] + 0.587 * suppressed[top + 1] + 0.114 * suppressed[top + 2]),
        )
        const textOutline = clamp01((gradientX + gradientY - 6) / 38)
        const structureDetail = Math.max(-22, Math.min(22, suppressedY - softY))
        const restoredDetail = structureDetail * (0.3 + textOutline * 1.15)
        for (let channel = 0; channel < 3; channel++) {
          output[idx + channel] = Math.round(suppressed[idx + channel] + restoredDetail)
        }
        output[idx + 3] = data[idx + 3]
      }
    }
    return new ImageData(output, width, height)
  }

  // --- 文字/拍屏抗摩尔纹：先重采样消除屏幕像素栅格，再按低频文字边缘恢复结构 ---
  const screenMoireReductionFilter = (imageData, strengthPreset = 'medium') => {
    const { data, width, height } = imageData
    const settings = {
      light: { scale: 0.78, luma: 0.38, color: 0.56 },
      medium: { scale: 0.62, luma: 0.62, color: 0.8 },
      strong: { scale: 0.48, luma: 0.8, color: 0.94 },
    }
    const setting = settings[strengthPreset] || settings.medium
    const sourceCanvas = document.createElement('canvas')
    sourceCanvas.width = width
    sourceCanvas.height = height
    sourceCanvas.getContext('2d').putImageData(imageData, 0, 0)

    const reducedCanvas = document.createElement('canvas')
    reducedCanvas.width = Math.max(1, Math.round(width * setting.scale))
    reducedCanvas.height = Math.max(1, Math.round(height * setting.scale))
    const reducedContext = reducedCanvas.getContext('2d')
    reducedContext.imageSmoothingEnabled = true
    reducedContext.imageSmoothingQuality = 'high'
    reducedContext.drawImage(sourceCanvas, 0, 0, reducedCanvas.width, reducedCanvas.height)

    const restoredCanvas = document.createElement('canvas')
    restoredCanvas.width = width
    restoredCanvas.height = height
    const restoredContext = restoredCanvas.getContext('2d')
    restoredContext.imageSmoothingEnabled = true
    restoredContext.imageSmoothingQuality = 'high'
    restoredContext.drawImage(reducedCanvas, 0, 0, width, height)
    const smoothData = restoredContext.getImageData(0, 0, width, height).data
    const output = new Uint8ClampedArray(data)
    const clamp01 = value => Math.max(0, Math.min(1, value))

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4
        const sourceY = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]
        const smoothY = 0.299 * smoothData[idx] + 0.587 * smoothData[idx + 1] + 0.114 * smoothData[idx + 2]
        const leftIdx = (y * width + Math.max(0, x - 2)) * 4
        const rightIdx = (y * width + Math.min(width - 1, x + 2)) * 4
        const topIdx = (Math.max(0, y - 2) * width + x) * 4
        const bottomIdx = (Math.min(height - 1, y + 2) * width + x) * 4
        const leftY = 0.299 * smoothData[leftIdx] + 0.587 * smoothData[leftIdx + 1] + 0.114 * smoothData[leftIdx + 2]
        const rightY = 0.299 * smoothData[rightIdx] + 0.587 * smoothData[rightIdx + 1] + 0.114 * smoothData[rightIdx + 2]
        const topY = 0.299 * smoothData[topIdx] + 0.587 * smoothData[topIdx + 1] + 0.114 * smoothData[topIdx + 2]
        const bottomY = 0.299 * smoothData[bottomIdx] + 0.587 * smoothData[bottomIdx + 1] + 0.114 * smoothData[bottomIdx + 2]
        const coarseGradient = Math.abs(leftY - rightY) + Math.abs(topY - bottomY)
        const coherentEdge = clamp01((coarseGradient - 8) / 46)
        const highFrequency = Math.abs(sourceY - smoothY)
        const textureWeight = 0.2 + clamp01((highFrequency - 0.5) / 10) * 0.8
        const lumaBlend = setting.luma * textureWeight * (1 - coherentEdge * 0.78)
        const colorBlend = setting.color * textureWeight * (1 - coherentEdge * 0.42)

        const sourceCb = data[idx + 2] - sourceY
        const sourceCr = data[idx] - sourceY
        const smoothCb = smoothData[idx + 2] - smoothY
        const smoothCr = smoothData[idx] - smoothY
        const nextY = sourceY + (smoothY - sourceY) * lumaBlend
        const nextCb = sourceCb + (smoothCb - sourceCb) * colorBlend
        const nextCr = sourceCr + (smoothCr - sourceCr) * colorBlend
        const nextR = nextY + nextCr
        const nextB = nextY + nextCb
        const nextG = (nextY - 0.299 * nextR - 0.114 * nextB) / 0.587
        output[idx] = Math.round(nextR)
        output[idx + 1] = Math.round(nextG)
        output[idx + 2] = Math.round(nextB)
        output[idx + 3] = data[idx + 3]
      }
    }
    return new ImageData(output, width, height)
  }

  // --- 照片抗摩尔纹（多尺度抑制平缓区域的细密周期纹理，保留强边缘）---
  // eslint-disable-next-line no-unused-vars
  const moireReductionFilter = (imageData, strength = 0.65, faceSkinMask = null, skinStrength = 0.6) => {
    const { data, width, height } = imageData
    const output = new Uint8ClampedArray(data)
    const blurSamples = [
      [0, 0, 4],
      [-1, 0, 2], [1, 0, 2], [0, -1, 2], [0, 1, 2],
      [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1],
      [-2, 0, 1], [2, 0, 1], [0, -2, 1], [0, 2, 1],
    ]
    const blurWeight = 20
    const clamp01 = value => Math.max(0, Math.min(1, value))
    const lumaAt = (x, y) => {
      const idx = (y * width + x) * 4
      return 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]
    }

    // 5 像素多尺度核比原先的 4 邻域均值更能捕捉 AI 会放大的细密周期纹理。
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const idx = (y * width + x) * 4
        const centerY = lumaAt(x, y)
        const leftY = lumaAt(x - 1, y)
        const rightY = lumaAt(x + 1, y)
        const topY = lumaAt(x, y - 1)
        const bottomY = lumaAt(x, y + 1)
        const farLeftY = lumaAt(x - 2, y)
        const farRightY = lumaAt(x + 2, y)
        const farTopY = lumaAt(x, y - 2)
        const farBottomY = lumaAt(x, y + 2)
        const localMin = Math.min(centerY, leftY, rightY, topY, bottomY, farLeftY, farRightY, farTopY, farBottomY)
        const localMax = Math.max(centerY, leftY, rightY, topY, bottomY, farLeftY, farRightY, farTopY, farBottomY)
        const localRange = localMax - localMin
        const edgeGradient = Math.abs(leftY - rightY) + Math.abs(topY - bottomY) +
          0.5 * (Math.abs(farLeftY - farRightY) + Math.abs(farTopY - farBottomY))
        const edgeProtection = 1 - clamp01((edgeGradient - 10) / 42)
        const flatAreaProtection = 1 - clamp01((localRange - 24) / 56)

        let meanR = 0
        let meanG = 0
        let meanB = 0
        for (const [offsetX, offsetY, weight] of blurSamples) {
          const sampleIdx = ((y + offsetY) * width + x + offsetX) * 4
          meanR += data[sampleIdx] * weight
          meanG += data[sampleIdx + 1] * weight
          meanB += data[sampleIdx + 2] * weight
        }
        meanR /= blurWeight
        meanG /= blurWeight
        meanB /= blurWeight
        const meanY = 0.299 * meanR + 0.587 * meanG + 0.114 * meanB
        const highFrequency = Math.abs(centerY - meanY)
        const textureWeight = clamp01((highFrequency - 0.7) / 7.5)
        const areaWeight = edgeProtection * flatAreaProtection
        if (areaWeight < 0.04 || highFrequency < 0.35) continue

        let skinWeight = 0
        if (faceSkinMask) {
          const maskX = Math.min(faceSkinMask.width - 1, Math.floor(x * faceSkinMask.width / width))
          const maskY = Math.min(faceSkinMask.height - 1, Math.floor(y * faceSkinMask.height / height))
          skinWeight = faceSkinMask.data[maskY * faceSkinMask.width + maskX] / 255
        }
        const normalizedSkinStrength = Math.max(0, Math.min(1, skinStrength))
        const skinResponse = Math.pow(normalizedSkinStrength, 1.35)
        const skinMultiplier = 1 + skinWeight * (-0.75 + skinResponse * 1.9)
        const localStrength = Math.max(0.08, Math.min(1.25, strength * skinMultiplier))
        const lumaBlend = localStrength * areaWeight * (0.2 + textureWeight * 0.5)
        const colorBlend = localStrength * areaWeight * (0.34 + textureWeight * 0.5)
        const nextY = centerY + (meanY - centerY) * lumaBlend
        const centerCb = data[idx + 2] - centerY
        const centerCr = data[idx] - centerY
        const nextCb = centerCb + ((meanB - meanY) - centerCb) * colorBlend
        const nextCr = centerCr + ((meanR - meanY) - centerCr) * colorBlend
        const nextR = nextY + nextCr
        const nextB = nextY + nextCb
        const nextG = (nextY - 0.299 * nextR - 0.114 * nextB) / 0.587
        output[idx] = Math.max(0, Math.min(255, Math.round(nextR)))
        output[idx + 1] = Math.max(0, Math.min(255, Math.round(nextG)))
        output[idx + 2] = Math.max(0, Math.min(255, Math.round(nextB)))
      }
    }
    return new ImageData(output, width, height)
  }

  // --- 计算目标宽高 ---
  const calcTargetDimensions = (origW, origH, upMode, sc, tDims, keRatio, fm) => {
    let targetW, targetH
    if (upMode === 'scale') {
      targetW = Math.round(origW * sc)
      targetH = Math.round(origH * sc)
      const maxDim = 10000
      if (targetW > maxDim || targetH > maxDim) {
        const r = Math.min(maxDim / targetW, maxDim / targetH)
        targetW = Math.round(targetW * r)
        targetH = Math.round(targetH * r)
      }
    } else if (tDims) {
      if (keRatio) {
        const r = Math.min(tDims.w / origW, tDims.h / origH)
        targetW = Math.round(origW * r)
        targetH = Math.round(origH * r)
      } else {
        targetW = tDims.w
        targetH = tDims.h
      }
    }
    if (fm === 'jpeg') { targetW += targetW & 1; targetH += targetH & 1 }
    return { targetW, targetH }
  }

  const getCropOptions = useCallback((forBatch = false, dims = origDims) => {
    if (!cropEnabled || !dims) return null
    const ratio = getPresetRatio(cropPreset)
    const rect = forBatch ? getDefaultCropRect(dims.w, dims.h, cropPreset) : cropRect
    return { enabled: true, presetId: cropPreset, ratio, rect }
  }, [cropEnabled, cropPreset, cropRect, origDims])

  const getSourceDimsForOutput = useCallback((dims, rect = cropRect) => {
    if (!cropEnabled || !dims) return dims
    return {
      w: Math.max(1, Math.round(dims.w * rect.w)),
      h: Math.max(1, Math.round(dims.h * rect.h)),
    }
  }, [cropEnabled, cropRect])

  const getHistorySettingsSnapshot = useCallback(() => ({
    scaleMode,
    scale,
    targetMode,
    targetIdx,
    customW,
    customH,
    format,
    contentType,
    keepRatio,
    smartSharpen,
    sharpenAmount,
    aiUpscale,
    aiDetailMode,
    reduceArtifacts,
    repairColorFringes,
    colorFringeStrength,
    faceAwareProtection,
    faceSkinStrength,
    deblur,
    autoLevels,
    vibrance,
    smartDenoise,
    denoiseStrength,
    denoiseModel,
    edgeInterpolation,
    antiAlias,
    cropEnabled,
    cropPreset,
    cropRect,
    preserveOriginalFileName,
  }), [scaleMode, scale, targetMode, targetIdx, customW, customH, format, contentType, keepRatio, smartSharpen, sharpenAmount, aiUpscale, aiDetailMode, reduceArtifacts, repairColorFringes, colorFringeStrength, faceAwareProtection, faceSkinStrength, deblur, autoLevels, vibrance, smartDenoise, denoiseStrength, denoiseModel, edgeInterpolation, antiAlias, cropEnabled, cropPreset, cropRect, preserveOriginalFileName])

  const saveHistoryCandidate = useCallback(async ({
    sourceFile,
    sourcePreview,
    sourceDims,
    outputDims,
    mode,
    sourceCropRect = null,
  }, retentionDaysOverride = null) => {
    const retentionDays = retentionDaysOverride
      || (historyPreferences.enabled ? historyPreferences.retentionDays : null)
    if (!retentionDays || !sourceFile || !sourcePreview) return
    try {
      let thumbnailBlob = null
      try {
        thumbnailBlob = await createHistoryThumbnail(sourcePreview)
      } catch {
        try {
          thumbnailBlob = await createHistoryThumbnail(sourceFile)
        } catch {
          // The original image and settings remain useful without a thumbnail.
        }
      }
      await saveHistoryEntry({
        file: sourceFile,
        thumbnailBlob,
        settings: {
          ...getHistorySettingsSnapshot(),
          ...(sourceCropRect ? { cropRect: sourceCropRect } : {}),
        },
        sourceDims,
        outputDims,
        retentionDays,
        mode,
      })
      setHistoryRefreshToken(value => value + 1)
    } catch {
      setHistoryNotice('未能保存本地历史，请检查浏览器存储空间或权限')
      window.setTimeout(() => setHistoryNotice(''), 4000)
    }
  }, [getHistorySettingsSnapshot, historyPreferences])

  const handleHistoryPreferencesChange = useCallback(async (nextPreferences) => {
    const wasEnabled = historyPreferences.enabled
    const normalized = setHistoryPreferences(nextPreferences)
    setHistoryPreferencesState(normalized)
    if (!wasEnabled && normalized.enabled) {
      if (!batchMode && file && preview && resultDims) {
        await saveHistoryCandidate({
          sourceFile: file,
          sourcePreview: preview,
          sourceDims: origDims,
          outputDims: resultDims,
          mode: 'single',
        }, normalized.retentionDays)
      } else if (batchMode) {
        const completedItems = batchItems.filter(item => item.status === 'done' && item.file && item.preview)
        for (const item of completedItems) {
          await saveHistoryCandidate({
            sourceFile: item.file,
            sourcePreview: item.preview,
            sourceDims: item.origDims,
            outputDims: item.resultDims,
            mode: 'batch',
            sourceCropRect: cropEnabled && item.origDims
              ? getDefaultCropRect(item.origDims.w, item.origDims.h, cropPreset)
              : null,
          }, normalized.retentionDays)
        }
      }
    }
  }, [batchItems, batchMode, cropEnabled, cropPreset, file, historyPreferences.enabled, origDims, preview, resultDims, saveHistoryCandidate])

  // 结算确认：显示实际扣分；失败可原样重试（后端按 usageId 幂等，不重复扣分）。
  const runSettle = useCallback(async (reservation, successCount) => {
    if (!reservation?.usageId && !reservation?.guest) return
    setSettleNotice({ phase: 'pending', text: '正在确认结算…', reservation, successCount })
    let result = await settleMemberUsage(reservation, successCount)
    if (!result.ok && result.retryable) {
      await new Promise(r => setTimeout(r, 1500))
      result = await settleMemberUsage(reservation, successCount)
    }
    if (!result.ok) {
      setSettleNotice({ phase: 'failed', text: '结算确认失败，不会重复扣分。处理结果可正常下载，可点重试确认。', reservation, successCount })
      return
    }
    const charged = Number(result.chargedPoints) || 0
    const text = result.guest
      ? (successCount >= 1 ? '本次扣 0 积分（游客今日免费 1 张已使用）' : '处理失败，游客免费额度未计数')
      : successCount === 0
        ? '处理失败，未扣积分，预占已释放'
        : charged > 0
          ? `本次已扣 ${charged} 积分${Number.isFinite(result.balance) ? `，余额 ${result.balance} 积分` : ''}（按成功张数结算，失败不扣）`
          : '本次扣 0 积分（免费额度/抵扣，失败不扣）'
    setSettleNotice({ phase: 'done', text, reservation, successCount })
  }, [])
  const settleNoticeEl = settleNotice && (
    <div role="status" className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${settleNotice.phase === 'failed' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-indigo-100 bg-indigo-50 text-indigo-700'}`}>
      <span>{settleNotice.text}</span>
      {settleNotice.phase === 'failed' && (
        <button type="button" onClick={() => void runSettle(settleNotice.reservation, settleNotice.successCount)}
          className="shrink-0 rounded-md bg-white border border-amber-300 px-2.5 py-1 font-medium hover:bg-amber-100">重试确认结算</button>
      )}
    </div>
  )

  // --- 单图处理 ---
    const handleProcess = async () => {
      if (!preview || !origDims) return
      if (processEstimate?.blockReason) {
        setError(processEstimate.blockReason)
        return
      }
      if (processEstimate?.aiOutputMode === 'confirm' && !window.confirm(
        `AI 输出预计 ${formatMegapixels(processEstimate.outputPixels)}，处理时间会较长。\n\n${format === 'png' ? 'PNG 将使用真正的分块导出，并只生成轻量预览。' : `${format.toUpperCase()} 仍需完整画布导出，内存风险较高。`}\n系统会跳过全尺寸锐化、抗锯齿和色边修复。仍要继续吗？`
      )) return
      let memberReservation
      try {
        memberReservation = await reserveMemberUsage('single', 1)
      } catch (err) {
        setError(err.message)
        return
      }
      setSettleNotice(null)
      setProcessing(true)
      const processingStartedAt = performance.now()
      trackEvent('process_start', {
        mode: 'single',
        ai: aiUpscale,
        aiDetailMode,
        format,
        scale: scaleMode === 'scale' ? String(scale) : 'custom',
        inputWidth: origDims.w,
        inputHeight: origDims.h,
        outputWidth: expectedOutput?.w,
        outputHeight: expectedOutput?.h,
      })
      setProgress(0)
      setProcessStage('准备处理')
      setError(null)
      setResult(null)
      setResultBlob(null)
      setResultIsPreview(false)

    let p = 0
    const tick = () => {
      if (p < 30) p += 5
      else if (p < 70) p += 3
      else if (p < 90) p += 1
      setProgress(Math.min(p, 91))
    }
    const timer = setInterval(tick, 200)

    try {
        const cropOptions = getCropOptions(false, origDims)
        const sourceDims = getSourceDimsForOutput(origDims)
        const { targetW, targetH } = calcTargetDimensions(sourceDims.w, sourceDims.h, scaleMode, scale, targetDims, cropEnabled ? false : keepRatio, format)
        setProcessStage(aiUpscale ? '加载 AI 模型' : '解析图片')
        await ensureAiModel()
        setProgress(20)
        setProcessStage('放大图片')
        const compareRes = await createCompareSourceImage(preview, cropOptions)
        setCompareSource(prev => {
          revokeObjectUrl(prev)
          return compareRes.dataUrl
        })
        setCompareSourceDims({ w: compareRes.width, h: compareRes.height })
        const res = await processImageWithCanvas(preview, targetW, targetH, {
          contentType,
          smartSharpen,
          aiUpscale,
          aiDetailMode,
          reduceArtifacts,
          localizedChromaMoire: localizedChromaMoire && hasLocalizedMoireMask,
          localizedMoireMask: localizedMoireMaskCanvasRef.current,
          repairColorFringes,
          colorFringeStrength,
          faceAwareProtection,
          faceSkinStrength: faceSkinStrength / 100,
          deblur,
          autoLevels,
          vibrance,
          clahe,
          smartDenoise,
          denoiseStrength: denoiseStrength / 100,
          denoiseModel,
          edgeInterpolation,
          antiAlias,
          largeOutputSafeMode: aiUpscale && processEstimate?.aiOutputMode !== 'normal',
        }, format, cropOptions, setProcessStage)
        setProgress(95)
        setProcessStage('导出结果')
        await new Promise(r => setTimeout(r, 100))
        setResult(res.dataUrl)
        setResultBlob(res.blob)
        setResultIsPreview(!!res.streaming)
      setResultDims({ w: res.width, h: res.height })
      const sizeKB = res.size < 1024 * 1024
        ? (res.size / 1024).toFixed(1) + ' KB'
        : (res.size / (1024 * 1024)).toFixed(1) + ' MB'
        setResultSize(sizeKB)
        singleExportIdRef.current = createExportId()
        setProgress(100)
        setProcessStage('完成')
        void runSettle(memberReservation, 1)
        trackEvent('process_success', {
          mode: 'single',
          ai: aiUpscale,
          aiDetailMode,
          format,
          outputWidth: res.width,
          outputHeight: res.height,
          inputWidth: origDims.w,
          inputHeight: origDims.h,
          scale: scaleMode === 'scale' ? String(scale) : 'custom',
          durationMs: Math.round(performance.now() - processingStartedAt),
        })
        void saveHistoryCandidate({
          sourceFile: file,
          sourcePreview: preview,
          sourceDims: origDims,
          outputDims: { w: res.width, h: res.height },
          mode: 'single',
        })
      } catch (err) {
        void runSettle(memberReservation, 0)
        setError(getProcessErrorMessage(err))
        setProgress(0)
        setProcessStage('')
        trackEvent('process_error', { mode: 'single', ai: aiUpscale, inputWidth: origDims.w, inputHeight: origDims.h, errorCode: 'unknown', durationMs: Math.round(performance.now() - processingStartedAt) })
    } finally {
      clearInterval(timer)
      setProcessing(false)
    }
    }

  // --- 批量处理 ---
  const handleBatchProcess = async () => {
    const pending = batchItems.filter(it => it.status === 'pending' && it.preview && it.origDims)
    if (pending.length === 0) return
    if (pending.length < 5) { setBatchToast('批量至少选择5张图片，单张请用单张放大'); return }

    const highRiskItem = aiUpscale && pending.find(item => {
      const cropOptions = getCropOptions(true, item.origDims)
      const cropRectForItem = cropOptions?.rect || null
      const sourceDims = getSourceDimsForOutput(item.origDims, cropRectForItem || cropRect)
      const { targetW, targetH } = calcTargetDimensions(
        sourceDims.w, sourceDims.h, scaleMode, scale, targetDims, cropEnabled ? false : keepRatio, format
      )
      return getAiOutputMode(targetW * targetH) === 'confirm'
    })
    if (highRiskItem && !window.confirm(
      '批量任务中包含超过 70 MP 的 AI 输出。系统会启用大图安全模式，但仍可能占用较多内存。是否继续？'
    )) return

    let memberReservation
    try {
      memberReservation = await reserveMemberUsage('batch', pending.length)
    } catch (err) {
      setBatchToast(err.message)
      return
    }
    let batchSuccessCount = 0
    setSettleNotice(null)
    setZipError('')
    setBatchProcessing(true)
    trackEvent('batch_start', { count: pending.length, batchSize: pending.length, ai: aiUpscale, aiDetailMode, format, scale: scaleMode === 'scale' ? String(scale) : 'custom' })
      setBatchItems(prev => prev.map(it => it.status === 'pending' && it.preview && it.origDims
        ? { ...it, status: 'pending', progress: 0, result: null, resultBlob: null, resultDims: null, resultSize: null, error: null, stage: '' }
        : it
      ))

    batchCancelRef.current = false
    try {
      await runSequentialBatch({
      items: pending,
      shouldCancel: () => batchCancelRef.current,
      onItemStart: item => {
        setBatchItems(prev => prev.map(it => it.id === item.id ? { ...it, status: 'processing', progress: 0, stage: '准备处理' } : it))

        let progress = 0
        const timer = setInterval(() => {
          if (progress < 30) progress += 5
          else if (progress < 70) progress += 3
          else if (progress < 90) progress += 1
          progress = Math.min(progress, 91)
          setBatchItems(prev => prev.map(it => it.id === item.id ? { ...it, progress } : it))
        }, 200)
        return { processingStartedAt: performance.now(), timer }
      },
      processItem: async item => {
          const cropOptions = getCropOptions(true, item.origDims)
          const cropRectForItem = cropOptions?.rect || null
          const sourceDims = getSourceDimsForOutput(item.origDims, cropRectForItem || cropRect)
          const { targetW, targetH } = calcTargetDimensions(
            sourceDims.w, sourceDims.h, scaleMode, scale, targetDims, cropEnabled ? false : keepRatio, format
          )
          const outputPixels = targetW * targetH
          const inputPixels = sourceDims.w * sourceDims.h
          const inputEdge = Math.max(sourceDims.w, sourceDims.h)
          const aiOutputMode = aiUpscale ? getAiOutputMode(outputPixels) : 'normal'
          if (aiOutputMode === 'blocked') {
            throw new Error(`AI 输出预计 ${formatMegapixels(outputPixels)}，超过浏览器安全上限 ${formatMegapixels(BROWSER_AI_OUTPUT_LIMITS.maxPixels)}。`)
          }
          if (outputPixels > MAX_OUTPUT_PIXELS) {
            throw new Error(`输出预计 ${formatMegapixels(outputPixels)}，请降低倍数或分辨率。`)
          }
          if (aiUpscale && (inputEdge > aiInputLimits.edge || inputPixels > aiInputLimits.pixels)) {
            throw new Error(`当前设备的 AI 输入上限为长边 ${aiInputLimits.edge} px、约 ${formatMegapixels(aiInputLimits.pixels)}。`)
          }
          setBatchItems(prev => prev.map(it => it.id === item.id ? { ...it, stage: aiUpscale ? '加载 AI 模型' : '解析图片' } : it))
          await ensureAiModel()
          setBatchItems(prev => prev.map(it => it.id === item.id ? { ...it, stage: '放大图片' } : it))
          const updateItemStage = (stage) => setBatchItems(prev => prev.map(it => it.id === item.id ? { ...it, stage } : it))
          return processImageWithCanvas(item.preview, targetW, targetH, { contentType, smartSharpen, aiUpscale, aiDetailMode, reduceArtifacts, repairColorFringes, colorFringeStrength, faceAwareProtection, faceSkinStrength: faceSkinStrength / 100, deblur, autoLevels, vibrance, clahe, smartDenoise, denoiseStrength: denoiseStrength / 100, denoiseModel, edgeInterpolation, antiAlias, largeOutputSafeMode: aiOutputMode !== 'normal' }, format, cropOptions, updateItemStage)
      },
      onItemSuccess: (item, res, context) => {
        batchSuccessCount += 1
        const sizeKB = res.size < 1024 * 1024
          ? (res.size / 1024).toFixed(1) + ' KB'
          : (res.size / (1024 * 1024)).toFixed(1) + ' MB'

        setBatchItems(prev => prev.map(it => it.id === item.id ? {
          ...it,
            status: 'done',
            progress: 100,
            result: res.dataUrl,
            resultBlob: res.blob,
            resultDims: { w: res.width, h: res.height },
            resultSize: sizeKB,
            exportId: createExportId(),
            stage: '完成'
          } : it))
          trackEvent('batch_item_success', {
            ai: aiUpscale,
            aiDetailMode,
            format,
            outputWidth: res.width,
            outputHeight: res.height,
            inputWidth: item.origDims.w,
            inputHeight: item.origDims.h,
            batchSize: pending.length,
            scale: scaleMode === 'scale' ? String(scale) : 'custom',
            durationMs: Math.round(performance.now() - context.processingStartedAt),
          })
          void saveHistoryCandidate({
            sourceFile: item.file,
            sourcePreview: item.preview,
            sourceDims: item.origDims,
            outputDims: { w: res.width, h: res.height },
            mode: 'batch',
            sourceCropRect: cropEnabled && item.origDims
              ? getDefaultCropRect(item.origDims.w, item.origDims.h, cropPreset)
              : null,
          })
      },
      onItemError: (item, err, context) => {
          setBatchItems(prev => prev.map(it => it.id === item.id ? { ...it, status: 'error', progress: 0, error: getProcessErrorMessage(err), stage: '' } : it))
          trackEvent('batch_item_error', { ai: aiUpscale, inputWidth: item.origDims.w, inputHeight: item.origDims.h, batchSize: pending.length, errorCode: 'unknown', durationMs: context ? Math.round(performance.now() - context.processingStartedAt) : 0 })
      },
      onItemSettled: (item, context) => {
        void item
        if (context?.timer) clearInterval(context.timer)
      },
      })
    } finally {
      void runSettle(memberReservation, batchSuccessCount)
      batchCancelRef.current = false
      setBatchProcessing(false)
    }
  }

  // --- 单图下载 ---
  const handleDownload = () => {
    if (!result && !resultBlob) return
    const a = document.createElement('a')
    const ext = format === "jpeg" ? "jpg" : format === "webp" ? "webp" : "png"
    a.download = getOutputFileName(file?.name, ext, {
      preserveOriginalName: preserveOriginalFileName,
      suffix: `_${resultDims ? resultDims.w + 'x' + resultDims.h : 'result'}`,
    })
    const downloadUrl = resultBlob ? URL.createObjectURL(resultBlob) : result
    a.href = downloadUrl
    a.click()
    if (resultBlob) setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
    const exportId = singleExportIdRef.current || createExportId()
    singleExportIdRef.current = exportId
    trackEvent('download_success', { mode: 'single', format })
    trackEvent('exported_image', { mode: 'single', format, count: 1, eventId: `e_${exportId}-image` })
  }

  // --- 渲染文件名模板 ---
  const renderFileName = useCallback((item, index) => {
    const ext = format === "jpeg" ? "jpg" : format === "webp" ? "webp" : "png"
    const name = item.file.name.replace(/\.[^.]+$/, '')
    const scaleStr = item.origDims ? (item.resultDims.w / item.origDims.w).toFixed(1).replace(/\.0$/, '') : '1'
    if (preserveOriginalFileName) return name
    return fileNameTemplate
      .replace(/\{name\}/g, name)
      .replace(/\{w\}/g, item.resultDims.w)
      .replace(/\{h\}/g, item.resultDims.h)
      .replace(/\{ext\}/g, ext)
      .replace(/\{scale\}/g, scaleStr)
      .replace(/\{index\}/g, index + 1)
  }, [fileNameTemplate, format, preserveOriginalFileName])

  // --- 单图下载（批量用）---
  const downloadSingleResult = (item, index) => {
    if (!item.result && !item.resultBlob) return
    const a = document.createElement('a')
    const ext = format === "jpeg" ? "jpg" : format === "webp" ? "webp" : "png"
    a.download = preserveOriginalFileName
      ? getOutputFileName(item.file.name, ext, { preserveOriginalName: true })
      : `${renderFileName(item, index || 0)}.${ext}`
    const downloadUrl = item.resultBlob ? URL.createObjectURL(item.resultBlob) : item.result
    a.href = downloadUrl
    a.click()
    if (item.resultBlob) setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
    const exportId = item.exportId || `batch-${item.id}`
    trackEvent('download_success', { mode: 'batch_single', format })
    trackEvent('exported_image', { mode: 'batch_single', format, count: 1, eventId: `e_${exportId}-image` })
  }

  // --- 批量下载全部为 ZIP ---
  const downloadAllAsZip = useCallback(async () => {
    if (zipDownloadLockRef.current) return
    zipDownloadLockRef.current = true
    setZipDownloading(true)
    setZipError('')
    try {
    const doneItems = batchItems.filter(it => it.status === 'done' && (it.resultBlob || it.result))
    if (doneItems.length === 0) { setZipError('没有可下载的图片。'); return }

    const zipBlob = await createImageZipBlob(doneItems, {
      format,
      getFileName: (item, index) => renderFileName(item, index),
    })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(zipBlob)
    a.download = `tuscale_batch_${doneItems.length}images.zip`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(a.href)
    const signature = doneItems.map(item => item.exportId || item.id).join('|')
    if (batchExportRef.current.signature !== signature) {
      batchExportRef.current = { signature, id: createExportId() }
    }
    trackEvent('download_success', { mode: 'batch_zip', format })
    trackEvent('exported_image', {
      mode: 'batch_zip',
      format,
      count: doneItems.length,
      eventId: `e_${batchExportRef.current.id}-images`,
    })
    } catch(e) { setZipError(`ZIP 打包失败：${e.message}。可重试打包，或用每张图右下角按钮逐张下载，不重复扣分。`) }
    finally {
      zipDownloadLockRef.current = false
      setZipDownloading(false)
    }
  }, [batchItems, format, renderFileName])

  // --- 计算活跃状态 ---
 const pendingCount = batchItems.filter(it => it.status === 'pending' && it.preview && it.origDims).length
 const doneCount = batchItems.filter(it => it.status === 'done').length
  pendingCountRef.current = pendingCount
  doneCountRef.current = doneCount
  keyRefs.current = { batchMode, preview, processing, result, batchProcessing, handleBatchProcess, handleProcess, downloadAllAsZip, handleDownload }
  const compareDisplaySource = compareSource || preview
  const compareDisplayDims = compareSourceDims || sourceDimsForPreview || origDims
  const compareSourceLabel = cropEnabled ? '裁切后原图' : '原图'

  const handleCopyPageLink = useCallback(async () => {
    const url = window.location.href
    try {
      await navigator.clipboard.writeText(url)
      setShareNotice('页面链接已复制')
    } catch {
      setShareNotice('复制失败，可以手动复制浏览器地址栏链接')
    }
    setTimeout(() => setShareNotice(''), 2200)
  }, [])

  const historyOverlay = (
    <>
      {historyNotice && (
        <div role="status" className="fixed left-1/2 top-24 z-40 -translate-x-1/2 rounded-xl border border-indigo-200 bg-white px-4 py-2.5 text-sm font-medium text-indigo-700 shadow-lg">
          {historyNotice}
        </div>
      )}
      <HistoryPanel
        open={showHistory}
        preferences={historyPreferences}
        refreshToken={historyRefreshToken}
        onClose={() => setShowHistory(false)}
        onPreferencesChange={handleHistoryPreferencesChange}
        onRestore={restoreHistoryEntry}
      />
    </>
  )

  const pdfTaskStatus = pdfTask.parsing
    ? `PDF 后台解析 ${pdfTask.progress.pageCount ? `${pdfTask.progress.pageNumber}/${pdfTask.progress.pageCount} 页` : '准备中'}`
    : pdfTask.ocrRunning
      ? `${pdfTask.sourceType === 'images' ? '图片' : 'PDF'} 后台 OCR ${pdfTask.ocrProgress.pageCount ? `${Math.min(pdfTask.ocrProgress.completed + 1, pdfTask.ocrProgress.pageCount)}/${pdfTask.ocrProgress.pageCount}` : '准备中'}`
      : pdfTask.compression?.processing
        ? `${pdfTask.compression.kind.toUpperCase()} 后台压缩 ${Math.round(pdfTask.compression.progress.percent || 0)}%`
      : pdfTask.batchCompression?.processing
        ? `批量 PDF 后台压缩 ${Math.max(1, pdfTask.batchCompression.currentIndex + 1)}/${pdfTask.batchCompression.items.length} 份`
      : pdfTask.exporting
        ? 'PDF / 图片正在后台生成文件'
        : pdfTask.batchCompression?.items.some(item => item.status === 'done')
          ? `批量 PDF 压缩完成 · ${pdfTask.batchCompression.items.filter(item => item.status === 'done').length} 份可下载`
        : pdfTask.compression?.result
          ? `${pdfTask.compression.kind.toUpperCase()} 压缩完成 · 点击下载`
        : pdfTask.result
          ? pdfTask.sourceType === 'images'
            ? `批量图片处理完成 · ${pdfTask.result.pageCount} 张`
            : `PDF 处理完成 · ${pdfTask.result.pageCount} 页`
          : ''
  const pdfTaskIndicator = route !== '/pdf-tools' && pdfTaskStatus ? (
    <button type="button" onClick={() => navigate('/pdf-tools')}
      className="fixed bottom-5 right-5 z-50 flex max-w-[calc(100vw-2.5rem)] items-center gap-3 rounded-xl border border-indigo-200 bg-white px-4 py-3 text-left shadow-xl hover:bg-indigo-50">
      {pdfTask.parsing || pdfTask.ocrRunning || pdfTask.exporting
        ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-indigo-500" />
        : <CheckCircle className="h-5 w-5 shrink-0 text-emerald-500" />}
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-gray-800">{pdfTaskStatus}</span>
        <span className="block truncate text-xs text-gray-500">{pdfTask.batchCompression?.processing || pdfTask.batchCompression?.items.some(item => item.status === 'done') ? `${pdfTask.batchCompression.items.length} 份 PDF` : (pdfTask.compression?.processing || pdfTask.compression?.result) ? pdfTask.compression.file?.name : pdfTask.file?.name} · 点击查看</span>
      </span>
    </button>
  ) : null

  if (route === '/image-compress') return <>
    <FormatConverter navigate={navigate} preserveOriginalFileName={preserveOriginalFileName} setPreserveOriginalFileName={setPreserveOriginalFileName}
      historyEnabled={historyPreferences.enabled} onOpenHistory={() => setShowHistory(true)} />
    {historyOverlay}
    {pdfTaskIndicator}
  </>
  if (route === '/pdf-tools') return <>
    <Suspense fallback={<PageLoading label="正在加载 PDF 工具…" />}>
      <PdfExtractor navigate={navigate} historyEnabled={historyPreferences.enabled} onOpenHistory={() => setShowHistory(true)} />
    </Suspense>
    {historyOverlay}
  </>
  if (route === '/product-image') return <>
    <BackgroundTool navigate={navigate} preserveOriginalFileName={preserveOriginalFileName} setPreserveOriginalFileName={setPreserveOriginalFileName}
      historyEnabled={historyPreferences.enabled} onOpenHistory={() => setShowHistory(true)} />
    {historyOverlay}
    {pdfTaskIndicator}
  </>
  if (route === '/contact') return <>
    <ContactPage navigate={navigate} historyEnabled={historyPreferences.enabled} onOpenHistory={() => setShowHistory(true)} />
    {historyOverlay}
    {pdfTaskIndicator}
  </>
  if (route === '/login') return <>
    <LoginPage navigate={navigate} historyEnabled={historyPreferences.enabled} onOpenHistory={() => setShowHistory(true)} />
    {historyOverlay}
    {pdfTaskIndicator}
  </>
  if (route === '/member') return <>
    <MemberPage navigate={navigate} historyEnabled={historyPreferences.enabled} onOpenHistory={() => setShowHistory(true)} />
    {historyOverlay}
    {pdfTaskIndicator}
  </>

 return (
    <div className="min-h-screen bg-gray-50/80">
      {pdfTaskIndicator}
      <header className="bg-white border-b border-gray-100 px-4 sm:px-6 py-1 sticky top-0 z-10 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center gap-2 sm:gap-3">
          <img src="/logo.png" alt="TU Scale" className="h-9 w-auto shrink-0 sm:h-11 lg:h-12" />
          <div className="flex flex-col min-w-0 mr-auto justify-center">
            <p className="text-lg sm:text-xl font-bold tracking-tight truncate leading-tight" style={{ color: '#8040f0' }}>TU Scale · 图片放大工具</p>
            <p className="mt-2 text-xs sm:text-sm font-semibold text-gray-400 leading-none">图片本地处理，不上传服务器</p>
          </div>
          <ToolNavigation active="upscale" navigate={navigate} />
          <HistoryButton enabled={historyPreferences.enabled} onOpen={() => setShowHistory(true)} />
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-6 pb-24 space-y-6">
        <AnnouncementBar navigate={navigate} />

        {historyNotice && (
          <div role="status" className="fixed left-1/2 top-24 z-40 -translate-x-1/2 rounded-xl border border-indigo-200 bg-white px-4 py-2.5 text-sm font-medium text-indigo-700 shadow-lg">
            {historyNotice}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-bold tracking-tight text-gray-900">免费图片放大与批量处理</h1>
          <InterfaceModeSwitch value={interfaceMode} onChange={setInterfaceMode} />
        </div>

        <div className="flex sm:hidden flex-wrap gap-2">
          {['免费使用', '本地处理', '图片不上传', '支持批量', '图片压缩'].map(item => (
            <span key={item} className="px-2.5 py-1 rounded-lg bg-white border border-gray-200 text-xs font-semibold text-gray-500 shadow-sm">{item}</span>
          ))}
        </div>

        <section className="rounded-xl border border-indigo-100 bg-indigo-50/60 px-4 py-3">
          <p className="text-sm font-semibold text-indigo-800">新用户推荐从 2 倍开始，选择图片后保持默认设置即可处理</p>
          <p className="mt-1 text-xs leading-5 text-indigo-600">适合头像、照片、插画和网页配图；图片内容在浏览器本地处理，不上传服务器。匿名使用事件会发送到服务器，反馈内容仅在你提交反馈时发送。</p>
        </section>

        <section className="bg-white border border-gray-200 rounded-xl p-3">
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => setToolMode(false)}
              className={`py-2.5 rounded-lg text-sm font-semibold border transition-colors ${!batchMode ? 'bg-indigo-50 border-indigo-500 text-indigo-700' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}>
              单图处理
            </button>
            <button onClick={() => { if (!batchMode) trackUpscaleFeature('batch_processing'); setToolMode(true) }}
              className={`py-2.5 rounded-lg text-sm font-semibold border transition-colors ${batchMode ? 'bg-indigo-50 border-indigo-500 text-indigo-700' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}>
              批量处理
            </button>
          </div>
        </section>

        {/* ==================== 上传区 ==================== */}
        <section
          role={!batchMode && !preview && !inputDecoding ? 'button' : undefined}
          tabIndex={!batchMode && !preview && !inputDecoding ? 0 : undefined}
          aria-label={!batchMode && !preview && !inputDecoding ? '选择一张图片进行放大' : undefined}
          aria-busy={inputDecoding}
          className={`bg-white rounded-xl border border-dashed p-10 text-center transition-all shadow-sm ${
            batchMode ? 'border-indigo-200 hover:border-indigo-300 hover:bg-indigo-50/30' : 'border-indigo-100 hover:border-indigo-300 hover:bg-indigo-50/20 cursor-pointer'
          } ${
            dragOver ? 'border-indigo-400 bg-indigo-50/60 ring-4 ring-indigo-100' : ''
          }`}
          onClick={() => { if (!batchMode && !inputDecoding) fileRef.current?.click(); }}
          onKeyDown={(event) => {
            if (!batchMode && !preview && !inputDecoding && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault()
              fileRef.current?.click()
            }
          }}
          onDrop={handleDrop}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
        >
          <input ref={fileRef} type="file" accept="image/*,.avif,.heic,.heif" multiple={batchMode} disabled={inputDecoding} className="hidden"
            onChange={handleFileInputChange} />
          <input ref={folderRef} type="file" className="hidden"
            onChange={handleFolderUpload} />

          {batchMode ? (
            // --- 批量上传区 ---
            batchItems.length === 0 ? (
              <div className="text-gray-400 py-4">
                <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-purple-50 to-indigo-50 flex items-center justify-center border border-purple-100/50">
                  <FolderOpen className="w-8 h-8 text-indigo-400" />
                </div>
                <p className="text-sm font-medium text-gray-600">点击按钮选择图片，或拖拽图片到这里</p>
                <p className="text-xs mt-1 text-gray-400">支持多选 JPG &middot; PNG &middot; WebP &middot; HEIC/HEIF &middot; 全部使用统一设置放大</p>
                <p className="text-[10px] text-gray-300 mt-0.5">至少 5 张 &middot; 最多 {MAX_BATCH} 张 &middot; 支持选择文件夹</p>
                <div className="mt-3 flex items-center justify-center gap-2">
                  <button onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 rounded-lg text-xs font-medium transition-colors">
                    <Upload className="w-3.5 h-3.5" /> 选择文件
                  </button>
                  <button onClick={(e) => { e.stopPropagation(); handleFolderSelect(); }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-purple-50 border border-purple-200 text-purple-700 hover:bg-purple-100 rounded-lg text-xs font-medium transition-colors">
                    <FolderOpen className="w-3.5 h-3.5" /> 选择文件夹
                  </button>
                </div>
              </div>
            ) : (
              // 批量图片列表
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium text-gray-600">已选择 {batchItems.length} 张图片</p>
                  {!batchProcessing && (
                    <button onClick={(e) => { e.stopPropagation(); clearAllBatch() }}
                      className="text-xs text-red-500 hover:text-red-700 underline underline-offset-2">清空全部</button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 text-left">
                  {batchItems.map((item, idx) => (
                    <div key={item.id}
                      draggable={!batchProcessing && item.status === 'pending'}
                      onClick={(e) => e.stopPropagation()}
                      onDragStart={(e) => { e.dataTransfer.setData('text/plain', idx); e.currentTarget.classList.add('opacity-40') }}
                      onDragOver={(e) => { e.preventDefault(); setDragOverIdx(idx) }}
                      onDragLeave={() => setDragOverIdx(null)}
                      onDragEnd={(e) => { e.currentTarget.classList.remove('opacity-40'); setDragOverIdx(null) }}
                      onDrop={(e) => { e.preventDefault(); const from = parseInt(e.dataTransfer.getData('text/plain')); if (from !== idx) moveBatchItem(from, idx); setDragOverIdx(null) }}
                      className={`relative bg-gray-50 rounded-xl border overflow-hidden group transition-all ${
                        dragOverIdx === idx ? 'border-indigo-400 ring-2 ring-indigo-200' :
                        item.status === 'done' ? 'border-green-200 ring-1 ring-green-100' :
                        item.status === 'error' ? 'border-red-200' :
                        'border-gray-200'
                      }`}>
                      <div className="aspect-square bg-gray-100 relative">
                        {item.preview ? (
                          <img src={item.preview} alt={item.file.name} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-gray-300">
                            <Loader2 className="w-6 h-6 animate-spin" />
                          </div>
                        )}
                        {item.status === 'done' && (
                          <div className="absolute top-1.5 right-1.5 bg-green-500 text-white rounded-full p-0.5">
                            <CheckCircle className="w-3.5 h-3.5" />
                          </div>
                        )}
                        {item.status === 'error' && (
                          <div className="absolute top-1.5 right-1.5 bg-red-500 text-white rounded-full p-0.5">
                            <AlertCircle className="w-3.5 h-3.5" />
                          </div>
                        )}
                        {item.status === 'processing' && (
                          <div className="absolute inset-0 bg-black/30 flex items-center justify-center">
                            <Loader2 className="w-6 h-6 text-white animate-spin" />
                          </div>
                        )}
                      </div>
                      <div className="p-2">
                        <p className="text-[10px] text-gray-500 truncate">{item.file.name}</p>
                        {item.origDims && (
                          <p className="text-[9px] text-gray-400">{item.origDims.w}&times;{item.origDims.h} px</p>
                        )}
                        {item.resultSize && (
                          <p className="text-[9px] text-indigo-500">{item.resultDims.w}&times;{item.resultDims.h} &middot; {item.resultSize}</p>
                        )}
                          {item.status === 'processing' && (
                            <div className="mt-1 space-y-1">
                              <div className="h-1 bg-gray-200 rounded-full overflow-hidden">
                                <div className="h-full bg-indigo-500 rounded-full transition-all duration-300" style={{ width: `${item.progress}%` }} />
                              </div>
                              <p className="text-[9px] text-indigo-500 truncate">{item.stage || '处理中'}</p>
                            </div>
                        )}
                        {item.status === 'loading' && (
                          <p className="mt-1 text-[9px] text-indigo-500 truncate">{item.stage}</p>
                        )}
                        {item.status === 'error' && (
                          <p className="text-[9px] text-red-500 truncate">{item.error}</p>
                        )}
                      </div>
                      {!batchProcessing && item.status !== 'done' && item.status !== 'processing' && (
                        <button onClick={(e) => { e.stopPropagation(); removeBatchItem(item.id) }}
                          className="absolute top-1.5 left-1.5 w-5 h-5 bg-black/40 hover:bg-black/60 text-white rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                          <X className="w-3 h-3" />
                        </button>
                      )}
                      {item.status === 'done' && (
                        <button onClick={(e) => { e.stopPropagation(); downloadSingleResult(item, idx) }}
                          className="absolute bottom-2 right-2 w-7 h-7 bg-white/90 hover:bg-white shadow-sm border border-gray-200 rounded-lg flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-indigo-600 hover:text-indigo-700">
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )
          ) : (
            // --- 单图上传区 ---
            inputDecoding ? (
              <div className="py-8 text-indigo-600">
                <Loader2 className="mx-auto h-8 w-8 animate-spin" />
                <p className="mt-3 text-sm font-medium">正在本地读取 HEIC 图片</p>
                <p className="mt-1 text-xs text-gray-400">首次使用需要加载解码组件，大尺寸照片可能需要几秒。</p>
              </div>
            ) : preview ? (
              <div className="space-y-4">
                <div className="bg-gray-50 rounded-xl p-3 inline-block mx-auto">
                  <img src={preview} alt="原图" className="max-h-48 mx-auto rounded-lg object-contain shadow-sm" />
                </div>
                <div className="text-sm text-gray-500">
                  <p>{origDims.w}&times;{origDims.h} px &middot; {(file.size / 1024).toFixed(1)} KB</p>
                  <p className="text-xs text-gray-400 truncate max-w-md mx-auto">{file.name}</p>
                </div>
                <button onClick={handleRemove} className="text-xs text-red-500 hover:text-red-700 underline underline-offset-2">删除重选</button>
              </div>
            ) : (
              <div className="text-gray-400 py-4">
                <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-indigo-50 to-purple-50 flex items-center justify-center border border-indigo-100/50">
                  <Upload className="w-8 h-8 text-indigo-400" />
                </div>
                <p className="text-sm font-medium text-gray-600">点击选择图片，或拖拽图片到这里</p>
                <p className="text-xs mt-1 text-gray-400">支持 JPG &middot; PNG &middot; WebP &middot; HEIC/HEIF</p>
                <p className="mt-0.5 text-[10px] text-gray-300">HEIC 会在浏览器本地解码，图片不会上传服务器</p>
              </div>
            )
          )}
        </section>

        {!batchMode && !preview && !inputDecoding && error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
        )}

        {/* 批量上传提示 Toast */}
        {batchToast && (
          <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 bg-amber-50 border border-amber-200 text-amber-800 px-5 py-2.5 rounded-xl shadow-lg text-sm font-medium animate-fade-in">
            {batchToast}
          </div>
        )}

        {/* ==================== 裁切适配 ==================== */}
        {interfaceMode === 'basic' && !cropEnabled && (
          <button type="button" onClick={() => {
            setCropEnabled(true)
            trackUpscaleFeature('crop')
            if (origDims) setCropRect(getDefaultCropRect(origDims.w, origDims.h, cropPreset))
            resetResultState()
          }} className="flex w-full items-center justify-between rounded-xl border border-gray-200 bg-white px-5 py-4 text-left text-sm font-semibold text-gray-700 hover:border-indigo-200 hover:bg-indigo-50/30">
            <span className="inline-flex items-center gap-2"><Crop className="h-4 w-4 text-indigo-500" />需要裁切图片？</span>
            <span className="text-xs font-medium text-indigo-600">打开裁切</span>
          </button>
        )}
        {(interfaceMode === 'professional' || cropEnabled) && <section className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-semibold text-gray-800 text-sm flex items-center gap-2">
                <Crop className="w-4 h-4 text-indigo-500" />
                裁切适配
              </h2>
              <p className="text-xs text-gray-500 mt-1">
                {batchMode ? '批量模式会按同一比例统一裁切并导出。' : '单图模式可拖动裁切框，决定最终保留区域。'}
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-sm text-gray-600 cursor-pointer select-none">
              <input type="checkbox" checked={cropEnabled}
                onChange={(event) => {
                  const enabled = event.target.checked
                  setCropEnabled(enabled)
                  if (enabled) trackUpscaleFeature('crop')
                  if (enabled && origDims) setCropRect(getDefaultCropRect(origDims.w, origDims.h, cropPreset))
                  resetResultState()
                }}
                className="w-4 h-4 rounded border-gray-300 text-indigo-600" />
              开启裁切
            </label>
          </div>

          {cropEnabled && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {CROP_PRESETS.map(preset => (
                  <button key={preset.id} onClick={() => applyCropPreset(preset.id)}
                    className={`px-3 py-2 rounded-lg border text-left ${cropPreset === preset.id ? 'bg-indigo-50 border-indigo-500 text-indigo-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
                    <span className="block text-xs font-semibold">{preset.label}</span>
                    <span className="block text-[10px] text-gray-400">{preset.w && preset.h ? `${preset.w} × ${preset.h}` : '按选区比例'}</span>
                  </button>
                ))}
              </div>

              {!batchMode && preview && (
                <div ref={cropStageRef}
                  className="relative mx-auto max-w-xl rounded-xl overflow-hidden bg-gray-950/90 select-none touch-none"
                  onPointerDown={(event) => event.preventDefault()}>
                  <img src={preview} alt="裁切预览" className="block w-full h-auto opacity-80" draggable={false} />
                  <div className="absolute inset-0 pointer-events-none bg-black/10" />
                  <div
                    className="absolute border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.42)] cursor-move touch-none"
                    style={{
                      left: `${cropRect.x * 100}%`,
                      top: `${cropRect.y * 100}%`,
                      width: `${cropRect.w * 100}%`,
                      height: `${cropRect.h * 100}%`,
                    }}
                    onPointerDown={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      setCropDrag({ type: 'move', startX: event.clientX, startY: event.clientY, startRect: cropRect })
                    }}>
                    <div className="absolute inset-0 grid grid-cols-3 grid-rows-3 pointer-events-none">
                      {Array.from({ length: 9 }).map((_, index) => (
                        <div key={index} className="border border-white/30" />
                      ))}
                    </div>
                    <button type="button" aria-label="调整裁切区域"
                      className="absolute -right-2 -bottom-2 w-5 h-5 rounded-full bg-white border border-indigo-500 shadow cursor-nwse-resize"
                      onPointerDown={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        setCropDrag({ type: 'resize', startX: event.clientX, startY: event.clientY, startRect: cropRect })
                      }} />
                  </div>
                </div>
              )}

              {!batchMode && !preview && (
                <p className="text-xs text-gray-400">选择图片后可以拖拽选择裁切区域。</p>
              )}
              {batchMode && (
                <p className="text-xs leading-6 text-gray-500">批量裁切暂时使用居中构图，适合快速导出统一比例。需要逐张精修时，先用单图处理。</p>
              )}
            </>
          )}
        </section>}

        {/* ==================== 控制区 ==================== */}
        <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
          {interfaceMode === 'professional' ? <>
          {/* 模式切换 */}
          <div className="flex gap-2">
            {[{ value: 'scale', label: '\u6309\u500d\u6570\u653e\u5927', icon: ZoomIn },
              { value: 'target', label: '\u6309\u76ee\u6807\u5206\u8fa8\u7387', icon: Maximize2 }].map((opt) => (
              <button key={opt.value} onClick={() => setScaleMode(opt.value)}
                className={`flex-1 py-2.5 px-4 rounded-lg text-sm font-medium border flex items-center justify-center gap-2 ${
                  scaleMode === opt.value
                    ? 'bg-indigo-50 border-indigo-500 text-indigo-700'
                    : 'border-gray-200 text-gray-600 hover:border-gray-300'
                }`}>
                <opt.icon className="w-4 h-4" />{opt.label}
              </button>
            ))}
          </div>

          {/* 按倍数放大 */}
          {scaleMode === 'scale' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-600">{'\u653e\u5927\u500d\u6570'}</span>
                <div className="flex items-center gap-2">
                  <input type="number" min="1" max="20" step="0.5" value={scale}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value)
                      if (!isNaN(v) && v >= 1 && v <= 20) setScale(v)
                    }}
                    className="w-20 px-3 py-1.5 rounded-lg border border-gray-200 text-sm text-center font-bold text-indigo-700 focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500" />
                  <span className="text-sm font-bold text-indigo-700">x</span>
                </div>
              </div>
              <input type="range" min="1" max="20" step="0.5" value={scale}
                onChange={(e) => setScale(parseFloat(e.target.value))}
                className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-indigo-600" />
              <div className="flex justify-between text-xs text-gray-400 px-0.5 select-none">
                <span>1x</span><span>5x</span><span>10x</span><span>15x</span><span>20x</span>
              </div>

              <p className="text-xs leading-5 text-gray-500">
                {scale === 1 ? '1x 只增强画质，不增加图片尺寸；需要真正放大时建议选择 2x 或更高。' : '推荐从 2x 开始；倍数越高，处理时间和内存占用越大。'}
              </p>

              {!batchMode && expectedOutput && (
                <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-xs text-indigo-700">
                  预计导出 <strong>{expectedOutput.w}&times;{expectedOutput.h} px</strong>
                  {cropEnabled && activeCropRatio && <span className="text-indigo-500"> · 裁切比例 {formatRatio(activeCropRatio)}</span>}
                </div>
              )}

              {!batchMode && origDims && maxScale < 20 && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs leading-relaxed">
                  <p className="text-amber-700">当前处理尺寸 {sourceDimsForPreview.w}&times;{sourceDimsForPreview.h} px，输出长边上限 10000 px</p>
                  <p className="text-amber-600">有效最大倍数约为 <strong>{maxScale}x</strong>，超过后会按上限等比缩小输出</p>
                </div>
              )}
                {!batchMode && expectedOutput && expectedOutput.capped && (
                  <p className="text-xs text-amber-600">* 已超过上限，实际输出会按 10000 px 长边等比缩小，不会额外裁切画面</p>
                )}
                {!batchMode && processEstimate?.warnings.map((warning) => (
                  <p key={warning} className="text-xs text-amber-600">* {warning}</p>
                ))}
              </div>
            )}

          {/* 按目标分辨率 */}
          {scaleMode === 'target' && (
            <>
              <div className="flex gap-2">
                <button onClick={() => setTargetMode('preset')}
                  className={`px-4 py-2 rounded-lg text-xs font-medium border ${targetMode === 'preset' ? 'bg-indigo-50 border-indigo-500 text-indigo-700' : 'border-gray-200 text-gray-600'}`}>清晰度等级</button>
                <button onClick={() => setTargetMode('custom')}
                  className={`px-4 py-2 rounded-lg text-xs font-medium border ${targetMode === 'custom' ? 'bg-indigo-50 border-indigo-500 text-indigo-700' : 'border-gray-200 text-gray-600'}`}>{'\u81ea\u5b9a\u4e49'}</button>
              </div>
              {targetMode === 'preset' ? (
                <div className="grid grid-cols-2 gap-2">
                  {QUALITY_PRESETS.map((opt, i) => {
                    const displayDims = origDims ? previewTargetPreset(opt) : null
                    return (
                      <button key={i} onClick={() => setTargetIdx(i)}
                        className={`py-3 px-4 rounded-lg text-sm border text-left ${targetIdx === i ? 'bg-indigo-50 border-indigo-500' : 'border-gray-200'}`}>
                        <div className={`font-bold ${targetIdx === i ? 'text-indigo-700' : 'text-gray-700'}`}>{opt.label}</div>
                        <div className={`text-xs ${targetIdx === i ? 'text-indigo-500' : 'text-gray-400'}`}>
                          {displayDims ? `${displayDims.w}×${displayDims.h} · ` : '选择图片后按原图比例计算 · '}长边 {opt.edge} px
                        </div>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex gap-3 items-end">
                    <div className="flex-1">
                      <label className="text-xs text-gray-500 mb-1 block">{'\u5bbd\u5ea6'} (px)</label>
                      <input type="number" min="1" max="10000" value={customW}
                        onChange={(e) => handleCustomWidthChange(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500" />
                    </div>
                    <div className="text-gray-400 pb-2 font-mono">&times;</div>
                    <div className="flex-1">
                      <label className="text-xs text-gray-500 mb-1 block">{'\u9ad8\u5ea6'} (px)</label>
                      <input type="number" min="1" max="10000" value={customH}
                        onChange={(e) => handleCustomHeightChange(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500" />
                    </div>
                  </div>
                  {activeOutputRatio && (
                    <p className="text-xs text-indigo-600">已按当前比例 {formatRatio(activeOutputRatio)} 联动宽高，修改一个数值会自动同步另一个数值。</p>
                  )}
                </div>
              )}
              {!batchMode && expectedOutput && (
                <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-xs text-indigo-700">
                  预计导出 <strong>{expectedOutput.w}&times;{expectedOutput.h} px</strong>
                  {activeCropRatio && <span className="text-indigo-500"> · 裁切比例 {formatRatio(activeCropRatio)}</span>}
                </div>
              )}
            </>
          )}
          </> : (
            <section className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-gray-800">选择放大程度</h2>
                <p className="mt-1 text-xs leading-5 text-gray-400">推荐从 2 倍开始，原图较小时可以选择 4 倍。</p>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { value: 1, label: '保持尺寸', note: '只增强画质' },
                  { value: 2, label: '放大 2 倍', note: '日常推荐' },
                  { value: 4, label: '放大 4 倍', note: '适合小图' },
                ].map(option => (
                  <button key={option.value} type="button" onClick={() => { setScaleMode('scale'); setScale(option.value) }}
                    className={`rounded-xl border px-3 py-3 text-left ${scaleMode === 'scale' && scale === option.value ? 'border-indigo-400 bg-indigo-50 text-indigo-800' : 'border-gray-200 text-gray-600 hover:border-indigo-200'}`}>
                    <span className="block text-sm font-semibold">{option.label}</span>
                    <span className="mt-1 block text-[11px] text-gray-400">{option.note}</span>
                  </button>
                ))}
              </div>
              {!batchMode && expectedOutput && (
                <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-xs text-indigo-700">
                  预计导出 <strong>{expectedOutput.w}&times;{expectedOutput.h} px</strong>
                </div>
              )}
              <div>
                <h2 className="text-sm font-semibold text-gray-800">处理方式</h2>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setAiUpscale(false)}
                    className={`rounded-xl border px-4 py-3 text-left ${!aiUpscale ? 'border-indigo-400 bg-indigo-50 text-indigo-800' : 'border-gray-200 text-gray-600 hover:border-indigo-200'}`}>
                    <span className="block text-sm font-semibold">快速处理</span>
                    <span className="mt-1 block text-[11px] text-gray-400">适合大多数清晰图片</span>
                  </button>
                  <button type="button" onClick={() => {
                    setAiUpscale(true)
                    trackEvent('ai_enabled')
                    trackUpscaleFeature('ai_upscale')
                  }} className={`rounded-xl border px-4 py-3 text-left ${aiUpscale ? 'border-indigo-400 bg-indigo-50 text-indigo-800' : 'border-gray-200 text-gray-600 hover:border-indigo-200'}`}>
                    <span className="block text-sm font-semibold">AI 清晰</span>
                    <span className="mt-1 block text-[11px] text-gray-400">处理更慢，适合插画和头像</span>
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* 内容类型 */}
          <section className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="mb-3">
              <h2 className="text-sm font-semibold text-gray-800">内容类型</h2>
              <p className="mt-1 text-xs leading-5 text-gray-400">选择处理重点，不会改变输出尺寸和格式。</p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button type="button" onClick={() => setContentType('photo')} aria-pressed={contentType === 'photo'}
                className={`rounded-xl border px-4 py-3 text-left transition-colors ${contentType === 'photo' ? 'border-indigo-400 bg-indigo-50 text-indigo-800' : 'border-gray-200 bg-white text-gray-600 hover:border-indigo-200 hover:bg-indigo-50/30'}`}>
                <span className="block text-sm font-semibold">照片/图片</span>
                <span className="mt-1 block text-[11px] leading-5 text-gray-500">保持照片、插画和商品图的颜色、光影、纹理与自然观感。</span>
              </button>
              <button type="button" onClick={() => { if (contentType !== 'text') trackUpscaleFeature('text_mode'); setContentType('text') }} aria-pressed={contentType === 'text'}
                className={`rounded-xl border px-4 py-3 text-left transition-colors ${contentType === 'text' ? 'border-indigo-400 bg-indigo-50 text-indigo-800' : 'border-gray-200 bg-white text-gray-600 hover:border-indigo-200 hover:bg-indigo-50/30'}`}>
                <span className="block text-sm font-semibold">文字/截图</span>
                <span className="mt-1 block text-[11px] leading-5 text-gray-500">清理截图压缩噪点和扫描灰底，并强化文字边缘、黑白对比与可读性。</span>
              </button>
            </div>
            {contentType === 'text' && (
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-700">
                适合文档、表格、聊天记录和网页截图。建议优先导出 PNG；如果文字过硬，可关闭智能锐化或降低锐化强度。已经完全糊成一团的文字无法准确恢复原本不存在的笔画。
              </div>
            )}
          </section>

          {/* 格式 & 选项 */}
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center gap-3">
                <span className="text-sm text-gray-500">{'\u683c\u5f0f'}</span>
                <div className="flex gap-1">
                  {FORMAT_OPTIONS.map((opt) => (
                    <span key={opt.value} className="relative group">
                      <button type="button"
                        onClick={() => setFormat(opt.value)}
                        aria-label={`${opt.label}：${opt.tip}`}
                        className={`px-3 py-1 rounded-md text-xs font-medium border ${
                          format === opt.value
                            ? 'bg-indigo-50 border-indigo-400 text-indigo-700'
                            : 'border-gray-200 text-gray-500 hover:border-gray-300'
                        }`}>{opt.label}</button>
                      <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 hidden w-56 -translate-x-1/2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-left text-[11px] leading-5 text-gray-600 shadow-lg group-hover:block group-focus-within:block">
                        {opt.tip}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
              {interfaceMode === 'professional' && <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
                  <input type="checkbox" checked={preserveOriginalFileName}
                    onChange={(e) => setPreserveOriginalFileName(e.target.checked)}
                    className="w-3 h-3 rounded border-gray-300 text-indigo-500" />
                  保留原文件名
                </label>
                <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
                  <input type="checkbox" checked={keepRatio && !cropEnabled} disabled={cropEnabled}
                    onChange={(e) => setKeepRatio(e.target.checked)}
                    className="w-3 h-3 rounded border-gray-300 text-indigo-500" />
                  {cropEnabled ? '按裁切比例输出' : '\u4fdd\u6301\u6bd4\u4f8b'}
                </label>
                <button onClick={handleSmartDetect}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100 transition-colors">
                  {'\uD83D\uDD0D'}{'\u667a\u80fd\u68c0\u6d4b'}
                </button>
              </div>}
            </div>

            {interfaceMode === 'professional' && <div className="bg-gray-50/60 border border-gray-100 rounded-xl p-4 space-y-3">
              <div>
                <div className='text-xs font-medium text-gray-500 mb-2'>{'\u9510\u5316'}</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1.5">
                  <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
                    <input type="checkbox" checked={smartSharpen}
                      onChange={(e) => { const enabled = e.target.checked; setSmartSharpen(enabled); if (enabled) trackUpscaleFeature('smart_sharpen') }}
                      className="w-3 h-3 rounded border-gray-300 text-indigo-500" />
                    <Sparkles className="w-3 h-3 text-amber-400" />{'\u667a\u80fd\u9510\u5316'}
                  </label>
                  {smartSharpen && (
                    <div className="flex items-center gap-2 col-span-2 sm:col-span-3">
                      <span className="text-[10px] text-gray-400 whitespace-nowrap">{'\u5f3a\u5ea6'}</span>
                      <input type="range" min="0.3" max="3.0" step="0.1" value={sharpenAmount}
                        onChange={(e) => setSharpenAmount(parseFloat(e.target.value))}
                        className="w-20 sm:w-32 h-1.5 accent-indigo-500 cursor-pointer" />
                      <span className="text-[10px] text-gray-500 w-6 text-right">{sharpenAmount.toFixed(1)}</span>
                    </div>
                  )}
                </div>
                {smartSharpen && (
                  <p className="mt-2 text-[11px] leading-5 text-gray-400">
                    {smartDenoise
                      ? '开启后会在降噪结果中选择性恢复树皮、毛发和轮廓等真实细节；不会重新锐化平坦暗部和彩色噪点。'
                      : '人像建议 0.3–0.5，普通照片 0.5–0.8，插画/文字 0.8–1.4。高倍放大建议从低强度开始。'}
                  </p>
                )}
              </div>

              {contentType === 'photo' && (
                <div className="border-t border-gray-100 pt-3">
                  <div className="text-xs font-medium text-gray-500 mb-2">放大前净化</div>
                  <p className="mb-2 text-[11px] leading-5 text-amber-700">
                    按问题选择对应功能；普通日间照片建议保持关闭，避免不必要地削弱纹理。
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                  <label className="flex items-start gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-[11px] text-gray-600 cursor-pointer select-none">
                    <input type="checkbox" checked={reduceArtifacts}
                      onChange={(e) => { const enabled = e.target.checked; setReduceArtifacts(enabled); if (enabled) trackUpscaleFeature('artifact_reduction') }}
                      className="mt-0.5 h-3 w-3 rounded border-gray-300 text-indigo-500" />
                    <span><strong className="font-semibold text-gray-700">减少色块/伪影</strong><span className="mt-0.5 block leading-4 text-gray-400">放大前减轻 JPEG 压缩色块和细小噪声。</span></span>
                  </label>
                    <label className="flex items-start gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-[11px] text-gray-600 cursor-pointer select-none">
                      <input type="checkbox" checked={smartDenoise}
                        onChange={(e) => { const enabled = e.target.checked; setSmartDenoise(enabled); if (enabled) trackUpscaleFeature('smart_denoise') }}
                        className="mt-0.5 h-3 w-3 rounded border-gray-300 text-indigo-500" />
                      <span><strong className="font-semibold text-gray-700">智能降噪（夜景 / 高 ISO）</strong><span className="mt-0.5 block leading-4 text-gray-400">优先减少彩色噪点，降低亮度平滑，并自动恢复树皮、毛发等真实边缘。</span></span>
                    </label>
                    <label className="flex items-start gap-2 rounded-lg border border-indigo-100 bg-indigo-50/40 px-3 py-2 text-[11px] text-gray-600 cursor-pointer select-none">
                      <input type="checkbox" checked={faceAwareProtection}
                        onChange={(e) => { const enabled = e.target.checked; setFaceAwareProtection(enabled); if (enabled) trackUpscaleFeature('face_protection') }}
                        className="mt-0.5 h-3 w-3 rounded border-gray-300 text-indigo-500" />
                      <span><strong className="font-semibold text-indigo-700">人脸智能保护</strong><span className="mt-0.5 block leading-4 text-gray-400">单独控制是否加载本地人脸模型。开启后保护五官线条，并把净化重点放在皮肤区域；关闭后使用普通全图处理。</span></span>
                    </label>
                  </div>
                  {smartDenoise && (
                    <div className="mt-2 rounded-lg border border-gray-200 bg-white px-3 py-2.5">
                      {canUseDesktopAiService() && (
                        <div className="mb-3">
                          <div className="mb-1.5 flex items-center justify-between gap-3">
                            <span className="text-[11px] font-semibold text-gray-700">本地模型 A/B</span>
                            <span className="text-[9px] font-medium text-indigo-500">仅本机可用</span>
                          </div>
                          <div className="grid grid-cols-2 gap-1 rounded-lg border border-gray-200 bg-gray-50 p-1" role="group" aria-label="本地降噪模型">
                            {[
                              { value: 'scunet', label: 'SCUNet', tip: '真实噪声' },
                              { value: 'drunet', label: 'DRUNet', tip: '可调噪声级' },
                            ].map(option => (
                              <button
                                key={option.value}
                                type="button"
                                aria-pressed={denoiseModel === option.value}
                                onClick={() => setDenoiseModel(option.value)}
                                className={`rounded-md px-2 py-1.5 text-[10px] font-medium transition-colors ${denoiseModel === option.value
                                  ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-indigo-200'
                                  : 'text-gray-500 hover:text-gray-700'}`}
                              >
                                <span className="block text-[11px] font-semibold">{option.label}</span>
                                <span className="block text-[9px] font-normal text-gray-400">{option.tip}</span>
                              </button>
                            ))}
                          </div>
                          <p className="mt-1.5 text-[10px] leading-4 text-gray-400">两种模型使用同一强度和输出尺寸，方便直接比较；图片只在本机处理。</p>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-3">
                        <label htmlFor="night-denoise-strength" className="text-[11px] font-semibold text-gray-700">降噪强度</label>
                        <span className="text-[10px] font-medium text-indigo-600">
                          {denoiseStrength}% · {denoiseStrength < 55 ? '轻度' : denoiseStrength <= 80 ? '标准' : '加强'}
                        </span>
                      </div>
                      <input id="night-denoise-strength" type="range" min="35" max="100" step="5" value={denoiseStrength}
                        aria-label="夜景降噪强度"
                        onChange={(e) => setDenoiseStrength(Number(e.target.value))}
                        className="mt-2 h-1.5 w-full accent-indigo-500 cursor-pointer" />
                      <div className="mt-1 flex justify-between text-[9px] text-gray-400"><span>保留更多细节</span><span>减少更多颗粒</span></div>
                      <p className="mt-1.5 text-[10px] leading-4 text-gray-400">低于 60% 使用单轮处理；标准和加强档使用两轮处理。默认 75% 适合夜景和高 ISO，加强档可能削弱细小纹理。</p>
                    </div>
                  )}
                  {faceAwareProtection && (
                  <div className="mt-2 rounded-lg border border-gray-200 bg-white px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="face-skin-strength" className="text-[11px] font-semibold text-gray-700">皮肤净化程度</label>
                      <span className="text-[10px] font-medium text-indigo-600">
                        {faceSkinStrength}% · {faceSkinStrength <= 35 ? '保守' : faceSkinStrength <= 70 ? '平衡' : '加强'}
                      </span>
                    </div>
                    <input id="face-skin-strength" type="range" min="0" max="100" step="5" value={faceSkinStrength}
                      aria-label="皮肤净化程度"
                      disabled={!reduceArtifacts && !smartDenoise}
                      onChange={(e) => setFaceSkinStrength(Number(e.target.value))}
                      className="mt-2 h-1.5 w-full accent-indigo-500 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40" />
                    <div className="mt-1 flex justify-between text-[9px] text-gray-400"><span>更多保留肤质</span><span>更强净化皮肤</span></div>
                    <p className="mt-1.5 text-[10px] leading-4 text-gray-400">
                      {!reduceArtifacts && !smartDenoise
                        ? '请先开启“减少色块/伪影”或“智能降噪”，滑杆才会参与处理。'
                        : '低程度优先保留肤质，高程度加强皮肤区域净化并降低重复锐化；五官线条仍保持清晰。'}
                    </p>
                  </div>
                )}
                </div>
              )}

              {!batchMode && contentType === 'photo' && (
                <div className="border-t border-gray-100 pt-3">
                  <label className="flex items-start gap-2 rounded-lg border border-indigo-100 bg-indigo-50/40 px-3 py-2.5 text-[11px] text-gray-600 cursor-pointer select-none">
                    <input type="checkbox" checked={localizedChromaMoire}
                      onChange={(event) => { const enabled = event.target.checked; setLocalizedChromaMoire(enabled); if (enabled) trackUpscaleFeature('moire_repair') }}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-gray-300 text-indigo-500" />
                    <span>
                      <strong className="font-semibold text-indigo-700">彩色摩尔纹修复</strong><BetaBadge />
                      <span className="mt-0.5 block leading-5 text-gray-500">手动涂抹需要处理的织物区域，修复彩色杂色与局部周期波纹，并尽量保留原始亮度和针织纹理。</span>
                    </span>
                  </label>

                  {localizedChromaMoire && (
                    <>
                      {preview && origDims ? (
                        <MoireMaskEditor
                          imageUrl={preview}
                          imageWidth={origDims.w}
                          imageHeight={origDims.h}
                          maskCanvasRef={localizedMoireMaskCanvasRef}
                          onMaskChange={handleLocalizedMoireMaskChange}
                        />
                      ) : (
                        <p className="mt-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-[11px] text-gray-500">
                          选择单张照片后，可以在原图上涂抹需要修复的彩色摩尔纹区域。
                        </p>
                      )}
                      {preview && !hasLocalizedMoireMask && (
                        <p className="mt-2 text-[10px] leading-4 text-amber-700">请先在图片上涂抹至少一个处理区域，再开始放大。</p>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="border-t border-gray-100 pt-3">
                <div className='text-xs font-medium text-gray-500 mb-2'>{'\u8272\u5f69/\u5bf9\u6bd4\u5ea6'}</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5">
                  <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
                    <input type="checkbox" checked={autoLevels}
                      onChange={(e) => { const enabled = e.target.checked; setAutoLevels(enabled); if (enabled) trackUpscaleFeature('auto_levels') }}
                      className="w-3 h-3 rounded border-gray-300 text-indigo-500" />
                    {'\u81ea\u52a8\u8272\u9636'}
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
                    <input type="checkbox" checked={vibrance}
                      onChange={(e) => { const enabled = e.target.checked; setVibrance(enabled); if (enabled) trackUpscaleFeature('natural_saturation') }}
                      className="w-3 h-3 rounded border-gray-300 text-indigo-500" />
                    {'\u81ea\u7136\u9971\u548c\u5ea6'}
                  </label>

                </div>
              </div>

              <div className="border-t border-gray-100 pt-3">
                <div className='text-xs font-medium text-gray-500 mb-2'>{'\u653e\u5927\u7b97\u6cd5'}</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5">
                  <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
                    <input type="checkbox" checked={aiUpscale}
                      onChange={(e) => {
                        const enabled = e.target.checked
                        setAiUpscale(enabled)
                        if (enabled) {
                          trackEvent('ai_enabled')
                          trackUpscaleFeature('ai_upscale')
                        }
                      }}
                      className="w-3 h-3 rounded border-gray-300 text-indigo-500" />
                    AI{'\u653e\u5927'}
                    <BetaBadge />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none">
                    <input type="checkbox" checked={antiAlias}
                      onChange={(e) => { const enabled = e.target.checked; setAntiAlias(enabled); if (enabled) trackUpscaleFeature('anti_alias') }}
                      className="w-3 h-3 rounded border-gray-300 text-indigo-500" />
                    {'\u6297\u952f\u9f7f'}
                  </label>
                </div>
                  {aiUpscale && (
                    <div className="mt-2 space-y-2">
                      <div className="inline-grid grid-cols-2 gap-1 rounded-lg border border-gray-200 bg-white p-1">
                        {[
                          ['preserve', '保色'],
                          ['strong', '强细节'],
                        ].map(([id, label]) => (
                          <button key={id} type="button" onClick={() => setAiDetailMode(id)}
                            className={`px-3 py-1.5 rounded-md text-[11px] font-semibold ${aiDetailMode === id ? 'bg-indigo-50 text-indigo-700' : 'text-gray-500 hover:bg-gray-50'}`}>
                            {label}
                          </button>
                        ))}
                      </div>
                      <p className="text-[11px] leading-5 text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
                        {contentType === 'text'
                          ? aiModelLoading
                            ? '正在下载并加载浏览器端 AI 模型，首次使用可能需要数秒。AI 不识别文字，请在完成后检查笔画。'
                            : 'AI 放大只重建像素，不识别文字内容。清晰小字通常无需开启；模糊文字可以尝试，但可能改变原有笔画。'
                          : aiModelLoading
                            ? '正在下载并加载浏览器端 AI 模型，首次使用可能需要数秒。'
                            : aiModelReady
                              ? getAiBackendLabel(getModelStatus())
                              : 'AI 放大会下载模型到浏览器运行，图片内容不上传服务器。'}
                      </p>
                      <p className="text-[10px] leading-4 text-gray-400">
                        当前设备输入上限：长边 {aiInputLimits.edge} px、约 {formatMegapixels(aiInputLimits.pixels)}。
                        {!aiInputLimits.mobile && ' 超过 2048 px 时会自动分块顺序处理；32 MP 以上自动启用大图安全模式，最高 80 MP。'}
                      </p>
                    </div>
                  )}
                  {!batchMode && processEstimate?.blockReason && (
                    <p className="mt-2 text-[11px] leading-5 text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
                      {processEstimate.blockReason}
                    </p>
                  )}
                </div>
                {contentType === 'photo' && (
                  <div className="mt-3 border-t border-gray-100 pt-3">
                    <div className="text-xs font-medium text-gray-500 mb-2">放大后修复</div>
                    <label className="flex items-start gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-[11px] text-gray-600 cursor-pointer select-none">
                      <input type="checkbox" checked={repairColorFringes}
                        disabled={!aiUpscale}
                        onChange={(e) => { const enabled = e.target.checked; setRepairColorFringes(enabled); if (enabled) trackUpscaleFeature('color_fringe_repair') }}
                        className="mt-0.5 h-3 w-3 rounded border-gray-300 text-indigo-500 disabled:cursor-not-allowed disabled:opacity-40" />
                      <span><strong className="font-semibold text-gray-700">修复放大色边</strong><BetaBadge /><span className="mt-0.5 block leading-4 text-gray-400">仅校正 AI 放大后高反差边缘的异常色块，保留亮度与纹理。</span></span>
                    </label>
                    {aiUpscale && repairColorFringes && (
                      <div className="mt-2">
                        <div className="inline-grid grid-cols-3 gap-1 rounded-lg border border-gray-200 bg-white p-1">
                          {[
                            ['light', '轻度'],
                            ['standard', '标准'],
                            ['strong', '加强'],
                          ].map(([id, label]) => (
                            <button key={id} type="button" onClick={() => setColorFringeStrength(id)}
                              className={`px-3 py-1.5 rounded-md text-[11px] font-semibold ${colorFringeStrength === id ? 'bg-indigo-50 text-indigo-700' : 'text-gray-500 hover:bg-gray-50'}`}>
                              {label}
                            </button>
                          ))}
                        </div>
                        <p className="mt-1.5 text-[10px] leading-4 text-gray-400">只适用于 AI 放大；若边缘本身带有刻意的彩色描边，请先从轻度或标准开始。</p>
                      </div>
                    )}
                    {!aiUpscale && (
                      <p className="mt-1.5 text-[10px] leading-4 text-gray-400">开启 AI 放大后可用。它在放大完成后执行，因此不会磨平原图纹理。</p>
                    )}
                  </div>
                )}
              </div>}
          </div>
          {/* 提交按钮 */}
          {!batchMode && (
            <>
                {processing && (
                  <div className="space-y-1">
                  <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden">
                    <div className="h-full bg-gradient-to-r from-indigo-500 to-purple-500 rounded-full transition-all duration-300 ease-out"
                      style={{ width: `${progress}%` }} />
                  </div>
                    <div className="flex justify-between text-[10px] text-gray-400 px-0.5">
                      <span>{'\u89e3\u6790'}</span><span>{'\u653e\u5927'}</span><span>{'\u9510\u5316'}</span><span>{'\u8f93\u51fa'}</span>
                    </div>
                    <div className="text-[11px] text-indigo-600 font-medium">{processStage || '准备处理'} · 进度为估算，大图或 AI 模式可能需要较长时间，请不要关闭页面</div>
                  </div>
                )}

                {!processing && processEstimate?.warnings.length > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs leading-relaxed text-amber-700">
                    {processEstimate.warnings[0]}
                  </div>
                )}

                {preview && <MemberCostHint kind="single" count={1} refreshKey={processing ? 'busy' : (result ? 'done' : 'idle')} />}
                {!batchMode && settleNoticeEl}
                <button onClick={handleProcess}
                  disabled={!preview || processing || !!processEstimate?.blockReason ||
                    (localizedChromaMoire && !hasLocalizedMoireMask)}
                  className="w-full py-3 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:bg-indigo-300 text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors">
                {processing ? <><Loader2 className="w-4 h-4 animate-spin" /> {'\u5904\u7406\u4e2d...'}</> : <><ZoomIn className="w-4 h-4" /> {'\u5f00\u59cb\u653e\u5927'}</>}
              </button>

              {error && preview && <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">{error}</div>}
            </>
          )}

          {batchMode && (
            <>
              {pendingCount > 0 && <MemberCostHint kind="batch" count={pendingCount} refreshKey={batchProcessing ? 'busy' : `${pendingCount}-${doneCount}`} />}
              {settleNoticeEl}
              <button onClick={handleBatchProcess}
                disabled={pendingCount === 0 || batchProcessing}
                className="w-full py-3 bg-purple-600 hover:bg-purple-700 active:bg-purple-800 disabled:bg-purple-300 text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors">
                {batchProcessing ? (
                  <><Loader2 className="w-4 h-4 animate-spin" /> {'\u6279\u91cf\u5904\u7406\u4e2d...'}</>
                ) : (
                  <><ZoomIn className="w-4 h-4" /> {'\u6279\u91cf\u653e\u5927'}<strong className="ml-1">({pendingCount}{'\u5f20'})</strong></>
                )}
              </button>
              {(doneCount > 0 || batchItems.some(it => it.status === 'error')) && (
                <div className="flex items-center justify-between text-xs text-gray-500">
                  <span>{'\u5df2\u5b8c\u6210'} {doneCount}/{batchItems.length} {'\u5f20'}</span>

                </div>
              )}
            </>
          )}
        </div>

        {/* ==================== 单图 - 前后对比 ==================== */}
        {!batchMode && result && compareDisplaySource && compareDisplayDims && (
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between flex-wrap gap-2">
              <h3 className="font-semibold text-gray-800 text-sm flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-indigo-500" />
                {'\u524d\u540e\u7ec6\u8282\u5bf9\u6bd4'}
              </h3>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] text-gray-400 cursor-pointer select-none hover:text-gray-600 transition-colors">
                  <input type="checkbox" checked={syncedScroll}
                    onChange={(e) => setSyncedScroll(e.target.checked)}
                    className="w-3 h-3 rounded border-gray-300 text-indigo-500" />
                  {'\u8054\u52a8\u6eda\u52a8'}
                </label>
                <span className="text-[11px] text-gray-400">{'\u540c\u6b65\u7f29\u653e'}</span>
                <input type="range" min="1" max="8" step="0.5" value={compareZoom}
                  onChange={(e) => setCompareZoom(parseFloat(e.target.value))}
                  className="w-24 h-1.5" />
                <span className="text-xs font-mono text-indigo-600 w-10 text-right tabular-nums">{compareZoom}x</span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-gray-100">
              <div className="p-4">
                <div className="flex items-center gap-2 mb-2.5">
                  <span className="text-xs font-semibold text-gray-700 bg-gray-100 px-2 py-0.5 rounded">{compareSourceLabel}</span>
                  <span className="text-[10px] text-gray-400">{compareDisplayDims.w}&times;{compareDisplayDims.h} px</span>
                </div>
                <div ref={leftScrollRef}
                  onScroll={() => { if (syncingRef.current || !syncedScroll) return; syncingRef.current = true; const s = leftScrollRef.current, t = rightScrollRef.current; if (s && t) { const pctX = s.scrollWidth > s.clientWidth ? s.scrollLeft / (s.scrollWidth - s.clientWidth) : 0; const pctY = s.scrollHeight > s.clientHeight ? s.scrollTop / (s.scrollHeight - s.clientHeight) : 0; if (t.scrollWidth > t.clientWidth) t.scrollLeft = pctX * (t.scrollWidth - t.clientWidth); if (t.scrollHeight > t.clientHeight) t.scrollTop = pctY * (t.scrollHeight - t.clientHeight); } requestAnimationFrame(() => { syncingRef.current = false; }); }}
                  className="overflow-auto max-h-72 bg-gray-50 rounded-lg border border-gray-100 cursor-pointer hover:border-indigo-200 transition-colors"
                  onClick={() => { setModalMode('compare'); setShowModal(true); }}>
                  <img src={compareDisplaySource} alt={compareSourceLabel} style={{ transform: `scale(${compareZoom})`, transformOrigin: 'top left', minWidth: '100%' }} className="block" />
                </div>
              </div>
              <div className="p-4">
                <div className="flex items-center gap-2 mb-2.5">
                  <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">{'\u653e\u5927\u540e'}</span>
                  <span className="text-[10px] text-gray-400">{resultDims.w}&times;{resultDims.h} px</span>
                  {resultIsPreview && <span className="text-[10px] text-amber-600">流式导出预览</span>}
                </div>
                <div ref={rightScrollRef}
                  onScroll={() => { if (syncingRef.current || !syncedScroll) return; syncingRef.current = true; const s = rightScrollRef.current, t = leftScrollRef.current; if (s && t) { const pctX = s.scrollWidth > s.clientWidth ? s.scrollLeft / (s.scrollWidth - s.clientWidth) : 0; const pctY = s.scrollHeight > s.clientHeight ? s.scrollTop / (s.scrollHeight - s.clientHeight) : 0; if (t.scrollWidth > t.clientWidth) t.scrollLeft = pctX * (t.scrollWidth - t.clientWidth); if (t.scrollHeight > t.clientHeight) t.scrollTop = pctY * (t.scrollHeight - t.clientHeight); } requestAnimationFrame(() => { syncingRef.current = false; }); }}
                  className="overflow-auto max-h-72 bg-gray-50 rounded-lg border border-gray-100 cursor-pointer hover:border-indigo-200 transition-colors"
                  onClick={() => { setModalMode('compare'); setShowModal(true); }}>
                  <img src={resultPreview || result} alt="\u653e\u5927\u540e" style={{ transform: `scale(${compareZoom})`, transformOrigin: 'top left', minWidth: '100%' }} className="block" />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== 单图 - 结果区 ==================== */}
        {!batchMode && result && (
          <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-gray-800 text-sm">{'\u5904\u7406\u7ed3\u679c'}</h2>
              <div className="text-xs text-gray-500 text-right">
                <div>{compareDisplayDims?.w || origDims.w}&times;{compareDisplayDims?.h || origDims.h} &rarr; <strong className="text-indigo-600">{resultDims.w}&times;{resultDims.h}</strong></div>
                <div className="text-gray-400">{(resultDims.w / (compareDisplayDims?.w || origDims.w)).toFixed(1)}x &middot; {resultSize}</div>
              </div>
            </div>
            <div className="rounded-xl overflow-hidden bg-gray-50 border border-gray-100">
              <img src={resultPreview || result} alt="\u653e\u5927\u7ed3\u679c" className="w-full h-auto max-h-96 object-contain mx-auto cursor-pointer"
                onClick={() => { setModalMode('single'); setShowModal(true); setImgZoom(1); setImgPan({x:0,y:0}); }} />
            </div>
            {resultIsPreview && (
              <p className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-700">
                超大 PNG 已按分块生成；页面显示的是轻量预览，下载文件保留完整 {resultDims.w}&times;{resultDims.h} px 分辨率。
              </p>
            )}
            <button onClick={handleDownload}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition-colors">
              <Download className="w-4 h-4" /> 下载 {format === 'jpeg' ? 'JPG' : format.toUpperCase()}
            </button>
            <p className="text-center text-xs text-gray-500">
              文件名：{getOutputFileName(file?.name, format === 'jpeg' ? 'jpg' : format, {
                preserveOriginalName: preserveOriginalFileName,
                suffix: `_${resultDims.w}x${resultDims.h}`,
              })}
              {format === 'png' ? ' · 保留透明背景' : ' · 不保留透明背景'}
            </p>
            {!historyPreferences.enabled && (
              <div className="rounded-xl border border-indigo-100 bg-indigo-50 p-3 sm:flex sm:items-center sm:justify-between sm:gap-3">
                <div>
                  <p className="text-sm font-semibold text-indigo-900">需要以后从原图重新生成吗？</p>
                  <p className="mt-1 text-xs leading-5 text-indigo-700">可选择在当前浏览器保存 7 天或 30 天，不上传服务器。</p>
                </div>
                <button type="button" onClick={() => setShowHistory(true)}
                  className="mt-3 inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 sm:mt-0">
                  <Clock3 className="h-3.5 w-3.5" /> 设置本地历史
                </button>
              </div>
            )}
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-gray-500 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-gray-800">处理完成，可以收藏下次再用</p>
                  <p className="text-xs leading-5 text-gray-500">下次还可以继续批量放大、裁切比例和图片压缩。</p>
                </div>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button onClick={() => navigate('/contact')}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">
                  <MessageSquare className="w-3.5 h-3.5" /> 批量或定制处理
                </button>
                <button onClick={handleCopyPageLink}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-100">
                  <Copy className="w-3.5 h-3.5" /> 复制页面链接
                </button>
              </div>
            </div>
            {shareNotice && <p className="text-xs text-indigo-600">{shareNotice}</p>}
          </div>
        )}

        {/* ==================== 批量 - 结果汇总 ==================== */}
        {batchMode && doneCount > 0 && (
          <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-gray-800 text-sm flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-green-500" />
                {'\u5904\u7406\u5b8c\u6210'} ({doneCount}/{batchItems.length})
              </h2>
              <button onClick={downloadAllAsZip} disabled={zipDownloading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 disabled:cursor-wait disabled:opacity-60 transition-colors text-xs font-medium">
                {zipDownloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileDown className="w-3.5 h-3.5" />}
                {zipDownloading ? '正在打包 ZIP' : zipError ? '重试打包 ZIP' : '全部下载 (ZIP)'}
              </button>
            </div>
            {zipError && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">{zipError}</p>}
            <p className="text-xs text-gray-500">也可逐张下载：点每张图右下角的下载按钮，不重复扣分。</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {batchItems.filter(it => it.status === 'done').map((item) => (
                <div key={item.id} className="bg-gray-50 rounded-xl border border-green-200 overflow-hidden group">
                  <div className="aspect-square bg-gray-100 relative">
                    <img src={batchPreviews[item.id] || item.preview} alt={item.file.name} className="w-full h-full object-cover" />
                    <button onClick={() => downloadSingleResult(item)}
                      aria-label={`下载 ${item.file.name}`}
                      className="absolute bottom-2 right-2 h-8 px-2 bg-white/95 hover:bg-white shadow-sm border border-gray-200 rounded-lg flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-700">
                      <Download className="w-4 h-4" />逐张下载
                    </button>
                  </div>
                  <div className="p-2">
                    <p className="text-[10px] text-gray-500 truncate">{item.file.name}</p>
                    <p className="text-[9px] text-indigo-500">{item.resultDims.w}&times;{item.resultDims.h} &middot; {item.resultSize}</p>
                  </div>
                </div>
              ))}
            </div>
            {!historyPreferences.enabled && (
              <div className="rounded-xl border border-indigo-100 bg-indigo-50 p-3 sm:flex sm:items-center sm:justify-between sm:gap-3">
                <div>
                  <p className="text-sm font-semibold text-indigo-900">以后还想用同一批原图重新生成？</p>
                  <p className="mt-1 text-xs leading-5 text-indigo-700">开启后只保存在当前浏览器，可选择保存 7 天或 30 天。</p>
                </div>
                <button type="button" onClick={() => setShowHistory(true)}
                  className="mt-3 inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 sm:mt-0">
                  <Clock3 className="h-3.5 w-3.5" /> 设置本地历史
                </button>
              </div>
            )}
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-gray-500 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-gray-800">批量处理完成，可以收藏下次再用</p>
                  <p className="text-xs leading-5 text-gray-500">复制链接后可以发给自己，或保存到常用笔记里。</p>
                </div>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button onClick={() => navigate('/contact')}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">
                  <MessageSquare className="w-3.5 h-3.5" /> 批量或定制处理
                </button>
                <button onClick={handleCopyPageLink}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white border border-gray-200 text-gray-700 text-xs font-semibold hover:bg-gray-100">
                  <Copy className="w-3.5 h-3.5" /> 复制页面链接
                </button>
              </div>
            </div>
            {shareNotice && <p className="text-xs text-indigo-600">{shareNotice}</p>}
          </div>
        )}

        <section className="bg-white border border-gray-200 rounded-xl p-5">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="font-semibold text-gray-900 text-sm">更多本地图片工具</h2>
              <p className="text-xs text-gray-500 mt-1">保留最常用的本地处理工具，图片不上传服务器。</p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <ToolLink href="/image-compress" navigate={navigate}
              className="text-left border border-gray-200 rounded-xl p-4 hover:border-indigo-200 hover:bg-indigo-50/40 transition-colors">
              <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                <FileImage className="w-4 h-4 text-indigo-500" /> 本地图片压缩
              </div>
              <p className="text-xs leading-6 text-gray-500 mt-1">批量压缩体积、统一尺寸、裁切范围和证件照预设，支持 ZIP 下载。</p>
            </ToolLink>
            <ToolLink href="/product-image" navigate={navigate}
              className="text-left border border-gray-200 rounded-xl p-4 hover:border-indigo-200 hover:bg-indigo-50/40 transition-colors">
              <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                <Sparkles className="w-4 h-4 text-indigo-500" /> 商品图规范化
              </div>
              <p className="text-xs leading-6 text-gray-500 mt-1">把商品图整理成平台常用尺寸、白底留白和可下载格式。</p>
            </ToolLink>
            <ToolLink href="/pdf-tools" navigate={navigate}
              className="text-left border border-gray-200 rounded-xl p-4 hover:border-indigo-200 hover:bg-indigo-50/40 transition-colors">
              <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                <FileText className="w-4 h-4 text-indigo-500" /> PDF/PPT 工具
              </div>
              <p className="text-xs leading-6 text-gray-500 mt-1">本地压缩 PDF/PPT、识别文字，并将图片或 PDF 转成 PPT。</p>
            </ToolLink>
            <ToolLink href="/contact" navigate={navigate}
              className="text-left border border-gray-200 rounded-xl p-4 hover:border-indigo-200 hover:bg-indigo-50/40 transition-colors">
              <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                <MessageSquare className="w-4 h-4 text-indigo-500" /> 反馈联系
              </div>
              <p className="text-xs leading-6 text-gray-500 mt-1">告诉我你想要的格式、裁切比例或新的图片处理功能。</p>
            </ToolLink>
            <ToolLink href="/member" navigate={navigate}
              className="text-left border border-gray-200 rounded-xl p-4 hover:border-indigo-200 hover:bg-indigo-50/40 transition-colors">
              <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                <Sparkles className="w-4 h-4 text-indigo-500" /> 会员中心
              </div>
              <p className="text-xs leading-6 text-gray-500 mt-1">注册送 50 积分，免费期后每天单张 3 张、批量 1 次免费，超额扣积分。</p>
            </ToolLink>
          </div>
        </section>

        {interfaceMode === 'professional' && <>
        {/* 说明 */}
        <div className="bg-blue-50/50 border border-blue-100 rounded-xl p-4 text-xs text-blue-800 leading-relaxed">
          <ul className="list-disc list-inside space-y-1">
            <li><strong>{'\u591a\u7ea7\u653e\u5927'}</strong>{'\uff1a\u5927\u500d\u6570\u65f6\u81ea\u52a8\u5206\u9636\u6bb5\u653e\u5927\uff0c\u6bcf\u7ea7\u4e2d\u95f4\u505a\u9510\u5316'}</li>
            <li><strong>{'\u589e\u5f3a\u753b\u8d28'}</strong>{'\uff1a\u9ad8\u8d28\u91cf\u91cd\u91c7\u6837 + \u667a\u80fd\u9510\u5316'}</li>
            <li>{'\u6ce8\u610f\uff1a\u653e\u5927\u7b97\u6cd5\u65e0\u6cd5\u51ed\u7a7a\u589e\u52a0\u7ec6\u8282\uff0c\u539f\u56fe\u8d28\u91cf\u8d8a\u597d\uff0c\u653e\u5927\u6548\u679c\u8d8a\u4f73'}</li>
            <li>{'\u957f\u8fb9\u50cf\u7d20\u4e0a\u9650'} <strong>10000 px</strong>{'\uff0c\u8d85\u8fc7\u4f1a\u81ea\u52a8\u9650\u5236\u8f93\u51fa\u5c3a\u5bf8'}</li>
            <li>{'\u6279\u91cf\u653e\u5927\u65f6\u6240\u6709\u56fe\u7247\u4f7f\u7528\u540c\u4e00\u53c2\u6570\u8bbe\u7f6e\uff0c\u6309\u987a\u5e8f\u9010\u4e00\u5904\u7406'}</li>
            <li>批量模式下可以选择文件夹，自动过滤图片文件</li>
            <li>图片在浏览器本地处理，图片内容不会上传到 TU Scale 服务器</li>
          </ul>
        </div>

        <section className="space-y-5 text-gray-700">
          <div className="space-y-2">
            <h2 className="text-lg font-semibold text-gray-900">{'\u514d\u8d39\u5728\u7ebf\u56fe\u7247\u653e\u5927\u5de5\u5177'}</h2>
            <p className="text-sm leading-7">
              TU Scale 是一个浏览器端的图片放大工具，可以将 JPG、PNG、WebP 和 HEIC/HEIF 图片按倍数放大，也可以按 1080 级、2K 级、4K 级或 8K 级清晰度输出，并根据原图或裁切比例自动计算宽高。它适合处理头像、插画、老照片、截图、封面图和需要提升清晰度的网站配图。
            </p>
            <p className="text-sm leading-7">
              {'\u5de5\u5177\u652f\u6301\u667a\u80fd\u9510\u5316\u3001\u81ea\u52a8\u8272\u9636\u3001\u81ea\u7136\u9971\u548c\u5ea6\u3001\u6297\u952f\u9f7f\u548c AI \u56fe\u7247\u653e\u5927\u3002\u5982\u679c\u9700\u8981\u4e00\u6b21\u5904\u7406\u591a\u5f20\u56fe\u7247\uff0c\u4e5f\u53ef\u4ee5\u4f7f\u7528\u6279\u91cf\u56fe\u7247\u653e\u5927\u6a21\u5f0f\uff0c\u6309\u540c\u4e00\u7ec4\u53c2\u6570\u987a\u5e8f\u751f\u6210\u9ad8\u6e05\u56fe\u7247\u3002'}
            </p>
            <p className="text-sm leading-7">
              图片放大、锐化和压缩在浏览器本地完成，所选图片内容不会上传到 TU Scale 服务器。匿名使用事件会发送到服务器；只有主动提交反馈时，反馈内容才会发送。
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="border border-gray-200 rounded-xl p-4 bg-white">
              <h3 className="text-sm font-semibold text-gray-900 mb-1">{'\u6d4f\u89c8\u5668\u7aef\u5904\u7406'}</h3>
              <p className="text-xs leading-6 text-gray-500">{'\u56fe\u7247\u653e\u5927\u548c\u753b\u8d28\u589e\u5f3a\u4e3b\u8981\u5728\u672c\u673a\u6d4f\u89c8\u5668\u4e2d\u5b8c\u6210\uff0c\u65e5\u5e38\u4f7f\u7528\u65e0\u9700\u767b\u5f55\u3002'}</p>
            </div>
            <div className="border border-gray-200 rounded-xl p-4 bg-white">
              <h3 className="text-sm font-semibold text-gray-900 mb-1">{'\u652f\u6301 4K/8K'}</h3>
              <p className="text-xs leading-6 text-gray-500">{'\u53ef\u6309\u653e\u5927\u500d\u6570\u6216\u6e05\u6670\u5ea6\u7b49\u7ea7\u8f93\u51fa\uff0c8K\u7ea7\u4ee3\u8868\u6700\u957f\u8fb9 7680 px\uff0c\u9875\u9762\u957f\u8fb9\u4e0a\u9650\u4e3a 10000 px\u3002'}</p>
            </div>
            <div className="border border-gray-200 rounded-xl p-4 bg-white">
              <h3 className="text-sm font-semibold text-gray-900 mb-1">{'\u652f\u6301\u6279\u91cf\u56fe\u7247\u653e\u5927'}</h3>
              <p className="text-xs leading-6 text-gray-500">{'\u53ef\u591a\u9009\u56fe\u7247\u6216\u9009\u62e9\u6587\u4ef6\u5939\uff0c\u6700\u591a\u540c\u65f6\u6dfb\u52a0 50 \u5f20\u56fe\u7247\u3002'}</p>
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-lg font-semibold text-gray-900">{'\u5e38\u89c1\u95ee\u9898'}</h2>
            <div className="space-y-3 text-sm leading-7">
              <div>
                <h3 className="font-semibold text-gray-900">{'\u56fe\u7247\u653e\u5927\u540e\u4e00\u5b9a\u4f1a\u53d8\u6e05\u6670\u5417\uff1f'}</h3>
                <p>{'\u56fe\u7247\u653e\u5927\u53ef\u4ee5\u63d0\u5347\u5c3a\u5bf8\u548c\u89c6\u89c9\u9510\u5ea6\uff0c\u4f46\u65e0\u6cd5\u51ed\u7a7a\u521b\u9020\u539f\u56fe\u6ca1\u6709\u7684\u771f\u5b9e\u7ec6\u8282\u3002\u539f\u56fe\u8d28\u91cf\u8d8a\u597d\uff0c\u8f93\u51fa\u6548\u679c\u8d8a\u7a33\u5b9a\u3002'}</p>
              </div>
              <div>
                <h3 className="font-semibold text-gray-900">{'\u4ec0\u4e48\u65f6\u5019\u9002\u5408\u6253\u5f00 AI \u56fe\u7247\u653e\u5927\uff1f'}</h3>
                <p>{'\u5f53\u56fe\u7247\u662f\u63d2\u753b\u3001\u5934\u50cf\u6216\u8fb9\u7f18\u6bd4\u8f83\u660e\u786e\u7684\u5185\u5bb9\u65f6\uff0cAI \u653e\u5927\u5f80\u5f80\u66f4\u5bb9\u6613\u4ea7\u751f\u5dee\u5f02\u3002\u7167\u7247\u7c7b\u56fe\u7247\u53ef\u4ee5\u5148\u5c1d\u8bd5\u667a\u80fd\u9510\u5316\u3001\u81ea\u52a8\u8272\u9636\u548c\u81ea\u7136\u9971\u548c\u5ea6\u3002'}</p>
              </div>
              <div>
                <h3 className="font-semibold text-gray-900">{'\u8f93\u51fa PNG\u3001JPEG \u8fd8\u662f WebP \u66f4\u597d\uff1f'}</h3>
                <p>{'\u9700\u8981\u4fdd\u7559\u900f\u660e\u80cc\u666f\u65f6\u5efa\u8bae\u9009 PNG\uff1b\u7167\u7247\u548c\u7535\u5546\u56fe\u53ef\u4ee5\u9009 JPEG\uff1b\u5982\u679c\u7528\u4e8e\u7f51\u9875\u5c55\u793a\uff0cWebP \u901a\u5e38\u80fd\u5728\u753b\u8d28\u548c\u4f53\u79ef\u4e4b\u95f4\u53d6\u5f97\u66f4\u597d\u5e73\u8861\u3002'}</p>
              </div>
            </div>
          </div>
        </section>
        </>}
      </main>


      <RewardButton />

      <HistoryPanel
        open={showHistory}
        preferences={historyPreferences}
        refreshToken={historyRefreshToken}
        onClose={() => setShowHistory(false)}
        onPreferencesChange={handleHistoryPreferencesChange}
        onRestore={restoreHistoryEntry}
      />

      {/* 全屏查看 - 单图模式 */}
      {showModal && modalMode === 'single' && result && (
        <div className="fixed inset-0 z-50 bg-black/95 flex flex-col select-none"
          onMouseUp={() => { if (singleViewer.current) singleViewer.current.drag = false; }}
          onMouseLeave={() => { if (singleViewer.current) singleViewer.current.drag = false; }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowModal(false); }}>
          <div className="flex items-center justify-between px-5 py-3 bg-black/60 backdrop-blur-sm border-b border-white/10 shrink-0">
            <div className="flex items-center gap-3">
              <span className="text-[11px] font-semibold text-indigo-300 bg-indigo-500/20 px-2 py-0.5 rounded">{'\u653e\u5927\u7ed3\u679c'}</span>
              <span className="text-[11px] text-white/80">{resultDims.w}&times;{resultDims.h} px</span>
            </div>
            <div className="flex items-center gap-3">
              <button onClick={(e) => { e.stopPropagation(); const v = singleViewer.current; v.z = 1; v.x = 0; v.y = 0; if (singleImgRef.current) singleImgRef.current.style.transform = 'scale(1)'; }}
                className="text-[11px] px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-white/70 hover:text-white transition-colors">{'\u91cd\u7f6e'}</button>
              <button onClick={(e) => { e.stopPropagation(); setShowModal(false); }}
                className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/70 hover:text-white transition-colors">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="flex-1 flex items-center justify-center overflow-hidden bg-black/30"
            onWheel={(e) => { e.preventDefault(); const v = singleViewer.current; const oldZ = v.z; const newZ = Math.max(0.5, Math.min(20, v.z + (e.deltaY > 0 ? -0.2 : 0.2))); const ratio = newZ / oldZ; v.z = newZ; const rect = e.currentTarget.getBoundingClientRect(); const mx = e.clientX - rect.left, my = e.clientY - rect.top; v.x = mx - (mx - v.x) * ratio; v.y = my - (my - v.y) * ratio; if (singleImgRef.current) singleImgRef.current.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.z})`; }}
            onMouseDown={(e) => { const v = singleViewer.current; if (v.z <= 1) return; v.drag = true; v.mx = e.clientX; v.my = e.clientY; v.sx = v.x; v.sy = v.y; }}
            onMouseMove={(e) => { const v = singleViewer.current; if (!v.drag) return; v.x = v.sx + (e.clientX - v.mx); v.y = v.sy + (e.clientY - v.my); if (singleImgRef.current) singleImgRef.current.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.z})`; }}>
            <img ref={singleImgRef} src={resultPreview || result} alt="\u653e\u5927\u7ed3\u679c" draggable={false}
              style={{ transform: 'scale(1)', transformOrigin: '0 0', maxWidth: '90vw', maxHeight: '85vh' }} />
          </div>
          <div className="text-center py-2 text-white/80 text-[11px] shrink-0 bg-black/40">{'\u6eda\u8f6e\u7f29\u653e \u00b7 \u62d6\u62fd\u5e73\u79fb \u00b7 \u70b9\u51fb\u7a7a\u767d\u5173\u95ed'}</div>
        </div>
      )}

      {/* 全屏查看 - 对比模式 */}
      {showModal && modalMode === 'compare' && result && compareDisplaySource && compareDisplayDims && (
        <div className="fixed inset-0 z-50 bg-black/95 flex flex-col" onClick={(e) => { if (e.target === e.currentTarget) setShowModal(false); }}>
          <div className="flex items-center justify-between px-5 py-3 bg-black/60 backdrop-blur-sm border-b border-white/10 shrink-0">
            <h3 className="text-sm text-white/80 font-semibold flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-indigo-400" />{'\u524d\u540e\u7ec6\u8282\u5bf9\u6bd4'}
            </h3>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-[10px] text-white/80 cursor-pointer select-none hover:text-white/70 transition-colors">
                <input type="checkbox" checked={syncedScroll}
                  onChange={(e) => setSyncedScroll(e.target.checked)}
                  className="w-2.5 h-2.5 rounded border-white/30 bg-white/10 text-indigo-400" />{'\u8054\u52a8\u6eda\u52a8'}
              </label>
              <span className="text-[11px] text-white/80">{'\u540c\u6b65\u7f29\u653e'}</span>
              <input type="range" min="1" max="8" step="0.5" value={compareZoom}
                onChange={(e) => setCompareZoom(parseFloat(e.target.value))} className="w-20 h-1" />
              <span className="text-xs font-mono text-indigo-400 w-8 text-right tabular-nums">{compareZoom}x</span>
              <button onClick={(e) => { e.stopPropagation(); setShowModal(false); }}
                className="w-7 h-7 ml-1 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/70 hover:text-white transition-colors">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="flex-1 flex flex-col sm:flex-row gap-0 min-h-0">
            <div className="flex-1 flex flex-col min-w-0 border-r-0 sm:border-r border-white/10">
              <div className="px-4 py-2 flex items-center gap-2 shrink-0">
                <span className="text-[10px] font-semibold text-white/60 bg-white/10 px-2 py-0.5 rounded">{compareSourceLabel}</span>
                <span className="text-[10px] text-white/80">{compareDisplayDims.w}&times;{compareDisplayDims.h} px</span>
              </div>
              <div ref={fsLeftScrollRef}
                onScroll={() => { if (fsSyncingRef.current || !syncedScroll) return; fsSyncingRef.current = true; const s = fsLeftScrollRef.current, t = fsRightScrollRef.current; if (s && t) { const pctX = s.scrollWidth > s.clientWidth ? s.scrollLeft / (s.scrollWidth - s.clientWidth) : 0; const pctY = s.scrollHeight > s.clientHeight ? s.scrollTop / (s.scrollHeight - s.clientHeight) : 0; if (t.scrollWidth > t.clientWidth) t.scrollLeft = pctX * (t.scrollWidth - t.clientWidth); if (t.scrollHeight > t.clientHeight) t.scrollTop = pctY * (t.scrollHeight - t.clientHeight); } requestAnimationFrame(() => { fsSyncingRef.current = false; }); }}
                className="flex-1 overflow-auto bg-black/20">
                <img src={compareDisplaySource} alt={compareSourceLabel} style={{ transform: `scale(${compareZoom})`, transformOrigin: 'top left' }} className="block" />
              </div>
            </div>
            <div className="flex-1 flex flex-col min-w-0">
              <div className="px-4 py-2 flex items-center gap-2 shrink-0">
                <span className="text-[10px] font-semibold text-indigo-300 bg-indigo-500/20 px-2 py-0.5 rounded">{'\u653e\u5927\u540e'}</span>
                <span className="text-[10px] text-white/80">{resultDims.w}&times;{resultDims.h} px</span>
                {resultIsPreview && <span className="text-[10px] text-amber-300">流式导出预览</span>}
              </div>
              <div ref={fsRightScrollRef}
                onScroll={() => { if (fsSyncingRef.current || !syncedScroll) return; fsSyncingRef.current = true; const s = fsRightScrollRef.current, t = fsLeftScrollRef.current; if (s && t) { const pctX = s.scrollWidth > s.clientWidth ? s.scrollLeft / (s.scrollWidth - s.clientWidth) : 0; const pctY = s.scrollHeight > s.clientHeight ? s.scrollTop / (s.scrollHeight - s.clientHeight) : 0; if (t.scrollWidth > t.clientWidth) t.scrollLeft = pctX * (t.scrollWidth - t.clientWidth); if (t.scrollHeight > t.clientHeight) t.scrollTop = pctY * (t.scrollHeight - t.clientHeight); } requestAnimationFrame(() => { fsSyncingRef.current = false; }); }}
                className="flex-1 overflow-auto bg-black/20">
                <img src={resultPreview || result} alt="\u653e\u5927\u540e" style={{ transform: `scale(${compareZoom})`, transformOrigin: 'top left' }} className="block" />
              </div>
            </div>
          </div>
          <div className="text-center py-2 text-white/80 text-[11px] shrink-0 bg-black/40">{'\u6eda\u52a8\u67e5\u770b\u7ec6\u8282 \u00b7 \u6ed1\u5757\u7f29\u653e \u00b7 \u8054\u52a8\u6eda\u52a8\u53ef\u5f00\u5173 \u00b7 \u70b9\u51fb\u7a7a\u767d\u5173\u95ed'}</div>
        </div>
      )}
    </div>
  )
}

function PageLoading({ label }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50/80 px-4">
      <div className="rounded-xl border border-gray-200 bg-white px-6 py-5 text-center shadow-sm">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-indigo-500" />
        <p className="mt-3 text-sm font-semibold text-gray-700">{label}</p>
      </div>
    </div>
  )
}

function BetaBadge() {
  return <span className="ml-1 inline-block whitespace-nowrap rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium leading-4 text-indigo-800">测试版</span>
}

function InterfaceModeSwitch({ value, onChange }) {
  return (
    <div className="inline-flex rounded-xl border border-gray-200 bg-white p-1 shadow-sm" role="group" aria-label="界面模式">
      {[
        { id: 'basic', label: '基础模式' },
        { id: 'professional', label: '专业模式' },
      ].map(option => (
        <button key={option.id} type="button" aria-pressed={value === option.id} onClick={() => onChange(option.id)}
          className={`rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${value === option.id ? 'bg-indigo-600 text-white shadow-sm' : 'text-gray-500 hover:bg-gray-50'}`}>
          {option.label}
        </button>
      ))}
    </div>
  )
}

export default App
