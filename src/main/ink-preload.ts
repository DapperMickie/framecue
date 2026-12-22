import type { SelectionInfo, Target } from '../shared/selection'
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('drawing', {
  save: (bytes?: Uint8Array, notes?: SelectionInfo[]) => ipcRenderer.send('ink:save', bytes, notes),
  selection: (item: SelectionInfo) => ipcRenderer.send('ink:selection', item),
  onShot: (listener: (src: string, targets: Target[]) => void) =>
    ipcRenderer.on('ink:shot', (_, src, targets) => listener(src, targets)),
  done: () => ipcRenderer.send('ink:done'),
  stop: () => ipcRenderer.send('ink:stop'),
  onEditing: (
    listener: (editing: boolean, src?: string, targets?: Target[], quick?: boolean) => void,
  ) => {
    ipcRenderer.on('ink:editing', (_event, editing, src, targets, quick) =>
      listener(editing, src, targets, quick),
    )
  },
})
