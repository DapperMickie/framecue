import type { AppAudioBridge, AudioMix } from './audio'
import type { ScenePlan } from './scenes'

export interface ClipMeta {
  /** Microphone-only WebM. Width, height and fps are zero. */
  voiceOnly?: boolean
  title: string
  sourceName: string
  width: number
  height: number
  fps: number
  microphone: boolean
  systemAudio: boolean
}

export interface Clip extends ClipMeta {
  selections?: import('./selection').EventInfo[]
  screenshots?: number[]
  id: string
  path: string
  createdAt: string
  durationMs: number
  sizeBytes: number
  recovered?: boolean
  warning?: string
}

export type Frame = { x: number; y: number; width: number; height: number }

export interface CaptureOptions {
  frame?: Frame
  /** Capture the microphone without opening a screen, scene or system audio source. */
  voiceOnly?: boolean
  plan?: ScenePlan
  mix?: AudioMix
  sourceId: string
  sourceName: string
  microphone: boolean
  micId: string
  systemAudio: boolean
  maxHeight: number
  fps: number
}

export interface CapturePreview {
  voiceOnly?: boolean
  drawing?: 'display' | 'preview'
  stream: MediaStream
  width: number
  height: number
  microphone: boolean
  systemAudio: boolean
  warnings: string[]
}

export interface CaptureBridge extends Partial<AppAudioBridge> {
  selectSource(
    sourceId: string,
    systemAudio: boolean,
    batch?: { key: string; ids?: string[] },
  ): Promise<'display' | 'preview' | void>
  begin(meta: ClipMeta, sceneCount?: number): Promise<string>
  append(id: string, sequence: number, bytes: Uint8Array): Promise<void>
  finish(id: string, durationMs: number): Promise<Clip>
  abort(id: string): Promise<void>
}

export interface T3Project {
  id: string
  name: string
  path?: string
}

export interface T3Environment {
  id: string
  label: string
  host: string
  status: 'reachable' | 'unreachable' | 'expired' | 'unsupported' | 'read-only'
  connected: boolean
}

export interface T3Thread {
  id: string
  title: string
  status?: string
  model?: string
  updatedAt?: string
}

export type T3Target = { environmentId?: string } & (
  | {
      kind: 'new'
      projectId: string
      title: string
      provider?: string
      model?: string
      options?: Record<string, string | boolean>
    }
  | { kind: 'existing'; projectId: string; threadId: string }
)

export interface T3Delivery {
  threadId: string
  environmentId?: string
  title?: string
  model?: string
  status?: string
  link?: string
}

export type NewThreadSettings = Pick<
  Extract<T3Target, { kind: 'new' }>,
  'model' | 'provider' | 'options'
>

export interface T3History {
  lastEnvironmentId?: string
  last?: { projectId: string; threadId: string; title: string; model?: string }
  settings?: NewThreadSettings
}
