import { sceneRects, validateScenePlan, type ScenePlan, type Transition } from '../../shared/scenes'
import { supportsInkVideo } from './ink-video'

// Electron's Chromium build exposes the renderer-thread versions of these APIs.
declare const MediaStreamTrackProcessor: new (options: {
  track: MediaStreamTrack
  maxBufferSize: number
}) => { readable: ReadableStream<VideoFrame> }
declare const MediaStreamTrackGenerator: new (options: { kind: 'video' }) => MediaStreamTrack & {
  writable: WritableStream<VideoFrame>
}

type Context = OffscreenCanvasRenderingContext2D
type Motion = {
  source: number | Context
  type: 'fade' | 'slide'
  start: number
}

const backdrop = '#0c0f15'
const duration = 400

function surface(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })
  if (!ctx) throw new Error('Unable to create the scene canvas.')
  return ctx
}

/** One output track for the lifetime of a preview and take. Read each window
 * once, even when it appears in several scenes. Timers, rather than display
 * refresh events, drive motion while the studio window is hidden. */
export function sceneVideo(
  tracks: MediaStreamTrack[],
  plan: ScenePlan,
  height: number,
  fps: number,
  signal: AbortSignal,
  onError: (error: Error) => void,
) {
  signal.throwIfAborted()
  validateScenePlan(plan)
  if (tracks.length !== plan.sources.length || tracks.some((track) => track.readyState !== 'live'))
    throw new Error('Restore the selected windows before starting your scenes.')
  if (!supportsInkVideo()) throw new Error('Scene recording is unavailable in this runtime.')
  height ||= 1080
  const width = Math.round((height * 16) / 9)
  const output = surface(width, height)
  const track = new MediaStreamTrackGenerator({ kind: 'video' })
  track.contentHint = 'detail'
  const writer = track.writable.getWriter()
  const readers: ReadableStreamDefaultReader<VideoFrame>[] = []
  const frames: (VideoFrame | undefined)[] = new Array(tracks.length)
  const aspects = tracks.map(() => 0)
  const ended = new Set<number>()
  let pending = tracks.length
  let active = plan.active
  let motion: Motion | undefined
  let layer: Context | undefined
  let closed = false
  let writing = false
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let idle: ReturnType<typeof setInterval> | undefined
  let lastTime = -Infinity
  let baseline = 0
  const interval = 1000 / fps
  const lifecycle = new AbortController()

  function close() {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    lifecycle.abort()
    clearTimeout(timer)
    clearInterval(idle)
    for (const reader of readers) void reader.cancel().catch(() => undefined)
    for (const frame of frames) frame?.close()
    frames.length = 0
    layer = motion = undefined
    void writer.abort().catch(() => undefined)
    track.stop()
  }

  function fail(error: unknown) {
    if (closed) return
    close()
    onError(error instanceof Error ? error : new Error('The scene compositor stopped unexpectedly.'))
  }

  function paint(ctx: Context, index: number, offset = 0) {
    const { layout, sources } = plan.scenes[index]
    ctx.fillStyle = backdrop
    ctx.fillRect(offset, 0, width, height)
    const boxes = sceneRects(
      layout,
      sources.map((slot) => aspects[slot]),
      width,
      height,
    )
    sources.forEach((slot, i) => {
      const box = boxes[i]
      const x = Math.round(offset + box.x),
        y = Math.round(box.y)
      const w = Math.round(box.x + box.width) - Math.round(box.x)
      const h = Math.round(box.y + box.height) - y
      if (layout === 'pip' && i === 1) {
        const border = Math.max(2, Math.round(height / 360))
        ctx.fillStyle = '#8592ab'
        ctx.fillRect(x - border, y - border, w + border * 2, h + border * 2)
      }
      const source = tracks[slot]
      const frame = frames[slot]
      if (frame && source.readyState === 'live' && source.enabled && !source.muted) {
        ctx.drawImage(frame, x, y, w, h)
      } else {
        ctx.fillStyle = '#191f2a'
        ctx.fillRect(x, y, w, h)
        ctx.fillStyle = '#b4bfd2'
        ctx.font = '500 ' + Math.min(h / 10, height / 38) + 'px "Geist Variable", sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(
          ended.has(slot) || source.readyState === 'ended' ? 'Window closed' : 'Window unavailable',
          x + w / 2,
          y + h / 2,
          w * 0.9,
        )
      }
    })
  }

  function render(now: number) {
    if (!motion || now - motion.start >= duration) {
      motion = undefined
      paint(output, active)
      return
    }
    const t = (now - motion.start) / duration
    const progress = t * t * (3 - 2 * t)
    const shift = motion.type === 'slide' ? Math.round(progress * width) : 0
    if (typeof motion.source === 'number') paint(output, motion.source, -shift)
    else output.drawImage(motion.source.canvas, -shift, 0)
    if (motion.type === 'slide') {
      paint(output, active, width - shift)
    } else {
      // Fade a finished, opaque scene so overlapping PiP layers do not bleed through.
      layer ??= surface(width, height)
      paint(layer, active)
      output.globalAlpha = progress
      output.drawImage(layer.canvas, 0, 0)
      output.globalAlpha = 1
    }
  }

  async function present() {
    timer = undefined
    if (closed || pending) return
    writing = true
    dirty = false
    lastTime = performance.now()
    render(lastTime)
    // Anchor to the capture clock once. Source timestamps can have different
    // origins, and a static window can stop emitting for several seconds.
    const frame = new VideoFrame(output.canvas, { timestamp: Math.round(lastTime * 1000 + baseline) })
    try {
      await writer.write(frame)
    } finally {
      frame.close()
      writing = false
    }
    if (motion || dirty) schedule()
  }

  function schedule() {
    dirty = true
    if (closed || pending || writing || timer !== undefined) return
    const remaining = lastTime + interval - performance.now()
    if (remaining > 1) timer = setTimeout(() => void present().catch(fail), remaining)
    else void present().catch(fail)
  }

  function unavailable(index: number, permanently: boolean) {
    if (closed) return
    frames[index]?.close()
    frames[index] = undefined
    if (pending && aspects[index]) {
      aspects[index] = 0
      pending++
    }
    // A snapshot from an interrupted transition might include the lost source.
    if (motion && typeof motion.source !== 'number') motion = undefined
    if (permanently) {
      ended.add(index)
      if (pending) return fail(new Error('A selected window closed while opening the scenes.'))
    }
    schedule()
  }

  async function receive(index: number) {
    const source = tracks[index]
    while (!closed) {
      const { value, done } = await readers[index].read()
      if (done) {
        unavailable(index, true)
        return
      }
      if (closed || ended.has(index)) {
        value.close()
        return
      }
      if (source.muted || !source.enabled || value.displayWidth <= 2 || value.displayHeight <= 2) {
        value.close()
        unavailable(index, false)
        continue
      }
      frames[index]?.close()
      frames[index] = value
      if (!aspects[index]) {
        pending--
        if (!pending) baseline = value.timestamp - performance.now() * 1000
      }
      aspects[index] = value.displayWidth / value.displayHeight
      // Inactive windows stay ready for a cut without repainting the scene.
      if (motion || plan.scenes[active].sources.includes(index) || lastTime === -Infinity) schedule()
    }
  }

  signal.addEventListener('abort', close, { once: true })
  try {
    for (const source of tracks) {
      readers.push(
        new MediaStreamTrackProcessor({ track: source, maxBufferSize: 1 }).readable.getReader(),
      )
    }
    tracks.forEach((source, i) => {
      source.addEventListener('mute', () => unavailable(i, false), { signal: lifecycle.signal })
      source.addEventListener('ended', () => unavailable(i, true), { signal: lifecycle.signal })
      void receive(i).catch(fail)
    })
    idle = setInterval(() => {
      if (performance.now() - lastTime >= 750) schedule()
    }, 500)
  } catch (error) {
    close()
    throw error
  }

  return {
    track,
    switchScene(index: number, transition: Transition) {
      if (closed || !Number.isInteger(index) || !plan.scenes[index] || index === active) return
      if (transition === 'cut' || lastTime === -Infinity) motion = undefined
      else {
        // A second switch halfway through a fade starts from the actual
        // visible mix. Keep just one snapshot, regardless of switch count.
        let source: number | Context = active
        if (motion) {
          source = typeof motion.source === 'number' ? surface(width, height) : motion.source
          source.drawImage(output.canvas, 0, 0)
        }
        motion = { source, type: transition, start: performance.now() }
      }
      active = index
      schedule()
    },
  }
}
