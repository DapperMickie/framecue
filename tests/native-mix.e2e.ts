import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as renderFor } from 'node:timers/promises'
import { mockT3 } from './fixtures/cli'
import { syntheticWindow } from './fixtures/desktop'
import { linuxAudioSources } from './fixtures/linux-audio'
import { nativeAudioSources } from './fixtures/native-audio'

// Register only on explicit opt-in. The Linux fixture supplies a private null sink.
// Windows uses two quiet render sessions. Both exercise the production IPC bridge.
if (['win32', 'linux'].includes(process.platform) && process.env.FRAMECUE_NATIVE_AUDIO === '1') {
  const platform = process.platform === 'linux' ? 'Linux' : 'Windows'
  test(
    platform + ' program audio survives selection, live faders and mute in the saved WebM',
    async ({}, info) => {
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
      const audio =
        process.platform === 'linux' ? await linuxAudioSources() : await nativeAudioSources(dir)
      if ('env' in audio) Object.assign(env, audio.env)
      const [a, b] = audio.programs
      try {
        const app = await electron.launch({
          args: [`--user-data-dir=${userData}`, ...(packaged ? [] : ['.'])],
          executablePath: packaged || undefined,
          env,
          timeout: 60_000,
        })
        try {
          const page = await app.firstWindow()
          const errors: string[] = []
          page.on('pageerror', (e) => errors.push(e.message))
          await page.waitForLoadState()
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          await expect(button('Start recording')).toBeVisible()
          const profile = await app.evaluate(({ app, clipboard }) => {
            let copy = ''
            clipboard.writeText = async (text) => {
              copy = text
            }
            clipboard.readText = async () => copy
            return app.getPath('userData')
          })
          expect(resolve(profile)).toBe(resolve(userData))
          // This replaces the OS desktop picker, system loopback and microphone only.
          // Any unintended microphone or whole-desktop route adds a detectable tone.
          await syntheticWindow(app)
          await button('Settings').click()
          const mini = page.getByRole('switch', { name: 'Mini controls when recording' })
          if (await mini.isChecked()) await mini.click()
          await button('Close dialog').click()
          await button('Choose screen or window').click()
          await button('Window(s)').click()
          await button('Framecue Test Pattern').click()
          await page.getByLabel('Resolution').selectOption('720')
          const microphone = page.getByRole('switch', { name: 'Microphone', exact: true })
          if (await microphone.isChecked()) await microphone.click()
          await expect(microphone).not.toBeChecked()
          await button('Advanced audio').click()
          await button('Selected apps').click()
          const add = page.getByLabel('Add an app', { exact: true })
          const slider = (name: string) =>
            page.getByRole('slider', { name: name + ' volume', exact: true })
          // Select only the two unique program keys created for this test.
          await add.selectOption({ value: a.key })
          await expect(slider(a.name)).toHaveValue('100')
          await expect(add.locator('option[value="' + b.key + '"]')).toHaveText(b.name)
          await button('Done').click()
          await expect(page.getByRole('switch', { name: 'App audio' })).toBeChecked()
          await button('Start recording').click()
          await expect(button('Stop recording')).toBeVisible()
          await renderFor(1900)
          const isolated = await save(page, 1)
          const frequencies = [a.frequency, b.frequency, 880, 220]
          const solo = levels(isolated, frequencies, 'Only A')
          expect(solo[0]).toBeGreaterThan(2)
          expect(solo[1]).toBeLessThan(solo[0] * 0.1)

          await button('Studio').click()
          await button('Advanced audio').click()
          await expect(button('Selected apps')).toHaveAttribute('aria-pressed', 'true')
          await add.selectOption({ value: b.key })
          await expect(slider(b.name)).toHaveValue('100')
          await button('Done').click()
          await button('Start recording').click()
          await expect(button('Stop recording')).toBeVisible()
          await button('Advanced audio').click()
          await expect(button('All desktop audio')).toBeDisabled()
          await expect(button('Remove ' + a.name)).toBeDisabled()
          // Hold each state for a clean analysis window, including time for the
          // Web Audio gain ramp, native packet buffering and Opus look-ahead.
          await renderFor(1900)
          const changed = performance.now()
          await slider(a.name).fill('40')
          await expect(slider(a.name)).toHaveValue('40')
          await renderFor(1900)
          const muted = performance.now()
          await button('Mute ' + b.name).click()
          await expect(button('Unmute ' + b.name)).toBeVisible()
          await renderFor(1900)
          await button('Done').click()
          const stopped = performance.now()
          const mixed = await save(page, 2)
          // Locate windows from the end of the actual audio, avoiding any cold
          // startup delay before MediaRecorder produced its first packet.
          const both = levels(mixed, frequencies, 'A + B', stopped - changed)
          const reduced = levels(mixed, frequencies, 'A 40% + B', stopped - muted)
          const silenced = levels(mixed, frequencies, 'A 40%, B muted')
          for (const peak of both.slice(0, 2)) expect(peak).toBeGreaterThan(2)
          expect(both[0] / solo[0]).toBeCloseTo(1, 0)
          for (const peak of [reduced[0], silenced[0]]) {
            expect(peak / both[0]).toBeGreaterThan(0.27)
            expect(peak / both[0]).toBeLessThan(0.53)
          }
          expect(reduced[1] / both[1]).toBeGreaterThan(0.8)
          expect(reduced[1] / both[1]).toBeLessThan(1.2)
          expect(silenced[1]).toBeLessThan(both[1] * 0.08)
          expect(await t3.messages()).toEqual([])
          expect(errors).toEqual([])
        } finally {
          await app.close()
        }
      } finally {
        await audio.close()
      }
    },
  )
}

async function save(page: Page, count: number) {
  await page.getByRole('button', { name: 'Stop recording', exact: true }).click()
  await expect(page.getByText('Saved on this computer')).toBeVisible()
  const clips = await page.evaluate(() => window.studio.list())
  expect(clips).toHaveLength(count)
  const [clip] = clips
  expect(clip.sourceName).toBe('Framecue Test Pattern')
  expect(clip.microphone).toBe(false)
  expect(clip.systemAudio).toBe(true)
  expect(clip.warning).toBeUndefined()
  return execFileSync(
    resolve('node_modules/ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    [
      '-v',
      'error',
      '-nostdin',
      '-i',
      clip.path,
      '-map',
      '0:a:0',
      '-f',
      'f32le',
      '-ar',
      '48000',
      '-ac',
      '1',
      'pipe:1',
    ],
    { windowsHide: true, maxBuffer: 8_000_000, timeout: 15_000 },
  )
}

// Project each 100 ms block onto sine and cosine at the frequencies of interest.
// Averaging magnitudes tolerates phase offsets and independent sample clocks.
function levels(pcm: Buffer, frequencies: number[], state: string, offsetMs = 0) {
  const frames = 4800
  const end = pcm.length / 4 - Math.round((offsetMs + 350) * 48)
  const start = end - 10 * frames
  expect(start).toBeGreaterThanOrEqual(0)
  const peaks = frequencies.map((hz) => {
    let sum = 0
    for (let base = start; base < end; base += frames) {
      let x = 0,
        y = 0
      for (let i = 0; i < frames; i++) {
        const phase = (i * 2 * Math.PI * hz) / 48000
        const value = pcm.readFloatLE((base + i) * 4) * 32768
        x += value * Math.cos(phase)
        y += value * Math.sin(phase)
      }
      sum += (2 * Math.hypot(x, y)) / frames
    }
    return sum / 10
  })
  console.log(state, frequencies.map((hz, i) => hz + ' Hz ' + peaks[i].toFixed(2)).join(', '))
  expect(peaks[2], 'Microphone contamination').toBeLessThan(0.5)
  expect(peaks[3], 'Desktop contamination').toBeLessThan(0.5)
  return peaks
}
