// Windows, after npm run build: node scripts/sample/record.ts
// Uses only the bundled recorder, an isolated database, and offline speech.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication } from '@playwright/test'
import type {} from '../../src/shared/bridge.ts'
import { mockT3 } from '../../tests/fixtures/cli.ts'
import { verify } from './verify.ts'

interface Timeline {
  origin: number
  clickMs: number
  totalMs: number
  starts: number[]
}

// Runs in the studio renderer. Only the MediaStreamDestination receives the voice.
async function installSpeech(waves: string[]) {
  const context = new AudioContext({ sampleRate: 48000 })
  const audio = await Promise.all(
    waves.map((encoded) =>
      context.decodeAudioData(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer),
    ),
  )
  const destination = context.createMediaStreamDestination()
  const devices = navigator.mediaDevices
  const display = devices.getDisplayMedia.bind(devices)
  Object.defineProperties(devices, {
    enumerateDevices: {
      value: async () => [
        { deviceId: 'narrator', groupId: 'sample', kind: 'audioinput', label: 'Offline narration' },
      ],
    },
    getUserMedia: {
      value: async () => {
        await context.resume()
        return destination.stream
      },
    },
    getDisplayMedia: {
      value: (options: DisplayMediaStreamOptions) => display({ ...options, audio: false }),
    },
  })
  devices.dispatchEvent(new Event('devicechange'))
  const stop = () =>
    [...document.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') || b.textContent.trim()) === 'Stop recording' && !b.disabled,
    )
  const observer = new MutationObserver(() => {
    if (!stop()) return
    observer.disconnect()
    // Both renderers use a common wall-clock origin. Start after the recorder
    // is ready so even a cold launch preserves the first spoken syllable.
    const origin = Date.now() + 550
    const baseTime = context.currentTime + 0.55
    const starts: number[] = []
    let ms = 0
    for (const [i, line] of audio.entries()) {
      starts.push(ms)
      const source = context.createBufferSource()
      source.buffer = line
      source.connect(destination)
      if (i === audio.length - 1) source.onended = () => setTimeout(() => stop()?.click(), 400)
      source.start(baseTime + ms / 1000)
      ms += line.duration * 1000 + [60, 160, 60, 400][i]
    }
    const clickMs = starts[1] + audio[1].duration * 750
    void (window as unknown as { playScene: (time: Timeline) => Promise<void> }).playScene({
      origin,
      starts,
      clickMs,
      totalMs: ms,
    })
  })
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    characterData: true,
  })
}

async function isolate(app: ElectronApplication, html: string, profile: string) {
  const actual = await app.evaluate(
    async ({ app, BrowserWindow, desktopCapturer, session, clipboard, nativeImage }, html) => {
      let copy = ''
      clipboard.writeText = async (text) => {
        copy = text
      }
      clipboard.readText = async () => copy
      const [studio] = BrowserWindow.getAllWindows()
      const sample = new BrowserWindow({
        show: false,
        frame: false,
        skipTaskbar: true,
        width: 1280,
        height: 720,
        webPreferences: { backgroundThrottling: false, sandbox: true, nodeIntegration: false },
      })
      studio.once('closed', () => {
        if (!sample.isDestroyed()) sample.destroy()
      })
      desktopCapturer.getSources = async () => [
        {
          name: 'Stillform demo',
          id: 'window:demo:0',
          display_id: '',
          appIcon: nativeImage.createEmpty(),
          thumbnail: nativeImage.createFromBitmap(Buffer.alloc(320 * 180 * 4, 240), {
            width: 320,
            height: 180,
          }),
        },
      ]
      session.defaultSession.setDisplayMediaRequestHandler((req, grant) => {
        if (req.frame !== studio.webContents.mainFrame || req.audioRequested || sample.isDestroyed()) {
          grant(null)
          return
        }
        grant({ video: sample.webContents.mainFrame })
      })
      await sample.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      await sample.webContents.executeJavaScript('document.fonts.ready.then(() => true)')
      return app.getPath('userData')
    },
    html,
  )
  assert.equal(resolve(actual), resolve(profile))
}

async function record(root: string) {
  const profile = join(root, 'profile')
  await mkdir(profile)
  const t3 = await mockT3(root)
  const env = { ...process.env, ...t3.env, FRAMECUE_RECORDINGS: join(root, 'library') } as Record<
    string,
    string
  >
  delete env.ELECTRON_RUN_AS_NODE
  const voice = execFileSync(
    join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NonInteractive', '-NoProfile', '-File', resolve('scripts/sample/voice.ps1'), '-Directory', root],
    { windowsHide: true, encoding: 'utf8' },
  ).trim()
  const speech = await Promise.all([0, 1, 2, 3].map((i) => readFile(join(root, 'line-' + i + '.wav'))))
  const font = await readFile(
    'node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2',
    'base64',
  )
  const html = (await readFile('scripts/sample/bag.html', 'utf8')).replace('FONT_DATA', font)
  console.log('Recording only the hidden demo frame, narrated by ' + voice)
  const app = await electron.launch({
    args: ['--user-data-dir=' + profile, '--force-device-scale-factor=1', '.'],
    env,
    timeout: 90000,
  })
  let clip, prompt: string, timeline: Timeline | undefined
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(45000)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('Start recording').waitFor()
    await isolate(app, html, profile)
    const demo = app.windows().find((w) => w.url().startsWith('data:text/html'))
    assert.ok(demo, 'Missing demo window')
    const point = await demo.evaluate(() => {
      const box = document.getElementById('quantity')!.getBoundingClientRect()
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }
    })
    await page.exposeFunction('playScene', async (time: Timeline) => {
      timeline = time
      await demo.evaluate(
        (time) => (window as unknown as { walkthrough: (time: Timeline) => void }).walkthrough(time),
        time,
      )
    })
    await page.evaluate(
      installSpeech,
      speech.map((wav) => wav.toString('base64')),
    )
    await button('Choose screen or window').click()
    await button('Windows').click()
    await button('Stillform demo').click()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')))
    await page.getByLabel('Resolution').selectOption('720')
    await page.getByLabel('Microphone device').selectOption('narrator')
    await button('Start recording').click()
    await page.getByText('Saved on this computer').waitFor({ timeout: 90000 })
    const [saved] = await page.evaluate(() => window.studio.list())
    clip = saved
    assert.ok(timeline)
    assert.deepEqual(
      await demo.evaluate(() => [
        (window as unknown as { presses: number }).presses,
        document.getElementById('quantity')!.textContent,
      ]),
      [1, '4'],
    )
    assert.equal(clip.sourceName, 'Stillform demo')
    assert.deepEqual(
      [clip.width, clip.height, clip.microphone, clip.systemAudio],
      [1280, 720, true, false],
    )
    assert.equal(clip.warning, undefined)
    await page.evaluate(
      (id) =>
        window.studio.copy(
          id,
          'Answer the spoken questions. Include the click timestamp, before and after values, and one regression test.',
        ),
      clip.id,
    )
    prompt = await app.evaluate(({ clipboard }) => clipboard.readText())
    assert.ok(prompt.includes(clip.path))
    assert.deepEqual(await t3.messages(), [])
    const path = resolve('release/Example-walkthrough.webm')
    const report = await verify(clip, point, speech, timeline, root)
    await mkdir('artifacts/sample', { recursive: true })
    await mkdir('release', { recursive: true })
    await copyFile(clip.path, path)
    await writeFile('artifacts/sample/Prompt.txt', prompt.replaceAll(clip.path, path) + '\n')
    await writeFile(
      'artifacts/sample/Verification.json',
      JSON.stringify({ voice, ...report }, null, 2) + '\n',
    )
    console.log(report)
  } finally {
    await app.close()
  }
}

if (process.platform !== 'win32') throw new Error('Sample narration requires Windows speech synthesis.')
const root = await mkdtemp(join(tmpdir(), 'framecue-demo-'))
try {
  await record(root)
} finally {
  assert.equal(dirname(resolve(root)), resolve(tmpdir()))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
