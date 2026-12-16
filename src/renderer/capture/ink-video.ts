// Electron exposes Chromium's track transforms in the renderer. These main-thread
// constructors aren't in lib.dom, which only includes the standard WebCodecs types.
declare const MediaStreamTrackProcessor: new (options: {
  track: MediaStreamTrack
  maxBufferSize: number
}) => { readable: ReadableStream<VideoFrame> }
declare const MediaStreamTrackGenerator: new (options: { kind: 'video' }) => MediaStreamTrack & {
  writable: WritableStream<VideoFrame>
}

export function supportsInkVideo() {
  return (
    typeof MediaStreamTrackProcessor === 'function' &&
    typeof MediaStreamTrackGenerator === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof VideoFrame === 'function'
  )
}

/** Present a window's own pixels plus its ink, without recording any studio controls.
 * The native track still supplies the preview and owns the capture lifetime. */
export function inkVideo(
  source: MediaStreamTrack,
  fps: number,
  signal: AbortSignal,
  onError: (err: Error) => void,
  crop?: import('../../shared/types').Frame,
  maxHeight = 0,
) {
  signal.throwIfAborted()
  const track = new MediaStreamTrackGenerator({ kind: 'video' })
  track.contentHint = 'detail'
  const writer = track.writable.getWriter()
  let reader: ReadableStreamDefaultReader<VideoFrame>
  try {
    reader = new MediaStreamTrackProcessor({ track: source, maxBufferSize: 1 }).readable.getReader()
  } catch (error) {
    track.stop()
    throw error
  }

  let ink: HTMLCanvasElement | null = null
  let context: OffscreenCanvasRenderingContext2D | null = null
  let latest: VideoFrame | undefined
  let arrived = 0
  let lastTime = -Infinity
  let lastTimestamp = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing = false
  let dirty = false
  let closed = false
  const interval = 1000 / fps
  // The recorder can attach after the first frame while the file is opened.
  // A low-rate refresh keeps static windows recordable and live clips advancing.
  const idle = setInterval(() => {
    if (latest && performance.now() - lastTime >= 750) schedule()
  }, 500)

  function close() {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    clearTimeout(timer)
    clearInterval(idle)
    latest?.close()
    latest = undefined
    ink = null
    context = null
    void reader.cancel().catch(() => undefined)
    void writer.abort().catch(() => undefined)
    track.stop()
  }
  signal.addEventListener('abort', close, { once: true })

  function fail(error: unknown) {
    if (closed) return
    close()
    onError(error instanceof Error ? error : new Error('The drawing layer stopped unexpectedly.'))
  }

  function compose(frame: VideoFrame, timestamp: number) {
    // Keep an unmodified source for the next edit. A clone shares its buffer.
    // Repeated frames (including clears) must be rebuilt from pixels. Chromium
    // can otherwise reuse the old capture time even with a timestamp override.
    if (!crop && !ink && timestamp === frame.timestamp) return frame.clone()
    const { displayWidth: w, displayHeight: h } = frame
    const x = crop ? Math.ceil(w * crop.x - 1e-7) : 0,
      y = crop ? Math.ceil(h * crop.y - 1e-7) : 0
    const sw = crop ? Math.floor(w * (crop.x + crop.width) + 1e-7) - x : w
    const sh = crop ? Math.floor(h * (crop.y + crop.height) + 1e-7) - y : h
    const scale = crop && maxHeight ? Math.min(1, maxHeight / sh) : 1
    const width = Math.round(sw * scale),
      height = Math.round(sh * scale)
    if (!context || context.canvas.width !== width || context.canvas.height !== height) {
      context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })
      if (!context) throw new Error('Could not draw onto the recording.')
    }
    if (crop) context.drawImage(frame, x, y, sw, sh, 0, 0, width, height)
    else context.drawImage(frame, 0, 0, width, height)
    if (ink?.width && ink.height) context.drawImage(ink, 0, 0, width, height)
    return new VideoFrame(context.canvas, { timestamp })
  }

  async function present() {
    timer = undefined
    if (closed || !latest || source.readyState === 'ended' || source.muted || source.enabled === false)
      return
    writing = true
    dirty = false
    lastTime = performance.now()
    // Stationary windows can stop producing frames. Advance their original
    // microsecond clock when edits alone drive the video, never moving it back.
    const timestamp =
      latest.timestamp > lastTimestamp
        ? latest.timestamp
        : Math.max(lastTimestamp + 1, latest.timestamp + Math.round((lastTime - arrived) * 1000))
    lastTimestamp = timestamp
    const output = compose(latest, timestamp)
    try {
      await writer.write(output)
    } finally {
      output.close()
      writing = false
    }
    if (dirty) schedule()
  }

  // Keep only the newest frame and edit during backpressure. Neither recording
  // nor drawing depends on animation ticks from a visible browser window.
  function schedule() {
    dirty = true
    if (writing || timer !== undefined || !latest || closed) return
    const remaining = lastTime + interval - performance.now()
    if (remaining > 1) timer = setTimeout(() => void present().catch(fail), remaining)
    else void present().catch(fail)
  }

  async function receive() {
    while (!closed) {
      const { value, done } = await reader.read()
      if (done) {
        if (!closed && source.readyState === 'live')
          throw new Error('The video source stopped sending frames.')
        return
      }
      if (closed) {
        value.close()
        return
      }
      latest?.close()
      latest = value
      arrived = performance.now()
      schedule()
    }
  }
  void receive().catch(fail)
  return {
    track,
    update(canvas: HTMLCanvasElement | null) {
      if (closed) return
      ink = canvas
      schedule()
    },
  }
}
