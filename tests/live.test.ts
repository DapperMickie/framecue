import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import ffmpegStatic from 'ffmpeg-static'
import { LiveRelay, removeLiveParts } from '../src/main/live'
import type { RelayState } from '../src/shared/bridge'
import type { T3Target } from '../src/shared/types'

const binary = ffmpegStatic ?? 'ffmpeg'
type Options = ConstructorParameters<typeof LiveRelay>[0]
type Call = { target: T3Target; prompt: string; signal: AbortSignal; files: string[] }
const newThread: T3Target = { kind: 'new', projectId: 'project', title: 'Review the UI' }
const thread: T3Target = { kind: 'existing', projectId: 'project', threadId: 'destination' }

function ffmpeg(args: string[]) {
  return execFileSync(binary, ['-v', 'error', '-nostdin', ...args], {
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  })
}

// Generate 40 seconds in a fraction of real time. There is a keyframe on the 30s boundary.
let example: Buffer | undefined
function video(audio = true) {
  if (audio && example) return example
  const bytes = ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=128x72:rate=4',
    ...(audio ? ['-f', 'lavfi', '-i', 'sine=sample_rate=48000:frequency=440'] : []),
    '-t',
    audio ? '40' : '3',
    '-c:v',
    'libvpx',
    '-deadline',
    'realtime',
    '-g',
    '8',
    '-b:v',
    '64k',
    '-c:a',
    'libopus',
    '-b:a',
    '16k',
    '-f',
    'webm',
    '-live',
    '1',
    '-cluster_time_limit',
    '750',
    'pipe:1',
  ])
  if (audio) example = bytes
  return bytes
}

function verifyClip(path: string, frames: number) {
  const checksums = ffmpeg([
    '-xerror',
    '-i',
    path,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0',
    '-f',
    'framemd5',
    'pipe:1',
  ])
    .toString()
    .split(/\r?\n/)
  assert.equal(checksums.filter((line) => line.startsWith('0,')).length, frames)
  assert.ok(
    checksums.some((line) => line.startsWith('1,')),
    'audio samples must decode',
  )
}

async function harness(
  t: TestContext,
  overrides: Partial<Pick<Options, 'config' | 'send' | 'audio' | 'ffmpegPath'>> = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'framecue live & 100% '))
  const id = randomUUID()
  const folder = join(directory, 'live', id)
  const calls: Call[] = []
  const states: RelayState[] = []
  const events = new EventEmitter()
  const relay = new LiveRelay({
    directory,
    id,
    ffmpegPath: overrides.ffmpegPath ?? binary,
    config: overrides.config ?? { target: newThread, seconds: 30, note: 'Look for flicker.' },
    audio: overrides.audio ?? true,
    send: async (target, prompt, signal, files) => {
      calls.push({ target, prompt, signal, files })
      if (overrides.send) return overrides.send(target, prompt, signal, files)
      return { threadId: 'destination' }
    },
    report: (state) => {
      states.push(state)
      events.emit('change')
    },
  })
  async function waitFor(phase: RelayState['phase'], sent: number) {
    const signal = AbortSignal.timeout(15_000)
    while (!states.some((state) => state.phase === phase && state.sent === sent)) {
      if (relay.error) throw new Error(relay.error)
      await once(events, 'change', { signal })
    }
  }
  t.after(async () => {
    if (states.at(-1)?.phase !== 'complete') {
      relay.stop()
      await relay.finish()
    }
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  return { directory, id, folder, relay, calls, states, waitFor }
}

test('live mode sends a closed, playable clip before EOF and follows up in the same T3 thread', async (t) => {
  const { directory, id, folder, relay, calls, states, waitFor } = await harness(t)
  const data = video()
  await relay.start()
  for (let offset = 0; offset < data.length; offset += 9973) {
    relay.write(data.subarray(offset, offset + 9973))
  }
  await waitFor('active', 1)
  assert.equal(calls.length, 1, 'never publish the open tail')
  assert.deepEqual(calls[0].target, newThread)
  assert.match(calls[0].prompt, /^Live clip 1.*00:00:00/)
  assert.match(calls[0].prompt, /Listen to the audio/)
  assert.match(calls[0].prompt, /Look for flicker\./)
  const first = join(folder, 'clip-000000.webm')
  assert.equal(calls[0].prompt.split('\n')[1], first)
  const info = await stat(first)
  if (process.platform !== 'win32') assert.equal(info.mode & 0o077, 0)
  verifyClip(first, 120)

  await relay.finish()
  assert.equal(relay.error, undefined)
  assert.equal((await stat(first)).size, info.size)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].target, thread)
  assert.match(calls[1].prompt, /^Final clip 2.*00:00:30/)
  const last = join(folder, 'clip-000001.webm')
  assert.equal(calls[1].prompt.split('\n')[1], last)
  verifyClip(last, 40)
  assert.equal(states.at(-1)?.phase, 'complete')
  assert.equal(states.at(-1)?.sent, 2)
  assert.equal(states.at(-1)?.threadId, 'destination')
  await removeLiveParts(directory, id)
  await removeLiveParts(directory, id)
  await assert.rejects(stat(folder), { code: 'ENOENT' })
})

test('live uploads keep the chosen environment on every clip and never put local paths in prompts', async (t) => {
  const environmentId = 'mock-linked'
  const { folder, relay, calls, states } = await harness(t, {
    config: { target: { ...newThread, environmentId }, seconds: 30, note: 'Review this' },
  })
  await relay.start()
  relay.write(video())
  await relay.finish()
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].target, { ...newThread, environmentId })
  assert.deepEqual(calls[1].target, { ...thread, environmentId })
  for (const [index, call] of calls.entries()) {
    const name = 'clip-00000' + index + '.webm'
    assert.deepEqual(call.files, [join(folder, name)])
    assert.equal(call.prompt.split('\n')[1], name)
    assert.ok(!call.prompt.includes(folder))
    assert.match(call.prompt, /attached WebM/)
  }
  assert.equal(states.at(-1)?.environmentId, environmentId)
  assert.equal(states.at(-1)?.phase, 'complete')
})

test('short silent recording sends just its final clip to the selected existing thread', async (t) => {
  const { directory, id, folder, relay, calls } = await harness(t, {
    config: { target: thread, seconds: 60, note: '' },
    audio: false,
  })
  await relay.start()
  relay.write(video(false))
  assert.equal(calls.length, 0)
  await relay.finish()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].target, thread)
  assert.match(calls[0].prompt, /^Final clip 1/)
  assert.match(calls[0].prompt, /no audio input/)
  assert.doesNotMatch(calls[0].prompt, /Listen to the audio/)
  await writeFile(join(folder, 'user-note.txt'), 'keep')
  await removeLiveParts(directory, id)
  assert.deepEqual(await readdir(folder), ['user-note.txt'])
})

test('only the final buffered segment gets an end-of-recording prompt', async (t) => {
  const { relay, calls, states } = await harness(t, {
    send: async () => ({ threadId: 'destination', link: 't3code://thread/destination' }),
  })
  await relay.start()
  relay.write(video())
  await relay.finish()
  assert.equal(calls.length, 2)
  assert.match(calls[0].prompt, /^Live clip 1/)
  assert.match(calls[1].prompt, /^Final clip 2/)
  assert.deepEqual(calls[1].target, thread)
  assert.equal(states.at(-1)?.link, 't3code://thread/destination')
})

test('canceling while the live encoder is opening never starts a send or leaves an encoder waiting', async (t) => {
  const { relay, calls, states } = await harness(t)
  const opening = relay.start()
  relay.stop()
  await opening
  await relay.start()
  relay.write(video())
  await relay.finish()
  assert.deepEqual(calls, [])
  assert.deepEqual(
    states.map((state) => state.phase),
    ['stopped'],
  )
})

test('stopping live sharing aborts the in-flight delivery and never sends later writes or the tail', async (t) => {
  const { relay, calls, states, waitFor } = await harness(t, {
    send: (_target, _prompt, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
  })
  await relay.start()
  relay.write(video())
  await waitFor('sending', 0)
  assert.equal(calls.length, 1)
  relay.stop()
  relay.stop()
  assert.ok(calls[0].signal.aborted)
  relay.write(video())
  await relay.finish()
  assert.equal(calls.length, 1)
  assert.equal(states.at(-1)?.phase, 'stopped')
  assert.equal(states.at(-1)?.sent, 0)
  assert.equal(relay.error, undefined)
})

test('uncertain T3 delivery stops sharing, without retrying or sending pending clips', async (t) => {
  const { relay, calls, states } = await harness(t, {
    send: async () => {
      throw new Error('Delivery result unknown.')
    },
  })
  await relay.start()
  relay.write(video())
  await relay.finish()
  assert.equal(calls.length, 1)
  assert.match(relay.error ?? '', /result unknown/)
  assert.equal(states.at(-1)?.phase, 'error')
  assert.equal(states.at(-1)?.sent, 0)
})

test('invalid input and an unavailable encoder fail without sending anything', async (t) => {
  for (const ffmpegPath of [binary, join(tmpdir(), randomUUID() + '.exe')]) {
    const { relay, calls, states } = await harness(t, { ffmpegPath })
    await relay.start()
    relay.write(Buffer.from('invalid WebM'))
    await relay.finish()
    assert.ok(relay.error)
    assert.equal(states.at(-1)?.phase, 'error')
    assert.deepEqual(calls, [])
  }
})

test('live capture and cleanup reject linked directories and unsafe recording IDs', async (t) => {
  const { directory, id, relay, calls } = await harness(t)
  const unrelated = join(directory, 'other')
  const path = join(unrelated, id, 'clip-000000.webm')
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, 'keep')
  await symlink(unrelated, join(directory, 'live'), 'junction')
  await relay.start()
  assert.match(relay.error ?? '', /folder/)
  assert.deepEqual(calls, [])
  await assert.rejects(removeLiveParts(directory, id), /folder/)
  await assert.rejects(removeLiveParts(directory, '../outside'), /ID/)
  assert.equal(await readFile(path, 'utf8'), 'keep')
})
