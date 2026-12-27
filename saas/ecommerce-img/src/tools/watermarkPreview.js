// 预览水印：原尺寸 canvas 合成淡淡斜纹水印，不降分辨率、不压缩画质（PNG 无损）。
// 下载仍用无水印原图 blob。此举防右键另存为，防不住开发工具取原图。
export function watermarkLayout(width, height) {
  const short = Math.max(1, Math.min(width, height))
  const fontSize = Math.max(18, Math.round(short / 14))
  return { fontSize, stepX: fontSize * 7, stepY: fontSize * 4.5, angle: -Math.PI / 6, alpha: 0.08 }
}

export async function makeWatermarkedPreviewUrl(sourceUrl) {
  const img = new Image()
  img.src = sourceUrl
  await img.decode()
  const { naturalWidth: w, naturalHeight: h } = img
  if (!w || !h) throw new Error('preview decode failed')
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const { fontSize, stepX, stepY, angle, alpha } = watermarkLayout(w, h)
  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.rotate(angle)
  ctx.font = `600 ${fontSize}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const diag = Math.ceil(Math.hypot(w, h) / 2)
  for (let y = -diag; y <= diag; y += stepY) {
    for (let x = -diag; x <= diag; x += stepX) {
      ctx.fillStyle = `rgba(0,0,0,${alpha})`
      ctx.fillText('TU Scale', x + 1, y + 1)
      ctx.fillStyle = `rgba(255,255,255,${alpha})`
      ctx.fillText('TU Scale', x, y)
    }
  }
  ctx.restore()
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('preview encode failed')
  return URL.createObjectURL(blob)
}
