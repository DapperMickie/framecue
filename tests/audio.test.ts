import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AppAudio, AudioQueue, parseAudioStreams } from '../src/main/app-audio'
import { pcmSource } from '../src/renderer/capture/audio-graph'
import { FRAME_BYTES, MAX_APPS, readMix, volume } from '../src/shared/audio'

test('stable mix preferences validate levels, drop duplicate apps and never persist capture identifiers', () => {
  const values = readMix({
    mode: 'apps',
    microphone: 250,
    systemAudio: -5,
    apps: [
      { id: '673', name: 'Chat', key: 'chat', volume: 27.5, muted: true },
      { key: 'chat', name: 'Other', volume: 20, muted: false },
      { key: 'bad\0key', name: 'Invalid', volume: 30, muted: false },
      ...Array.from({ length: 20 }, (_, i) => ({
        key: String(i),
        name: 'A' + i,
        volume: NaN,
        muted: false,
      })),
    ] as NonNullable<Parameters<typeof readMix>[0]>['apps'],
  })
  assert.equal(values.apps.length, MAX_APPS)
  assert.deepEqual(values.apps[0], { key: 'chat', name: 'Chat', muted: true, volume: 28 })
  assert.equal(values.apps[1].volume, 100)
  assert.equal(values.microphone, 200)
  assert.equal(values.systemAudio, 0)
  assert.equal(volume(Infinity), 100)
  assert.deepEqual(readMix(undefined), { mode: 'system', microphone: 100, systemAudio: 100, apps: [] })
})

test('helper parsing keeps multiple streams per app but filters duplicate, non-numeric and invalid IDs', () => {
  const stream = { id: '0', name: 'Test', key: 'demo' }
  const input = JSON.stringify([
    null,
    stream,
    { ...stream, id: '1' },
    stream,
    { ...stream, id: '--help' },
    { ...stream, id: 4 },
    { ...stream, id: '5', key: 'bad\nkey' },
    { id: '2', name: '\u202e', key: 'a' },
  ])
  assert.deepEqual(parseAudioStreams(input), [stream, { ...stream, id: '1' }])
  assert.throws(() => parseAudioStreams('{}'), /application list/)
})

test('a stopped app cannot start or deliver a capture with a stale identifier', async () => {
  const host = new AppAudio('unused')
  await assert.rejects(host.start('bad session', ['key']), /Select/)
  await assert.rejects(host.start(crypto.randomUUID(), []), /Select/)
  await assert.rejects(host.start(crypto.randomUUID(), ['a', 'a']), /Select/)
  await assert.rejects(new AppAudio().programs(), /helper/)
  assert.deepEqual(await host.read('previous'), [])
})

test('batched pipe reads maintain stereo alignment across arbitrary OS boundaries', async () => {
  const queue = new AudioQueue()
  const pending = queue.pull()
  queue.push('1', Buffer.from([1, 2]))
  queue.push('1', Buffer.from([3, 4, 5, 6]))
  queue.push('2', Buffer.from([20, 21, 22, 23]))
  assert.throws(() => queue.pull(), /already/)
  assert.deepEqual(await pending, [
    { id: '1', pcm: Uint8Array.of(1, 2, 3, 4) },
    { id: '2', pcm: Uint8Array.of(20, 21, 22, 23) },
  ])
  queue.push('1', Buffer.from([7, 8]))
  queue.fail('2', 'Source ended')
  assert.deepEqual(await queue.pull(), [
    { id: '1', pcm: Uint8Array.of(5, 6, 7, 8) },
    { id: '2', error: 'Source ended' },
  ])
  const waiting = queue.pull()
  queue.close()
  assert.deepEqual(await waiting, [])
  assert.deepEqual(await queue.pull(), [])
})

test('backpressure discards only complete old frames and bounds native memory per stream', async () => {
  const queue = new AudioQueue()
  const maxBytes = (48000 * FRAME_BYTES) / 4
  const buffer = Buffer.alloc(maxBytes * 3 + 1)
  buffer.writeInt16LE(200, 2 * maxBytes + 4)
  queue.push('1', buffer)
  const [result] = await queue.pull()
  assert.ok('pcm' in result)
  assert.ok(result.pcm.length <= maxBytes)
  assert.equal(result.pcm.length % FRAME_BYTES, 0)
  assert.equal(result.pcm[0], 200)
  queue.close()
})

test('PCM buffers decode little-endian stereo, stay contiguous, and rebase on a clock gap', () => {
  const starts: number[] = []
  const channels = [new Float32Array(2), new Float32Array(2)]
  const clock = {
    currentTime: 1,
    state: 'running',
    createBuffer(count: number, size: number, rate: number) {
      assert.deepEqual([count, size, rate], [2, 2, 48000])
      return { getChannelData: (index: number) => channels[index] }
    },
    createBufferSource() {
      return {
        connect() {},
        start(next: number) {
          starts.push(next)
        },
      }
    },
  }
  const write = pcmSource(clock as unknown as AudioContext, {} as AudioNode)
  const signal = Uint8Array.of(9, 0, 64, 0, 128, 0, 192, 0, 32).subarray(1)
  write(signal)
  write(signal)
  assert.deepEqual([...channels[0]], [0.5, -0.5])
  assert.deepEqual([...channels[1]], [-1, 0.25])
  assert.equal(starts[0], 1.04)
  assert.equal(starts[1], 1.04 + 2 / 48000)
  clock.currentTime = 3
  write(signal)
  assert.equal(starts[2], 3.04)
  clock.state = 'closed'
  write(signal)
  assert.equal(starts.length, 3)
})
