import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  InkHistory,
  paintLabel,
  pointInImage,
  rasterSize,
  squareEnd,
  wrapText,
  type Mark,
} from '../src/renderer/ink/geometry'

test('labels preserve line breaks, wrap phrases and split long identifiers', () => {
  const width = (s: string) => s.length
  assert.deepEqual(wrapText('Fix this first\n\nnext', 8, width), ['Fix this', 'first', '', 'next'])
  assert.deepEqual(wrapText('abcdefghijk', 5, width), ['abcde', 'fghij', 'k'])
})

test('positioned text shifts up and left at image edges and undoes as one mark', () => {
  const history = new InkHistory()
  const label: Mark = {
    tool: 'text',
    color: '#ff405f',
    weight: 5,
    text: 'Fix this\nfirst',
    start: { x: 1, y: 1 },
  }
  const lines: string[] = []
  const ctx = {
    canvas: { width: 1920, height: 1080 },
    measureText(text: string) {
      return { width: text.length * 22 }
    },
    strokeText() {},
    fillText(text: string) {
      lines.push(text)
    },
  } as unknown as CanvasRenderingContext2D
  const { x, y, w, h } = paintLabel(ctx, label)
  assert.equal(x + w < 1920 && y + h < 1080, true)
  assert.deepEqual(lines, ['Fix this', 'first'])
  history.add(label)
  history.undo()
  assert.deepEqual(history.marks, [])
  history.redo()
  assert.deepEqual(history.marks, [label])
})

test('display ink follows DPR and preview ink stays sharp with bounded raster dimensions', () => {
  assert.deepEqual(rasterSize(800, 450, 1.5, false), { width: 1200, height: 675 })
  assert.deepEqual(rasterSize(800, 450, 1.5, true), { width: 1920, height: 1080 })
  assert.deepEqual(rasterSize(270, 480, 1, true), { width: 1080, height: 1920 })
  assert.deepEqual(rasterSize(720, 36, 1, true), { width: 2560, height: 128 })
  assert.deepEqual(rasterSize(3200, 1800, 2, true), { width: 4096, height: 2304 })
})

test('ink coordinates account for letterboxing, clamp captured drags and survive scaling', () => {
  const box = { left: 80, top: 135, width: 960, height: 540 }
  assert.deepEqual(pointInImage(320, 405, box), { x: 0.25, y: 0.5 })
  assert.deepEqual(pointInImage(560, 675, { ...box, width: 1920, height: 1080 }), { x: 0.25, y: 0.5 })
  assert.deepEqual(pointInImage(-20, 800, box), { x: 0, y: 1 })
  assert.deepEqual(pointInImage(1050, 0, box), { x: 1, y: 0 })
})

test('Shift keeps square and circle dimensions equal in pixels for reverse and portrait drags', () => {
  const start = { x: 0.5, y: 0.5 }
  assert.deepEqual(squareEnd(start, { x: 0.375, y: 0.4 }, 1000, 500), { x: 0.375, y: 0.25 })
  assert.deepEqual(squareEnd(start, { x: 0.525, y: 0.75 }, 500, 1000), { x: 1, y: 0.75 })
  assert.deepEqual(squareEnd(start, { x: 0.25, y: 0.5 }, 1000, 500), { x: 0.25, y: 1 })
})

test('a constrained shape stays within the selected image on a drag near an edge', () => {
  const start = { x: 0.125, y: 0.25 }
  assert.deepEqual(squareEnd(start, { x: 0.1, y: 0.9 }, 800, 400), { x: 0, y: 0.5 })
})

test('clear and completed strokes support undo, redo and a fresh branch after undo', () => {
  const history = new InkHistory()
  const first: Mark = { tool: 'pen', color: '#ffffff', weight: 5, points: [{ x: 0.5, y: 0.5 }] }
  const next: Mark = { ...first, tool: 'ellipse', points: [...first.points, { x: 0.7, y: 0.9 }] }
  history.clear()
  history.undo()
  assert.equal(history.canUndo, false)
  history.add(first)
  history.add(next)
  history.clear()
  assert.deepEqual(history.marks, [])
  history.undo()
  assert.deepEqual(history.marks, [first, next])
  history.redo()
  assert.deepEqual(history.marks, [])
  history.undo()
  history.undo()
  assert.deepEqual(history.marks, [first])
  history.add(first)
  assert.equal(history.canRedo, false)
  history.redo()
  assert.deepEqual(history.marks, [first, first])
})
