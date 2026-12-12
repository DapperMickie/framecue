import { BrowserWindow, desktopCapturer, screen, session, systemPreferences } from 'electron'
import type { Source, SourceKind } from '../shared/bridge'

const mac = process.platform === 'darwin'
export const usePortal =
  process.platform === 'linux' &&
  Boolean(process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland')
export const supportSystemAudio = process.platform === 'win32' || mac

/** Screen IDs are resolved on demand so no capture prompt or thumbnails on launch. */
export class SourcePicker {
  private displayId?: number

  get drawingDisplay() {
    return this.displayId
  }
  private selection = 0
  private batch?: { key: string; windows: Map<string, Electron.DesktopCapturerSource> }
  private cache = new Map<string, Electron.DesktopCapturerSource>()
  private chosen?: { video: Electron.DesktopCapturerSource; audio: boolean; expires: number }

  constructor(private readonly win: BrowserWindow) {
    const ses = session.defaultSession
    ses.setPermissionCheckHandler((contents, name, _origin, details) => {
      if (!contents || this.win.isDestroyed() || contents !== this.win.webContents) return false
      return name === 'display-capture' || (name === 'media' && details.mediaType !== 'video')
    })
    ses.setPermissionRequestHandler((contents, name, callback, details) => {
      const own = !this.win.isDestroyed() && contents === this.win.webContents && details.isMainFrame
      const microphone =
        name === 'media' &&
        'mediaTypes' in details &&
        details.mediaTypes?.every((type) => type === 'audio')
      callback(!!(own && (name === 'display-capture' || microphone)))
    })
    ses.setDisplayMediaRequestHandler((req, callback) => {
      const selected = this.chosen
      this.chosen = undefined
      if (
        !selected ||
        Date.now() > selected.expires ||
        this.win.isDestroyed() ||
        req.frame !== this.win.webContents.mainFrame ||
        !req.videoRequested
      ) {
        callback(null)
        return
      }
      callback({
        video: selected.video,
        ...(req.audioRequested && selected.audio && supportSystemAudio
          ? { audio: 'loopback' as const }
          : {}),
      })
    })
  }

  private async enumerate(kind: SourceKind, thumbnails: boolean) {
    // On first use macOS can report "denied" before enumeration asks for a grant.
    const checkScreenAccess = () => {
      if (mac && systemPreferences.getMediaAccessStatus('screen') === 'denied') {
        throw new Error(
          'Allow Framecue under System Settings → Privacy & Security → Screen & System Audio Recording, then reopen it.',
        )
      }
    }
    const items = await desktopCapturer
      .getSources({
        types: usePortal ? ['screen', 'window'] : [kind],
        thumbnailSize: thumbnails ? { width: 360, height: 210 } : { width: 0, height: 0 },
        fetchWindowIcons: false,
      })
      .catch((error) => {
        checkScreenAccess()
        throw error
      })
    checkScreenAccess()
    const ownWindow = this.win.getMediaSourceId().split(':')[1]
    return items.filter((item) => !item.id.startsWith('window:' + ownWindow + ':') && item.name)
  }

  async list(kind: SourceKind): Promise<Source[]> {
    if (kind !== 'screen' && kind !== 'window') throw new Error('Select a screen or window.')
    const sources = await this.enumerate(kind, true)
    this.cache.clear()
    const primary = String(screen.getPrimaryDisplay().id)
    const displays = screen.getAllDisplays()
    return sources.map((source, i) => {
      this.cache.set(source.id, source)
      const display = source.display_id && displays.find((item) => String(item.id) === source.display_id)
      const type = source.id.startsWith('window:') ? 'window' : 'screen'
      const name =
        type === 'screen'
          ? source.display_id === primary
            ? 'Main display'
            : 'Display ' + (i + 1)
          : source.name
      const description = display
        ? `${Math.round(display.size.width * display.scaleFactor)} × ${Math.round(display.size.height * display.scaleFactor)}`
        : undefined
      return {
        id: source.id,
        kind: type,
        name,
        description,
        thumbnail: source.thumbnail.isEmpty() ? undefined : source.thumbnail.toDataURL(),
      }
    })
  }

  async select(id: string, audio: boolean, batch?: { key: string; ids?: string[] }) {
    const request = ++this.selection
    this.chosen = undefined
    let video: Electron.DesktopCapturerSource | undefined
    if (!batch || batch.ids) this.batch = undefined
    if (batch && !usePortal) {
      if (!id.startsWith('window:')) throw new Error('Choose a window for each scene source.')
      if (batch.ids) {
        const ids = new Set(batch.ids)
        const items = await this.enumerate('window', false)
        if (request !== this.selection) throw new Error('Selection cancelled.')
        const windows = new Map(items.filter((item) => ids.has(item.id)).map((item) => [item.id, item]))
        if (windows.size !== ids.size) {
          const missing = batch.ids.findIndex((item) => !windows.has(item))
          throw new Error('Window ' + (missing + 1) + ' is unavailable. Edit scenes to choose it again.')
        }
        this.batch = { key: batch.key, windows }
      }
      if (this.batch?.key === batch.key) {
        video = this.batch.windows.get(id)
        this.batch.windows.delete(id)
        if (!this.batch.windows.size) this.batch = undefined
      }
    } else if (batch && usePortal) {
      if (!id.startsWith('portal-window:')) throw new Error('Choose window slots in the scene editor.')
      const grant = await this.enumerate('window', false)
      if (grant.length === 1) video = grant[0]
    } else if (id === 'primary') {
      const screens = await this.enumerate('screen', false)
      const primary = String(screen.getPrimaryDisplay().id)
      video =
        screens.find((item) => item.display_id === primary) ||
        (screens.length === 1 ? screens[0] : undefined)
    } else if (usePortal) {
      // Reuse a fresh selection once. Reopening a preview requires a new portal grant.
      video = this.cache.get(id)
      if (!video) {
        const grant = await this.enumerate('screen', false)
        video = grant.length === 1 ? grant[0] : grant.find((item) => item.id === id)
      }
    } else if (typeof id === 'string' && /^(screen|window):/.test(id)) {
      const items = await this.enumerate(id.startsWith('screen:') ? 'screen' : 'window', false)
      video = items.find((item) => item.id === id)
    }
    if (request !== this.selection) throw new Error('Selection cancelled.')
    if (!video) throw new Error('This source is unavailable. Choose a screen or window again.')
    this.cache.clear()
    this.chosen = { video, audio: audio === true, expires: Date.now() + 10_000 }
    // A portal grant can refer to an arbitrary window or region. Never put
    // an input-intercepting overlay on a monitor based on its array index.
    const displays = screen.getAllDisplays()
    this.displayId =
      !batch && !usePortal && video.id.startsWith('screen:')
        ? (
            displays.find((display) => String(display.id) === video.display_id) ??
            (displays.length === 1 ? displays[0] : undefined)
          )?.id
        : undefined
    return this.displayId === undefined ? ('preview' as const) : ('display' as const)
  }
}
