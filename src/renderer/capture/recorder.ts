import type { CaptureBridge, ClipMeta } from '../../shared/types'
import { ChunkWriter, withDeadline } from './chunk-writer'

export function encoder(stream: MediaStream, meta: ClipMeta) {
  const audio = stream.getAudioTracks().length > 0
  if (meta.voiceOnly) {
    if (!audio || stream.getVideoTracks().length) throw new Error('Expected microphone audio only.')
    const mimeType = 'audio/webm;codecs=opus'
    if (!MediaRecorder.isTypeSupported(mimeType))
      throw new Error('No compatible WebM Opus audio encoder is available.')
    return new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128_000 })
  }
  const rate = Math.round(meta.width * meta.height * meta.fps * 0.1)
  const options = {
    videoBitsPerSecond: Math.max(1_500_000, Math.min(rate, 20_000_000)),
    videoKeyFrameIntervalDuration: 2_000,
    ...(audio && { audioBitsPerSecond: 128_000 }),
  }
  for (const codec of ['vp9', 'vp8']) {
    const mimeType = 'video/webm;codecs=' + codec + (audio ? ',opus' : '')
    if (!MediaRecorder.isTypeSupported(mimeType)) continue
    try {
      return new MediaRecorder(stream, { ...options, mimeType })
    } catch (error) {
      if (!(error instanceof Error && error.name === 'NotSupportedError')) throw error
    }
  }
  throw new Error('No compatible WebM video encoder is available.')
}

export class Recording {
  private readonly writer: ChunkWriter
  private readonly stopped: Promise<void>
  private readonly started: Promise<void>
  private startTime = performance.now()
  private pausedAt?: number
  private stopping = false
  warning?: string

  constructor(
    readonly id: string,
    private readonly recorder: MediaRecorder,
    bridge: CaptureBridge,
    onInterrupt: (error?: Error) => void,
  ) {
    this.writer = new ChunkWriter((sequence, data) => bridge.append(id, sequence, data), onInterrupt)
    recorder.ondataavailable = (event) => this.writer.push(event.data)
    let ready = false
    this.started = new Promise((resolve, reject) => {
      recorder.onstart = () => {
        ready = true
        resolve()
      }
      recorder.onerror = (event) => {
        const error =
          event.error instanceof Error ? event.error : new Error('The encoder stopped unexpectedly.')
        this.warning = error.message
        if (!ready) reject(error)
        else if (!this.stopping) onInterrupt(error)
      }
    })
    this.stopped = new Promise((resolve) => {
      recorder.onstop = () => {
        resolve()
        if (!this.stopping) onInterrupt()
      }
    })
    recorder.start(1_000)
  }

  // On cold startup Chromium can report state=recording before it can mux
  // a usable WebM. Stopping in that window produces a zero-byte Blob.
  async ready() {
    await withDeadline(
      this.started,
      10_000,
      'The encoder received no frames. Check the source and try again.',
    )
  }

  get elapsed() {
    return Math.max(0, Math.round((this.pausedAt ?? performance.now()) - this.startTime))
  }

  pause() {
    if (this.recorder.state !== 'recording') return
    this.recorder.pause()
    this.pausedAt = performance.now()
  }

  resume() {
    if (this.pausedAt === undefined || this.recorder.state !== 'paused') return
    this.recorder.resume()
    this.startTime += performance.now() - this.pausedAt
    this.pausedAt = undefined
  }

  async end() {
    this.stopping = true
    this.pausedAt ??= performance.now()
    if (this.recorder.state !== 'inactive') this.recorder.stop()
    await withDeadline(this.stopped, 10_000, 'The encoder took too long to stop.')
    await this.writer.drain()
  }
}
