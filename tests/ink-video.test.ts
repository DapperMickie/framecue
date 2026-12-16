import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { inkVideo, supportsInkVideo } from '../src/renderer/capture/ink-video'

function setup(t: TestContext, write?: () => Promise<void>, crop?: import('../src/shared/types').Frame) {
  let now = 0
  const frames = new Set<Frame>()
  const sent: Array<[number, string]> = []
  const errors: Error[] = []
  const abort = new AbortController()
  let input!: ReadableStreamDefaultController<Frame>
  class Frame {
    displayWidth = 1280
    displayHeight = 720
    timestamp: number
    pixels: string
    constructor(source: { pixels: string }, options: { timestamp: number }) {
      this.timestamp = options.timestamp
      this.pixels = source.pixels
      frames.add(this)
    }
    clone() {
      return new Frame(this, this)
    }
    close() {
      frames.delete(this)
    }
  }
  class Canvas {
    pixels = ''
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
    getContext() {
      return {
        canvas: this,
        drawImage: (layer: Frame | { pixels: string }, ...rect: number[]) => {
          assert.deepEqual(rect, crop ? [320, 180, 640, 360, 0, 0, 320, 180] : [0, 0, 1280, 720])
          this.pixels = layer instanceof Frame ? layer.pixels : this.pixels + layer.pixels
        },
      }
    }
  }
  class Generator {
    readyState = 'live'
    writable = new WritableStream<Frame>({
      write(frame) {
        sent.push([frame.timestamp, frame.pixels])
        return write?.()
      },
    })
    stop() {
      this.readyState = 'ended'
    }
  }
  class Processor {
    readable = new ReadableStream<Frame>({
      start: (controller) => {
        input = controller
      },
    })
  }
  const install = (key: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  install('performance', { now: () => now })
  install('MediaStreamTrackProcessor', Processor)
  install('MediaStreamTrackGenerator', Generator)
  install('VideoFrame', Frame)
  install('OffscreenCanvas', Canvas)
  assert.ok(supportsInkVideo())
  const source = { readyState: 'live', muted: false, enabled: true }
  const video = inkVideo(source as MediaStreamTrack, 30, abort.signal, (e) => errors.push(e), crop, 180)
  t.after(() => abort.abort())
  return {
    source,
    advance: (ms: number) => {
      now += ms
    },
    sent,
    frames,
    errors,
    abort,
    video,
    async push(pixels: string, timestamp: number) {
      now += 100
      input.enqueue(new Frame({ pixels }, { timestamp }))
      await tick()
    },
    async edit(mark: string | null) {
      now += 100
      video.update(
        mark ? ({ pixels: mark, width: 640, height: 360 } as unknown as HTMLCanvasElement) : null,
      )
      await tick()
    },
  }
}

test('static source edits use the original pixels and advance the capture clock through a clear', async (t) => {
  const { push, edit, sent, abort, video, frames, errors } = setup(t)
  await push('window', 9000)
  await edit('+square')
  await edit('+circle')
  await edit(null)
  await push('late', 30000)
  await push('live', 600000)
  assert.deepEqual(sent, [
    [9000, 'window'],
    [109000, 'window+square'],
    [209000, 'window+circle'],
    [309000, 'window'],
    [309001, 'late'],
    [600000, 'live'],
  ])
  abort.abort()
  await edit('+stale')
  assert.equal(sent.length, 6)
  assert.equal(frames.size, 0)
  assert.equal(video.track.readyState, 'ended')
  assert.deepEqual(errors, [])
})

test('a late recorder gets a static frame without repeating pixels on mute', async (t) => {
  let refresh!: () => void
  t.mock.method(globalThis, 'setInterval', (callback: () => void) => {
    refresh = callback
    return undefined
  })
  const { push, advance, source, sent } = setup(t)
  await push('first', 5000)
  advance(1000)
  refresh()
  await tick()
  source.muted = true
  advance(1000)
  refresh()
  await tick()
  source.muted = false
  source.enabled = false
  advance(1000)
  refresh()
  await tick()
  assert.deepEqual(sent, [
    [5000, 'first'],
    [1005000, 'first'],
  ])
})

test('an occupied encoder retains only the latest source and ink, then drains on abort', async (t) => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { push, edit, sent, abort, frames, errors } = setup(t, () => gate)
  await push('first', 0)
  await edit('+old')
  await push('second', 200000)
  await push('third', 300000)
  await edit('+new')
  assert.equal(frames.size, 2)
  release()
  await tick()
  assert.deepEqual(sent, [
    [0, 'first'],
    [300000, 'third+new'],
  ])
  abort.abort()
  assert.equal(frames.size, 0)
  assert.deepEqual(errors, [])
})

test('a failed generator closes frames and reports only once', async (t) => {
  const { push, edit, sent, video, frames, errors } = setup(t, async () => {
    throw new Error('Encoder lost')
  })
  await push('window', 0)
  await edit('+stale')
  assert.equal(sent.length, 1)
  assert.deepEqual(
    errors.map((e) => e.message),
    ['Encoder lost'],
  )
  assert.equal(video.track.readyState, 'ended')
  assert.equal(frames.size, 0)
})

test('frame selection crops the first and subsequent frames before applying the height limit', async (t) => {
  const { push, sent, errors } = setup(t, undefined, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 })
  await push('first', 0)
  await push('second', 100000)
  assert.deepEqual(errors, [])
  assert.deepEqual(sent, [
    [0, 'first'],
    [100000, 'second'],
  ])
})
