import type { ElectronApplication } from '@playwright/test'

const pattern = `<!doctype html>
<html lang="en"><title>Framecue Test Pattern</title>
<style>
  body { margin: 0; background: #19201f; color: white; font: 40px monospace }
  header { height: 64vh; background: linear-gradient(90deg, #f8d069 25%, #f28a64 25% 50%, #19897c 50% 75%, #a8c8ed 75%) }
  div { width: 10px; height: 10vh; background: white; animation: move 2s linear infinite alternate }
  p { margin: 4vh 5vw }
  @keyframes move { to { transform: translateX(95vw) } }
</style>
<header></header><div></div><p>Framecue Test Pattern</p></html>`

function installTestAudio() {
  const media = navigator.mediaDevices
  const display = media.getDisplayMedia.bind(media)
  async function tone(frequency: number) {
    const context = new AudioContext()
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    const destination = context.createMediaStreamDestination()
    gain.gain.value = 0.1
    oscillator.frequency.value = frequency
    oscillator.connect(gain).connect(destination)
    oscillator.start()
    await context.resume()
    const [track] = destination.stream.getAudioTracks()
    const stop = track.stop.bind(track)
    track.stop = () => {
      stop()
      if (context.state !== 'closed') void context.close()
    }
    return track
  }
  Object.defineProperties(media, {
    enumerateDevices: {
      configurable: true,
      value: async () => [
        { deviceId: 'test-mic', groupId: 'test', kind: 'audioinput', label: 'Synthetic microphone' },
      ],
    },
    getUserMedia: {
      configurable: true,
      value: async () => new MediaStream([await tone(880)]),
    },
    getDisplayMedia: {
      configurable: true,
      // Exercise Chromium's native display API. Never request real loopback.
      value: async (request: DisplayMediaStreamOptions = {}) => {
        const stream = await display({ ...request, audio: false })
        if (request.audio) stream.addTrack(await tone(220))
        return stream
      },
    },
  })
  media.dispatchEvent(new Event('devicechange'))
}

/** Call once after launch, before any source selection. No OS desktop enumeration. */
export async function syntheticWindow(app: ElectronApplication): Promise<void> {
  await installWindow(app, false)
}

/** Opt-in Windows smoke. Capture just the test window through the production handler. */
export async function nativeTestWindow(app: ElectronApplication): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Native window smoke is for Windows.')
  await installWindow(app, true)
}

/** Two distinct test windows in capture order, one portrait and one landscape. */
export async function sceneWindows(app: ElectronApplication, native: boolean) {
  await installWindow(app, native, true)
}

async function installWindow(app: ElectronApplication, native: boolean, comparison = false) {
  const studio = await app.firstWindow()
  await studio.waitForLoadState()
  await studio.addInitScript(installTestAudio)
  await studio.evaluate(installTestAudio)
  await app.evaluate(
    async ({ BrowserWindow, desktopCapturer, nativeImage, session }, { html, native, comparison }) => {
      const [recorder] = BrowserWindow.getAllWindows()
      async function makeWindow(name: string, width: number, height: number, rgb?: number) {
        const testWindow = new BrowserWindow({
          show: false,
          width,
          height,
          frame: false,
          skipTaskbar: true,
          webPreferences: { backgroundThrottling: false, sandbox: true, nodeIntegration: false },
        })
        recorder.once('closed', () => {
          if (!testWindow.isDestroyed()) testWindow.destroy()
        })
        const content = rgb
          ? html
              .replaceAll('Framecue Test Pattern', name)
              .replace(
                '</style>',
                'body { background:#' +
                  rgb.toString(16) +
                  ' } header {background:transparent} p {font-size:26px} </style>',
              )
          : html
        await testWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(content))
        if (process.platform === 'win32' && !native) {
          // Hidden windows on Windows can stop receiving compositor ticks for
          // CSS-only motion. Move the test bar in layout to keep generating frames.
          await testWindow.webContents.executeJavaScript(`{
          const bar = document.querySelector('div')
          bar.style.animation = 'none'
          let n = 0
          setInterval(() => { bar.style.marginLeft = (++n % 95) + 'vw' }, 50)
        }`)
        }
        if (process.platform === 'linux') {
          // Give X11 a backing surface for the hidden pattern even without a window manager.
          testWindow.setBounds({ x: 0, y: 0, width, height })
          for (let attempt = 0; ; attempt++) {
            try {
              await testWindow.webContents.capturePage()
              break
            } catch (error) {
              // Xvfb can acknowledge the resize before Viz presents its first frame.
              if (attempt === 4 || !String(error).includes('UnknownVizError')) throw error
              await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt))
            }
          }
        }
        if (native) {
          testWindow.setIgnoreMouseEvents(true)
          testWindow.showInactive()
        }
        // Hidden windows can lack a compositor surface until capture begins.
        const palette = [0xfff8d069, 0xfff28a64, 0xff19897c, 0xffa8c8ed]
        const size = width < height ? { width: 101, height: 180 } : { width: 320, height: 180 }
        const bitmap = Buffer.alloc(size.width * size.height * 4)
        for (let i = 0; i < bitmap.length / 4; i++) {
          bitmap.writeUInt32LE(
            rgb ? 0xff000000 + rgb : i < 320 * 115 ? palette[Math.floor((i % 320) / 80)] : 0xff19201f,
            i * 4,
          )
        }
        const thumbnail = nativeImage.createFromBitmap(bitmap, size)
        const source = {
          name,
          id: native ? testWindow.getMediaSourceId() : 'window:framecue-test-' + testWindow.id + ':0',
          display_id: '',
          appIcon: nativeImage.createEmpty(),
          thumbnail,
        }
        return { testWindow, source }
      }
      const windows = comparison
        ? [
            await makeWindow('Phone sample', 360, 640, 0xec3040),
            await makeWindow('Browser sample', 800, 450, 0x3059ec),
          ]
        : [await makeWindow('Framecue Test Pattern', 800, 450)]
      desktopCapturer.getSources = async () =>
        windows.filter(({ testWindow }) => !testWindow.isDestroyed()).map(({ source }) => source)
      if (native) return
      // Electron permits WebFrameMain as a capture target. Use that here as
      // hidden native windows cannot reliably be captured on Windows.
      let next = 0
      session.defaultSession.setDisplayMediaRequestHandler((request, grant) => {
        // The studio acquires each assigned window once in selection order.
        // Even a bad request can never fall through to a real display.
        const { testWindow } = windows[next++ % windows.length]
        if (
          testWindow.isDestroyed() ||
          request.audioRequested ||
          request.frame !== recorder.webContents.mainFrame
        ) {
          grant(null)
          return
        }
        grant({ video: testWindow.webContents.mainFrame })
      })
    },
    { html: pattern, native, comparison },
  )
}
