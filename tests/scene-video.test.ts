import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { sceneVideo } from '../src/renderer/capture/scene-video'
import { sceneRects, validateScenePlan, type ScenePlan } from '../src/shared/scenes'

const plan: ScenePlan = {
  sources: [
    { id: 'window:1:0', name: 'Phone' },
    { id: 'window:2:0', name: 'Browser' },
  ],
  scenes: [
    { name: 'Compare', layout: 'split', sources: [0, 1] },
    { name: 'Phone', layout: 'single', sources: [0] },
    { name: 'Web', layout: 'single', sources: [1] },
  ],
  active: 0,
  transition: 'fade',
}

test('scene plans reject missing, duplicate and unreferenced windows before capture', () => {
  validateScenePlan(plan)
  assert.throws(
    () => validateScenePlan({ ...plan, sources: [...plan.sources, { id: '', name: 'Unassigned' }] }),
    /source 3/,
  )
  assert.throws(
    () => validateScenePlan({ ...plan, sources: [...plan.sources, ...plan.sources] }),
    /each window once/,
  )
  assert.throws(() => validateScenePlan({ ...plan, scenes: [plan.scenes[1]] }), /Browser/)
  assert.throws(() => validateScenePlan({ ...plan, active: 0.1 }), /starting scene/)
  for (const sources of [[], [0], [1, 1], [-1, 0], [1, 2], [0, 1.5]]) {
    assert.throws(
      () => validateScenePlan({ ...plan, scenes: [{ ...plan.scenes[0], sources }] }),
      /Compare/,
    )
  }
})

test('split uses full phone height and gives the browser the remaining width in either order', () => {
  for (const phone of [0, 1]) {
    const aspects = phone ? [16 / 9, 9 / 16] : [9 / 16, 16 / 9]
    const boxes = sceneRects('split', aspects, 1280, 720)
    assert.equal(boxes[phone].width, 405)
    assert.equal(boxes[phone].height, 720)
    assert.equal(boxes[1 - phone].width, 875)
    assert.equal(boxes[0].x + boxes[0].width, boxes[1].x)
    boxes.forEach((box, i) => assert.equal(box.width / box.height, aspects[i]))
  }
  const [main, inset] = sceneRects('pip', [16 / 9, 9 / 16], 1280, 720)
  assert.equal(main.width, 1280)
  assert.ok(inset.x > 800 && inset.y > 360 && inset.x + inset.width < 1280)
  const [a, b] = sceneRects('stack', [2, 1], 1280, 720)
  assert.equal(a.y + a.height, b.y)
  assert.equal(a.width, 2 * b.width)
})

test('grid has no fixed source limit and centers an incomplete last row', () => {
  const sources = Array.from({ length: 37 }, (_, i) => ({ id: 'window:' + i, name: String(i) }))
  validateScenePlan({
    ...plan,
    sources,
    scenes: [{ name: 'All', layout: 'grid', sources: sources.map((_, i) => i) }],
  })
  const boxes = sceneRects(
    'grid',
    sources.map(() => 16 / 9),
    1920,
    1080,
  )
  assert.equal(boxes.length, 37)
  const last = boxes.at(-1)!
  assert.ok(Math.abs(1920 - last.width - last.x - boxes.at(-2)!.x) < 0.001)
  for (const { x, y, width, height } of boxes) {
    assert.ok(x >= -0.001 && y >= -0.001 && x + width <= 1920.001 && y + height <= 1080.001)
    assert.ok(Math.abs(width / height - 16 / 9) < 0.0001)
  }
})

// Record paint operations instead of rasterizing in Node. An injected wall clock
// and writer make transitions and backpressure deterministic on slow builders.
function setup(t: TestContext, write?: () => Promise<void>) {
  let now = 0
  const frames = new Set<Frame>()
  const outputs: { timestamp: number; painted: string[] }[] = []
  const errors: Error[] = []
  const controller = new AbortController()
  class Source extends EventTarget {
    readyState = 'live'
    muted = false
    enabled = true
    feed!: ReadableStreamDefaultController<Frame>
  }
  class Frame {
    displayWidth = 1280
    displayHeight = 720
    painted: string[]
    timestamp: number
    constructor(canvas: { painted: string[] }, options: { timestamp: number }) {
      this.painted = [...canvas.painted]
      this.timestamp = options.timestamp
      frames.add(this)
    }
    close() {
      frames.delete(this)
    }
  }
  class Canvas {
    painted: string[] = []
    globalAlpha = 1
    get canvas() {
      return this
    }
    getContext() {
      return this
    }
    fillRect(x: number, _y: number, w: number) {
      if (x <= 0 && w === 1280) this.painted = []
    }
    fillText(label: string) {
      this.painted.push(label)
    }
    drawImage(image: Frame | Canvas, x: number) {
      if (image instanceof Canvas && this.globalAlpha === 1 && x <= 0) this.painted = []
      this.painted.push(image.painted.join('+') + '@' + x + '*' + this.globalAlpha)
    }
  }
  class Processor {
    readable: ReadableStream<Frame>
    constructor({ track }: { track: Source }) {
      this.readable = new ReadableStream({
        start(c) {
          track.feed = c
        },
      })
    }
  }
  class Generator {
    readyState = 'live'
    writable = new WritableStream<Frame>({
      write(frame) {
        outputs.push({ timestamp: frame.timestamp, painted: frame.painted })
        return write?.()
      },
    })
    stop() {
      this.readyState = 'ended'
    }
  }
  const globals = {
    performance: { now: () => now },
    MediaStreamTrackProcessor: Processor,
    MediaStreamTrackGenerator: Generator,
    OffscreenCanvas: Canvas,
    VideoFrame: Frame,
  }
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() =>
      original
        ? Object.defineProperty(globalThis, name, original)
        : Reflect.deleteProperty(globalThis, name),
    )
  }
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const sources = [new Source(), new Source()]
  const result = sceneVideo(
    sources as unknown as MediaStreamTrack[],
    plan,
    720,
    20,
    controller.signal,
    (error) => errors.push(error),
  )
  t.after(() => controller.abort())
  async function push(index: number, name: string) {
    const frame = new Frame({ painted: [name] }, { timestamp: index === 0 ? 99999999 : 500 })
    sources[index].feed.enqueue(frame)
    await tick()
  }
  async function advance(ms: number) {
    now += ms
    t.mock.timers.tick(ms)
    await tick()
  }
  return { advance, push, outputs, controller, sources, frames, errors, ...result }
}

test('static windows cut, fade and slide on one continuous clock and refresh when hidden', async (t) => {
  const { push, switchScene, outputs, advance, controller, frames, track, errors } = setup(t)
  await push(0, 'first')
  assert.equal(outputs.length, 0)
  await push(1, 'second')
  assert.deepEqual(outputs.at(-1)?.painted, ['first@0*1', 'second@640*1'])
  switchScene(1, 'cut')
  await advance(50)
  assert.deepEqual(outputs.at(-1)?.painted, ['first@0*1'])
  switchScene(2, 'fade')
  await advance(200)
  assert.deepEqual(outputs.at(-1)?.painted, ['first@0*1', 'second@0*1@0*0.5'])
  await advance(200)
  assert.deepEqual(outputs.at(-1)?.painted, ['second@0*1'])
  switchScene(1, 'slide')
  await advance(200)
  assert.deepEqual(outputs.at(-1)?.painted, ['second@-640*1', 'first@640*1'])
  await advance(200)
  assert.deepEqual(outputs.at(-1)?.painted, ['first@0*1'])
  await advance(1000)
  assert.deepEqual(
    outputs.map((frame) => frame.timestamp),
    [500, 50500, 250500, 450500, 650500, 850500, 1850500],
  )
  controller.abort()
  assert.equal(track.readyState, 'ended')
  assert.equal(frames.size, 0)
  assert.deepEqual(errors, [])
})

test('rapid switches start at the last visible mix, and a cut cancels pending motion', async (t) => {
  const { push, advance, switchScene, outputs } = setup(t)
  await push(0, 'phone')
  await push(1, 'web')
  switchScene(2, 'fade')
  await advance(200)
  const mix = outputs.at(-1)!.painted.join('+')
  switchScene(1, 'slide')
  await advance(200)
  assert.deepEqual(outputs.at(-1)?.painted, [mix + '@0*1@-640*1', 'phone@640*1'])
  switchScene(0, 'cut')
  await advance(50)
  assert.deepEqual(outputs.at(-1)?.painted, ['phone@0*1', 'web@640*1'])
  const count = outputs.length
  await advance(500)
  assert.equal(outputs.length, count)
})

test('mute and close discard a window immediately without losing other windows', async (t) => {
  const { sources, push, advance, outputs, errors, frames } = setup(t)
  await push(0, 'phone')
  await push(1, 'web')
  sources[0].muted = true
  sources[0].dispatchEvent(new Event('mute'))
  await advance(100)
  assert.deepEqual(outputs.at(-1)?.painted, ['Window unavailable', 'web@640*1'])
  assert.equal(frames.size, 1)
  sources[0].muted = false
  await push(0, 'restored')
  await advance(100)
  assert.deepEqual(outputs.at(-1)?.painted, ['restored@0*1', 'web@640*1'])
  sources[1].readyState = 'ended'
  sources[1].dispatchEvent(new Event('ended'))
  await advance(100)
  assert.deepEqual(outputs.at(-1)?.painted, ['restored@0*1', 'Window closed'])
  assert.deepEqual(errors, [])
})

test('interrupted setup releases all frames before reporting the missing window', async (t) => {
  const { push, sources, track, frames, errors } = setup(t)
  await push(0, 'phone')
  sources[1].feed.close()
  await tick()
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /closed/)
  assert.equal(track.readyState, 'ended')
  assert.equal(frames.size, 0)
})

test('backpressure coalesces changes and cleans up only the generated track', async (t) => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { push, advance, outputs, controller, frames, track, sources, errors } = setup(t, () => gate)
  await push(0, 'phone')
  await push(1, 'web')
  await advance(100)
  await push(0, 'intermediate')
  await push(0, 'latest')
  assert.equal(frames.size, 3)
  release()
  await tick()
  assert.deepEqual(outputs.at(-1)?.painted, ['latest@0*1', 'web@640*1'])
  controller.abort()
  assert.equal(frames.size, 0)
  assert.equal(track.readyState, 'ended')
  assert.ok(sources.every((source) => source.readyState === 'live'))
  assert.deepEqual(errors, [])
})
