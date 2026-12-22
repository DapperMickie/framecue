import { useRef } from 'react'
import { candidates, capture } from './smart'
import { pointInImage, type Point } from './geometry'
import type { Target } from '../../shared/selection'

export function SmartPicker({
  source,
  targets = [],
  onPreview,
  onPick,
}: {
  source: () => HTMLImageElement | HTMLVideoElement | null
  targets?: Target[]
  onPreview: (t?: Target) => void
  onPick: (t: Target, shift: boolean, photo?: HTMLCanvasElement) => void
}) {
  const state = useRef<{
    start?: Point
    at?: Point
    options: Target[]
    index: number
    photo?: ReturnType<typeof capture>
    last: number
  }>({ options: [], index: 0, last: 0 }).current
  function update(e: React.PointerEvent) {
    const p = pointInImage(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())
    const start = state.start
    if (start && (Math.abs(start.x - p.x) > 0.004 || Math.abs(start.y - p.y) > 0.006)) {
      const t = {
        x: Math.min(start.x, p.x),
        y: Math.min(start.y, p.y),
        width: Math.abs(start.x - p.x),
        height: Math.abs(start.y - p.y),
      }
      if (t.width > 0.002 && t.height > 0.002) {
        onPreview(t)
        return t
      }
    }
    if (
      !state.photo ||
      !state.at ||
      Math.abs(state.at.x - p.x) > 0.003 ||
      Math.abs(state.at.y - p.y) > 0.004
    ) {
      const img = source()
      if (
        img &&
        (!state.photo || (img instanceof HTMLVideoElement && performance.now() - state.last > 250))
      ) {
        state.photo = capture(img)
        state.last = performance.now()
      }
      state.at = p
      state.index = 0
      state.options = candidates(p, targets, state.photo?.pixels)
    }
    const t = state.options[state.index]
    onPreview(t)
    return t
  }
  return (
    <div
      className="smart-picker"
      onPointerMove={update}
      onPointerLeave={() => {
        if (!state.start) onPreview()
      }}
      onPointerCancel={() => {
        state.start = undefined
        onPreview()
      }}
      onPointerDown={(e) => {
        if (e.button || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        state.start = pointInImage(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())
        update(e)
      }}
      onPointerUp={(e) => {
        if (!state.start) return
        const t = update(e)
        state.start = undefined
        onPreview()
        onPick(t, e.shiftKey, state.photo?.canvas)
      }}
      onWheel={(e) => {
        e.stopPropagation()
        state.index = Math.max(0, Math.min(state.options.length - 1, state.index + Math.sign(e.deltaY)))
        onPreview(state.options[state.index])
      }}
    />
  )
}
