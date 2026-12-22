import { controls } from './accessibility'
import { BrowserWindow, screen, desktopCapturer } from 'electron'
import { join } from 'node:path'

/** Ink goes onto the selected desktop itself. Never grant this transparent
 * window the studio's filesystem, capture or delivery capabilities. */
export class DrawingOverlay {
  private surface?: BrowserWindow
  private display?: number
  private opening = false
  private editing = false
  private restoreStudio = false

  constructor(
    private readonly studio: BrowserWindow,
    private readonly stop: () => void,
  ) {
    studio.once('closed', () => this.close())
    screen.on('display-removed', (_event, display) => {
      if (display.id === this.display) this.close()
    })
    screen.on('display-metrics-changed', (_event, display) => {
      if (display.id === this.display) this.surface?.setBounds(display.bounds)
    })
  }
  async toggle(id: number, quick = false) {
    if (this.editing && quick) return
    if (this.editing) return this.leave()
    if (this.opening) return
    const display = screen.getAllDisplays().find((item) => item.id === id)
    if (!display) throw new Error('The recorded display has disconnected.')
    this.editing = true
    try {
      if (!this.surface) {
        this.display = id
        const win = new BrowserWindow({
          ...display.bounds,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          hasShadow: false,
          show: false,
          skipTaskbar: true,
          enableLargerThanScreen: true,
          fullscreenable: false,
          resizable: false,
          autoHideMenuBar: true,
          webPreferences: {
            preload: join(__dirname, 'ink-preload.cjs'),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            backgroundThrottling: false,
            devTools: false,
          },
        })
        this.surface = win
        win.setMenu(null)
        win.setAlwaysOnTop(true, 'screen-saver')
        if (process.platform === 'darwin')
          win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        win.setBounds(display.bounds)
        const wc = win.webContents
        wc.setWindowOpenHandler(() => ({ action: 'deny' }))
        wc.on('will-navigate', (event) => event.preventDefault())
        wc.on('will-attach-webview', (event) => event.preventDefault())
        wc.ipc.on('ink:selection', (_, selection) => {
          if (win === this.surface && this.editing)
            this.studio.webContents.send('studio-command', { selection })
        })
        wc.ipc.on('ink:done', () => {
          if (win === this.surface) this.leave()
        })
        wc.ipc.on('ink:stop', () => {
          if (win !== this.surface || !this.editing) return
          this.leave()
          this.stop()
        })
        wc.on('render-process-gone', () => {
          if (win === this.surface) this.close()
        })
        win.on('blur', () => {
          if (win === this.surface) this.leave()
        })
        win.on('closed', () => {
          if (win === this.surface) {
            this.surface = undefined
            this.leave()
          }
        })
        this.opening = true
        try {
          await win.loadFile(join(__dirname, '../renderer/ink.html'))
        } finally {
          this.opening = false
        }
        if (win !== this.surface || !this.editing) return
      }
      const win = this.surface
      this.restoreStudio = this.studio.isVisible() && !this.studio.isMinimized()
      if (this.restoreStudio) this.studio.hide()
      const [targets, sources] = await Promise.all([
        controls(display),
        desktopCapturer
          .getSources({
            types: ['screen'],
            thumbnailSize: { width: display.bounds.width, height: display.bounds.height },
          })
          .catch(() => []),
      ])
      if (win !== this.surface || !this.editing) return
      const photo = sources.find((s) => s.display_id === String(id))?.thumbnail.toDataURL()
      win.setIgnoreMouseEvents(false)
      win.setFocusable(true)
      win.webContents.send('ink:editing', true, photo, targets, quick)
      win.show()
      win.focus()
    } catch (error) {
      if (!this.editing && !this.surface) return
      this.close()
      throw error
    }
  }

  leave() {
    if (!this.editing) return
    this.editing = false
    const win = this.surface
    if (win && !win.isDestroyed()) {
      // Keep marks visible while returning input to the underlying application.
      win.setIgnoreMouseEvents(true)
      win.setFocusable(false)
      if (!this.opening && !win.webContents.isCrashed()) win.webContents.send('ink:editing', false)
    }
    if (this.restoreStudio && !this.studio.isDestroyed()) this.studio.showInactive()
    this.restoreStudio = false
  }

  close() {
    this.leave()
    const win = this.surface
    this.surface = undefined
    this.display = undefined
    win?.destroy()
  }
}
