import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import ffmpegStatic from 'ffmpeg-static'
import { importVideo } from '../src/main/import-video'
import { RecordingLibrary } from '../src/main/library'

const ffmpegPath = ffmpegStatic ?? 'ffmpeg'

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'framecue phone & '))
  t.after(async () => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  const library = new RecordingLibrary({ directory: join(directory, 'library'), ffmpegPath })
  await library.init()
  return { library, directory, ffmpegPath }
}

function ffmpeg(...args: string[]) {
  return execFileSync(ffmpegPath, ['-v', 'error', '-nostdin', ...args], { windowsHide: true })
}

function portrait(path: string) {
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=90x160:rate=15',
    '-f',
    'lavfi',
    '-i',
    'sine=sample_rate=48000:frequency=440',
    '-t',
    '1',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    path,
  )
}

test('imports portrait H.264 and AAC into an indexed library clip with actual dimensions and sound', async (t) => {
  const options = await setup(t)
  const path = join(options.directory, 'Android – notes 100% & walkthrough.mp4')
  portrait(path)
  const original = await readFile(path)
  const progress: number[] = []
  const clip = await importVideo({ ...options, path, onProgress: (value) => progress.push(value) })
  assert.equal(clip.title, 'Android – notes 100% & walkthrough')
  assert.equal(clip.sourceName, 'Imported video')
  assert.deepEqual([clip.width, clip.height, clip.fps], [90, 160, 15])
  assert.equal(clip.microphone, true)
  assert.equal(clip.systemAudio, false)
  assert.ok(clip.durationMs >= 980 && clip.durationMs <= 1100, String(clip.durationMs))
  assert.equal(clip.warning, undefined)
  assert.deepEqual(await options.library.list(), [clip])
  assert.deepEqual(await readFile(path), original)
  assert.equal(progress[0], 0)
  assert.equal(progress.at(-1), 100)
  assert.ok(progress.every((value, i) => i === 0 || value > progress[i - 1]))
  const bytes = await readFile(clip.path)
  assert.ok(bytes.includes('V_VP8'))
  assert.ok(bytes.includes('A_OPUS'))
  assert.ok(bytes.includes(Buffer.from([0x1c, 0x53, 0xbb, 0x6b]))) // Cues
  const audio = ffmpeg('-ss', '0.5', '-i', clip.path, '-map', '0:a:0', '-f', 's16le', 'pipe:1')
  assert.ok(audio.some((sample) => sample !== 0))
})

test('applies the display matrix of silent HEVC MOV footage before recording dimensions', async (t) => {
  const options = await setup(t)
  const original = join(options.directory, 'landscape.mp4')
  const path = join(options.directory, 'Phone screen.MOV')
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=160x90:rate=24',
    '-t',
    '0.5',
    '-c:v',
    'libx265',
    '-preset',
    'ultrafast',
    '-x265-params',
    'pools=1:frame-threads=1:log-level=error',
    '-tag:v',
    'hvc1',
    original,
  )
  ffmpeg('-display_rotation:v:0', '90', '-i', original, '-c', 'copy', path)
  const clip = await importVideo({ ...options, path })
  assert.deepEqual([clip.width, clip.height, clip.fps], [90, 160, 24])
  assert.equal(clip.microphone, false)
  assert.equal(clip.systemAudio, false)
  assert.equal((await readFile(clip.path)).includes('A_OPUS'), false)
})

test('receives an extensionless WebM and caps high frame rates', async (t) => {
  const options = await setup(t)
  const path = join(options.directory, 'temporary-upload')
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=90x160:rate=60',
    '-t',
    '0.5',
    '-c:v',
    'libvpx',
    '-deadline',
    'realtime',
    '-f',
    'webm',
    path,
  )
  const clip = await importVideo({ ...options, path })
  assert.match(clip.title, /^Imported video /)
  assert.deepEqual([clip.width, clip.height, clip.fps], [90, 160, 30])
  assert.equal(clip.microphone, false)
})

test('variable-rate phone captures preserve pauses without duplicating still frames', async (t) => {
  const options = await setup(t)
  const path = join(options.directory, 'phone.mp4')
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=90x160:rate=30:duration=5',
    '-vf',
    "select='lt(n,5)+not(mod(n,30))'",
    '-fps_mode',
    'vfr',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    path,
  )
  const clip = await importVideo({ ...options, path })
  const records = ffmpeg(
    '-i',
    clip.path,
    '-map',
    '0:v:0',
    '-c',
    'copy',
    '-f',
    'framecrc',
    'pipe:1',
  ).toString()
  assert.equal(records.split('\n').filter((line) => line.startsWith('0,')).length, 9)
  assert.ok(clip.durationMs >= 4000 && clip.durationMs <= 5100)
  assert.ok(clip.fps < 3)
})

test('rejects remote sources, playlists, malformed videos and directories without leaking content or paths', async (t) => {
  const options = await setup(t)
  const path = join(options.directory, 'private-name.mp4')
  await writeFile(path, '#EXTM3U\n#EXTINF:5,\nhttps://invalid.invalid/private-name.ts\n')
  for (const candidate of [
    path,
    options.directory,
    'https://invalid.invalid/file.mov',
    '//host/path/file.mp4',
  ]) {
    await assert.rejects(importVideo({ ...options, path: candidate }), /Choose a local/)
  }
  await writeFile(path, '\x00\x00\x00\x14ftypprivate-name')
  await assert.rejects(importVideo({ ...options, path }), (error: Error) => {
    assert.match(error.message, /convert/i)
    assert.doesNotMatch(error.message, /private-name|framecue phone/i)
    return true
  })
  assert.deepEqual(await options.library.list(), [])
})

test('cancellation before work, during conversion and after library append leaves no partial clip', async (t) => {
  const options = await setup(t)
  const path = join(options.directory, 'untouched.mp4')
  portrait(path)
  const original = await readFile(path)
  for (const cancelAt of [0, 1, 99]) {
    const controller = new AbortController()
    let triggered = false
    const promise = importVideo({
      ...options,
      path,
      signal: controller.signal,
      onProgress(percent) {
        if (percent !== cancelAt) return
        triggered = true
        if (cancelAt === 1) setImmediate(() => controller.abort())
        else controller.abort()
      },
    })
    await assert.rejects(promise, { name: 'AbortError' })
    assert.equal(triggered, true)
    assert.deepEqual(await options.library.list(), [])
    assert.deepEqual(await readdir(join(options.directory, 'library', '.framecue')), [])
    assert.deepEqual(await readFile(path), original)
  }
  const clip = await importVideo({ ...options, path })
  assert.deepEqual(await options.library.list(), [clip])
})
