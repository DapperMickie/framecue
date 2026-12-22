import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import ffmpegStatic from 'ffmpeg-static'
import { RecordingLibrary } from '../src/main/library'
import type { ClipMeta } from '../src/shared/types'

const ffmpegPath = ffmpegStatic ?? 'ffmpeg'
const settings: ClipMeta = {
  title: 'Bug walkthrough',
  sourceName: 'Display 1',
  width: 160,
  height: 90,
  fps: 15,
  microphone: true,
  systemAudio: false,
}
const voice: ClipMeta = {
  title: 'Voice note',
  sourceName: 'Microphone',
  width: 0,
  height: 0,
  fps: 0,
  microphone: true,
  systemAudio: false,
  voiceOnly: true,
}

async function setup(t: TestContext, options: { ffmpegPath?: string; maxPartBytes?: number } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'framecue test 100% & '))
  t.after(async () => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  const library = new RecordingLibrary({ directory, ...options })
  await library.init()
  return { library, directory, data: join(directory, '.framecue') }
}

function ffmpeg(args: string[]) {
  return execFileSync(ffmpegPath, ['-v', 'error', '-nostdin', ...args], { windowsHide: true })
}

// Generate live WebM like MediaRecorder, with no known duration or seek index.
let example: Buffer | undefined
function synthetic(audio = true) {
  if (audio && example) return example
  const bytes = ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=160x90:rate=15',
    ...(audio ? ['-f', 'lavfi', '-i', 'sine=sample_rate=48000:frequency=440'] : []),
    '-t',
    '4',
    '-c:v',
    audio ? 'libvpx' : 'libvpx-vp9',
    '-deadline',
    'realtime',
    '-g',
    '8',
    '-b:v',
    '180k',
    '-c:a',
    'libopus',
    '-b:a',
    '32k',
    '-f',
    'webm',
    '-live',
    '1',
    'pipe:1',
  ])
  if (audio) example = bytes
  return bytes
}

function videoHashes(path: string, audio = true) {
  const points = ffmpeg([
    '-xerror',
    '-i',
    path,
    '-map',
    '0:v:0',
    ...(audio ? ['-map', '0:a:0'] : []),
    '-f',
    'framemd5',
    'pipe:1',
  ])
    .toString()
    .trim()
    .split(/\r?\n/)
  const hashes = (track: string) =>
    points.filter((line) => line.startsWith(track + ',')).map((line) => line.split(',').at(-1)?.trim())
  if (audio) assert.ok(new Set(hashes('1')).size > 1, 'expected changing audio samples')
  return hashes('0')
}

async function record(library: RecordingLibrary, input: Uint8Array, meta = settings) {
  const id = await library.begin(meta)
  let sequence = 0
  for (let offset = 0; offset < input.length; offset += 9973) {
    await library.append(id, sequence++, input.subarray(offset, offset + 9973))
  }
  return library.finish(id, 4000)
}

test('ordered bounded disk writes, finish waits for outstanding writes and rename keeps paths stable', async (t) => {
  const { library, data, directory } = await setup(t)
  const id = await library.begin({ ...settings, title: '' })
  await assert.rejects(library.begin(settings), /already/)
  await assert.rejects(library.append(id, 1, Buffer.from('b')), /order/)
  await assert.rejects(library.append(id, 0, new Uint8Array()), /chunk/)
  await assert.rejects(library.append(id, 0, Buffer.from('not a WebM')), /WebM/)
  await assert.rejects(library.append(id, 0, new Uint8Array(32 * 1024 * 1024 + 1)), /chunk/)
  await assert.rejects(library.remove(id), /busy/)
  await assert.rejects(library.finish(id, Number.NaN), /duration/)
  const bytes = synthetic()
  await library.append(id, 0, bytes.subarray(0, 2))
  assert.deepEqual(await readFile(join(data, id + '.partial')), bytes.subarray(0, 2))
  await assert.rejects(library.append(id, 1, Buffer.from('XX')), /WebM/)
  await assert.rejects(library.append(id, 0, bytes), /order/)
  assert.deepEqual(await library.list(), [])

  const [, , clip] = await Promise.all([
    library.append(id, 1, bytes.subarray(2, 999)),
    library.append(id, 2, bytes.subarray(999)),
    library.finish(id, 4000),
  ])
  await assert.rejects(library.append(id, 3, bytes), /active/)
  assert.match(clip.title, /^Recording /)
  assert.match(clip.warning ?? '', /seeking/)
  assert.equal(clip.sizeBytes, bytes.length)
  assert.deepEqual(await readFile(clip.path), bytes)
  assert.deepEqual(await library.deliveryParts(id), [clip.path])
  await assert.rejects(library.rename(id, '  '), /title/)
  const renamed = await library.rename(id, '  Steps\nto reproduce  ')
  assert.equal(renamed.title, 'Steps to reproduce')
  assert.equal(renamed.path, clip.path)
  assert.deepEqual(await new RecordingLibrary({ directory }).list(), [renamed])
})

test('invalid input, empty sessions and abort never leave the library locked', async (t) => {
  const { library, data } = await setup(t)
  await assert.rejects(library.begin({ ...settings, width: 0 }), /settings/)
  await assert.rejects(library.begin({ ...settings, title: 'x'.repeat(161) }), /title/)
  const first = await library.begin(settings)
  await assert.rejects(library.finish(first, 0), /before any video/)
  const next = await library.begin(settings)
  await library.abort(next)
  await library.abort(next)
  assert.deepEqual(await readdir(data), [])

  const interrupted = await library.begin(settings)
  await library.append(interrupted, 0, synthetic())
  await library.abort(interrupted)
  assert.equal((await library.get(interrupted)).recovered, true)
  await library.remove(interrupted)
  assert.deepEqual(await library.list(), [])
})

test('FFmpeg adds seeking to live WebM, preserves VP8 with Opus and supports silent VP9', async (t) => {
  const { library, directory } = await setup(t, { ffmpegPath })
  const bytes = synthetic()
  const source = join(directory, 'source.webm')
  await writeFile(source, bytes)
  const clip = await record(library, bytes)
  assert.equal(clip.warning, undefined)
  assert.equal(clip.durationMs, 4000)
  assert.deepEqual(videoHashes(clip.path), videoHashes(source))
  const output = await readFile(clip.path)
  assert.ok(output.includes(Buffer.from('1c53bb6b', 'hex')), 'WebM cues missing')
  const seek = ffmpeg(['-ss', '3', '-i', clip.path, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'])
  assert.ok(seek.length > 0)
  const silent = await record(library, synthetic(false), { ...settings, microphone: false })
  assert.equal(silent.warning, undefined)
  assert.equal(videoHashes(silent.path, false).length, 60)
  assert.deepEqual(await library.list(), [silent, clip])
})

test('only microphone-only recordings can omit video dimensions and frame rate', async (t) => {
  const { library, data } = await setup(t)
  for (const invalid of [
    { ...voice, microphone: false },
    { ...voice, systemAudio: true },
    { ...voice, width: 1 },
    { ...voice, height: 1 },
    { ...voice, fps: 1 },
    { ...voice, voiceOnly: false },
    { ...settings, voiceOnly: 'true' as unknown as boolean },
  ])
    await assert.rejects(library.begin(invalid), /settings/)
  const id = await library.begin(voice)
  await assert.rejects(library.finish(id, 0), /before any audio/)
  assert.deepEqual(await readdir(data), [])
})

test('voice notes keep Opus packets across indexing, restart, splitting and recovery', async (t) => {
  const maxPartBytes = 10_000
  const { library, directory, data } = await setup(t, { ffmpegPath, maxPartBytes })
  const bytes = ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'sine=sample_rate=48000:frequency=880',
    '-t',
    '4',
    '-c:a',
    'libopus',
    '-b:a',
    '48k',
    '-f',
    'webm',
    '-live',
    '1',
    'pipe:1',
  ])
  const original = join(directory, 'audio.webm')
  await writeFile(original, bytes)
  const hashes = (path: string) => {
    const output = ffmpeg([
      '-xerror',
      '-i',
      path,
      '-map',
      '0',
      '-c',
      'copy',
      '-f',
      'framemd5',
      'pipe:1',
    ]).toString()
    assert.match(output, /#codec_id 0: opus/)
    assert.doesNotMatch(output, /: video/)
    return output
      .split(/\r?\n/)
      .filter((line) => line.startsWith('0,'))
      .map((line) => line.split(',')[5].trim())
  }
  const clip = await record(library, bytes, voice)
  assert.equal(clip.warning, undefined)
  assert.equal(clip.voiceOnly, true)
  const expected = hashes(original)
  assert.ok(expected.length > 100)
  assert.deepEqual(hashes(clip.path), expected)
  const seek = ffmpeg(['-ss', '3', '-i', clip.path, '-map', '0:a:0', '-f', 's16le', 'pipe:1'])
  assert.ok(seek.some((n) => n !== 0))
  const renamed = await library.rename(clip.id, 'Voice instructions')
  const restarted = new RecordingLibrary({ directory, ffmpegPath, maxPartBytes })
  assert.deepEqual(await restarted.list(), [renamed])
  for (const upload of [false, true]) {
    const parts = await restarted.deliveryParts(clip.id, upload)
    assert.ok(parts.length > 1)
    for (const part of parts) assert.ok((await stat(part)).size <= maxPartBytes)
    assert.deepEqual(parts.flatMap(hashes), expected)
  }
  await restarted.remove(clip.id)
  assert.deepEqual(await readdir(data), [])
  const id = await restarted.begin(voice)
  await restarted.append(id, 0, bytes)
  await restarted.abort(id)
  const recovered = await restarted.get(id)
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.voiceOnly, true)
  assert.ok(Math.abs(recovered.durationMs - 4000) < 100)
  assert.deepEqual(hashes(recovered.path), expected)
})

test('startup salvages a truncated stream after process exit and ignores broken sidecars', async (t) => {
  const { directory, data } = await setup(t)
  const bytes = synthetic()
  // Exit with an open file and no finish/abort call, just like a terminated main process.
  const entry = new URL('../src/main/library.ts', import.meta.url).href
  const program = `
    import { writeSync } from 'node:fs'
    import { RecordingLibrary } from ${JSON.stringify(entry)}
    const library = new RecordingLibrary({ directory: process.argv[1] })
    const id = await library.begin(JSON.parse(process.argv[2]))
    let sequence = 0
    for await (const chunk of process.stdin) await library.append(id, sequence++, chunk)
    writeSync(1, id)
    process.exit(0)
  `
  const id = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', program, directory, JSON.stringify(settings)],
    { input: bytes.subarray(0, Math.floor(bytes.length * 0.8)), windowsHide: true },
  ).toString()
  const raw = join(data, id + '.partial')
  const index = join(data, id + '.indexing')
  assert.ok((await stat(raw)).size > 0)
  await writeFile(index, 'interrupted indexing')
  await writeFile(join(data, randomUUID() + '.json'), '{')
  const restarted = new RecordingLibrary({ directory, ffmpegPath })
  const [recovered] = await restarted.list()
  assert.equal(recovered.id, id)
  assert.equal(recovered.recovered, true)
  assert.match(recovered.warning ?? '', /interrupted/)
  assert.ok(recovered.durationMs > 0 && recovered.durationMs < 4000)
  assert.ok(videoHashes(recovered.path).length > 0)
  await assert.rejects(stat(raw))
  await assert.rejects(stat(index))
})

test('large recordings split at video keyframes without lost frames, cache safely and clean up on delete', async (t) => {
  const maxPartBytes = 46_000
  const { library, directory, data } = await setup(t, { ffmpegPath, maxPartBytes })
  const clip = await record(library, synthetic())
  const parts = await library.deliveryParts(clip.id)
  assert.ok(parts.length > 1)
  for (const path of parts) assert.ok((await stat(path)).size <= maxPartBytes)
  assert.deepEqual(
    parts.flatMap((path) => videoHashes(path)),
    videoHashes(clip.path),
  )
  const withoutBinary = new RecordingLibrary({ directory, maxPartBytes })
  await withoutBinary.init()
  assert.deepEqual(await withoutBinary.deliveryParts(clip.id), parts)
  await unlink(parts[0])
  await assert.rejects(withoutBinary.deliveryParts(clip.id), /FFmpeg/)
  const rebuilt = await library.deliveryParts(clip.id)
  assert.ok((await stat(rebuilt[0])).size > 0)
  const uploads = await library.deliveryParts(clip.id, true)
  assert.notDeepEqual(uploads, rebuilt)
  assert.deepEqual(await library.deliveryParts(clip.id), rebuilt)
  assert.deepEqual(
    uploads.flatMap((path) => videoHashes(path)),
    videoHashes(clip.path),
  )
  await library.remove(clip.id)
  await assert.rejects(stat(clip.path))
  await assert.rejects(stat(rebuilt[0]))
  await assert.rejects(stat(uploads[0]))
  assert.deepEqual(await readdir(data), [])
})

test('rejects path traversal and linked part folders, ignores metadata paths and preserves unrelated files', async (t) => {
  const { library, directory, data } = await setup(t)
  const outside = join(directory, 'unrelated')
  await mkdir(outside)
  const file = join(outside, 'part-000000.webm')
  await writeFile(file, 'do not delete')
  const clip = await record(library, synthetic())
  for (const id of ['../unrelated/part-000000', '..\\unrelated', file, clip.id + '/..', randomUUID()]) {
    await assert.rejects(library.remove(id))
    await assert.rejects(library.get(id))
    await assert.rejects(library.deliveryParts(id))
  }
  await writeFile(join(data, clip.id + '.json'), JSON.stringify({ ...clip, path: file, sizeBytes: 2 }))
  assert.deepEqual(await library.get(clip.id), clip)
  const link = join(data, clip.id + '.parts')
  await symlink(outside, link, 'junction')
  await assert.rejects(library.remove(clip.id), /folder/)
  await unlink(link)
  await rename(data, join(directory, 'saved'))
  await symlink(outside, data, 'junction')
  await assert.rejects(library.remove(clip.id), /folder/)
  await assert.rejects(library.begin(settings), /folder/)
  await unlink(data)
  await rename(join(directory, 'saved'), data)
  await library.remove(clip.id)
  assert.equal(await readFile(file, 'utf8'), 'do not delete')
})

test('voice screenshots survive restart and rename and are removed with the note', async (t) => {
  const { library, directory } = await setup(t)
  const id = await library.begin(voice)
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  await library.append(id, 0, Buffer.from('1a45dfa3', 'hex'))
  await library.addScreenshot(id, 300, png)
  await library.addScreenshot(id, 1700, png)
  await library.finish(id, 2200)
  await library.rename(id, 'With screenshots')
  const reopened = new RecordingLibrary({ directory })
  assert.deepEqual((await reopened.get(id)).screenshots, [300, 1700])
  const paths = [0, 1].map((i) => reopened.screenshotPath(id, i))
  for (const path of paths) assert.deepEqual(await readFile(path), png)
  await reopened.remove(id)
  for (const path of paths) await assert.rejects(stat(path), { code: 'ENOENT' })
})
