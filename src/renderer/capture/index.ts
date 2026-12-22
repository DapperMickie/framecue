import type { CaptureBridge, CaptureOptions, CapturePreview, Clip, ClipMeta } from '../../shared/types'
import { type AudioInput, type LiveInputs, openInputs } from './inputs'
import type { AudioMix } from '../../shared/audio'
import type { AppLevels } from './audio-graph'
import { encoder, Recording } from './recorder'
import { inkVideo } from './ink-video'
import type { Transition } from '../../shared/scenes'

export interface CaptureCallbacks {
  onTime: (ms: number) => void
  onLevels: (microphone: number, systemAudio: number, apps?: AppLevels) => void
  /** Source ended or encoder stopped. Call stop() to save, or close() during preview. */
  onEnded: () => void
  /** Async failures only. The same stop/close rule applies as for onEnded. */
  onError: (error: Error) => void
  onWarning?: (message: string, key?: AudioInput) => void
}

export class CaptureEngine {
  private inputs?: LiveInputs
  private options?: CaptureOptions
  private controller?: AbortController
  private timer?: ReturnType<typeof setInterval>
  private recording?: Recording
  private starting?: Promise<void>
  private finishing?: Promise<Clip>
  private closing?: Promise<void>
  private interrupted = false
  private ink?: ReturnType<typeof inkVideo>

  get elapsed() {
    return this.recording?.elapsed ?? 0
  }

  updateInk = (canvas: HTMLCanvasElement | null) => this.ink?.update(canvas)

  switchScene(index: number, transition: Transition) {
    this.inputs?.switchScene?.(index, transition)
  }

  constructor(
    private readonly bridge: CaptureBridge,
    private readonly callbacks: CaptureCallbacks,
  ) {}

  async preview(options: CaptureOptions): Promise<CapturePreview> {
    if (this.starting || this.recording || this.finishing || this.closing) {
      throw new Error('Finish recording before switching sources.')
    }
    this.release()
    this.interrupted = false
    const controller = new AbortController()
    this.controller = controller
    try {
      const inputs = await openInputs(
        this.bridge,
        options,
        controller.signal,
        () => this.interrupt(),
        (message, key) => this.callbacks.onWarning?.(message, key),
        (error) => this.interrupt(error),
      )
      controller.signal.throwIfAborted()
      this.inputs = inputs
      this.options = options
      this.timer = setInterval(() => {
        this.callbacks.onLevels(...inputs.levels())
        if (this.recording) this.callbacks.onTime(this.recording.elapsed)
      }, 50)
      return inputs.preview
    } catch (error) {
      if (this.controller === controller) this.release()
      throw error
    }
  }

  async start(title: string): Promise<void> {
    if (this.starting || this.recording || this.finishing || this.closing) {
      throw new Error('A recording is already in progress.')
    }
    if (!this.inputs || !this.options || this.interrupted) {
      throw new Error('Choose a live screen, window or microphone before recording.')
    }
    this.starting = this.begin(this.inputs, this.options, title)
    try {
      await this.starting
    } finally {
      this.starting = undefined
    }
  }

  private async begin(inputs: LiveInputs, options: CaptureOptions, title: string) {
    const video = inputs.recording.getVideoTracks()[0]
    const settings = video?.getSettings()
    const meta: ClipMeta = {
      title,
      sourceName: options.sourceName,
      ...(options.voiceOnly && { voiceOnly: true }),
      width: settings?.width || inputs.preview.width,
      height: settings?.height || inputs.preview.height,
      fps: options.voiceOnly
        ? 0
        : options.plan
          ? options.fps
          : Math.max(1, Math.round(settings?.frameRate || options.fps)),
      ...inputs.audioStatus(),
    }
    let stream = meta.microphone || meta.systemAudio ? inputs.recording : inputs.preview.stream
    if (inputs.preview.drawing === 'preview') {
      this.ink = inkVideo(video, meta.fps, this.controller!.signal, (error) => this.interrupt(error))
      stream = new MediaStream([this.ink.track, ...stream.getAudioTracks()])
    }
    const recorder = encoder(stream, meta)
    const id = await this.bridge.begin(meta, options.voiceOnly ? undefined : options.plan?.scenes.length)
    let active: Recording | undefined
    try {
      if (
        this.inputs !== inputs ||
        this.interrupted ||
        (!options.voiceOnly && video.readyState !== 'live')
      ) {
        throw new Error('The selected source closed before recording started.')
      }
      if (inputs.audioStatus().systemAudio !== meta.systemAudio) {
        throw new Error('System audio disconnected during setup. Try again or turn off system audio.')
      }
      active = new Recording(id, recorder, this.bridge, (error) => this.interrupt(error))
      this.recording = active
      this.callbacks.onTime(0)
      await active.ready()
      if (this.recording !== active) throw new DOMException('Recording cancelled.', 'AbortError')
    } catch (error) {
      // close() owns cleanup when it interrupts a pending start.
      if (active && this.recording !== active) throw error
      this.recording = undefined
      if (active) await active.end().catch(() => undefined)
      await this.bridge.abort(id)
      throw error
    }
  }

  pause(): void {
    this.recording?.pause()
  }

  resume(): void {
    this.recording?.resume()
  }

  setMix(mix: AudioMix) {
    this.inputs?.setMix(mix)
  }

  setMuted(input: AudioInput, muted: boolean): void {
    this.inputs?.setMuted(input, muted)
  }

  stop(): Promise<Clip> {
    return (this.finishing ??= this.save().finally(() => {
      this.finishing = undefined
    }))
  }

  private async save(): Promise<Clip> {
    if (this.starting) await this.starting
    const active = this.recording
    if (!active) throw new Error('There is no active recording to save.')
    this.recording = undefined
    const pending = active.end()
    this.release()
    this.callbacks.onTime(active.elapsed)
    try {
      await pending
    } catch (error) {
      await this.bridge.abort(active.id)
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(reason + ' Check the library for a partial recording.')
    }
    const clip = await this.bridge.finish(active.id, active.elapsed)
    if (!active.warning) return clip
    return { ...clip, warning: [active.warning, clip.warning].filter(Boolean).join(' ') }
  }

  /** Release a preview or abandon a take. An in-progress save always wins. */
  close(): Promise<void> {
    if (this.finishing) return this.finishing.then(() => undefined)
    return (this.closing ??= this.discard().finally(() => {
      this.closing = undefined
    }))
  }

  private async discard() {
    const active = this.recording
    this.recording = undefined
    const pending = active?.end()
    this.release()
    if (active) {
      await pending?.catch(() => undefined)
      await this.bridge.abort(active.id)
    }
    if (this.starting) await this.starting.catch(() => undefined)
  }

  private interrupt(error?: Error) {
    if (this.interrupted || this.finishing || this.closing) return
    this.interrupted = true
    if (error) this.callbacks.onError(error)
    else this.callbacks.onEnded()
  }

  private release() {
    clearInterval(this.timer)
    this.controller?.abort()
    this.ink = undefined
    this.controller = undefined
    this.options = undefined
    this.inputs = undefined
    this.callbacks.onLevels(0, 0)
  }
}
