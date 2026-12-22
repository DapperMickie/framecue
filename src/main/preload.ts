import { contextBridge, ipcRenderer } from 'electron'
import type { StudioBridge } from '../shared/bridge'

const invoke = (name: string, ...args: unknown[]) => ipcRenderer.invoke('studio:' + name, ...args)
function listen<T>(name: string, callback: (data: T) => void) {
  const listener = (_event: Electron.IpcRendererEvent, data: T) => callback(data)
  ipcRenderer.on(name, listener)
  return () => {
    ipcRenderer.removeListener(name, listener)
  }
}

// Each capability is explicit. Never expose ipcRenderer, shell, or filesystem primitives.
const bridge: StudioBridge = {
  info: () => invoke('info'),
  screenshot: (ms) => invoke('screenshot', ms),
  highlight: (item) => invoke('highlight', item),
  toggleOverlay: (quick) => invoke('toggleOverlay', quick),
  shortcut: (key) => invoke('shortcut', key),
  voiceShortcut: (key) => invoke('voiceShortcut', key),
  keepRunning: (keep) => invoke('keepRunning', keep),
  history: (id) => invoke('history', id),
  environments: () => invoke('environments'),
  connectEnvironment: (id) => invoke('connectEnvironment', id),
  disconnectEnvironment: (id) => invoke('disconnectEnvironment', id),
  fit: (height) => invoke('fit', height),
  networks: () => invoke('networks'),
  importVideo: (address) => invoke('importVideo', address),
  cancelImport: () => invoke('cancelImport'),
  onImport: (fn) => listen('studio-import', fn),
  selectFrame: (id) => invoke('selectFrame', id),
  sources: (kind) => invoke('sources', kind),
  audioPrograms: () => invoke('audioPrograms'),
  startAudio: (id, keys) => invoke('startAudio', id, keys),
  readAudio: (id) => invoke('readAudio', id),
  stopAudio: (id) => invoke('stopAudio', id),
  selectSource: (id, audio, batch) => invoke('selectSource', id, audio, batch),
  begin: (meta, sceneCount) => invoke('begin', meta, sceneCount),
  append: (id, sequence, bytes) => invoke('append', id, sequence, bytes),
  finish: (id, duration) => invoke('finish', id, duration),
  abort: (id) => invoke('abort', id),
  list: () => invoke('list'),
  rename: (id, title) => invoke('rename', id, title),
  remove: (id) => invoke('remove', id),
  reveal: (id) => invoke('reveal', id),
  copy: (id, note) => invoke('copy', id, note),
  openThread: (link) => invoke('openThread', link),
  threadQr: (link) => invoke('threadQr', link),
  projects: (environmentId) => invoke('projects', environmentId),
  threads: (id, environmentId) => invoke('threads', id, environmentId),
  send: (id, target, note) => invoke('send', id, target, note),
  chooseSetting: (key) => invoke('chooseSetting', key),
  previewCli: (target) => invoke('previewCli', target),
  testCli: (paths) => invoke('testCli', paths),
  saveCli: (paths) => invoke('saveCli', paths),
  saveFiles: (files) => invoke('saveFiles', files),
  armLive: (config) => invoke('armLive', config),
  stopLive: () => invoke('stopLive'),
  window: (action) => invoke('window', action),
  onCommand: (fn) => listen('studio-command', fn),
  onAgent: (fn) => listen('studio-agent', fn),
  beginAgent: (meta) => invoke('beginAgent', meta),
  agentReady: () => invoke('agentReady'),
  setAgentStartup: (enabled) => invoke('setAgentStartup', enabled),
  setAgent: (enabled) => invoke('setAgent', enabled),
  answerAgent: (id, result, error) => invoke('answerAgent', id, result, error),
  onRelay: (fn) => listen('studio-relay', fn),
}
contextBridge.exposeInMainWorld('studio', bridge)
