import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('drawing', {
  done: () => ipcRenderer.send('ink:done'),
  stop: () => ipcRenderer.send('ink:stop'),
  onEditing: (listener: (editing: boolean) => void) => {
    ipcRenderer.on('ink:editing', (_event, editing) => listener(editing))
  },
})
