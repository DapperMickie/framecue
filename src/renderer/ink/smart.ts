import type { Target } from '../../shared/selection'
import type { Point } from './geometry'

export const effects = ['Box', 'Arrow', 'Spotlight', 'Zoom', 'Blur', 'Number', 'Label'] as const
export type Effect = (typeof effects)[number]
export function capture(source: HTMLVideoElement | HTMLImageElement) {
  const w = 'videoWidth' in source ? source.videoWidth : source.naturalWidth
  const h = 'videoHeight' in source ? source.videoHeight : source.naturalHeight
  if (!w || !h) return
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 1600 / w, 1080 / h)
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  return { canvas, pixels: ctx.getImageData(0, 0, canvas.width, canvas.height) }
}

// Look for long edges crossing the pointer's row and column. Multiple
// sample widths let us find both small controls and containing panels.
export function candidates(
  p: Point,
  targets: Target[],
  image?: Pick<ImageData, 'data' | 'width' | 'height'>,
) {
  const result = targets.filter(
    (t) => p.x >= t.x && p.x <= t.x + t.width && p.y >= t.y && p.y <= t.y + t.height,
  )
  const native = result.length
  if (image) {
    const { width: w, height: h, data } = image
    const x = Math.min(w - 1, Math.floor(p.x * w)),
      y = Math.min(h - 1, Math.floor(p.y * h))
    function edge(horizontal: boolean, dir: number, r: number) {
      const at = horizontal ? x : y,
        across = horizontal ? y : x,
        limit = horizontal ? w : h,
        stride = horizontal ? 4 : w * 4
      const low = Math.max(0, across - r),
        high = Math.min((horizontal ? h : w) - 1, across + r)
      const step = Math.max(1, Math.floor(r / 6))
      for (let i = at + (dir > 0 ? 1 : 0); i > 0 && i < limit; i += dir) {
        let hits = 0
        for (let j = low; j <= high; j += step) {
          const a = 4 * (horizontal ? j * w + i : i * w + j)
          if (
            Math.abs(data[a] - data[a - stride]) >= 16 ||
            Math.abs(data[a + 1] - data[a + 1 - stride]) >= 16 ||
            Math.abs(data[a + 2] - data[a + 2 - stride]) >= 16
          )
            hits++
        }
        if (hits >= Math.ceil(((high - low) / step + 1) * 0.63)) return i
      }
      return dir > 0 ? limit : 0
    }
    for (const r of [7, 18, 42, 96]) {
      const l = edge(true, -1, r),
        right = edge(true, 1, r),
        top = edge(false, -1, r),
        bottom = edge(false, 1, r)
      if (right - l >= 12 && bottom - top >= 10 && (right - l < w || bottom - top < h))
        result.push({ x: l / w, y: top / h, width: (right - l) / w, height: (bottom - top) / h })
    }
  }
  const full = { x: 0, y: 0, width: 1, height: 1 }
  if (!result.length)
    result.push({
      x: Math.min(0.84, Math.max(0, p.x - 0.08)),
      y: Math.min(0.92, Math.max(0, p.y - 0.04)),
      width: 0.16,
      height: 0.08,
    })
  const area = (t: Target) => t.width * t.height
  const sorted = result.sort((a, b) => area(a) - area(b))
  const first = native ? sorted.find((t) => t.role && area(t) < 0.3) : undefined
  return [
    ...(first ? [first] : []),
    ...sorted.filter((t) => t !== first && (!first || area(t) > area(first))),
    full,
  ].filter((t, i, arr) => !i || area(t) > area(arr[i - 1]) * 1.03)
}

export function expanded(t: Target): Target {
  const dx = Math.max(0.06, t.width * 0.4),
    dy = Math.max(0.07, t.height * 0.55)
  const x = Math.max(0, t.x - dx),
    y = Math.max(0, t.y - dy)
  return {
    x,
    y,
    width: Math.min(1, t.x + t.width + dx) - x,
    height: Math.min(1, t.y + t.height + dy) - y,
  }
}

export function paintSmart(
  ctx: CanvasRenderingContext2D,
  t: Target,
  effect: string,
  color: string,
  weight: number,
  source?: HTMLCanvasElement,
  label?: string,
) {
  const { width: w, height: h } = ctx.canvas
  let x = t.x * w,
    y = t.y * h,
    a = t.width * w,
    b = t.height * h
  const scale = Math.max(0.65, Math.min(w, h) / 1080)
  ctx.save()
  ctx.lineWidth = weight * scale
  ctx.strokeStyle = color
  ctx.lineJoin = 'round'
  if (effect === 'Spotlight') {
    ctx.fillStyle = 'rgba(4,9,20,.67)'
    ctx.beginPath()
    ctx.rect(0, 0, w, h)
    ctx.rect(x, y, a, b)
    ctx.fill('evenodd')
  }
  if (effect === 'Blur') {
    ctx.fillStyle = '#192334'
    ctx.fillRect(x, y, a, b)
    if (source) {
      ctx.beginPath()
      ctx.rect(x, y, a, b)
      ctx.clip()
      ctx.filter = 'blur(' + Math.max(12, 20 * scale) + 'px)'
      ctx.drawImage(
        source,
        t.x * source.width,
        t.y * source.height,
        t.width * source.width,
        t.height * source.height,
        x,
        y,
        a,
        b,
      )
    }
  } else if (effect === 'Arrow') {
    const d = x + a / 2 < w / 2 ? 1 : -1
    const end = d > 0 ? x + a + 5 : x - 5,
      mid = y + b / 2
    const dy = (mid < h / 2 ? 1 : -1) * 60 * scale
    ctx.beginPath()
    ctx.moveTo(end + d * 104 * scale, mid + dy)
    ctx.lineTo(end, mid)
    ctx.lineTo(end + d * 21 * scale, mid)
    ctx.moveTo(end, mid)
    ctx.lineTo(end + d * 10 * scale, mid + dy * 0.31)
    ctx.stroke()
  } else {
    if (effect === 'Zoom' && source) {
      const k = Math.min(2, w / a, h / b)
      x = Math.max(0, Math.min(w - a * k, x - (a * (k - 1)) / 2))
      y = Math.max(0, Math.min(h - b * k, y - (b * (k - 1)) / 2))
      a *= k
      b *= k
      ctx.drawImage(
        source,
        t.x * source.width,
        t.y * source.height,
        t.width * source.width,
        t.height * source.height,
        x,
        y,
        a,
        b,
      )
    }
    ctx.strokeRect(x, y, a, b)
    if (label) {
      ctx.font = 'bold ' + Math.round(24 * scale) + 'px sans-serif'
      const width = Math.min(w, ctx.measureText(label).width + 24 * scale),
        height = 38 * scale
      const left = Math.min(x, w - width),
        top = y > height ? y - height : y
      ctx.fillStyle = '#101828'
      ctx.fillRect(left, top, width, height)
      ctx.textBaseline = 'middle'
      ctx.fillStyle = 'white'
      ctx.fillText(label, left + 12 * scale, top + height / 2, width - 20 * scale)
    }
  }
  ctx.restore()
}
