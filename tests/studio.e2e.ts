import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test'
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import QRCode from 'qrcode'
import { join, resolve } from 'node:path'
import { mockT3 } from './fixtures/cli'
import { simulateLinkedHost } from './fixtures/linked'
import { nativeTestWindow, sceneWindows, syntheticWindow } from './fixtures/desktop'
import { receivePhone } from '../src/main/phone'

type Studio = {
  app: ElectronApplication
  page: Page
  dir: string
  t3: Awaited<ReturnType<typeof mockT3>>
}

const test = base.extend<{ studio: Studio; comparison: boolean }>({
  comparison: [false, { option: true }],
  studio: async ({ comparison }, use, info) => {
    const dir = info.outputPath('isolated studio')
    const userData = join(dir, 'profile')
    await mkdir(userData, { recursive: true })
    const t3 = await mockT3(dir)
    const env = {
      ...process.env,
      ...t3.env,
      FRAMECUE_RECORDINGS: join(dir, 'Local videos'),
    } as Record<string, string>
    delete env.ELECTRON_RUN_AS_NODE
    const packaged = process.env.FRAMECUE_EXECUTABLE
    const app = await electron.launch({
      args: [`--user-data-dir=${userData}`, ...(packaged ? [] : ['.'])],
      executablePath: packaged || undefined,
      env,
      timeout: 60_000,
    })
    const errors: string[] = []
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      page.on('pageerror', (e) => {
        errors.push(e.message)
        console.error('Renderer failed', e)
      })
      page.on('console', (m) => {
        if (m.type() === 'error') console.error('Renderer', m.text().slice(0, 200))
      })
      await page.waitForLoadState()
      await expect(page.getByRole('button', { name: 'Start recording' })).toBeVisible()
      // Isolated profile, no real T3 traffic or operating system clipboard writes.
      const profile = await app.evaluate(({ app, clipboard }) => {
        let copy = ''
        clipboard.writeText = async (text) => {
          copy = text
        }
        clipboard.readText = async () => copy
        return app.getPath('userData')
      })
      expect(resolve(profile)).toBe(resolve(userData))
      await page.evaluate(() => document.fonts.ready)
      const native = !!process.env.FRAMECUE_NATIVE && process.platform === 'win32'
      if (comparison) await sceneWindows(app, native)
      else if (native) await nativeTestWindow(app)
      else await syntheticWindow(app)
      await use({ app, page, t3, dir })
      expect(errors).toEqual([])
    } finally {
      if (info.status !== 'passed') {
        const first = app.windows()[0]
        if (first) {
          await first
            .screenshot({ path: info.outputPath('failure.png'), timeout: 3000 })
            .catch(() => undefined)
          console.error(
            await first
              .getByRole('alert')
              .allTextContents()
              .catch(() => []),
          )
        }
      }
      await app.close().catch(() => undefined)
    }
  },
})

async function capture(page: Page, name: string) {
  if (!process.env.FRAMECUE_SCREENSHOTS) return
  await page.screenshot({
    path: resolve('artifacts', name + '.png'),
    animations: 'disabled',
    timeout: 45_000,
  })
}

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

async function setup(page: Page) {
  await button(page, 'Choose screen or window').click()
  await button(page, 'Window(s)').click()
  await button(page, 'Framecue Test Pattern').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')))
  await page.getByLabel('Resolution').selectOption('720')
  await page.getByLabel('Microphone device').selectOption('test-mic')
}

async function setMini(page: Page, enabled: boolean) {
  await button(page, 'Settings').click()
  const toggle = page.getByRole('switch', { name: 'Mini controls when recording' })
  if ((await toggle.isChecked()) !== enabled) await toggle.click()
  await button(page, 'Close dialog').click()
}

async function record(page: Page) {
  await button(page, 'Start recording').click()
  await expect(button(page, 'Stop recording')).toBeVisible()
}

async function observeInputs(page: Page) {
  const inputs = await page.evaluateHandle(() => {
    const media = navigator.mediaDevices
    const capture = media.getDisplayMedia.bind(media)
    const microphone = media.getUserMedia.bind(media)
    const opened = { tracks: [] as MediaStreamTrack[], microphone: false, systemAudio: false }
    Object.defineProperties(media, {
      getDisplayMedia: {
        configurable: true,
        value: async (request: DisplayMediaStreamOptions = {}) => {
          opened.systemAudio ||= Boolean(request.audio)
          const stream = await capture(request)
          opened.tracks.push(...stream.getVideoTracks())
          return stream
        },
      },
      getUserMedia: {
        configurable: true,
        value: async (request: MediaStreamConstraints) => {
          opened.microphone ||= Boolean(request.audio)
          return microphone(request)
        },
      },
    })
    return opened
  })
  return () =>
    inputs.evaluate(({ tracks, microphone, systemAudio }) => ({
      tracks: tracks.map((track) => track.readyState),
      microphone,
      systemAudio,
    }))
}

// Keep each state on tape for a full second even in compact mode.
async function holdView(page: Page) {
  const timer = page.locator('.timer:visible').first()
  for (let i = 0; i < 2; i++) await expect(timer).not.toHaveText(await timer.innerText())
}

test('two buttons produce a seekable walkthrough, copy and send to both thread types', async ({
  studio,
}) => {
  const { app, page, t3 } = studio
  await capture(page, 'studio')
  await setMini(page, true)
  await setup(page)
  await record(page)
  await expect(button(page, 'Expand studio')).toBeVisible()
  const keys = await page.evaluate(() => window.studio.info())
  const stop = page.locator('.mini-shortcuts').getByText(/^Stop/)
  if (keys.shortcut)
    await expect(stop.locator('kbd').last()).toHaveText(keys.shortcut.split('+').at(-1)!)
  else await expect(stop).toHaveText('Stop shortcut unavailable')
  await expect(page.locator('.mini-shortcuts')).toContainText('Draw')
  await capture(page, 'mini')
  await button(page, 'Pause recording').click()
  await button(page, 'Resume recording').click()
  await button(page, 'Toggle microphone').click()
  await button(page, 'Toggle microphone').click()
  await expect(page.locator('.timer')).not.toHaveText('00:00:00')
  await button(page, 'Stop recording').click()
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  const [clip] = await page.evaluate(() => window.studio.list())
  expect(clip.microphone).toBe(true)
  expect(clip.systemAudio).toBe(false)
  expect(clip.durationMs).toBeGreaterThan(500)
  expect(clip.sourceName).toBe('Framecue Test Pattern')
  expect(clip.warning).toBeUndefined()
  expect((await stat(clip.path)).size).toBeGreaterThan(1000)
  const video = page.locator('.player video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1)
  await video.evaluate((v: HTMLVideoElement) => {
    if (!Number.isFinite(v.duration)) throw new Error('Review file is not seekable.')
    v.currentTime = v.duration / 2
  })
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.currentTime > 0))
    .toEqual(true)
  // Sample the known test bars. A valid container with blank frames is not a successful capture.
  const ffmpeg = resolve(
    'node_modules/ffmpeg-static',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  )
  const frame = execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-ss',
      '0.4',
      '-i',
      clip.path,
      '-frames:v',
      '1',
      '-vf',
      'scale=80:45',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ],
    { windowsHide: true },
  )
  const pixels = [10, 30, 50, 70].map((x) => {
    const offset = (80 * 12 + x) * 3
    return frame.subarray(offset, offset + 3)
  })
  expect(pixels[0][0]).toBeGreaterThan(170)
  expect(pixels[0][2]).toBeLessThan(160)
  expect(pixels[2][1]).toBeGreaterThan(pixels[2][0] + 45)
  expect(pixels[3][2]).toBeGreaterThan(pixels[3][0] + 30)
  if (process.env.FRAMECUE_SCREENSHOTS)
    await copyFile(clip.path, resolve('artifacts/synthetic-walkthrough.webm'))
  await capture(page, 'review')
  await button(page, 'Mute playback').click()
  await expect(button(page, 'Unmute playback')).toBeVisible()
  await page.getByLabel('Playback speed').selectOption('1.5')
  expect(await video.evaluate((v: HTMLVideoElement) => [v.muted, v.playbackRate])).toEqual([true, 1.5])
  await page.getByLabel('Playback position').press('Home')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(0)
  const note = 'Please compare “before & after” with my narration.\nFocus on the header.'
  await page.getByLabel('Instructions').fill(note)
  await button(page, 'Copy prompt').click()
  await expect(page.getByText(/Prompt copied/)).toBeVisible()
  const prompt = await app.evaluate(({ clipboard }) => clipboard.readText())
  expect(prompt).toContain(clip.path)
  expect(prompt).toContain('Listen to the audio')
  expect(prompt).toContain(note)
  expect(await t3.messages()).toEqual([])
  await expect(page.getByLabel('Project', { exact: true })).toHaveValue('p-main')
  await button(page, 'Send to T3 Code').click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  await expect(button(page, 'Open in T3 Code')).toBeVisible()
  await button(page, 'Open on phone').click()
  const threadCode = page.getByAltText('Scan to open the T3 Code thread')
  await expect(threadCode).toBeVisible()
  const expectedQr = await QRCode.toDataURL('https://app.t3.codes/threads/mock-env/t-new', {
    width: 512,
    margin: 4,
    errorCorrectionLevel: 'M',
  })
  expect((await threadCode.getAttribute('src')) === expectedQr).toBe(true)
  await expect(
    page.evaluate(() => window.studio.threadQr('https://example.org/threads/a/b')),
  ).rejects.toThrow(/invalid/)
  await button(page, 'Close dialog').click()
  const [message] = await t3.messages()
  expect(message.message).toBe(prompt)
  expect(message.args.slice(0, 4)).toEqual(['thread', 'start', 'p-main', '-'])
  expect(message.args).toContain('gpt-6.3-astra')
  await button(page, 'Share full recording again').click()
  await expect(button(page, 'Last thread')).toBeVisible()
  await button(page, 'Existing thread').click()
  await page.locator('#thread').selectOption('t-main')
  await button(page, 'Send to T3 Code').click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  const messages = await t3.messages()
  expect(messages).toHaveLength(2)
  expect(messages[1].args.slice(0, 4)).toEqual(['thread', 'send', 't-main', '-'])
  await button(page, 'Rename recording').click()
  await page.getByLabel('Recording title').fill('Reproduction steps')
  await button(page, 'Save title').click()
  await expect(page.getByRole('heading', { name: 'Reproduction steps' })).toBeVisible()
  await button(page, 'Back to recordings').click()
  await expect(page.getByRole('button', { name: /Reproduction steps/ })).toBeVisible()
  await capture(page, 'library')
  await page.getByRole('button', { name: /Reproduction steps/ }).click()
  await button(page, 'Delete recording').click()
  await button(page, 'Delete permanently').click()
  await expect(page.getByText('No recordings yet')).toBeVisible()
  expect(await stat(clip.path).catch(() => null)).toBeNull()
})

test('voice shortcut saves microphone-only Opus, then sends a voice note to a new thread', async ({
  studio,
}) => {
  const { page, app, t3 } = studio
  const inputs = await observeInputs(page)
  await app.evaluate(({ globalShortcut }) => {
    const register = globalShortcut.register.bind(globalShortcut)
    globalShortcut.register = (key, callback) => {
      if (key !== 'Control+Shift+F6') return register(key, callback)
      Object.assign(globalThis, { voicePress: callback })
      return true
    }
  })
  const press = () =>
    app.evaluate(() => (globalThis as typeof globalThis & { voicePress: () => void }).voicePress())
  await button(page, 'Settings').click()
  const key = page.getByLabel('Voice note shortcut')
  await key.selectOption('Control+Shift+F6')
  await expect(key).toHaveValue('Control+Shift+F6')
  await button(page, 'Close dialog').click()
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().startsWith('file:'))!
      .hide(),
  )
  await press()
  await expect.poll(async () => (await inputs()).microphone).toBe(true)
  await holdView(page)
  await press()
  await expect(page.locator('.quick-head')).toBeVisible()
  await capture(page, 'voice-quick')
  expect(await inputs()).toEqual({ tracks: [], systemAudio: false, microphone: true })
  const [clip] = await page.evaluate(() => window.studio.list())
  expect(clip).toMatchObject({
    voiceOnly: true,
    microphone: true,
    systemAudio: false,
    width: 0,
    height: 0,
  })
  const ffmpeg = resolve(
    'node_modules/ffmpeg-static',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  )
  const { stderr } = await promisify(execFile)(ffmpeg, [
    '-hide_banner',
    '-i',
    clip.path,
    '-af',
    'volumedetect',
    '-f',
    'null',
    '-',
  ])
  expect(stderr).toMatch(/Audio: opus/)
  expect(stderr).not.toContain('Video:')
  expect(stderr).toMatch(/max_volume: -?[0-4]?\d\.\d dB/)
  expect(await t3.messages()).toEqual([])
  await button(page, 'Send to T3 Code').click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  const [sent] = await t3.messages()
  expect(sent.message).toMatch(/voice note/i)
  expect(sent.message).toContain(clip.path)
})

test('Voice only in Studio can test the microphone, record and play back locally', async ({
  studio,
}) => {
  const { page } = studio
  await setMini(page, false)
  const inputs = await observeInputs(page)
  await button(page, 'Voice only').click()
  await button(page, 'Test microphone').click()
  await expect(button(page, 'Close preview')).toBeVisible()
  await record(page)
  await holdView(page)
  await capture(page, 'voice-studio')
  await button(page, 'Stop recording').click()
  const audio = page.locator('audio[aria-label="Recording playback"]')
  await expect(audio).toHaveCount(1)
  await audio.evaluate((el: HTMLAudioElement) => {
    el.muted = true
    return el.play()
  })
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0)
  await capture(page, 'voice-review')
  expect(await inputs()).toEqual({ tracks: [], systemAudio: false, microphone: true })
})

test.describe('Advanced scenes', () => {
  test.use({ comparison: true })
  test.describe('Agent startup', () => {
    test('parallel agent sessions own their marks and stop independently', async ({
      studio: { page, dir },
    }) => {
      const cli = async (...args: string[]) =>
        JSON.parse(
          (
            await promisify(execFile)(
              process.execPath,
              [resolve('scripts/framecue.mjs'), '--profile', join(dir, 'profile'), ...args],
              { windowsHide: true },
            )
          ).stdout,
        )
      await expect
        .poll(() => page.evaluate(async () => (await window.studio.info()).agentEnabled))
        .toBe(true)
      const [a, b] = await cli('windows')
      const [first, second] = await Promise.all([a, b].map((w) => cli('start', '--window', w.id)))
      expect(first.session).not.toEqual(second.session)
      await expect(cli('stop')).rejects.toThrow(/session/)
      await expect(cli('--session', '0'.repeat(64), 'clear')).rejects.toThrow(/session/)
      await cli('--session', first.session, 'point', '.3', '.4')
      await holdView(page)
      const one = await cli('--session', first.session, 'stop')
      await expect(cli('--session', first.session, 'stop')).rejects.toThrow(/session/)
      expect(await cli('--session', second.session, 'status')).toMatchObject({ agent: true })
      await cli('--session', second.session, 'text', '.2', '.2', 'Second')
      await holdView(page)
      const two = await cli('--session', second.session, 'stop')
      expect(one.path).not.toEqual(two.path)
      expect((await page.evaluate(() => window.studio.list())).map((c) => c.sourceName).sort()).toEqual(
        [a.name, b.name].sort(),
      )
    })
  })

  test('compares two windows, cuts, fades and slides in one narrated take', async ({ studio }) => {
    const { page, t3 } = studio
    const inputs = await observeInputs(page)
    const states = async () => (await inputs()).tracks
    await expect(button(page, 'Basic mode')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Set up scenes')).toBeHidden()
    await setMini(page, false)
    await page.getByLabel('Resolution').selectOption('720')
    await page.getByLabel('Microphone device').selectOption('test-mic')
    await button(page, 'Advanced mode').click()
    await button(page, 'Set up scenes').click()
    await button(page, 'Phone sample').click()
    await button(page, 'Browser sample').click()
    await capture(page, 'scene-editor')
    await button(page, 'Apply scenes').click()
    await expect(button(page, 'Edit scenes')).toBeVisible()
    expect(await states()).toEqual([])
    await button(page, 'Preview source').click()
    await expect(button(page, 'Close preview')).toBeVisible()
    await expect.poll(states).toEqual(['live', 'live'])
    await expect
      .poll(() =>
        page.locator('video.stream').evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight]),
      )
      .toEqual([1280, 720])
    await capture(page, 'scene-preview')
    await record(page)
    await holdView(page)
    const transition = page.getByLabel('Transition', { exact: true })
    await transition.selectOption('cut')
    await button(page, 'Scene 1').click()
    await holdView(page)
    await transition.selectOption('fade')
    await button(page, 'Scene 2').click()
    await holdView(page)
    await transition.selectOption('slide')
    await button(page, 'Mini controls').click()
    await button(page, 'Scene 3').click()
    await holdView(page)
    await capture(page, 'scene-mini')
    expect(await states()).toEqual(['live', 'live'])
    await button(page, 'Stop recording').click()
    await expect(page.getByText('Saved on this computer')).toBeVisible()
    await expect.poll(states).toEqual(['ended', 'ended'])
    const saved = await page.evaluate(() => window.studio.list())
    expect(saved).toHaveLength(1)
    const [clip] = saved
    expect(clip).toMatchObject({ width: 1280, height: 720, microphone: true })
    expect(clip.warning).toBeUndefined()
    expect(await t3.messages()).toEqual([])
    if (process.env.FRAMECUE_SCREENSHOTS)
      await copyFile(clip.path, resolve('artifacts/synthetic-scenes.webm'))

    const ffmpeg = resolve(
      'node_modules/ffmpeg-static',
      process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
    )
    const decode = (...args: string[]) =>
      execFileSync(ffmpeg, ['-v', 'error', '-i', clip.path, ...args, '-'], {
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      })
    const audio = decode('-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'u8')
    expect(audio.length).toBeGreaterThan((clip.durationMs - 1000) * 8)
    for (let i = 4000; i + 4000 < audio.length; i += 4000)
      expect(audio.subarray(i, i + 4000).some((sample) => Math.abs(sample - 128) > 4)).toBe(true)

    // Scan the middle of the encoded image. The phone is red, the browser
    // blue. Fade blends them to purple. Slide brings red in from the right
    // while the outgoing blue window still occupies the left of the frame.
    const frames = decode(
      '-vf',
      'fps=20,scale=80:46,crop=80:2:0:22',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
    )
    const views: string[] = []
    for (let i = 0; i < frames.length; i += 80 * 2 * 3) {
      const red = (x: number) => frames[i + x * 3] > 185 && frames[i + x * 3 + 2] < 100
      const blue = (x: number) => frames[i + x * 3] < 100 && frames[i + x * 3 + 2] > 185
      const [r, g, b] = frames.subarray(i + 40 * 3, i + 41 * 3)
      if (blue(5) && [20, 32, 44, 56, 68, 76].some(red)) views.push('slide')
      else if (red(10) && blue(68)) views.push('split')
      else if (red(40) && !blue(68)) views.push('phone')
      else if (blue(10) && blue(40) && blue(68)) views.push('browser')
      else if (r > 85 && b > 95 && g < 125) views.push('blend')
    }
    let start = 0
    for (const expected of ['split', 'phone', 'blend', 'browser', 'slide', 'split']) {
      const index = views.indexOf(expected, start)
      expect(
        index,
        'Missing ' + expected + ' in ' + views.filter((v, i) => v !== views[i - 1]).join(' → '),
      ).toBeGreaterThanOrEqual(start)
      start = index + 1
    }
  })
})

test('agent control records only an approved window, points and clears without audio or T3', async ({
  studio,
}) => {
  const { dir, page, t3 } = studio
  const inputs = await observeInputs(page)
  const run = promisify(execFile)
  const cli = async (...args: string[]) => {
    const { stdout } = await run(
      process.execPath,
      [resolve('scripts/framecue.mjs'), '--profile', join(dir, 'profile'), ...args],
      { windowsHide: true, timeout: 30_000 },
    )
    return JSON.parse(stdout)
  }
  const name = 'Framecue Test Pattern'
  const start = () => cli('start', '--window', name)
  async function allow(enabled: boolean) {
    await button(page, 'Settings').click()
    await button(page, 'Agent').click()
    const toggle = page.getByRole('switch', { name: 'Allow agent control', exact: true })
    await expect(toggle).toHaveAttribute('aria-checked', String(!enabled))
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', String(enabled))
    if (enabled) await capture(page, 'agent-settings')
    await button(page, 'Close dialog').click()
  }

  await allow(false)
  await expect(start()).rejects.toThrow(/agent control is unavailable/i)
  await allow(true)
  expect(await cli('status')).toMatchObject({ agent: false })
  expect(await cli('windows')).toEqual([
    expect.objectContaining({ name, id: expect.stringMatching(/^window:/) }),
  ])
  await expect(cli('start', '--window', 'screen:0:0')).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringMatching(/window|screen/i),
  })
  expect((await inputs()).tracks).toEqual([])
  const { session } = await start()
  const owned = (...args: string[]) => cli('--session', session, ...args)
  await expect(page.getByText('Agent recording', { exact: true })).toBeVisible()
  await expect(button(page, 'Stop recording')).toBeVisible()
  expect(await cli('status')).toMatchObject({ agent: true })
  const silent = { microphone: false, systemAudio: false }
  expect(await inputs()).toEqual({ ...silent, tracks: ['live'] })
  await holdView(page)
  await owned('point', '0.25', '0.5', 'Test this')
  await capture(page, 'agent-recording')
  await holdView(page)
  await owned('clear')
  await holdView(page)
  const stopped = await owned('stop')
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  const saved = await page.evaluate(() => window.studio.list())
  expect(saved).toHaveLength(1)
  const [clip] = saved
  expect(clip).toMatchObject({ ...silent, sourceName: name })
  expect(stopped).toMatchObject({ path: clip.path, durationMs: clip.durationMs })
  expect(await cli('status')).toMatchObject({ agent: false })
  await allow(false)
  await expect(start()).rejects.toThrow(/agent control is unavailable/i)
  expect(await inputs()).toEqual({ ...silent, tracks: ['ended'] })
  expect(await t3.messages()).toEqual([])

  const ffmpeg = resolve(
    'node_modules/ffmpeg-static',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  )
  const { stdout: frames, stderr } = await run(
    ffmpeg,
    [
      '-hide_banner',
      '-i',
      clip.path,
      '-vf',
      'fps=5,scale=640:360',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ],
    { encoding: 'buffer', windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
  )
  expect(stderr.toString()).toMatch(/Video: vp[89]/)
  expect(stderr.toString()).not.toContain('Audio:')
  // The target is on the boundary of the gold and orange bars. Look for
  // saturated yellow at the arrowhead and in the label away from the tip.
  const pixels = 640 * 360
  const marks = []
  for (let offset = 0; offset < frames.length; offset += pixels * 3) {
    let tip = 0,
      away = 0
    for (let i = 0; i < pixels; i++) {
      const p = offset + i * 3
      if (frames[p] < 186 || frames[p + 1] < 162 || frames[p + 2] > 81) continue
      if (Math.abs((i % 640) - 160) < 24 && Math.abs(Math.floor(i / 640) - 180) < 24) tip++
      else away++
    }
    marks.push({ tip, away })
  }
  expect(
    marks.filter(({ tip, away }) => tip > 8 && away > 50).length,
    JSON.stringify(marks),
  ).toBeGreaterThanOrEqual(3)
  expect([...marks.slice(0, 2), ...marks.slice(-3)].every(({ tip, away }) => tip < 8 && away < 50)).toBe(
    true,
  )
})

test('display drawing shortcut opens an isolated overlay and returns input before saving', async ({
  studio,
}) => {
  const { app, page } = studio
  await setMini(page, true)
  await app.evaluate(({ app, desktopCapturer, globalShortcut, screen }) => {
    // Keep the synthetic source and the production overlay lifecycle, without
    // ever intercepting real desktop input or capturing the user's display.
    const sources = desktopCapturer.getSources
    const primary = screen.getPrimaryDisplay()
    desktopCapturer.getSources = async (options) =>
      (await sources(options)).map((item) => ({
        ...item,
        id: 'screen:pattern:0',
        display_id: String(primary.id),
      }))
    const register = globalShortcut.register.bind(globalShortcut)
    globalShortcut.register = (key, press) => {
      if (key === 'Control+Shift+F7') {
        Object.assign(globalThis, { quickTestPress: press })
        return true
      }
      if (key !== 'Control+Shift+F9') return register(key, press)
      Object.assign(globalThis, { drawTestPress: press })
      return true
    }
    app.once('browser-window-created', (_event, overlay) => {
      overlay.show = () => {}
      overlay.focus = () => {}
      const ignore = overlay.setIgnoreMouseEvents.bind(overlay)
      overlay.setIgnoreMouseEvents = (value) => {
        Object.assign(globalThis, { drawingPassThrough: value })
        ignore(value)
      }
    })
  })
  await record(page)
  await expect(page.locator('.timer')).not.toHaveText('00:00:00')
  const passThrough = () =>
    app.evaluate(
      () => (globalThis as typeof globalThis & { drawingPassThrough: boolean }).drawingPassThrough,
    )
  const draw = () =>
    app.evaluate(() => (globalThis as typeof globalThis & { drawTestPress(): void }).drawTestPress())
  const next = app.waitForEvent('window')
  await draw()
  const overlay = await next
  await expect(button(overlay, 'Pen')).toBeVisible()
  expect(await overlay.evaluate(() => typeof window.studio)).toBe('undefined')
  expect(await passThrough()).toBe(false)
  await overlay.keyboard.press('a')
  await overlay.mouse.move(70, 180)
  await overlay.mouse.down()
  await overlay.mouse.move(240, 240)
  await overlay.mouse.up()
  await expect(button(overlay, 'Undo')).toBeEnabled()
  await overlay.keyboard.press('Escape')
  await expect.poll(passThrough).toBe(true)
  await app.evaluate(() =>
    (globalThis as typeof globalThis & { quickTestPress(): void }).quickTestPress(),
  )
  await expect(overlay.locator('.smart-picker')).toBeAttached()
  await overlay.keyboard.down('Control')
  await overlay.keyboard.down('Shift')
  await overlay.mouse.move(340, 320)
  await overlay.mouse.click(340, 320)
  await overlay.keyboard.up('Shift')
  await overlay.keyboard.up('Control')
  await expect.poll(passThrough).toBe(true)
  await button(page, 'Draw on recording').click()
  await expect(button(overlay, 'Undo')).toBeEnabled()
  await overlay.keyboard.press('Control+z')
  await expect(button(overlay, 'Redo')).toBeEnabled()
  await button(overlay, 'Stop recording').click()
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  expect(overlay.isClosed()).toBe(true)
  const [saved] = await page.evaluate(() => window.studio.list())
  expect(saved.selections?.[0].effect).toBe('Box')
  expect((await page.evaluate(() => window.studio.info())).drawingShortcut).toBe('')
})

test('drawing on a window burns pen and shapes into the recording until cleared, with audio', async ({
  studio,
}) => {
  const { page } = studio
  await setMini(page, true)
  await setup(page)
  await record(page)
  await expect(button(page, 'Expand studio')).toBeVisible()
  const timer = page.locator('.timer')
  // Keep each state on tape for a full second, independent of how fast the clicks finish.
  const hold = async () => {
    for (let i = 0; i < 2; i++) await expect(timer).not.toHaveText(await timer.innerText())
  }
  await expect(timer).not.toHaveText('00:00:00')
  await button(page, 'Draw on recording').click()
  const toolbar = page.locator('.ink-toolbar')
  await expect(toolbar).toBeVisible()
  await button(page, 'Thick').click()
  const canvas = page.locator('.ink-canvas')
  await expect(canvas).toBeInViewport()
  const bounds = (await canvas.boundingBox())!
  expect(bounds.width / bounds.height).toBeCloseTo(16 / 9, 2)
  const move = (x: number, y: number) =>
    page.mouse.move(bounds.x + x * bounds.width, bounds.y + y * bounds.height, { steps: 8 })
  // Draw a check mark, rectangle and ellipse on separate bars of the synthetic window.
  await page.keyboard.press('p')
  await move(0.06, 0.46)
  await page.mouse.down()
  await move(0.11, 0.56)
  await move(0.2, 0.36)
  await page.mouse.up()
  for (const [key, name, x] of [
    ['r', 'Rectangle', 0.55],
    ['o', 'Ellipse', 0.8],
  ] as const) {
    await page.keyboard.press(key)
    await expect(button(page, name)).toHaveAttribute('aria-pressed', 'true')
    await move(x, 0.36)
    await page.mouse.down()
    await move(x + 0.15, 0.56)
    await page.mouse.up()
  }
  // The text includes drawing hotkeys. They must be ordinary letters while editing.
  await button(page, 'White').click()
  await page.keyboard.press('t')
  await move(0.285, 0.42)
  await page.mouse.click(bounds.x + bounds.width * 0.285, bounds.y + bounds.height * 0.42)
  const editor = page.getByRole('textbox', { name: 'Drawing text' })
  await expect(editor).toBeFocused()
  await page.keyboard.type('Check this')
  await expect(editor).toHaveValue('Check this')
  await page.keyboard.press('Enter')
  await expect(editor).toHaveCount(0)
  await capture(page, 'drawing')
  await page.keyboard.press('Escape')
  await expect(toolbar).toBeHidden()
  await button(page, 'Mini controls').click()
  await expect(button(page, 'Expand studio')).toBeVisible()
  await button(page, 'Expand studio').click()
  await expect(button(page, 'Mini controls')).toBeVisible()
  await hold()
  await button(page, 'Draw on recording').click()
  await expect(toolbar).toBeVisible()
  await page.keyboard.press('c')
  await page.keyboard.press('Escape')
  await expect(toolbar).toBeHidden()
  await hold()
  await button(page, 'Stop recording').click()
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  const [clip] = await page.evaluate(() => window.studio.list())
  expect(clip.warning).toBeUndefined()
  const ffmpeg = resolve(
    'node_modules/ffmpeg-static',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  )
  const decode = (...args: string[]) =>
    execFileSync(ffmpeg, ['-v', 'error', '-i', clip.path, ...args, '-'], {
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    })
  const audio = decode('-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'u8')
  expect(audio.length).toBeGreaterThan(16_000)
  expect(audio.some((sample) => Math.abs(sample - 128) > 4)).toBe(true)
  // Decode the saved WebM. Check for white lettering on the orange bar
  // and red drawing marks on each of the other three bars.
  const frames = decode(
    '-vf',
    'fps=5,scale=640:360,crop=640:108:0:108',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
  )
  const size = 640 * 108 * 3
  const timeline = []
  for (let frame = 0; frame < frames.length; frame += size) {
    const red = [0, 0, 0, 0]
    let letters = 0
    for (let i = frame; i < frame + size; i += 3) {
      const x = (i / 3) % 640
      if (x > 168 && x < 312 && frames[i] > 208 && frames[i + 1] > 208 && frames[i + 2] > 208) letters++
      if (frames[i] > 170 && frames[i + 1] < 120 && frames[i + 2] < 160) red[Math.floor(x / 160)]++
    }
    timeline.push([red[0], red[2], red[3], letters].filter((count) => count > 15).length)
  }
  expect(timeline[0]).toBe(0)
  expect(timeline.filter((count) => count === 4).length).toBeGreaterThanOrEqual(3)
  expect(timeline.slice(-3)).toEqual([0, 0, 0])
})

test('preview, input levels, mute, pause, window controls and one-shot live opt-in', async ({
  studio,
}) => {
  const { page, app, t3 } = studio
  await setMini(page, false)
  await setup(page)
  const loopback = page.getByRole('switch', { name: 'System audio' })
  if (await loopback.isEnabled()) await loopback.click()
  await button(page, 'Preview source').click()
  await expect(button(page, 'Close preview')).toBeVisible()
  await expect
    .poll(() =>
      page
        .locator('.mixer')
        .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--mic'))),
    )
    .toBeGreaterThan(0.1)
  await capture(page, 'preview')
  await button(page, 'Set up live clips').click()
  await page.getByLabel('Send a clip about every').selectOption('30')
  await capture(page, 'live-setup')
  await button(page, 'Enable for next recording').click()
  expect(await t3.messages()).toHaveLength(0)
  await record(page)
  await page.getByRole('switch', { name: 'Microphone' }).click()
  await expect(page.getByRole('switch', { name: 'Microphone' })).not.toBeChecked()
  await button(page, 'Pause recording').click()
  await capture(page, 'paused')
  await button(page, 'Resume recording').first().click()
  await app.evaluate(({ BrowserWindow }) => {
    const appWindow = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith('file:'),
    )!
    appWindow.minimize()
  })
  await expect.poll(() => page.locator('.timer').textContent()).not.toBe('00:00:00')
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('file:'))!
    win.webContents.send('studio-command', 'toggle')
  })
  await expect(page.getByText('Live clips delivered')).toBeVisible({ timeout: 30000 })
  const messages = await t3.messages()
  expect(messages).toHaveLength(1)
  expect(messages[0].message).toContain('Final clip 1')
  // Stopping from the global command opens the compact send window.
  if (await button(page, 'Review').isVisible()) await button(page, 'Review').click()
  await button(page, 'Studio').click()
  await expect(button(page, 'Set up live clips')).toBeVisible()
  await record(page)
  await expect(page.locator('.timer')).not.toHaveText('00:00:00')
  await button(page, 'Stop recording').click()
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  expect(await t3.messages()).toHaveLength(1)
})

test('small workspace, unavailable T3, clipboard fallback and failed media access', async ({
  studio,
}) => {
  const { page, app, t3 } = studio
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().startsWith('file:'))!
      .setSize(900, 600),
  )
  await capture(page, 'small')
  await expect(button(page, 'Start recording')).toBeInViewport()
  await expect(button(page, 'Set up live clips')).toBeInViewport()
  await button(page, 'Expand preview').click()
  await expect(button(page, 'Set up live clips')).toBeHidden()
  await expect(button(page, 'Start recording')).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Set up live clips')).toBeInViewport()
  await button(page, 'Recording shortcut settings').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await button(page, 'Close dialog').click()
  await setMini(page, false)
  await setup(page)
  await page.evaluate(() => {
    const get = navigator.mediaDevices.getUserMedia
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: get })
        throw new DOMException('Denied', 'NotAllowedError')
      },
    })
  })
  await button(page, 'Start recording').click()
  await expect(page.getByRole('alert')).toContainText('Allow microphone access')
  await page.getByRole('switch', { name: 'Microphone' }).click()
  await app.evaluate(() => {
    process.env.T3CODE_HOME = process.env.T3CODE_HOME + '-missing'
  })
  await record(page)
  await expect(page.locator('.timer')).not.toHaveText('00:00:00')
  await button(page, 'Stop recording').click()
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  await expect(button(page, 'Send to T3 Code')).toBeDisabled()
  await button(page, 'Copy prompt').click()
  await expect(page.getByText('Prompt copied')).toBeVisible()
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('no audio input')
  expect(await t3.messages()).toHaveLength(0)
})

test('phone browser transfers a portrait video to local import and review before any T3 message', async ({
  studio,
}) => {
  const { app, page, dir, t3 } = studio
  const video = join(dir, 'Portrait test.mp4')
  const ffmpeg = resolve(
    'node_modules/ffmpeg-static',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  )
  execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=360x640:rate=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      video,
    ],
    { windowsHide: true },
  )
  const r = await receivePhone({
    address: '127.0.0.1',
    tmp: dir,
    progress: () => {},
    page: await readFile('dist/main/phone.html', 'utf8'),
    script: await readFile('dist/main/phone.js', 'utf8'),
  })
  try {
    // The test-pattern window can surface late, after Electron has loaded it.
    // Identify the phone by its own server, independent of event ordering.
    const origin = new URL(r.url).origin
    const phonePage = () => app.windows().find((w) => w.url().startsWith(origin + '/'))
    await app.evaluate(
      async ({ BrowserWindow }, { url, screenshot }) => {
        const phone = new BrowserWindow({
          width: 390,
          height: 844,
          frame: false,
          show: false,
          skipTaskbar: true,
          useContentSize: true,
          webPreferences: {
            backgroundThrottling: false,
            partition: 'test-phone',
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        })
        await phone.loadURL(url)
        // On Windows a never-shown window may never present to the compositor
        // when another native capture surface exists. Give only the optional
        // screenshot pass its own visible surface without taking keyboard focus.
        if (screenshot && process.platform === 'win32') phone.showInactive()
      },
      { url: r.url, screenshot: Boolean(process.env.FRAMECUE_SCREENSHOTS) },
    )
    await expect.poll(() => !!phonePage()).toBe(true)
    const phone = phonePage()!
    await expect(phone.getByText('Send to desktop')).toBeDisabled()
    expect(await phone.evaluate(() => location.hash)).toEqual('')
    await phone.getByLabel('Choose a recording').setInputFiles(video)
    await capture(phone, 'phone')
    await phone.getByText('Send to desktop').click()
    await expect(phone.getByRole('heading')).toHaveText('Video transferred')
    const path = await r.received
    expect((await readFile(video)).equals(await readFile(path))).toBe(true)
    await phone.close()
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, path)
    await button(page, 'Import video').click()
    await expect(button(page, 'Phone')).toBeVisible()
    await capture(page, 'import')
    await button(page, 'Choose video').click()
    await expect(page.getByText('Saved on this computer')).toBeVisible({ timeout: 30000 })
    await expect
      .poll(() => page.locator('.player video').evaluate((v: HTMLVideoElement) => v.videoHeight))
      .toBe(640)
    const [clip] = await page.evaluate(() => window.studio.list())
    expect(clip.width).toBe(360)
    expect(clip.microphone).toBe(true)
    expect(clip.sourceName).toBe('Imported video')
    expect(await t3.messages()).toHaveLength(0)
    await capture(page, 'portrait')
    await button(page, 'Copy prompt').click()
    await expect(page.getByText('Prompt copied')).toBeVisible()
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain(clip.path)
    expect(await t3.messages()).toHaveLength(0)
  } finally {
    await r.dispose()
  }
})

test('live mode sends a playable clip before stop and continues in the same thread', async ({
  studio,
}) => {
  const { page, t3 } = studio
  await setMini(page, false)
  await setup(page)
  await button(page, 'Set up live clips').click()
  await page.getByLabel('Send a clip about every').selectOption('30')
  await page.getByLabel('Instructions').fill('Review the moving test pattern.')
  await button(page, 'Enable for next recording').click()
  await record(page)
  await button(page, 'Draw on recording').click()
  await button(page, 'Thick').click()
  await page.keyboard.press('r')
  const frame = (await page.locator('.ink-canvas').boundingBox())!
  await page.mouse.move(frame.x + frame.width * 0.55, frame.y + frame.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(frame.x + frame.width * 0.7, frame.y + frame.height * 0.5)
  await page.mouse.up()
  await page.keyboard.press('Escape')
  await expect
    .poll(async () => (await t3.messages()).length, {
      timeout: 80_000,
      intervals: [1000, 2000, 4000],
    })
    .toBeGreaterThan(0)
  const [first] = await t3.messages()
  expect(first.args.slice(0, 4)).toEqual(['thread', 'start', 'p-main', '-'])
  expect(first.message).toMatch(/Live clip 1/)
  expect(first.message).toContain('Review the moving test pattern.')
  const clip = first.message.split('\n')[1]
  const ffmpeg = resolve(
    'node_modules/ffmpeg-static',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  )
  execFileSync(
    ffmpeg,
    ['-v', 'error', '-i', clip, '-map', '0:v:0', '-map', '0:a:0', '-t', '1', '-f', 'null', '-'],
    { windowsHide: true },
  )
  const rectangle = execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-i',
      clip,
      '-ss',
      '15',
      '-frames:v',
      '1',
      '-vf',
      'scale=640:360,crop=144:108:328:90',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ],
    { windowsHide: true },
  )
  let inkPixels = 0
  for (let i = 0; i < rectangle.length; i += 3)
    if (rectangle[i] > 170 && rectangle[i + 1] < 120 && rectangle[i + 2] < 160) inkPixels++
  expect(inkPixels).toBeGreaterThan(100)
  await button(page, 'Stop recording').click()
  await expect(page.getByText('Live clips delivered')).toBeVisible({ timeout: 30000 })
  const entries = await t3.messages()
  expect(entries.length).toBeGreaterThanOrEqual(2)
  expect(entries.at(-1)?.message).toContain('Final clip ' + entries.length)
  for (const entry of entries.slice(1)) {
    expect(entry.args.slice(0, 4)).toEqual(['thread', 'send', 't-new', '-'])
  }
})

test('global shortcut works while hidden, pops up after stop, remembers last destination and model options', async ({
  studio,
}) => {
  const { app, page, t3 } = studio
  await setMini(page, true)
  await setup(page)
  const info = await page.evaluate(() => window.studio.info())
  if (info.shortcut) {
    expect(info.shortcut).toBe('Control+Shift+F8')
    expect(
      await app.evaluate(({ globalShortcut }, key) => globalShortcut.isRegistered(key), info.shortcut),
    ).toBe(true)
  }
  const toggle = () =>
    app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().startsWith('file:'))!
        .webContents.send('studio-command', 'toggle')
    })
  const take = async () => {
    await toggle()
    await expect(button(page, 'Stop recording')).toBeVisible()
    await expect(page.locator('.timer')).not.toHaveText('00:00:00')
    await toggle()
    await expect(page.locator('.quick-head')).toBeVisible()
    await expect(button(page, 'Send to T3 Code')).toBeVisible()
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows().find((w) =>
            w.webContents.getURL().startsWith('file:'),
          )!
          return win.isVisible() && !win.isMinimized() && win.getSize()[0] < 650
        }),
      )
      .toBe(true)
  }
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().startsWith('file:'))!
      .hide(),
  )
  await take()
  await expect(button(page, 'Last thread')).toHaveCount(0)
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('gpt-6.3-astra')
  await page.getByLabel('Effort').selectOption('persistent')
  await page.getByRole('switch', { name: 'Fast mode' }).click()
  await page.getByLabel('Instructions').fill('Compare the red and green bars.')
  await capture(page, 'quick-new')
  await expect(button(page, 'Send to T3 Code')).toBeInViewport()
  await page.keyboard.press('Control+Enter')
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  const [first] = await t3.messages()
  expect(first.args).toContain('reasoningEffort=persistent')
  expect(first.args).toContain('serviceTier=priority')
  expect(first.args.slice(0, 4)).toEqual(['thread', 'start', 'p-main', '-'])
  await button(page, 'Done').click()
  await expect(page.locator('.quick-head')).toHaveCount(0)
  await take()
  await expect(button(page, 'Last thread')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.last-target')).toContainText('Studio sandbox')
  await expect(page.getByLabel('Instructions')).toHaveValue('')
  await capture(page, 'quick-last')
  await button(page, 'New thread').click()
  await expect(page.getByLabel('Effort')).toHaveValue('persistent')
  await expect(page.getByRole('switch', { name: 'Fast mode' })).toBeChecked()
  await page.getByLabel('Model', { exact: true }).selectOption('claude-opus-5-5')
  await expect(page.getByRole('switch', { name: 'Ultracode' })).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Fast mode' })).not.toBeChecked()
  await button(page, 'Last thread').click()
  await button(page, 'Send to T3 Code').click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible({ timeout: 45000 })
  const messages = await t3.messages()
  expect(messages).toHaveLength(2)
  expect(messages[1].args).toEqual(['thread', 'send', 't-new', '-', '--json'])
  await button(page, 'Review').click()
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  await button(page, 'Share full recording again').click()
  await button(page, 'Rename recording').click()
  await page.getByLabel('Recording title').fill('Never send while renaming')
  await page.getByLabel('Recording title').press('Control+Enter')
  await expect(button(page, 'Send to T3 Code')).toBeEnabled()
  expect(await t3.messages()).toHaveLength(2)
  await take()
  await page.keyboard.press('Escape')
  await expect(page.locator('.quick-head')).toHaveCount(0)
  await expect.poll(() => page.evaluate(async () => (await window.studio.list()).length)).toBe(3)
  expect(await t3.messages()).toHaveLength(2)
})

test('linked environment signs in, uploads the actual recording, scopes history and keeps local CLI independent', async ({
  studio,
}) => {
  const { app, page, t3 } = studio
  const exchange = await simulateLinkedHost(app, page)
  const link = {
    environmentId: 'linked-studio',
    label: 'Studio Mac',
    urls: ['https://studio.example.invalid'],
    access: 'auto',
    status: 'reachable',
  }
  await t3.setLinks([
    link,
    { ...link, environmentId: 'offline', label: 'Build server', status: 'unreachable' },
  ])
  await setup(page)
  const toggle = () =>
    app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().startsWith('file:'))!
        .webContents.send('studio-command', 'toggle')
    })
  const take = async () => {
    await toggle()
    await expect(button(page, 'Stop recording')).toBeVisible()
    await expect(page.locator('.timer')).not.toHaveText('00:00:00')
    await toggle()
    await expect(page.locator('.quick-head')).toBeVisible()
  }
  await take()
  const picker = page.locator('#environment')
  await expect(picker).toHaveValue('')
  await picker.selectOption('offline')
  await expect(button(page, 'Upload to T3 Code')).toBeDisabled()
  await expect(page.getByText(/environment is offline/)).toBeVisible()
  await picker.selectOption('linked-studio')
  await expect(button(page, 'Sign in with T3')).toBeVisible()
  await expect(page.getByText('View command')).toHaveCount(0)
  expect((await exchange()).signIns).toBe(0)
  await button(page, 'Sign in with T3').click()
  await expect(button(page, 'Disconnect')).toBeVisible()
  await expect(page.locator('#project option:checked')).toHaveText('Web storefront')
  const upload = button(page, 'Upload to T3 Code')
  await expect(upload).toBeEnabled()
  await page.getByLabel('Effort').selectOption('high')
  await page.getByLabel('Instructions').fill('Review the checkout.')
  await page.keyboard.press('Control+Enter')
  expect((await exchange()).uploads).toEqual([])
  await capture(page, 'quick-environment')
  await upload.click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  const [clip] = await page.evaluate(() => window.studio.list())
  const first = await exchange()
  expect(first.signIns).toBe(1)
  expect(first.uploads).toEqual([{ length: clip.sizeBytes, header: [26, 69, 223, 163] }])
  expect(first.messages).toHaveLength(1)
  expect(first.messages[0]).toMatchObject({
    tool: 't3_thread_launch',
    args: {
      projectId: 'p-main',
      modelSelection: { model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } },
      attachments: [{ id: 'part-0', sizeBytes: clip.sizeBytes, mimeType: 'video/webm' }],
    },
  })
  expect(first.messages[0].args.message).toContain('Review the checkout.')
  expect(JSON.stringify(first.messages)).not.toContain('Local videos')
  expect(await t3.messages()).toEqual([])
  await button(page, 'Done').click()
  await take()
  await expect(picker).toHaveValue('linked-studio')
  await expect(button(page, 'Last thread')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Existing thread').click()
  await expect(page.locator('#thread option[value=pending]')).toBeDisabled()
  await page.locator('#thread').selectOption('remote-thread')
  await upload.click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  expect((await exchange()).messages[1]).toMatchObject({
    tool: 't3_thread_send_attachments',
    args: { threadId: 'remote-thread' },
  })
  await button(page, 'Share full recording again').click()
  await picker.selectOption('')
  await expect(page.locator('#project option:checked')).toHaveText('Studio sandbox')
  await expect(button(page, 'Last thread')).toHaveCount(0)
  await picker.selectOption('linked-studio')
  await button(page, 'Disconnect').click()
  await expect(button(page, 'Sign in with T3')).toBeVisible()
  await expect(upload).toBeDisabled()
  await picker.selectOption('')
  await button(page, 'Send to T3 Code').click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  expect(await t3.messages()).toHaveLength(1)
  expect((await exchange()).uploads).toHaveLength(2)
})

test('changing the shortcut, closing to the tray and running the registered callback', async ({
  studio,
}) => {
  const { app, page, t3 } = studio
  await setMini(page, false)
  await setup(page)
  await button(page, 'Preview source').click()
  await expect(button(page, 'Close preview')).toBeVisible()
  // Capture the callback when rebinding a shortcut in this isolated app only.
  // Never synthesize keystrokes in another application on the user's desktop.
  await app.evaluate(({ globalShortcut }) => {
    globalShortcut.register = (_key, callback) => {
      if (_key === 'Control+Shift+F7') Object.assign(globalThis, { testKeyPress: callback })
      return true
    }
  })
  const key = () =>
    app.evaluate(() => (globalThis as typeof globalThis & { testKeyPress: () => void }).testKeyPress())
  await button(page, 'Settings').click()
  await page.getByLabel('Start or stop from any app').selectOption('Control+Shift+F7')
  await expect(page.getByLabel('Start or stop from any app')).toHaveValue('Control+Shift+F7')
  const tray = page.getByRole('switch', { name: 'Keep running when closed' })
  if ((await tray.count()) && !(await tray.isChecked())) await tray.click()
  await capture(page, 'settings')
  await button(page, 'Close dialog').click()
  if (
    process.platform !== 'darwin' &&
    (await page.evaluate(async () => (await window.studio.info()).keepRunning))
  ) {
    await button(page, 'Close Framecue').click()
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().startsWith('file:'))!
            .isVisible(),
        ),
      )
      .toBe(false)
    await expect(button(page, 'Preview source')).toBeAttached()
  }
  await key()
  await expect(button(page, 'Stop recording')).toBeAttached()
  await expect(page.locator('.timer')).not.toHaveText('00:00:00')
  await key()
  await expect(page.locator('.quick-head')).toBeVisible()
  await expect(page.getByRole('button', { name: 'New thread', exact: true })).toBeVisible()
  await button(page, 'Dismiss send window').click()
  expect(await t3.messages()).toHaveLength(0)
})

test('advanced settings run a renamed CLI, preserve custom commands and switch recording folders', async ({
  studio,
}) => {
  const { app, page, dir, t3 } = studio
  const launcher = join(
    t3.env.T3CODE_HOME,
    'bin',
    'studio control' + (process.platform === 'win32' ? '.cmd' : ''),
  )
  await copyFile(t3.env.T3CODE_CLI_PATH, launcher)
  await button(page, 'Settings').click()
  await button(page, 'T3 CLI').click()
  await expect(page.getByLabel('Start a new thread', { exact: true })).toHaveValue(/thread start/)
  await capture(page, 'cli-settings')
  await page.getByLabel('Launcher name or full path', { exact: true }).fill(launcher)
  const list = page.getByLabel('List threads', { exact: true })
  await list.fill('thread list --json')
  await button(page, 'Test CLI').click()
  await expect(page.getByRole('alert')).toContainText('Add {project}')
  await list.fill('thread list --project {project} --json --list-override')
  await page
    .getByLabel('Start a new thread', { exact: true })
    .fill('thread start {project} - --title {title} --json --custom "alpha beta" {modelFlags}')
  await page
    .getByLabel('Send to a thread', { exact: true })
    .fill('thread send {thread} - --json --custom-send')
  await expect(page.locator('.command-example')).toContainText('--custom-send')
  await button(page, 'Test CLI').click()
  await expect(page.getByText('Connected · 1 project')).toBeVisible()
  expect(await t3.messages()).toEqual([])
  await button(page, 'Save changes').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const folder = join(dir, 'My recordings')
  await button(page, 'Settings').click()
  await button(page, 'Advanced').click()
  await capture(page, 'media-settings')
  await page.getByLabel('Recordings folder', { exact: true }).fill(folder)
  await page.getByLabel('Recording name prefix').fill('../test')
  await button(page, 'Save changes').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByLabel('Recording name prefix').fill('Review Take')
  await button(page, 'Save changes').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const info = await page.evaluate(() => window.studio.info())
  expect(info.directory).toBe(folder)
  expect(info.paths.cliPath).toBe(launcher)
  expect(info.paths.commands?.list).toContain('--list-override')
  const profile = await app.evaluate(({ app }) => app.getPath('userData'))
  const saved = await readFile(join(profile, 't3-paths.json'), 'utf8')
  expect(JSON.parse(saved).commands.send).toContain('--custom-send')
  expect(JSON.parse(await readFile(join(profile, 'media-settings.json'), 'utf8')).filenamePrefix).toBe(
    'Review Take',
  )
  await setMini(page, false)
  await setup(page)
  await record(page)
  await expect(page.locator('.timer')).not.toHaveText('00:00:00')
  await button(page, 'Stop recording').click()
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  const [clip] = await page.evaluate(() => window.studio.list())
  expect(clip.title.startsWith('Review Take · ')).toBe(true)
  expect(clip.path.startsWith(join(folder, 'Review Take-'))).toBe(true)
  await button(page, 'Preview CLI command').click()
  await expect(page.getByRole('dialog').locator('.command-example')).toContainText(
    '--custom "alpha beta"',
  )
  await expect(page.getByRole('dialog').locator('.command-example')).toContainText(launcher)
  await button(page, 'Done').click()
  expect(await t3.messages()).toEqual([])
  await button(page, 'Send to T3 Code').click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  const [call] = await t3.messages()
  expect(call.args).toContain('alpha beta')
  expect(call.message).toContain(clip.path)
  await button(page, 'Share full recording again').click()
  await button(page, 'Existing thread').click()
  await page.locator('#thread').selectOption('t-main')
  await button(page, 'Send to T3 Code').click()
  await expect(page.getByText('Sent to T3 Code')).toBeVisible()
  expect((await t3.messages())[1].args).toContain('--custom-send')
  await button(page, 'Back to recordings').click()
  await button(page, 'Settings').click()
  await button(page, 'Advanced').click()
  await button(page, 'Restore defaults').click()
  await button(page, 'Save changes').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('No recordings yet')).toBeVisible()
  expect((await stat(clip.path)).size).toBeGreaterThan(1000)
})

test('advanced mixer keeps app choices, levels and microphone independent across preview and hotkey stop', async ({
  studio,
}) => {
  const { app, page, t3 } = studio
  // Deterministic program audio. Native process isolation is separately exercised by native-mix.e2e.
  const info = await page.evaluate(() => window.studio.info())
  await app.evaluate(({ ipcMain }, info) => {
    const programs = [
      { id: '20', key: 'browser', name: 'Browser' },
      { id: '21', key: 'music', name: 'Music player' },
      { id: '22', key: 'call', name: 'Voice chat' },
    ]
    let active: string | undefined
    let current: typeof programs = []
    let frames = 0
    for (const name of ['info', 'audioPrograms', 'startAudio', 'stopAudio', 'readAudio'])
      ipcMain.removeHandler('studio:' + name)
    ipcMain.handle('studio:info', () => ({ ...info, appAudio: true }))
    ipcMain.handle('studio:audioPrograms', () => programs)
    ipcMain.handle('studio:startAudio', (_event, id: string, keys: string[]) => {
      if (active) throw new Error('Already running')
      active = id
      current = programs.filter((entry) => keys.includes(entry.key))
      return current
    })
    ipcMain.handle('studio:stopAudio', (_event, id: string) => {
      if (id === active) active = undefined
    })
    ipcMain.handle('studio:readAudio', async (_event, id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 19))
      if (active !== id) return []
      const start = frames
      frames += 960
      return current.map((program) => {
        const buffer = new Int16Array(960 * 2)
        const frequency = program.id === '20' ? 330 : program.id === '21' ? 550 : 660
        for (let i = 0; i < 960; i++) {
          buffer[2 * i] = buffer[2 * i + 1] = Math.round(
            2300 * Math.sin(((i + start) * frequency * 2 * Math.PI) / 48000),
          )
        }
        return { id: program.id, pcm: new Uint8Array(buffer.buffer) }
      })
    })
  }, info)
  if (!info.appAudio) await page.reload()
  await setMini(page, false)
  await setup(page)
  await button(page, 'Advanced audio').click()
  const mixer = page.getByRole('dialog')
  await button(page, 'Selected apps').click()
  const add = page.getByLabel('Add an app', { exact: true })
  await add.selectOption('browser')
  await add.selectOption('music')
  await add.selectOption('call')
  const volume = (name: string) => page.getByRole('slider', { name: name + ' volume', exact: true })
  await volume('Browser').fill('70')
  await volume('Microphone').fill('115')
  await volume('Voice chat').fill('130')
  await volume('Music player').fill('35')
  await button(page, 'Mute Music player').click()
  await mixer.getByRole('button', { name: 'Preview source' }).click()
  await expect(mixer.getByRole('button', { name: 'Close preview' })).toBeVisible()
  await expect
    .poll(() =>
      mixer
        .locator('[data-meter="app.browser"]')
        .evaluate((el) => Number(el.getAttribute('style')?.split(':')[1]?.split(';')[0]) || 0),
    )
    .toBeGreaterThan(0.2)
  await capture(page, 'mixer')
  await button(page, 'Done').click()
  await expect(page.getByRole('switch', { name: 'App audio' })).toBeChecked()
  await record(page)
  await button(page, 'Advanced audio').click()
  await expect(volume('Microphone')).toHaveValue('115')
  await expect(volume('Browser')).toHaveValue('70')
  await expect(button(page, 'All desktop audio')).toBeDisabled()
  await expect(button(page, 'Unmute Music player')).toBeVisible()
  await button(page, 'Reset Browser to 100%').click()
  await expect(volume('Browser')).toHaveValue('100')
  await volume('App mix').fill('75')
  await expect(page.locator('.timer')).not.toHaveText('00:00:00')
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((win) => win.webContents.getURL().startsWith('file:'))!
      .webContents.send('studio-command', 'toggle')
  })
  await expect(page.locator('.quick-head')).toBeVisible()
  await expect(mixer).toHaveCount(0)
  const [clip] = await page.evaluate(() => window.studio.list())
  expect(clip.microphone).toBe(true)
  expect(clip.systemAudio).toBe(true)
  expect(clip.warning).toBeUndefined()
  const mix = await page.evaluate(() => JSON.parse(localStorage.getItem('framecue.inputs') || '{}').mix)
  expect(mix.systemAudio).toBe(75)
  expect(mix.apps[0]).toEqual({ key: 'browser', name: 'Browser', volume: 100, muted: false })
  expect(mix.apps[1].muted).toBe(true)
  expect(mix.apps[2].volume).toBe(130)
  expect(await t3.messages()).toEqual([])
})

base(
  'CLI, media and mixer overrides persist across a full process restart without recording on launch',
  async ({}, testInfo) => {
    const dir = testInfo.outputPath('restart')
    const profile = join(dir, 'profile')
    await mkdir(profile, { recursive: true })
    const t3 = await mockT3(dir)
    const executablePath = process.env.FRAMECUE_EXECUTABLE || undefined
    const env = { ...process.env, ...t3.env, FRAMECUE_RECORDINGS: join(dir, 'videos') } as Record<
      string,
      string
    >
    delete env.ELECTRON_RUN_AS_NODE
    const open = () =>
      electron.launch({
        executablePath,
        env,
        args: [`--user-data-dir=${profile}`, ...(executablePath ? [] : ['.'])],
        timeout: 60000,
      })
    const paths = {
      baseDir: t3.env.T3CODE_HOME,
      cliPath: t3.env.T3CODE_CLI_PATH,
      commands: { list: 'thread list --project {project} --json --testing' },
    }
    const files = { directory: join(dir, 'review folder'), filenamePrefix: 'My demo' }
    const first = await open()
    try {
      const page = await first.firstWindow()
      await expect(button(page, 'Start recording')).toBeVisible()
      await page.evaluate(
        async ({ paths, files }) => {
          await window.studio.saveCli(paths)
          await window.studio.saveFiles(files)
        },
        { paths, files },
      )
      await button(page, 'Advanced audio').click()
      await page.getByRole('slider', { name: 'Microphone volume' }).fill('83')
      await button(page, 'Done').click()
      await expect
        .poll(() =>
          page.evaluate(
            () => JSON.parse(localStorage.getItem('framecue.inputs') || '{}').mix?.microphone,
          ),
        )
        .toBe(83)
    } finally {
      await first.close()
    }
    const second = await open()
    try {
      const page = await second.firstWindow()
      await expect(button(page, 'Start recording')).toBeVisible()
      const info = await page.evaluate(() => window.studio.info())
      expect(info.paths).toEqual(paths)
      expect(info.files).toEqual(files)
      expect(info.directory).toBe(files.directory)
      expect(await page.evaluate(() => window.studio.list())).toEqual([])
      await button(page, 'Advanced audio').click()
      await expect(page.getByRole('slider', { name: 'Microphone volume' })).toHaveValue('83')
      await button(page, 'Done').click()
      const check = await page.evaluate((paths) => window.studio.testCli(paths), info.paths)
      expect(check.threads).toBe(1)
      expect(await t3.messages()).toEqual([])
    } finally {
      await second.close()
    }
  },
)
test('automatic preview survives restart and respects a manual close', async ({ studio }) => {
  const { page } = studio
  await setup(page)
  await page.getByRole('switch', { name: 'Microphone', exact: true }).click()
  await button(page, 'Settings').click()
  const toggle = page.getByRole('switch', { name: 'Preview on startup' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(page.getByText('Preview on startup', { exact: true })).toBeInViewport()
  await capture(page, 'preview-setting')
  await button(page, 'Close dialog').click()
  await expect(button(page, 'Close preview')).toBeVisible()
  await button(page, 'Close preview').click()
  await expect(button(page, 'Preview source')).toBeVisible()
  await page.reload()
  await expect(button(page, 'Close preview')).toBeVisible()
  await page
    .locator('video.stream')
    .evaluate(
      (video: HTMLVideoElement) =>
        new Promise<void>((resolve) => video.requestVideoFrameCallback(() => resolve())),
    )
  await capture(page, 'auto-preview')
  await button(page, 'Settings').click()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await button(page, 'Close dialog').click()
  await page.reload()
  await expect(button(page, 'Preview source')).toBeVisible()
})

test('voice screenshots select, annotate, cancel and seek', async ({ studio }) => {
  const { app, page } = studio
  await setMini(page, false)
  await button(page, 'Voice only').click()
  await app.evaluate(({ globalShortcut, desktopCapturer, nativeImage, screen }) => {
    const register = globalShortcut.register.bind(globalShortcut)
    globalShortcut.register = (key, callback) => {
      if (key !== 'Control+Shift+F9') return register(key, callback)
      Object.assign(globalThis, { shotPress: callback })
      return true
    }
    const display = screen.getPrimaryDisplay()
    const { width, height } = display.bounds
    desktopCapturer.getSources = async () => [
      {
        id: 'screen:1:0',
        display_id: String(display.id),
        name: 'Test screen',
        appIcon: nativeImage.createEmpty(),
        thumbnail: nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 255), {
          width,
          height,
        }),
      },
    ]
  })
  await record(page)
  async function startShot(shortcut = false) {
    const opening = app.waitForEvent('window')
    if (shortcut)
      await app.evaluate(() => (globalThis as typeof globalThis & { shotPress: () => void }).shotPress())
    else await button(page, 'Add screenshot').click()
    const editor = await opening
    await expect(editor.getByText(/Drag to select a screenshot/)).toBeVisible()
    return editor
  }
  const cancel = await startShot()
  await cancel.keyboard.down('Escape').catch((e) => {
    if (!cancel.isClosed()) throw e
  })
  await expect.poll(() => cancel.isClosed()).toBe(true)
  const editor = await startShot(true)
  await editor.mouse.move(450, 400)
  await editor.mouse.down()
  await editor.mouse.move(100, 100)
  await editor.mouse.up()
  await button(editor, 'Arrow').click()
  await editor.mouse.move(150, 160)
  await editor.mouse.down()
  await editor.mouse.move(350, 300)
  await editor.mouse.up()
  await button(editor, 'Save screenshot')
    .click()
    .catch((e) => {
      if (!editor.isClosed()) throw e
    })
  await expect.poll(() => editor.isClosed()).toBe(true)
  await holdView(page)
  await button(page, 'Stop recording').click()
  await button(page, 'Jump to screenshot 1').click({ timeout: 90000 })
  const image = page.getByAltText('Screenshot 1')
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
    .toEqual([350, 300])
  const [clip] = await page.evaluate(() => window.studio.list())
  const red = await app.evaluate(
    ({ nativeImage }, path) => {
      const data = nativeImage.createFromPath(path).toBitmap()
      return data.some((value, i) => i % 4 === 2 && value > 220 && data[i - 1] < 120)
    },
    join(studio.dir, 'Local videos', `Framecue-${clip.id}-shot-0.png`),
  )
  expect(red).toBe(true)
  expect(clip.screenshots).toHaveLength(1)
  expect(clip.screenshots![0]).toBeGreaterThan(0)
})

test('Smart Select supports context capture and all seven highlight styles', async ({ studio }) => {
  const { app, page } = studio
  await setMini(page, false)
  await button(page, 'Voice only').click()
  await app.evaluate(({ desktopCapturer, nativeImage, screen }) => {
    const {
      bounds: { width, height },
      id,
    } = screen.getPrimaryDisplay()
    const pixels = Buffer.alloc(width * height * 4, 255)
    for (let y = 300; y < 400; y++)
      for (let x = 350; x < 550; x++) pixels.writeUInt32LE(0xff133855, (y * width + x) * 4)
    desktopCapturer.getSources = async () => [
      {
        id: 'screen:1:0',
        display_id: String(id),
        name: 'screen',
        appIcon: nativeImage.createEmpty(),
        thumbnail: nativeImage.createFromBitmap(pixels, { width, height }),
      },
    ]
  })
  await record(page)
  const opening = app.waitForEvent('window')
  await button(page, 'Add screenshot').click()
  const editor = await opening
  await editor.locator('.smart-picker').waitFor()
  await editor.mouse.move(450, 350)
  const outline = editor.locator('div[style*="outline"]')
  const width = () => outline.evaluate((el) => el.getBoundingClientRect().width)
  const initial = await width()
  await editor.mouse.wheel(0, 120)
  await expect.poll(width).toBeGreaterThan(initial)
  await editor.mouse.wheel(0, -120)
  await expect.poll(width).toBe(initial)
  await editor.keyboard.down('Shift')
  await editor.mouse.click(450, 350)
  await editor.keyboard.up('Shift')
  await expect(button(editor, 'Undo')).toBeEnabled()
  await button(editor, 'Smart Select').click()
  for (const style of ['Arrow', 'Spotlight', 'Zoom', 'Blur', 'Number', 'Label', 'Box']) {
    await editor.getByLabel('Highlight style').selectOption(style)
    if (style === 'Label') await editor.getByLabel('Highlight label').fill('Review')
    await editor.mouse.click(450, 350)
    await button(editor, 'Undo').click()
  }
  await button(editor, 'Save screenshot')
    .click()
    .catch((e) => {
      if (!editor.isClosed()) throw e
    })
  await expect.poll(() => editor.isClosed()).toBe(true)
  await button(page, 'Stop recording').click()
  await button(page, 'Jump to screenshot 1').click({ timeout: 90000 })
  const [clip] = await page.evaluate(() => window.studio.list())
  expect(clip.selections).toMatchObject([{ effect: 'Box', ms: clip.screenshots![0] }])
  expect(clip.selections![0].width).toBeLessThan(1)
})

test('mini controls explain a missing Stop shortcut and still stop by button', async ({ studio }) => {
  const { page } = studio
  await setMini(page, true)
  await button(page, 'Settings').click()
  await page.getByLabel('Voice note shortcut').selectOption('')
  await expect.poll(() => page.evaluate(async () => (await window.studio.info()).voiceShortcut)).toBe('')
  await button(page, 'Close dialog').click()
  await button(page, 'Voice only').click()
  await record(page)
  await expect(page.locator('.mini-shortcuts')).toContainText('No Stop shortcut')
  await holdView(page)
  await button(page, 'Stop recording').click()
  await expect(button(page, 'Play audio')).toBeVisible()
})

test('saving tray preferences preserves requested shortcuts even when another app owns them', async ({
  studio: { app, page },
}) => {
  const info = await page.evaluate(() => window.studio.info())
  await button(page, 'Settings').click()
  const voice = page.getByLabel('Voice note shortcut')
  if (!info.voiceShortcut) {
    await expect(voice).toHaveValue('blocked')
    await expect(voice.locator('option:checked')).toContainText('F10 unavailable')
  }
  if (!info.tray) return
  await page.evaluate(() => window.studio.keepRunning(false))
  const preferences = join(await app.evaluate(({ app }) => app.getPath('userData')), 'controls.json')
  const saved = async () => JSON.parse(await readFile(preferences, 'utf8'))
  expect(await saved()).toMatchObject({ key: 'Control+Shift+F8', voiceKey: 'Control+Shift+F10' })
  if (!info.voiceShortcut) {
    // Simulate the other app releasing F10 without touching its global shortcut.
    await app.evaluate(({ globalShortcut }) => {
      globalShortcut.register = (key) => key === 'Control+Shift+F10'
    })
    await voice.selectOption('Control+Shift+F10')
    await expect(voice).toHaveValue('Control+Shift+F10')
  }
  await voice.selectOption('')
  await expect.poll(async () => (await saved()).voiceKey).toBe('')
  await expect(voice).toHaveValue('')
})
