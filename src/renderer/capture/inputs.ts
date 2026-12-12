import type { CaptureBridge, CaptureOptions, CapturePreview } from '../../shared/types'
import { withDeadline } from './chunk-writer'
import { supportsInkVideo } from './ink-video'

import { readMix, type AudioMix } from '../../shared/audio'
import { connectAudio, type AudioInput, type AppLevels } from './audio-graph'
export type { AudioInput } from './audio-graph'

export interface LiveInputs {
  preview: CapturePreview
  recording: MediaStream
  audioStatus: () => Pick<CapturePreview, AudioInput>
  setMuted: (input: AudioInput, muted: boolean) => void
  setMix: (mix: AudioMix) => void
  levels: () => [number, number, AppLevels?]
}

function mediaFailure(reason: unknown, microphone: boolean): Error {
  const error = reason instanceof Error ? reason : new Error(String(reason))
  switch (error.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new Error(
        microphone
          ? 'Allow microphone access in system settings or turn off the microphone.'
          : 'Screen capture was denied. Allow screen recording in system settings and choose a source again.',
      )
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new Error(
        microphone
          ? 'That microphone is unavailable. Choose a different input or turn off the microphone.'
          : 'The selected screen or window is unavailable. Choose a source again.',
      )
    case 'NotReadableError':
      return new Error(
        microphone
          ? 'Could not open the microphone. Check whether another app is using it.'
          : 'Unable to capture this source. Try another screen or window, or disable system audio.',
      )
    default:
      return error
  }
}

// Permission prompts can outlive a closed preview. Even late results must be released.
async function acquire(request: Promise<MediaStream>, signal: AbortSignal, mic = false) {
  let stream: MediaStream
  try {
    stream = await request
  } catch (reason) {
    signal.throwIfAborted()
    throw mediaFailure(reason, mic)
  }
  const release = () => stream.getTracks().forEach((track) => track.stop())
  if (signal.aborted) {
    release()
    signal.throwIfAborted()
  }
  signal.addEventListener('abort', release, { once: true })
  return stream
}

// Chromium may initially advertise the requested bounds, especially for a
// window. Wait for a real frame before reporting size or arming the recorder.
async function dimensions(stream: MediaStream, signal: AbortSignal) {
  const probe = document.createElement('video')
  probe.muted = true
  probe.playsInline = true
  probe.srcObject = stream
  const disconnect = () => {
    probe.pause()
    probe.srcObject = null
  }
  signal.addEventListener('abort', disconnect, { once: true })
  try {
    await withDeadline(
      probe.play(),
      8_000,
      'No frames arrived. Make sure the selected window is visible.',
    )
    return { width: probe.videoWidth, height: probe.videoHeight }
  } finally {
    signal.removeEventListener('abort', disconnect)
    disconnect()
  }
}

// Chromium can deliver a live 2 × 2 placeholder for a minimized window.
// Check the first rendered frame and the current track at recording startup.
function requireVisibleFrame({ width, height }: Pick<MediaTrackSettings, 'width' | 'height'>) {
  if ((width !== undefined && width <= 2) || (height !== undefined && height <= 2)) {
    throw new Error(
      'The selected source is too small to capture. Restore the window or choose another source.',
    )
  }
}

async function warmAudio(context: AudioContext, signal: AbortSignal) {
  if (context.state !== 'running') await context.resume()
  // On a cold device the graph can be "running" while its playback clock
  // is still zero. Wait for a few render quanta, without requiring speech.
  while (context.currentTime < 0.025) {
    signal.throwIfAborted()
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
}

export async function openInputs(
  bridge: CaptureBridge,
  options: CaptureOptions,
  signal: AbortSignal,
  onEnded: () => void,
  onWarning: (message: string, key?: AudioInput) => void,
): Promise<LiveInputs> {
  const devices = navigator.mediaDevices
  if (!devices?.getDisplayMedia) throw new Error('Screen recording is unavailable in this environment.')
  const mix = readMix(options.mix)
  const apps = options.systemAudio && mix.mode === 'apps'
  const loopback = options.systemAudio && !apps
  // Selected-app mode must never ask Chromium for the entire desktop mix.
  const drawing = await bridge.selectSource(options.sourceId, loopback)
  signal.throwIfAborted()

  // The native track owns source lifetime, including for annotated windows.
  const display = await acquire(
    devices.getDisplayMedia({
      video: {
        frameRate: { ideal: options.fps, max: options.fps },
        ...(options.maxHeight > 0 && { height: { max: options.maxHeight } }),
      },
      audio: loopback,
    }),
    signal,
  )
  const video = display.getVideoTracks()[0]
  if (!video || video.readyState !== 'live') throw new Error('The selected video source is unavailable.')
  video.addEventListener('ended', onEnded, { once: true, signal })
  video.contentHint = 'detail'

  let mic: MediaStreamTrack | undefined
  if (options.microphone) {
    const stream = await acquire(
      devices.getUserMedia({
        video: false,
        audio: {
          ...(options.micId && { deviceId: { exact: options.micId } }),
          echoCancellation: true,
          noiseSuppression: true,
        },
      }),
      signal,
      true,
    )
    mic = stream.getAudioTracks().find((track) => track.readyState === 'live')
    if (!mic)
      throw new Error('The microphone produced no audio track. Choose another input or turn it off.')
  }

  signal.throwIfAborted()
  // A denied loopback request can leave an ended audio track in the stream.
  // Inspect it after the microphone prompt, which may have taken some time.
  const desktop = loopback
    ? display.getAudioTracks().find((track) => track.readyState === 'live')
    : undefined
  const recording = new MediaStream([video])
  const previewStream = new MediaStream([video])
  let graph: Awaited<ReturnType<typeof connectAudio>> | undefined
  if (mic || desktop || apps) {
    const context = new AudioContext({ sampleRate: 48_000 })
    const destination = context.createMediaStreamDestination()
    signal.addEventListener(
      'abort',
      () => {
        destination.stream.getTracks().forEach((track) => track.stop())
        void context.close().catch(() => undefined)
      },
      { once: true },
    )
    graph = await connectAudio(context, destination, bridge, mix, mic, desktop, apps, signal, onWarning)
    await withDeadline(
      warmAudio(context, signal),
      5_000,
      'Audio did not start. Try opening the source again.',
    )
    signal.throwIfAborted()
    recording.addTrack(destination.stream.getAudioTracks()[0])
  }

  signal.throwIfAborted()
  const { width, height } = await dimensions(previewStream, signal)
  signal.throwIfAborted()
  if (!width || !height || video.readyState !== 'live')
    throw new Error('The display source stopped before it was ready.')
  requireVisibleFrame({ width, height })

  // Web Audio keeps its destination track live even when every hardware
  // source is gone. Check the source tracks on both sides of file creation.
  const audioStatus = () => {
    requireVisibleFrame(video.getSettings())
    if (mic && mic.readyState !== 'live') {
      throw new Error('The microphone disconnected. Choose another input or turn off the microphone.')
    }
    if (apps && !graph?.applicationsActive())
      throw new Error('Your selected apps stopped sending audio. Refresh the audio mixer.')
    return { microphone: Boolean(mic), systemAudio: apps || desktop?.readyState === 'live' }
  }
  const audio = audioStatus()
  const warnings: string[] = []
  if (drawing === 'preview' && !supportsInkVideo())
    warnings.push('Drawing on this window is unavailable in this runtime.')
  if (options.systemAudio && !audio.systemAudio) {
    warnings.push(
      'No system audio was provided for this source. Check the system audio setting and permissions.',
    )
  }
  mic?.addEventListener('ended', () => onWarning('The microphone disconnected.', 'microphone'), {
    signal,
    once: true,
  })
  if (audio.systemAudio) {
    desktop?.addEventListener('ended', () => onWarning('System audio stopped.', 'systemAudio'), {
      signal,
      once: true,
    })
  }
  return {
    preview: {
      drawing:
        drawing === 'display' || (drawing === 'preview' && supportsInkVideo()) ? drawing : undefined,
      stream: previewStream,
      width,
      height,
      ...audio,
      warnings,
    },
    recording,
    audioStatus,
    setMuted: (input, muted) => graph?.setMuted(input, muted),
    setMix: (next) => graph?.setMix(next),
    levels: () => graph?.levels() ?? [0, 0],
  }
}
