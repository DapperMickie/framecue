import { app, BrowserWindow, dialog } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import QRCode from 'qrcode'
import type { ImportProgress } from '../shared/bridge'
import { importVideo } from './import-video'
import type { RecordingLibrary } from './library'
import { networks, receivePhone } from './phone'

export class Importer {
  private job?: AbortController

  constructor(
    private readonly win: BrowserWindow,
    private readonly library: RecordingLibrary,
    private readonly ffmpegPath?: string,
  ) {}

  get busy() {
    return !!this.job
  }
  cancel() {
    this.job?.abort()
  }

  private notify(event: ImportProgress) {
    if (!this.win.isDestroyed() && !this.job?.signal.aborted)
      this.win.webContents.send('studio-import', event)
  }

  async start(address?: string) {
    if (this.busy) throw new Error('Another import is already in progress.')
    if (!this.ffmpegPath) throw new Error('Import requires the bundled FFmpeg executable.')
    const controller = (this.job = new AbortController())
    const { signal } = controller
    let receiver: Awaited<ReturnType<typeof receivePhone>> | undefined
    try {
      let path: string
      if (address) {
        if (!networks().some((net) => net.address === address))
          throw new Error('Select an available local network.')
        const [page, script] = await Promise.all(
          ['phone.html', 'phone.js'].map((name) => readFile(join(__dirname, name), 'utf8')),
        )
        signal.throwIfAborted()
        receiver = await receivePhone({
          address,
          page,
          script,
          tmp: app.getPath('temp'),
          progress: (percent) => this.notify({ stage: 'uploading', percent }),
        })
        signal.throwIfAborted()
        signal.addEventListener('abort', () => void receiver?.dispose(), { once: true })
        const qr = await QRCode.toDataURL(receiver.url, {
          width: 480,
          margin: 4,
          errorCorrectionLevel: 'M',
        })
        this.notify({ stage: 'waiting', qr })
        path = await receiver.received
      } else {
        const picked = await dialog.showOpenDialog(this.win, {
          title: 'Choose a screen recording',
          properties: ['openFile'],
          filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'webm'] }],
        })
        if (picked.canceled || !picked.filePaths[0]) return null
        path = picked.filePaths[0]
      }
      signal.throwIfAborted()
      this.notify({ stage: 'converting', percent: 0 })
      return await importVideo({
        library: this.library,
        path,
        ffmpegPath: this.ffmpegPath,
        signal,
        onProgress: (percent) => this.notify({ stage: 'converting', percent }),
      })
    } catch (error) {
      if (signal.aborted) return null
      throw error
    } finally {
      await receiver?.dispose()
      this.job = undefined
    }
  }
}
