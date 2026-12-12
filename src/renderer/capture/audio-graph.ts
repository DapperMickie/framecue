import { AUDIO_RATE, FRAME_BYTES, volume, type AudioMix, type AudioStream } from '../../shared/audio'
import type { CaptureBridge } from '../../shared/types'
import { messageOf } from '../../shared/format'

export type AudioInput = 'microphone' | 'systemAudio'
export type AppLevels = ReadonlyMap<string, number>
type Warn = (message: string, key?: AudioInput) => void

function channel(context: AudioContext, output: AudioNode, initial: number, track?: MediaStreamTrack) {
  const gain = context.createGain()
  const analyser = context.createAnalyser()
  analyser.fftSize = 2048
  const samples = new Float32Array(analyser.fftSize)
  if (track) context.createMediaStreamSource(new MediaStream([track])).connect(gain)
  gain.connect(analyser).connect(output)
  let level = volume(initial)
  let muted = false
  gain.gain.value = level / 100
  return {
    input: gain,
    adjust(value: number, mute = muted) {
      const next = volume(value)
      if (next === level && muted === mute) return
      level = next
      muted = mute
      if (track) track.enabled = !mute
      // Smooth a fader drag. A mute closes immediately, including any queued PCM.
      const param = gain.gain
      param.cancelScheduledValues(context.currentTime)
      if (mute || !level) param.setValueAtTime(0, context.currentTime)
      else param.setTargetAtTime(level / 100, context.currentTime, 0.006)
    },
    mute(value: boolean) {
      this.adjust(level, value)
    },
    meter() {
      if (muted || !level || (track && (!track.enabled || track.muted || track.readyState !== 'live')))
        return 0
      analyser.getFloatTimeDomainData(samples)
      let sum = 0
      for (const sample of samples) sum += sample * sample
      const decibels = 10 * Math.log10(sum / samples.length)
      return Math.max(0, Math.min(1, (decibels + 60) / 60))
    },
  }
}

type Channel = ReturnType<typeof channel>

// Each helper has its own sample clock. Keep contiguous buffers exactly adjacent
// and rebase after an underrun. Queued audio is bounded at both ends of IPC.
export function pcmSource(context: AudioContext, output: AudioNode) {
  let next = 0
  return (pcm: Uint8Array) => {
    const frames = Math.floor(pcm.byteLength / FRAME_BYTES)
    if (!frames || context.state === 'closed') return
    const now = context.currentTime
    if (next > now + 0.3) return
    if (next < now + 0.003) next = now + 0.04
    const audio = context.createBuffer(2, frames, AUDIO_RATE)
    const left = audio.getChannelData(0)
    const right = audio.getChannelData(1)
    const data = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    for (let frame = 0; frame < frames; frame++) {
      left[frame] = data.getInt16(frame * 4, true) / 32768
      right[frame] = data.getInt16(frame * 4 + 2, true) / 32768
    }
    const source = context.createBufferSource()
    source.buffer = audio
    source.connect(output)
    source.start(next)
    next += frames / AUDIO_RATE
  }
}

async function startApps(
  context: AudioContext,
  output: AudioNode,
  bridge: CaptureBridge,
  mix: AudioMix,
  signal: AbortSignal,
  warn: Warn,
) {
  if (!bridge.startAudio || !bridge.readAudio || !bridge.stopAudio)
    throw new Error('App audio is unavailable in this version of Framecue.')
  const session = crypto.randomUUID()
  const stop = () => void bridge.stopAudio!(session).catch(() => undefined)
  signal.addEventListener('abort', stop, { once: true })
  const streams = await bridge.startAudio(
    session,
    mix.apps.map(({ key }) => key),
  )
  signal.throwIfAborted()
  const channels = new Map<string, Channel>()
  const feeds = new Map<string, { source: AudioStream; write: ReturnType<typeof pcmSource> }>()
  for (const app of mix.apps) {
    const matches = streams.filter((stream) => stream.key === app.key)
    if (!matches.length) {
      warn(app.name + ' is unavailable and won’t be recorded.')
      continue
    }
    const fader = channel(context, output, app.volume)
    fader.mute(app.muted)
    channels.set(app.key, fader)
    for (const source of matches)
      feeds.set(source.id, { source, write: pcmSource(context, fader.input) })
  }

  async function pump() {
    try {
      while (feeds.size && !signal.aborted) {
        const packets = await bridge.readAudio!(session)
        if (signal.aborted) return
        if (!packets.length) throw new Error('The app audio session ended.')
        for (const packet of packets) {
          const feed = feeds.get(packet.id)
          if (!feed) continue
          if ('pcm' in packet) {
            feed.write(packet.pcm)
            continue
          }
          feeds.delete(packet.id)
          if (![...feeds.values()].some(({ source }) => source.key === feed.source.key))
            channels.delete(feed.source.key)
          warn(packet.error, feeds.size ? undefined : 'systemAudio')
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        channels.clear()
        warn(messageOf(error), 'systemAudio')
      }
    } finally {
      if (!signal.aborted) stop()
    }
  }
  void pump()
  return channels
}

export async function connectAudio(
  context: AudioContext,
  destination: AudioNode,
  bridge: CaptureBridge,
  mix: AudioMix,
  mic: MediaStreamTrack | undefined,
  desktop: MediaStreamTrack | undefined,
  apps: boolean,
  signal: AbortSignal,
  warn: Warn,
) {
  // All channels feed a single recorded track. Never connect them to the
  // hardware destination, which would echo narration through the speakers.
  const limiter = context.createDynamicsCompressor()
  limiter.threshold.value = -3
  limiter.knee.value = 3
  limiter.ratio.value = 12
  limiter.connect(destination)
  const inputs = {
    microphone: mic ? channel(context, limiter, mix.microphone, mic) : undefined,
    systemAudio: desktop || apps ? channel(context, limiter, mix.systemAudio, desktop) : undefined,
  }
  const channels = apps
    ? await startApps(context, inputs.systemAudio!.input, bridge, mix, signal, warn)
    : new Map<string, Channel>()

  return {
    applicationsActive: () => channels.size > 0,
    setMuted: (key: AudioInput, value: boolean) => inputs[key]?.mute(value),
    setMix(next: AudioMix) {
      inputs.microphone?.adjust(next.microphone)
      inputs.systemAudio?.adjust(next.systemAudio)
      for (const app of next.apps) channels.get(app.key)?.adjust(app.volume, app.muted)
    },
    levels(): [number, number, AppLevels] {
      const appLevels = new Map<string, number>()
      for (const [key, fader] of channels) appLevels.set(key, fader.meter())
      return [inputs.microphone?.meter() ?? 0, inputs.systemAudio?.meter() ?? 0, appLevels]
    },
  }
}
