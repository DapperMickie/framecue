import type {
  Frame,
  CaptureBridge,
  Clip,
  T3Delivery,
  T3Environment,
  T3History,
  T3Project,
  T3Target,
  T3Thread,
} from './types'
import type { CommandTemplates } from './commands'
import type { AppAudioBridge } from './audio'

export type SourceKind = 'screen' | 'window'
export interface Source {
  frame?: Frame
  id: string
  name: string
  kind: SourceKind
  description?: string
  thumbnail?: string
}

export type LiveConfig = { target: T3Target; note: string; seconds: 30 | 60 | 120 }
export interface RelayState {
  environmentId?: string
  phase: 'armed' | 'active' | 'sending' | 'complete' | 'stopped' | 'error'
  sent: number
  reason?: string
  threadId?: string
  link?: string
}

export type T3Paths = {
  cliPath?: string
  baseDir?: string
  projectDir?: string
  commands?: Partial<CommandTemplates>
}
export type FileOverrides = {
  directory?: string
  filenamePrefix?: string
  ffmpegPath?: string
  audioPath?: string
}
export type PickerKey = 'cliPath' | 'baseDir' | 'projectDir' | 'directory' | 'ffmpegPath' | 'audioPath'
export type CliPreview = { launcher: string; args: string[]; preflight?: string[]; cwd?: string }
export type CliCheck = { path: string; home: string; projects: number; threads: number; project: string }
export type Network = { name: string; address: string }
export type ImportProgress =
  { stage: 'waiting'; qr: string } | { stage: 'uploading' | 'converting'; percent: number }
export interface StudioInfo {
  visible: boolean
  version: string
  platform: string
  directory: string
  shortcut: string
  voiceShortcut: string
  blockedVoiceShortcut?: string
  drawingShortcut: string
  sceneKeys: string[]
  agentEnabled: boolean
  agentStartup: boolean
  agentLoginAvailable: boolean
  agentCli: string
  tray: boolean
  keepRunning: boolean
  systemAudio: boolean
  appAudio: boolean
  usePortal: boolean
  liveAvailable: boolean
  files: FileOverrides
  paths: T3Paths
}

export type WindowCommand =
  'minimize' | 'maximize' | 'close' | 'compact' | 'restore' | 'handoff' | 'dismiss' | 'focus'
export type SceneCommand = 'next' | 'previous' | number
export type RecorderCommand =
  | 'toggle'
  | 'voice'
  | 'stop'
  | 'pause'
  | 'shown'
  | 'hide'
  | 'smart'
  | 'draw'
  | { scene: SceneCommand }
  | { selection: import('./selection').SelectionInfo }

export interface StudioBridge extends Omit<CaptureBridge, keyof AppAudioBridge>, AppAudioBridge {
  info(): Promise<StudioInfo>
  screenshot(ms: number): Promise<void>
  highlight(item: import('./selection').EventInfo): Promise<void>
  toggleOverlay(quick?: boolean): Promise<void>
  shortcut(key: string): Promise<string>
  voiceShortcut(key: string): Promise<string>
  keepRunning(keep: boolean): Promise<boolean>
  history(environmentId?: string): Promise<T3History>
  environments(): Promise<{ linked: T3Environment[]; lastEnvironmentId?: string }>
  connectEnvironment(id: string): Promise<void>
  disconnectEnvironment(id: string): Promise<void>
  fit(height: number): Promise<void>
  networks(): Promise<Network[]>
  importVideo(address?: string): Promise<Clip | null>
  cancelImport(): Promise<void>
  onImport(fn: (state: ImportProgress) => void): () => void
  selectFrame(id: string): Promise<Frame | null>
  sources(kind: SourceKind): Promise<Source[]>
  list(): Promise<Clip[]>
  rename(id: string, title: string): Promise<Clip>
  remove(id: string): Promise<void>
  reveal(id?: string): Promise<void>
  copy(id: string, note: string): Promise<number>
  openThread(link: string): Promise<void>
  threadQr(link: string): Promise<string>
  projects(environmentId?: string): Promise<T3Project[]>
  threads(projectId: string, environmentId?: string): Promise<T3Thread[]>
  send(id: string, target: T3Target, note: string): Promise<T3Delivery>
  chooseSetting(key: PickerKey): Promise<string | undefined>
  previewCli(target: T3Target): Promise<CliPreview>
  testCli(paths: T3Paths): Promise<CliCheck>
  saveCli(paths: T3Paths): Promise<T3Paths>
  saveFiles(files: FileOverrides): Promise<StudioInfo>
  armLive(config: LiveConfig | null): Promise<void>
  stopLive(): Promise<void>
  window(command: WindowCommand): Promise<boolean>
  onCommand(fn: (command: RecorderCommand) => void): () => void
  agentReady(): Promise<boolean>
  setAgentStartup(enabled: boolean): Promise<boolean>
  beginAgent(meta: import('./types').ClipMeta): Promise<string>
  setAgent(enabled: boolean): Promise<boolean>
  onAgent(
    fn: (event: { id: string; key: string; command: import('./agent').AgentCommand }) => void,
  ): () => void
  answerAgent(id: string, result: unknown, error?: string): Promise<void>
  onRelay(fn: (state: RelayState) => void): () => void
}

declare global {
  interface Window {
    studio: StudioBridge
  }
}
