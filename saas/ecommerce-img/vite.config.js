import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 逐页静态 HTML：构建后按首页 index.html 生成各路由独立文件（title/description/canonical 自指），
// 资源引用与首页同一次构建一致；站点验证标记原样保留。服务器 nginx 需把无后缀路由
// 指向对应 .html（片段见 docs/member-tencent-setup.md），未知路径仍返回 404。
const PAGE_META = {
  'image-compress': {
    title: '免费图片压缩与尺寸处理 - 批量压缩/证件照预设 | TU Scale',
    description: 'TU Scale 免费图片压缩工具，支持批量压缩、目标 KB、尺寸预设、自定义裁切和证件照参考线。图片本地处理，不上传服务器。',
    heading: 'TU Scale 图片压缩 - 免费批量压缩与尺寸处理',
  },
  'product-image': {
    title: '商品图规范化工具 - TU Scale',
    description: 'TU Scale 商品图规范化工具，支持白底图、平台尺寸、主体占比、留白和批量导出。图片本地处理，不上传服务器。',
    heading: 'TU Scale 商品图规范化 - 白底图与平台尺寸',
  },
  'pdf-tools': {
    title: 'PDF/PPT 压缩、PDF 与图片 OCR、转 PPT - TU Scale',
    description: 'TU Scale 本地 PDF/PPTX 压缩与 OCR 工具，支持提取 PDF 图片和文字、批量图片识别、统一图片比例、每图一页 PPT 和图片合集自动排版。',
    heading: 'TU Scale PDF/PPT 工具 - 压缩、OCR 与转 PPT',
  },
  contact: {
    title: '反馈与联系 - TU Scale 本地图片工具箱',
    description: '向 TU Scale 提交功能建议、问题反馈、格式支持请求、批量图片处理需求或合作意向。',
    heading: 'TU Scale 反馈与联系',
  },
  member: {
    title: '会员中心 - TU Scale 批量积分与收费规则',
    description: 'TU Scale 会员中心：注册送 50 积分、10 天不限量；免费期后每天单张免费 3 张、首次批量免费抵扣 10 张，超额单张 2 分/张、批量 1 分/张，失败不扣。',
    heading: 'TU Scale 会员中心 - 积分与收费规则',
    robots: 'noindex, follow',
  },
  login: {
    title: '登录 / 注册 - TU Scale 会员',
    description: 'TU Scale 邮箱验证码登录注册：新邮箱注册送 50 积分，注册后 10 天不限量。',
    heading: 'TU Scale 登录 / 注册',
    robots: 'noindex, follow',
  },
}

const escapeAttr = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const setMeta = (html, pattern, value) => html.replace(pattern, (match, prefix) => `${prefix}${escapeAttr(value)}"`)

function pageMetaPlugin() {
  let outDir = 'dist'
  return {
    name: 'tu-scale-page-meta',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    closeBundle() {
      const indexHtml = readFileSync(join(outDir, 'index.html'), 'utf8')
      for (const [route, meta] of Object.entries(PAGE_META)) {
        const canonical = `https://www.tu-scale.cn/${route}`
        let html = indexHtml
        html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeAttr(meta.title)}</title>`)
        html = setMeta(html, /(<meta name="description" content=")[^"]*"/, meta.description)
        html = setMeta(html, /(<meta name="robots" content=")[^"]*"/, meta.robots || 'index, follow')
        html = setMeta(html, /(<link rel="canonical" href=")[^"]*"/, canonical)
        html = setMeta(html, /(<meta property="og:url" content=")[^"]*"/, canonical)
        html = setMeta(html, /(<meta property="og:title" content=")[^"]*"/, meta.title)
        html = setMeta(html, /(<meta property="og:description" content=")[^"]*"/, meta.description)
        html = setMeta(html, /(<meta name="twitter:title" content=")[^"]*"/, meta.title)
        html = setMeta(html, /(<meta name="twitter:description" content=")[^"]*"/, meta.description)
        html = html.replace(/<h1>[^<]*<\/h1>/, `<h1>${escapeAttr(meta.heading)}</h1>`)
        writeFileSync(join(outDir, `${route}.html`), html)
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pageMetaPlugin()],
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    proxy: {
      '/api/remove-bg': 'http://127.0.0.1:5180',
      '/api/survey': 'http://127.0.0.1:5180',
      '/api/contact': 'http://127.0.0.1:5180',
    },
  },
})
