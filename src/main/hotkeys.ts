import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  defaultShortcut,
  defaultVoiceShortcut,
  drawingShortcut,
  shortcutChoices,
  shortcutParts,
} from '../shared/shortcuts'
import type { SceneCommand } from '../shared/bridge'

const mac = process.platform === 'darwin'
const preferences = () => join(app.getPath('userData'), 'controls.json')

export class Hotkeys {
  private key = ''
  private voiceKey = ''
  private preferredKey = ''
  private preferredVoice = ''
  private speaking = false
  private tray?: Tray
  private recorded = false
  private stay = false
  private lastPress = 0
  private quick = ''
  private drawKey = ''
  private sceneKeys: string[] = []

  constructor(
    private readonly win: BrowserWindow,
    private readonly toggle: () => void,
    private readonly draw: (quick?: boolean) => void,
    private readonly switchScene: (scene: SceneCommand) => void,
    private readonly voice: () => void,
  ) {}

  get shortcut() {
    return this.key
  }
  get voiceShortcut() {
    return this.voiceKey
  }
  get blockedVoiceShortcut() {
    return this.voiceKey ? '' : this.preferredVoice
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
    let desiredVoice = defaultVoiceShortcut
    this.stay = process.platform === 'win32' || mac
    try {
      const saved = JSON.parse(await readFile(preferences(), 'utf8'))
      if (shortcutChoices.includes(saved.key)) desired = saved.key
      if (saved.voiceKey === '' || shortcutChoices.includes(saved.voiceKey))
        desiredVoice = saved.voiceKey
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
    this.preferredKey = desired
    this.preferredVoice = desiredVoice
    this.bind(desired)
    if (desiredVoice && desiredVoice !== desired) this.bind(desiredVoice, true)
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

  private bind(key: string, voice = false) {
    const previous = voice ? this.voiceKey : this.key
    if (previous === key) return true
    if (key && key === (voice ? this.key : this.voiceKey)) return false
    try {
      if (
        key &&
        !globalShortcut.register(key, () => {
          if (this.recorded && this.speaking !== voice) return
          const now = Date.now()
          const since = now - this.lastPress
          this.lastPress = now
          if (since < 420) return
          if (voice) this.voice()
          else this.toggle()
        })
      )
        return false
    } catch {
      return false
    }
    if (previous) globalShortcut.unregister(previous)
    if (voice) this.voiceKey = key
    else this.key = key
    return true
  }

  private refresh() {
    if (!this.tray) return
    const labelKey = (key: string) => (key ? '  ·  ' + shortcutParts(key, mac).join(mac ? '' : '+') : '')
    const key = labelKey(this.speaking ? this.voiceKey : this.key)
    const label = this.recorded ? 'Stop recording' : 'Start recording'
    this.tray.setToolTip((this.recorded ? 'Framecue is recording' : 'Framecue') + key)
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Framecue', click: () => this.show() },
        { label: label + key, click: this.speaking ? this.voice : this.toggle },
        ...(!this.recorded
          ? [{ label: 'Record voice note' + labelKey(this.voiceKey), click: this.voice }]
          : []),
        ...(this.recorded
          ? [
              {
                label:
                  (this.speaking ? 'Add screenshot' : 'Draw on recording') +
                  (this.drawKey ? '  ·  ' + shortcutParts(this.drawKey, mac).join(mac ? '' : '+') : ''),
                click: () => this.draw(),
              },
            ]
          : []),
        { type: 'separator' },
        { label: 'Quit Framecue', click: () => app.quit() },
      ]),
    )
  }

  recording(active: boolean, count = 0, voiceOnly = false) {
    this.recorded = active
    this.speaking = active && voiceOnly
    for (const key of this.sceneKeys) globalShortcut.unregister(key)
    this.sceneKeys = []
    if (active && Number.isSafeInteger(count) && count > 1) {
      const bind = (suffix: string, scene: SceneCommand) => {
        const key = 'Control+Shift+' + suffix
        if ([this.key, this.voiceKey].some((v) => key === v.replace('CommandOrControl', 'Control')))
          return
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
    if (this.quick) globalShortcut.unregister(this.quick)
    this.quick = ''
    const quick = 'Control+Shift+F7'
    if (active && !voiceOnly && ![this.key, this.voiceKey].includes(quick)) {
      try {
        if (globalShortcut.register(quick, () => this.draw(true))) this.quick = quick
      } catch {}
    }
    if (this.drawKey) globalShortcut.unregister(this.drawKey)
    this.drawKey = ''
    if (active) {
      const key = drawingShortcut(this.key, this.voiceKey)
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
    await writeFile(
      preferences(),
      JSON.stringify({ key: this.preferredKey, voiceKey: this.preferredVoice, keepRunning: this.stay }),
      {
        mode: 0o600,
      },
    )
  }

  async rebind(key: string, voice = false) {
    if (
      this.recorded ||
      (!(voice && key === '') && !shortcutChoices.includes(key)) ||
      (key && key === (voice ? this.preferredKey : this.preferredVoice)) ||
      !this.bind(key, voice)
    )
      throw new Error('That shortcut is unavailable. Try a different combination.')
    if (voice) this.preferredVoice = key
    else this.preferredKey = key
    this.refresh()
    await this.persist()
    return voice ? this.voiceKey : this.key
  }

  async setKeepRunning(keep: boolean) {
    if (!this.tray) throw new Error('The system tray is unavailable.')
    this.stay = keep === true
    await this.persist()
    return this.keepRunning
  }
}
