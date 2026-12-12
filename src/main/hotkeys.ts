import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultShortcut, drawingShortcut, shortcutChoices, shortcutParts } from '../shared/shortcuts'
import type { SceneCommand } from '../shared/bridge'

const mac = process.platform === 'darwin'
const preferences = () => join(app.getPath('userData'), 'controls.json')

export class Hotkeys {
  private key = ''
  private tray?: Tray
  private recorded = false
  private stay = false
  private lastPress = 0
  private drawKey = ''
  private sceneKeys: string[] = []

  constructor(
    private readonly win: BrowserWindow,
    private readonly toggle: () => void,
    private readonly draw: () => void,
    private readonly switchScene: (scene: SceneCommand) => void,
  ) {}

  get shortcut() {
    return this.key
  }
  get drawingShortcut() {
    return this.drawKey
  }
  get sceneShortcuts() {
    return this.sceneKeys
  }
  get available() {
    return !!this.tray
  }
  get keepRunning() {
    return this.stay && this.available
  }

  async register() {
    let desired = defaultShortcut
    this.stay = process.platform === 'win32' || mac
    try {
      const saved = JSON.parse(await readFile(preferences(), 'utf8'))
      if (shortcutChoices.includes(saved.key)) desired = saved.key
      if (typeof saved.keepRunning === 'boolean') this.stay = saved.keepRunning
    } catch {
      /* First start. */
    }
    try {
      const size = mac ? 18 : process.platform === 'win32' ? 32 : 24
      const icon = nativeImage
        .createFromPath(join(__dirname, 'icon.png'))
        .resize({ width: size, height: size })
      this.tray = new Tray(icon)
      this.tray.on('click', () => this.show())
    } catch {
      /* Linux desktops may not implement a tray. Keep normal close behavior there. */
    }
    this.bind(desired)
    this.refresh()
    app.on('will-quit', () => {
      this.tray?.destroy()
      globalShortcut.unregisterAll()
    })
  }

  private show() {
    if (this.win.isDestroyed()) return
    if (this.win.isMinimized()) this.win.restore()
    this.win.show()
    this.win.focus()
  }

  private bind(key: string) {
    if (this.key === key) return true
    try {
      if (
        !globalShortcut.register(key, () => {
          const now = Date.now()
          const since = now - this.lastPress
          this.lastPress = now
          if (since < 420) return
          this.toggle()
        })
      )
        return false
    } catch {
      return false
    }
    if (this.key) globalShortcut.unregister(this.key)
    this.key = key
    return true
  }

  private refresh() {
    if (!this.tray) return
    const key = this.key ? '  ·  ' + shortcutParts(this.key, mac).join(mac ? '' : '+') : ''
    const label = this.recorded ? 'Stop recording' : 'Start recording'
    this.tray.setToolTip((this.recorded ? 'Framecue is recording' : 'Framecue') + key)
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Framecue', click: () => this.show() },
        { label: label + key, click: this.toggle },
        ...(this.recorded
          ? [
              {
                label:
                  'Draw on recording' +
                  (this.drawKey ? '  ·  ' + shortcutParts(this.drawKey, mac).join(mac ? '' : '+') : ''),
                click: this.draw,
              },
            ]
          : []),
        { type: 'separator' },
        { label: 'Quit Framecue', click: () => app.quit() },
      ]),
    )
  }

  recording(active: boolean, count = 0) {
    this.recorded = active
    for (const key of this.sceneKeys) globalShortcut.unregister(key)
    this.sceneKeys = []
    if (active && Number.isSafeInteger(count) && count > 1) {
      const bind = (suffix: string, scene: SceneCommand) => {
        const key = 'Control+Shift+' + suffix
        if (key === this.key.replace('CommandOrControl', 'Control')) return
        try {
          if (globalShortcut.register(key, () => this.switchScene(scene))) this.sceneKeys.push(key)
        } catch {
          /* The scene buttons remain available when a key is in use. */
        }
      }
      bind('PageUp', 'previous')
      bind('PageDown', 'next')
      for (let i = 0; i < Math.min(9, count); i++) bind(String(i + 1), i)
    }
    if (this.drawKey) globalShortcut.unregister(this.drawKey)
    this.drawKey = ''
    if (active) {
      const key = drawingShortcut(this.key)
      try {
        let last = 0
        if (
          globalShortcut.register(key, () => {
            const now = Date.now()
            if (now - last > 350) this.draw()
            last = now
          })
        )
          this.drawKey = key
      } catch {
        // The studio, compact controls and tray remain available.
      }
    }
    const icon = nativeImage.createFromPath(join(__dirname, active ? 'recording.png' : 'icon.png'))
    const size = mac ? 18 : process.platform === 'win32' ? 32 : 24
    this.tray?.setImage(icon.resize({ width: size, height: size }))
    if (!this.win.isDestroyed()) {
      this.win.setTitle(active ? 'Recording · Framecue' : 'Framecue')
      if (process.platform === 'win32')
        this.win.setOverlayIcon(active ? icon : null, active ? 'Recording' : '')
    }
    this.refresh()
  }

  private async persist() {
    await writeFile(preferences(), JSON.stringify({ key: this.key, keepRunning: this.stay }), {
      mode: 0o600,
    })
  }

  async rebind(key: string) {
    if (!shortcutChoices.includes(key) || !this.bind(key))
      throw new Error('That shortcut is unavailable. Try a different combination.')
    this.refresh()
    await this.persist()
    return this.key
  }

  async setKeepRunning(keep: boolean) {
    if (!this.tray) throw new Error('The system tray is unavailable.')
    this.stay = keep === true
    await this.persist()
    return this.keepRunning
  }
}
