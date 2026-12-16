import { BrowserWindow, desktopCapturer, screen } from 'electron'
import type { Frame } from '../shared/types'

function dragFrame(innerWidth: number, innerHeight: number): Promise<Frame | null> {
  const box = document.querySelector('div')!
  const hint = document.querySelector('span')!
  const prompt = 'Drag to select a frame  ·  Esc to cancel'
  hint.textContent = prompt
  return new Promise((resolve) => {
    window.onkeydown = (e) => {
      if (e.key === 'Escape') resolve(null)
    }
    window.onpointerdown = (start) => {
      if (start.button !== 0) return
      document.body.setPointerCapture(start.pointerId)
      function draw(e: PointerEvent) {
        const x = Math.max(0, Math.min(innerWidth, e.clientX))
        const y = Math.max(0, Math.min(innerHeight, e.clientY))
        const left = Math.min(start.clientX, x),
          top = Math.min(start.clientY, y)
        const width = Math.abs(x - start.clientX),
          height = Math.abs(y - start.clientY)
        Object.assign(box.style, {
          left: left + 'px',
          top: top + 'px',
          width: width + 'px',
          height: height + 'px',
        })
        hint.textContent =
          Math.round(width * devicePixelRatio) +
          ' × ' +
          Math.round(height * devicePixelRatio) +
          '  ·  Release to select'
        hint.style.top = top < 70 ? 'calc(100% - 60px)' : '20px'
        return { left, top, width, height }
      }
      window.onpointermove = draw
      window.onpointerup = (e) => {
        window.onpointermove = window.onpointerup = null
        const { left, top, width, height } = draw(e)
        if (width < 16 || height < 16) {
          hint.textContent = 'Select at least 16 × 16  ·  Esc to cancel'
          return
        }
        resolve({
          x: left / innerWidth,
          y: top / innerHeight,
          width: width / innerWidth,
          height: height / innerHeight,
        })
      }
    }
  })
}

export async function selectFrame(studio: BrowserWindow, id: string) {
  const displays = screen.getAllDisplays()
  studio.hide()
  let overlay: BrowserWindow | undefined
  try {
    await new Promise((resolve) => setTimeout(resolve, 180))
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 3840, height: 2160 },
    })
    const source = sources.find((s) => s.id === id)
    const display =
      displays.find((d) => String(d.id) === source?.display_id) ??
      (displays.length === 1 ? displays[0] : undefined)
    if (!source || !display || source.thumbnail.isEmpty())
      throw new Error('Refresh sources and choose an available screen.')
    overlay = new BrowserWindow({
      ...display.bounds,
      show: false,
      frame: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      enableLargerThanScreen: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    overlay.setBounds(display.bounds)

    overlay.setAlwaysOnTop(true, 'screen-saver')
    const html = `<!doctype html><title>Select frame</title><style>
    body{margin:0;overflow:hidden;cursor:crosshair;user-select:none;height:100vh;background-size:${display.bounds.width}px ${display.bounds.height}px}
    div{position:absolute;box-shadow:0 0 0 200vw #07132999;outline:2px solid #68dfff}
    span{position:absolute;top:20px;left:50%;transform:translateX(-50%);background:#101827;color:white;font:500 15px system-ui;padding:10px 18px;border-radius:12px;white-space:nowrap;pointer-events:none}
    </style><div></div><span></span>`
    await overlay.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const closed = new Promise<null>((resolve) => overlay!.once('closed', () => resolve(null)))
    await overlay.webContents.executeJavaScript(
      `document.body.style.backgroundImage='url(${source.thumbnail.toDataURL()})';void 0`,
    )
    const result = overlay.webContents.executeJavaScript(
      `(${dragFrame.toString()})(${display.bounds.width},${display.bounds.height})`,
    ) as Promise<Frame | null>
    overlay.show()
    return await Promise.race([closed, result])
  } finally {
    if (overlay && !overlay.isDestroyed()) overlay.destroy()
    if (!studio.isDestroyed()) studio.show()
  }
}
