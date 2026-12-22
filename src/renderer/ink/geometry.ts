import { paintSmart } from './smart'
import type { SelectionInfo } from '../../shared/selection'
export type Tool = 'pen' | 'rectangle' | 'ellipse' | 'arrow' | 'text'
export type Point = { x: number; y: number }
interface Style {
  color: string
  weight: number
}
export interface Stroke extends Style {
  selection?: SelectionInfo
  photo?: HTMLCanvasElement
  caption?: string
  tool: Exclude<Tool, 'text'>
  points: Point[]
}
export interface Label extends Style {
  tool: 'text'
  start: Point
  text: string
}
export type Mark = Stroke | Label

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max))

// Desktop overlays use display pixels. The studio also feeds its canvas to
// the encoder, so keep strokes sharp when leaving the enlarged preview.
export function rasterSize(width: number, height: number, dpr: number, inline: boolean) {
  const long = Math.max(width, height)
  const short = Math.min(width, height)
  const scale = inline ? Math.min(4096 / long, Math.max(dpr, Math.min(1080 / short, 2560 / long))) : dpr
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

// Keep coordinates relative to the captured image, independent of the window's
// size, its display scale and the amount of letterboxing around the image.
export function pointInImage(
  x: number,
  y: number,
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
): Point {
  return {
    x: clamp((x - bounds.left) / bounds.width, 1),
    y: clamp((y - bounds.top) / bounds.height, 1),
  }
}

// Shift constrains the shape in image pixels, not in normalized coordinates.
export function squareEnd(start: Point, end: Point, width: number, height: number): Point {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const side = Math.min(
    Math.max(Math.abs(dx * width), Math.abs(dy * height)),
    (dx < 0 ? start.x : 1 - start.x) * width,
    (dy < 0 ? start.y : 1 - start.y) * height,
  )
  return {
    x: start.x + (dx < 0 ? -side : side) / width,
    y: start.y + (dy < 0 ? -side : side) / height,
  }
}

// A label can move left to fit the image. Break at spaces when possible, and
// split overlong identifiers and URLs even when they have no word boundaries.
export function wrapText(text: string, limit: number, measure: (text: string) => number) {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const token of paragraph.split(/( +)/)) {
      if (line && measure(line + token) > limit) {
        lines.push(line.trimEnd())
        line = ''
        if (!token.trim()) continue
      }
      if (measure(token) <= limit) line += token
      else {
        for (const char of token) {
          if (line && measure(line + char) > limit) {
            lines.push(line)
            line = ''
          }
          line += char
        }
      }
    }
    lines.push(line)
  }
  return lines
}

export function paintLabel(ctx: CanvasRenderingContext2D, mark: Label) {
  const { width, height } = ctx.canvas
  const scale = Math.max(0.5, Math.min(width, height) / 1080)
  let size = (mark.weight < 5 ? 26 : mark.weight > 5 ? 60 : 40) * scale
  const measure = (s: string) => ctx.measureText(s).width
  let lines: string[]
  let pad: number
  let lineHeight: number
  for (;;) {
    ctx.font = '650 ' + size + 'px "Geist Variable", "Segoe UI", sans-serif'
    pad = size * 0.15
    lineHeight = size * 1.25
    lines = wrapText(mark.text, width - 2 * pad, measure)
    if (lineHeight * lines.length + 2 * pad <= height || size <= 1) break
    size *= 0.8
  }
  const w = Math.max(size, ...lines.map(measure))
  const h = lineHeight * lines.length
  const x = Math.max(pad, Math.min(mark.start.x * width, width - pad - w))
  const y = Math.max(pad, Math.min(mark.start.y * height, height - pad - h))
  ctx.lineWidth = size * 0.12
  ctx.lineJoin = 'round'
  ctx.textBaseline = 'middle'
  ctx.strokeStyle = '#09111ee6'
  ctx.fillStyle = mark.color
  lines.forEach((line, i) => {
    const center = y + (i + 0.5) * lineHeight
    ctx.strokeText(line, x, center)
    ctx.fillText(line, x, center)
  })
  return { x, y, w, h, size }
}

export function paint(ctx: CanvasRenderingContext2D, mark: Mark) {
  if (mark.tool === 'text') return paintLabel(ctx, mark)
  const { width, height } = ctx.canvas
  if (mark.selection)
    return paintSmart(
      ctx,
      mark.selection,
      mark.selection.effect,
      mark.color,
      mark.weight,
      mark.photo,
      mark.caption,
    )
  const { points, tool } = mark
  const x = points[0].x * width
  const y = points[0].y * height
  const last = points[points.length - 1]
  const dx = last.x * width - x
  const dy = last.y * height - y
  const weight = mark.weight * Math.max(0.5, Math.min(width, height) / 1080)
  ctx.beginPath()
  ctx.lineJoin = ctx.lineCap = 'round'
  if (tool === 'pen') {
    ctx.moveTo(x, y)
    // A round cap on a zero-length segment also paints a single click.
    for (const point of points) ctx.lineTo(point.x * width, point.y * height)
  } else if (tool === 'rectangle') {
    ctx.rect(x, y, dx, dy)
  } else if (tool === 'ellipse') {
    ctx.ellipse(x + dx / 2, y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, 2 * Math.PI)
  } else {
    ctx.moveTo(x, y)
    ctx.lineTo(x + dx, y + dy)
    const angle = Math.atan2(dy, dx)
    const head = Math.min(weight * 4.5, Math.hypot(dx, dy) * 0.6)
    for (const wing of [angle - 0.52, angle + 0.52]) {
      ctx.moveTo(x + dx, y + dy)
      ctx.lineTo(x + dx - Math.cos(wing) * head, y + dy - Math.sin(wing) * head)
    }
  }
  // Outline keeps even the light colors visible over a white document.
  ctx.strokeStyle = 'rgba(10, 15, 25, .6)'
  ctx.lineWidth = weight + Math.max(1.5, weight * 0.4)
  ctx.stroke()
  ctx.strokeStyle = mark.color
  ctx.lineWidth = weight
  ctx.stroke()
}

// Only completed strokes are stored. Clear is one reversible action, even
// with several shapes on the canvas. Snapshots share the stroke data.
export class InkHistory {
  private states: Mark[][] = [[]]
  private index = 0

  get marks(): readonly Mark[] {
    return this.states[this.index]
  }
  get canUndo() {
    return this.index > 0
  }
  get canRedo() {
    return this.index + 1 < this.states.length
  }

  add(mark: Mark) {
    this.commit([...this.marks, mark])
  }

  clear() {
    if (this.marks.length) this.commit([])
  }

  private commit(marks: Mark[]) {
    this.states.splice(this.index + 1, Infinity, marks)
    if (this.states.length > 101) this.states.shift()
    this.index = this.states.length - 1
  }

  undo() {
    if (this.canUndo) this.index--
  }
  redo() {
    if (this.canRedo) this.index++
  }
}
