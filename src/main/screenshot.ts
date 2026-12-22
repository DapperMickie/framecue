import { controls } from './accessibility'
import type { SelectionInfo } from '../shared/selection'
type Shot = { bytes: Uint8Array; notes: SelectionInfo[] }
import { BrowserWindow, desktopCapturer, screen } from 'electron'
import { join } from 'node:path'

export class Screenshot {
  private editor?: BrowserWindow

  constructor(private studio: BrowserWindow) {
    studio.once('closed', () => this.cancel())
  }

  cancel() {
    this.editor?.destroy()
  }

  async take(): Promise<Shot | undefined> {
    if (this.editor) return
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const { bounds, scaleFactor } = display
    const editor = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      enableLargerThanScreen: true,
      backgroundColor: '#17191e',
      webPreferences: {
        preload: join(__dirname, 'ink-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
      },
    })
    this.editor = editor
    editor.setMenu(null)
    editor.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    editor.webContents.on('will-navigate', (event) => event.preventDefault())
    editor.setAlwaysOnTop(true, 'screen-saver')
    editor.setBounds(bounds)
    const restore = this.studio.isVisible() && !this.studio.isMinimized()
    const result = new Promise<Shot | undefined>((resolve) => {
      editor.once('closed', () => {
        this.editor = undefined
        if (restore && !this.studio.isDestroyed()) this.studio.showInactive()
        resolve(undefined)
      })
      editor.webContents.ipc.once('ink:save', (_, bytes, notes) =>
        resolve(bytes ? { bytes, notes } : undefined),
      )
      editor.webContents.once('render-process-gone', () => editor.destroy())
    })
    try {
      if (restore) this.studio.hide()
      await new Promise((resolve) => setTimeout(resolve, 90))
      if (editor.isDestroyed()) return
      const targets = controls(display)
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: {
          width: Math.round(bounds.width * scaleFactor),
          height: Math.round(bounds.height * scaleFactor),
        },
      })
      const source =
        sources.find((s) => s.display_id === String(display.id)) ??
        (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : undefined)
      if (!source || source.thumbnail.isEmpty())
        throw new Error('Cannot capture this display. Check screen recording permissions.')
      if (editor.isDestroyed()) return
      await editor.loadFile(join(__dirname, '../renderer/ink.html'))
      if (editor.isDestroyed()) return
      const items = await targets
      if (editor.isDestroyed()) return
      editor.webContents.send('ink:shot', source.thumbnail.toDataURL(), items)
      editor.show()
      editor.focus()
      return await result
    } finally {
      if (!editor.isDestroyed()) editor.destroy()
    }
  }
}
