import { app, BrowserWindow, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { WindowCommand } from '../shared/bridge'

const minWidth = 900
const minHeight = 600
const mac = process.platform === 'darwin'

export function createStudio() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize
  const win = new BrowserWindow({
    title: 'Framecue',
    icon: join(__dirname, 'icon.png'),
    width: Math.min(width, 1216),
    height: Math.min(height, 788),
    minWidth,
    minHeight,
    show: false,
    backgroundColor: '#0c0f15',
    frame: mac,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 16, y: 22 },
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      devTools: !app.isPackaged,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  // Windows can exclude the control panel when recording an entire display.
  if (process.platform === 'win32') win.setContentProtection(true)
  return win
}

export class WindowControls {
  private restoreTo?: { bounds: Rectangle; maximized: boolean }
  private mode: 'studio' | 'compact' | 'handoff' = 'studio'

  constructor(private readonly win: BrowserWindow) {}

  run(action: WindowCommand, recording: boolean, scenes = false) {
    const win = this.win
    if (win.isDestroyed()) return false
    switch (action) {
      case 'minimize':
        win.minimize()
        break
      case 'maximize':
        if (!this.restoreTo) win.isMaximized() ? win.unmaximize() : win.maximize()
        break
      case 'close':
        win.close()
        break
      case 'focus':
        this.reveal(false)
        break
      case 'dismiss': {
        if (recording) break
        win.minimize()
        this.run('restore', false)
        break
      }
      case 'handoff': {
        if (this.mode === 'handoff') {
          this.reveal(false)
          break
        }
        this.restoreTo ??= { bounds: win.getNormalBounds(), maximized: win.isMaximized() }
        if (win.isMinimized()) win.restore()
        if (win.isMaximized()) win.unmaximize()
        const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
        const width = Math.min(524, workArea.width)
        const height = Math.min(734, workArea.height - 18)
        if (mac) win.setWindowButtonVisibility(false)
        win.setAlwaysOnTop(false)
        win.setResizable(true)
        win.setMinimumSize(Math.min(width, 408), Math.min(height, 360))
        win.setBounds({
          x: workArea.x + Math.round((workArea.width - width) / 2),
          y: workArea.y + Math.round((workArea.height - height) / 2),
          width,
          height,
        })
        this.mode = 'handoff'
        this.reveal(false)
        break
      }
      case 'compact': {
        if (win.isMinimized()) win.restore()
        if (!recording || this.restoreTo || win.isFullScreen()) break
        this.restoreTo = { bounds: win.getNormalBounds(), maximized: win.isMaximized() }
        const { workArea } = screen.getDisplayMatching(win.getBounds())
        if (win.isMaximized()) win.unmaximize()
        if (mac) win.setWindowButtonVisibility(false)
        win.setMinimumSize(360, 64)
        win.setBounds({
          x: workArea.x + workArea.width - 448,
          y: workArea.y + 20,
          width: 428,
          height: scenes ? 172 : 98,
        })
        win.setResizable(false)
        win.setAlwaysOnTop(true, 'floating')
        this.mode = 'compact'
        win.showInactive()
        break
      }
      case 'restore': {
        if (!this.restoreTo) break
        win.setAlwaysOnTop(false)
        win.setResizable(true)
        win.setMinimumSize(minWidth, minHeight)
        if (mac) win.setWindowButtonVisibility(true)
        win.setBounds(this.restoreTo.bounds)
        if (this.restoreTo.maximized) win.maximize()
        this.restoreTo = undefined
        this.mode = 'studio'
        break
      }
    }
    return this.mode === 'compact'
  }

  fit(height: number) {
    if (
      this.mode !== 'handoff' ||
      this.win.isDestroyed() ||
      !Number.isFinite(height) ||
      this.win.isFullScreen() ||
      this.win.isMaximized()
    )
      return
    const bounds = this.win.getBounds()
    const { workArea } = screen.getDisplayMatching(bounds)
    const next = Math.min(Math.max(360, Math.ceil(height)), workArea.height - 18)
    if (Math.abs(bounds.height - next) < 2) return
    const y = Math.max(
      workArea.y,
      Math.min(workArea.y + workArea.height - next, Math.round(bounds.y + (bounds.height - next) / 2)),
    )
    this.win.setBounds({ ...bounds, y, height: next })
  }

  reveal(restoreSize = true) {
    if (this.win.isDestroyed()) return
    if (restoreSize) this.run('restore', false)
    if (this.win.isMinimized()) this.win.restore()
    this.win.show()
    this.win.focus()
  }
}
