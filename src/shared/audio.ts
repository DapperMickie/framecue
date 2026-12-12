export interface AudioProgram {
  key: string
  name: string
}

export interface AppFader extends AudioProgram {
  volume: number
  muted: boolean
}

export interface AudioMix {
  mode: 'system' | 'apps'
  microphone: number
  systemAudio: number
  apps: AppFader[]
}

export interface AudioStream extends AudioProgram {
  id: string
}

export type AudioPacket = { id: string; pcm: Uint8Array } | { id: string; error: string }

export interface AppAudioBridge {
  audioPrograms(): Promise<AudioProgram[]>
  startAudio(session: string, keys: string[]): Promise<AudioStream[]>
  readAudio(session: string): Promise<AudioPacket[]>
  stopAudio(session: string): Promise<void>
}

export const MAX_APPS = 8
export const AUDIO_RATE = 48_000
export const FRAME_BYTES = 4 // interleaved stereo S16LE

export function volume(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(200, Math.round(value)))
    : 100
}

export function validAudioKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && key.length <= 512 && !/[\p{Cc}]/u.test(key)
}

// Save stable program identifiers, never a transient PID or PulseAudio index.
export function readMix(value: Partial<AudioMix> | undefined): AudioMix {
  const apps: AppFader[] = []
  if (Array.isArray(value?.apps)) {
    for (const app of value.apps) {
      if (!validAudioKey(app?.key) || apps.some((item) => item.key === app.key)) continue
      apps.push({
        key: app.key,
        name: typeof app.name === 'string' && app.name ? app.name.slice(0, 120) : app.key,
        volume: volume(app.volume),
        muted: app.muted === true,
      })
      if (apps.length === MAX_APPS) break
    }
  }
  return {
    mode: value?.mode === 'apps' ? 'apps' : 'system',
    microphone: volume(value?.microphone),
    systemAudio: volume(value?.systemAudio),
    apps,
  }
}
