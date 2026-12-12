import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as nextTask } from 'node:timers/promises'
import { CaptureEngine, type CaptureCallbacks } from '../src/renderer/capture'
import { ChunkWriter } from '../src/renderer/capture/chunk-writer'
import type { CaptureBridge, CaptureOptions, ClipMeta } from '../src/shared/types'

const options: CaptureOptions = {
  sourceId: 'screen:1:0',
  sourceName: 'Monitor 1',
  microphone: false,
  micId: '',
  systemAudio: false,
  maxHeight: 1080,
  fps: 30,
}

class Track extends EventTarget {
  enabled = true
  readyState = 'live'
  constructor(readonly kind: string) {
    super()
  }
  getSettings() {
    return { width: 1280, height: 720, frameRate: 30 }
  }
  stop() {
    this.readyState = 'ended'
  }
  disconnect() {
    this.stop()
    this.dispatchEvent(new Event('ended'))
  }
}

class Stream {
  constructor(readonly tracks: Track[]) {}
  getTracks() {
    return this.tracks
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio')
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video')
  }
  addTrack(track: Track) {
    this.tracks.push(track)
  }
}

class Recorder {
  static isTypeSupported = (type: string) => type.includes('vp8') || type === 'audio/webm;codecs=opus'
  static latest: Recorder
  state = 'inactive'
  onstart?: () => void
  ondataavailable?: (event: { data: Blob }) => void
  onstop?: () => void
  onerror?: (event: { error: Error }) => void
  constructor(
    readonly stream: Stream,
    readonly options: MediaRecorderOptions,
  ) {
    Recorder.latest = this
  }
  start() {
    this.state = 'recording'
    queueMicrotask(() => this.onstart?.())
  }
  pause() {
    this.state = 'paused'
  }
  resume() {
    this.state = 'recording'
  }
  send(text: string) {
    this.ondataavailable?.({ data: new Blob([text]) })
  }
  stop() {
    this.state = 'inactive'
    queueMicrotask(() => {
      this.send('tail')
      this.onstop?.()
    })
  }
}

class AudioNode {
  gain = {
    value: 1,
    setValueAtTime(value: number) {
      this.value = value
    },
    cancelScheduledValues() {},
    setTargetAtTime(value: number) {
      this.value = value
    },
  }
  threshold = { value: 0 }
  knee = { value: 0 }
  ratio = { value: 0 }
  connect(node: AudioNode) {
    return node
  }
  getFloatTimeDomainData(samples: Float32Array) {
    samples.fill(0.1)
  }
}

class Context {
  state = 'running'
  currentTime = 0.1
  createMediaStreamDestination() {
    return { stream: new Stream([new Track('audio')]) }
  }
  createMediaStreamSource() {
    return new AudioNode()
  }
  createDynamicsCompressor() {
    return new AudioNode()
  }
  createGain() {
    return new AudioNode()
  }
  createAnalyser() {
    return new AudioNode()
  }
  async close() {
    this.state = 'closed'
  }
}

function install(t: TestContext, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  })
}

function setup(t: TestContext) {
  const display = new Track('video')
  const mic = new Track('audio')
  const system = new Track('audio')
  const calls: string[] = []
  let meta: ClipMeta
  const devices = {
    async getDisplayMedia(constraints: DisplayMediaStreamOptions) {
      calls.push('display')
      assert.deepEqual((constraints.video as MediaTrackConstraints).frameRate, { ideal: 30, max: 30 })
      return new Stream(constraints.audio ? [display, system] : [display])
    },
    async getUserMedia(constraints: MediaStreamConstraints) {
      calls.push('mic')
      assert.equal(constraints.video, false)
      return new Stream([mic])
    },
  }
  const bridge: CaptureBridge = {
    async selectSource(id, system) {
      calls.push('select ' + id + ' ' + system)
    },
    async begin(input) {
      calls.push('begin')
      meta = input
      return 'take1'
    },
    async append(id, index, bytes) {
      calls.push([id, index, new TextDecoder().decode(bytes)].join(' '))
    },
    async finish(id, durationMs) {
      calls.push('finish')
      return {
        ...meta,
        id,
        path: 'test.webm',
        createdAt: '2026-01-02T03:04:05.000Z',
        durationMs,
        sizeBytes: 4,
      }
    },
    async abort(id) {
      calls.push('abort ' + id)
    },
  }
  const cb: CaptureCallbacks = {
    onError: (e) => calls.push('error ' + e.message),
    onWarning: () => calls.push('warning'),
    onEnded: () => calls.push('ended'),
    onLevels: () => {},
    onTime: () => {},
  }
  install(t, 'navigator', { mediaDevices: devices })
  const probe = { videoWidth: 1280, videoHeight: 720, play: async () => {}, pause: () => {} }
  install(t, 'document', { createElement: () => probe })
  install(t, 'AudioContext', Context)
  install(t, 'MediaStream', Stream)
  install(t, 'MediaRecorder', Recorder)
  const engine = new CaptureEngine(bridge, cb)
  t.after(() => engine.close())
  return { engine, devices, bridge, cb, calls, display, mic, system, probe }
}

test(
  'voice preview and recording use only the selected microphone and its live gain',
  { timeout: 3000 },
  async (t) => {
    const { engine, devices, cb, calls, mic } = setup(t)
    // No desktop permissions, even if a saved setup still has scenes and app audio.
    Reflect.deleteProperty(devices, 'getDisplayMedia')
    const request = t.mock.method(devices, 'getUserMedia')
    const gain = t.mock.method(Context.prototype, 'createGain')
    const mix = { mode: 'apps' as const, microphone: 70, systemAudio: 100, apps: [] }
    const preview = await engine.preview({
      ...options,
      voiceOnly: true,
      sourceName: 'Voice',
      systemAudio: true,
      micId: 'usb',
      mix,
      plan: { sources: [], scenes: [], active: 0, transition: 'cut' },
    })
    assert.deepEqual(calls, ['mic'])
    const constraints = request.mock.calls[0].arguments[0]
    assert.deepEqual((constraints.audio as MediaTrackConstraints).deviceId, { exact: 'usb' })
    assert.equal(preview.voiceOnly, true)
    assert.equal(preview.drawing, undefined)
    assert.deepEqual(preview.stream.getTracks(), [])
    assert.deepEqual(preview.warnings, [])
    assert.equal(preview.microphone, true)
    assert.equal(preview.systemAudio, false)
    assert.equal(gain.mock.calls.length, 1)
    const fader = gain.mock.calls[0].result!.gain
    assert.equal(fader.value, 0.7)
    engine.setMix({ ...mix, microphone: 150 })
    assert.equal(fader.value, 1.5)
    await new Promise<void>((resolve) => {
      cb.onLevels = (mic, system) => {
        if (mic > 0 && system === 0) resolve()
      }
    })
    await engine.start('Note')
    const recorder = Recorder.latest
    assert.deepEqual(recorder.options, {
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: 128_000,
    })
    assert.equal(recorder.stream.getAudioTracks().length, 1)
    assert.equal(recorder.stream.getVideoTracks().length, 0)
    engine.pause()
    assert.equal(recorder.state, 'paused')
    engine.resume()
    assert.equal(recorder.state, 'recording')
    const saved = await engine.stop()
    assert.equal(saved.voiceOnly, true)
    assert.equal(saved.microphone, true)
    assert.equal(saved.systemAudio, false)
    assert.deepEqual([saved.width, saved.height, saved.fps], [0, 0, 0])
    assert.equal(mic.readyState, 'ended')
    assert.equal(recorder.stream.getAudioTracks()[0].readyState, 'ended')
    assert.deepEqual(calls, ['mic', 'begin', 'take1 0 tail', 'finish'])
  },
)

test('a disconnected voice input interrupts once and allows saving the recorded audio', async (t) => {
  const { engine, mic, calls } = setup(t)
  await engine.preview({ ...options, voiceOnly: true })
  await engine.start('Note')
  Recorder.latest.send('voice')
  mic.disconnect()
  mic.disconnect()
  assert.deepEqual(calls, ['mic', 'begin', 'error The microphone disconnected.'])
  await engine.stop()
  assert.deepEqual(calls.slice(-3), ['take1 0 voice', 'take1 1 tail', 'finish'])
})

test('voice permission denial never falls back to screen capture', async (t) => {
  const { engine, devices, calls } = setup(t)
  devices.getUserMedia = async () => {
    throw new DOMException('Denied', 'NotAllowedError')
  }
  await assert.rejects(engine.preview({ ...options, voiceOnly: true }), /Allow microphone/)
  assert.deepEqual(calls, [])
})

test(
  'one screen + mic + system track yields a silent preview, a single mixed recording track and post-mute meters',
  { timeout: 3000 },
  async (t) => {
    const { engine, cb, calls, mic, system, display, devices } = setup(t)
    const getMic = devices.getUserMedia
    devices.getUserMedia = async (constraints) => {
      assert.deepEqual((constraints.audio as MediaTrackConstraints).deviceId, { exact: 'usb' })
      return getMic(constraints)
    }
    const preview = await engine.preview({
      ...options,
      microphone: true,
      micId: 'usb',
      systemAudio: true,
    })
    assert.deepEqual(calls, ['select screen:1:0 true', 'display', 'mic'])
    assert.equal(preview.stream.getAudioTracks().length, 0)
    assert.equal(preview.width, 1280)
    assert.equal(preview.height, 720)
    engine.setMuted('microphone', true)
    await engine.start('Demo')
    assert.equal(mic.enabled, false)
    assert.equal(Recorder.latest.options.mimeType, 'video/webm;codecs=vp8,opus')
    assert.equal(Recorder.latest.stream.getAudioTracks().length, 1)
    assert.equal(Recorder.latest.stream.getVideoTracks()[0], display)
    await new Promise<void>((resolve) => {
      cb.onLevels = (mic, system) => {
        if (mic === 0 && system > 0 && system <= 1) resolve()
      }
    })
    engine.setMuted('microphone', false)
    engine.setMuted('systemAudio', true)
    assert.equal(mic.enabled, true)
    assert.equal(system.enabled, false)
    cb.onWarning = (message, key) => calls.push(key + ' ' + message)
    mic.disconnect()
    assert.match(calls.at(-1)!, /^microphone .*disconnected/)
    const clip = await engine.stop()
    assert.equal(clip.title, 'Demo')
    assert.equal(clip.systemAudio, true)
    assert.equal(clip.microphone, true)
    assert.ok(
      [display, mic, system, ...Recorder.latest.stream.getTracks()].every(
        (track) => track.readyState === 'ended',
      ),
    )
  },
)

test('elapsed time excludes pauses and stays frozen while saving the final chunk', async (t) => {
  const { engine, calls, bridge, display } = setup(t)
  let now = 42
  install(t, 'performance', { now: () => now })
  await engine.preview(options)
  await engine.start('Test')
  const recorder = Recorder.latest
  await assert.rejects(engine.start('Second'), /already/)
  await assert.rejects(engine.preview(options), /switching sources/)
  assert.equal(recorder.options.mimeType, 'video/webm;codecs=vp8')
  let release!: () => void
  const wait = new Promise<void>((r) => {
    release = r
  })
  const write = bridge.append
  bridge.append = async (...args) => {
    if (args[1] === 0) await wait
    await write(...args)
  }
  recorder.send('first')
  recorder.send('')
  recorder.send('second')
  now += 1250
  engine.pause()
  now += 9000
  engine.pause()
  engine.resume()
  now += 200
  engine.pause()
  now += 2500
  const saving = engine.stop()
  assert.equal(saving, engine.stop())
  await nextTask()
  assert.equal(display.readyState, 'ended')
  assert.equal(calls.at(-1), 'begin')
  now += 1000
  release()
  const clip = await saving
  assert.equal(clip.durationMs, 1450)
  assert.deepEqual(calls.slice(-4), ['take1 0 first', 'take1 1 second', 'take1 2 tail', 'finish'])
})

test('a late permission grant for a closed preview cannot leave the display or mic live', async (t) => {
  const { devices, engine, mic, display } = setup(t)
  let grant!: (s: Stream) => void
  devices.getUserMedia = async () =>
    new Promise<Stream>((resolve) => {
      grant = resolve
    })
  const pending = engine.preview({ ...options, microphone: true })
  await nextTask()
  await engine.close()
  assert.equal(display.readyState, 'ended')
  grant(new Stream([mic]))
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(mic.readyState, 'ended')
})

test('a late screen selection cannot overwrite a newer preview', async (t) => {
  const { devices, engine, display } = setup(t)
  let grant!: (s: Stream) => void
  const first = new Promise<Stream>((resolve) => {
    grant = resolve
  })
  const next = new Track('video')
  let attempt = 0
  devices.getDisplayMedia = async () => (++attempt === 1 ? first : new Stream([next]))
  const stale = engine.preview(options)
  await nextTask()
  await engine.preview({ ...options, sourceId: 'window:2:0' })
  grant(new Stream([display]))
  await assert.rejects(stale, { name: 'AbortError' })
  assert.equal(display.readyState, 'ended')
  await engine.start('New source')
  assert.equal(Recorder.latest.stream.getVideoTracks()[0], next)
  await engine.stop()
  assert.equal(next.readyState, 'ended')
})

test('closing during file creation aborts exactly once and never starts the encoder', async (t) => {
  const { engine, bridge, display, calls } = setup(t)
  let ready!: (id: string) => void
  bridge.begin = () =>
    new Promise<string>((resolve) => {
      ready = resolve
    })
  await engine.preview(options)
  const starting = engine.start('Cancelled take')
  const closing = engine.close()
  ready('cancelled')
  await assert.rejects(starting, /source closed/)
  await closing
  assert.equal(display.readyState, 'ended')
  assert.deepEqual(calls.slice(2), ['abort cancelled'])
})

test('startup awaits actual encoder readiness so a quick Stop does not precede the first frame', async (t) => {
  const { engine } = setup(t)
  t.mock.method(Recorder.prototype, 'start', function (this: Recorder) {
    this.state = 'recording'
  })
  await engine.preview(options)
  let started = false
  const pending = engine.start('Quick capture').then(() => {
    started = true
  })
  await nextTask()
  assert.equal(started, false)
  Recorder.latest.onstart?.()
  await pending
  const clip = await engine.stop()
  assert.equal(clip.title, 'Quick capture')
})

test('encoder setup failure rejects start directly and releases the pending disk write', async (t) => {
  const { engine, calls } = setup(t)
  t.mock.method(Recorder.prototype, 'start', function (this: Recorder) {
    this.state = 'recording'
    queueMicrotask(() => this.onerror?.({ error: new Error('Encoder unavailable') }))
  })
  await engine.preview(options)
  await assert.rejects(engine.start('Failed startup'), /Encoder unavailable/)
  assert.equal(calls.filter((v) => v.startsWith('error')).length, 0)
  assert.equal(calls.at(-1), 'abort take1')
})

test('an encoder failure after starting raises one interruption and salvages any valid data', async (t) => {
  const { engine, calls } = setup(t)
  await engine.preview(options)
  await engine.start('Interrupted')
  Recorder.latest.send('before')
  Recorder.latest.onerror?.({ error: new Error('Encoder lost') })
  Recorder.latest.stop()
  await nextTask()
  const clip = await engine.stop()
  assert.equal(clip.warning, 'Encoder lost')
  assert.equal(calls.filter((v) => v.startsWith('error')).length, 1)
  assert.ok(!calls.includes('ended'))
  assert.deepEqual(calls.slice(-3), ['take1 0 before', 'take1 1 tail', 'finish'])
})

test('mic permission failure releases the selected video instead of silently recording without narration', async (t) => {
  const { devices, engine, display } = setup(t)
  devices.getUserMedia = async () => {
    throw new DOMException('Denied', 'NotAllowedError')
  }
  await assert.rejects(engine.preview({ ...options, microphone: true }), /Allow microphone/)
  assert.equal(display.readyState, 'ended')
  await assert.rejects(engine.start('Fail'), /Choose a live/)
})

test('missing loopback is visible in the preview and metadata', async (t) => {
  const { devices, engine, display } = setup(t)
  devices.getDisplayMedia = async () => new Stream([display])
  const preview = await engine.preview({ ...options, systemAudio: true })
  assert.equal(preview.systemAudio, false)
  assert.match(preview.warnings[0], /system audio/)
  await engine.start('No loopback')
  const clip = await engine.stop()
  assert.equal(clip.systemAudio, false)
})

test('a live 2 × 2 placeholder never arms the preview, even if the track advertises a full frame', async (t) => {
  const { engine, display, mic, system, probe, calls } = setup(t)
  probe.videoWidth = probe.videoHeight = 2
  await assert.rejects(
    engine.preview({ ...options, microphone: true, systemAudio: true }),
    /Restore the window/,
  )
  assert.ok([display, mic, system].every((track) => track.readyState === 'ended'))
  await assert.rejects(engine.start('Hidden'), /Choose a live screen/)
  assert.ok(!calls.includes('begin'))
})

test('a window minimized after preview cannot start a 2 × 2 recording', async (t) => {
  const { engine, display, calls } = setup(t)
  await engine.preview(options)
  display.getSettings = () => ({ width: 2, height: 2, frameRate: 30 })
  await assert.rejects(engine.start('Minimized'), /Restore the window/)
  assert.ok(!calls.includes('begin'))
})

test('a microphone lost while waiting for the first video frame rejects opening and releases all tracks', async (t) => {
  const { engine, mic, display, system, probe } = setup(t)
  probe.play = async () => mic.disconnect()
  await assert.rejects(
    engine.preview({ ...options, microphone: true, systemAudio: true }),
    /microphone disconnected/,
  )
  assert.equal(display.readyState, 'ended')
  assert.equal(system.readyState, 'ended')
})

test('a dead microphone preview cannot start a silent take even with working system audio', async (t) => {
  const { engine, mic, cb, calls } = setup(t)
  cb.onWarning = (_, key) => calls.push('lost ' + key)
  await engine.preview({ ...options, microphone: true, systemAudio: true })
  mic.disconnect()
  await assert.rejects(engine.start('Unplugged'), /microphone disconnected/)
  assert.equal(calls.at(-1), 'lost microphone')
  assert.ok(!calls.includes('begin'))
})

test('the mic is checked again after asynchronous disk setup, before starting the encoder', async (t) => {
  const { engine, bridge, mic, calls } = setup(t)
  await engine.preview({ ...options, microphone: true })
  const begin = bridge.begin
  bridge.begin = async (meta) => {
    const id = await begin(meta)
    mic.disconnect()
    return id
  }
  await assert.rejects(engine.start('Pending'), /microphone disconnected/)
  assert.deepEqual(calls.slice(-3), ['begin', 'warning', 'abort take1'])
})

test('an ended macOS loopback track during a microphone prompt becomes a mic-only clip', async (t) => {
  const { engine, devices, system } = setup(t)
  const grant = devices.getUserMedia
  devices.getUserMedia = async (constraints) => {
    system.disconnect()
    return grant(constraints)
  }
  const preview = await engine.preview({ ...options, microphone: true, systemAudio: true })
  assert.equal(preview.systemAudio, false)
  assert.match(preview.warnings[0], /system audio/)
  await engine.start('Narration')
  const saved = await engine.stop()
  assert.equal(saved.microphone, true)
  assert.equal(saved.systemAudio, false)
})

test('losing the only optional audio input in preview produces a truly video-only file', async (t) => {
  const { engine, cb, calls, system } = setup(t)
  cb.onWarning = (_, key) => calls.push('lost ' + key)
  const preview = await engine.preview({ ...options, systemAudio: true })
  assert.equal(preview.systemAudio, true)
  system.disconnect()
  assert.equal(calls.at(-1), 'lost systemAudio')
  await engine.start('Screen only')
  assert.equal(Recorder.latest.stream.getAudioTracks().length, 0)
  assert.equal(Recorder.latest.options.mimeType, 'video/webm;codecs=vp8')
  const saved = await engine.stop()
  assert.equal(saved.systemAudio, false)
  assert.equal(saved.microphone, false)
})

test('loopback lost during disk setup aborts rather than committing inaccurate metadata', async (t) => {
  const { engine, bridge, system, calls } = setup(t)
  await engine.preview({ ...options, systemAudio: true })
  const begin = bridge.begin
  bridge.begin = async (meta) => {
    const id = await begin(meta)
    system.disconnect()
    return id
  }
  await assert.rejects(engine.start('Interrupted'), /System audio disconnected/)
  assert.equal(calls.at(-1), 'abort take1')
})

test('losing a window while paused raises one interruption and still saves the valid prefix', async (t) => {
  const { engine, display, calls } = setup(t)
  await engine.preview(options)
  await engine.start('Closed window')
  Recorder.latest.send('prefix')
  engine.pause()
  display.disconnect()
  Recorder.latest.stop()
  await nextTask()
  assert.equal(calls.filter((v) => v === 'ended').length, 1)
  await engine.stop()
  assert.deepEqual(calls.slice(-3), ['take1 0 prefix', 'take1 1 tail', 'finish'])
})

test('append failures surface immediately and abort the take without finishing or duplicating data', async (t) => {
  const { engine, bridge, calls, display } = setup(t)
  bridge.append = async () => {
    throw new Error('disk full')
  }
  await engine.preview(options)
  await engine.start('No room')
  Recorder.latest.send('data')
  await nextTask()
  assert.equal(calls.at(-1), 'error disk full')
  await assert.rejects(engine.stop(), /disk full/)
  assert.equal(display.readyState, 'ended')
  assert.deepEqual(calls.slice(-2), ['error disk full', 'abort take1'])
})

test('the serial writer preserves byte order across packet boundaries and bounds a stalled backlog', async () => {
  const writes: number[][] = []
  const errors: Error[] = []
  const writer = new ChunkWriter(
    async (index, bytes) => {
      writes.push([index, bytes.length, bytes[0]])
    },
    (error) => errors.push(error),
  )
  const packet = 1024 * 1024
  const data = new Uint8Array(packet + 1)
  data[packet] = 13
  writer.push(new Blob([data]))
  writer.push(new Blob([new Uint8Array([37])]))
  await writer.drain()
  assert.deepEqual(writes, [
    [0, packet, 0],
    [1, 1, 13],
    [2, 1, 37],
  ])
  assert.equal(errors.length, 0)
  const tooLarge = new Blob([new Uint8Array(packet * 32)])
  writer.push(tooLarge)
  writer.push(new Blob(['x']))
  await assert.rejects(writer.drain(), /keep up/)
  assert.equal(errors.length, 1)
})

test('selected apps never request whole-desktop audio when the helper fails', async (t) => {
  const { engine, bridge, display, mic, calls } = setup(t)
  let stopped = ''
  let requested = ''
  bridge.startAudio = async (session, keys) => {
    requested = session
    assert.deepEqual(keys, ['voice'])
    throw new Error('App unavailable')
  }
  bridge.stopAudio = async (session) => {
    stopped = session
  }
  bridge.readAudio = async () => []
  await assert.rejects(
    engine.preview({
      ...options,
      microphone: true,
      systemAudio: true,
      mix: {
        mode: 'apps',
        microphone: 100,
        systemAudio: 100,
        apps: [{ key: 'voice', name: 'Voice', volume: 85, muted: false }],
      },
    }),
    /App unavailable/,
  )
  assert.equal(calls[0], 'select screen:1:0 false')
  assert.ok(requested)
  assert.equal(stopped, requested)
  assert.equal(display.readyState, 'ended')
  assert.equal(mic.readyState, 'ended')
  assert.ok(!calls.includes('begin'))
})

test('an exited app is reported and the selected mix never widens to desktop audio', async (t) => {
  const { engine, bridge, calls, cb } = setup(t)
  const reports: Array<[string, string | undefined]> = []
  cb.onWarning = (message, key) => reports.push([message, key])
  bridge.startAudio = async () => [{ id: '16', key: 'browser', name: 'Browser' }]
  let finish!: (value: { id: string; error: string }[]) => void
  bridge.readAudio = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  let stopped = 0
  bridge.stopAudio = async () => {
    stopped++
  }
  const preview = await engine.preview({
    ...options,
    systemAudio: true,
    mix: {
      mode: 'apps',
      microphone: 100,
      systemAudio: 65,
      apps: [
        { key: 'browser', name: 'Browser', volume: 80, muted: false },
        { key: 'music', name: 'Music', volume: 0, muted: true },
      ],
    },
  })
  assert.equal(preview.systemAudio, true)
  assert.equal(calls[0], 'select screen:1:0 false')
  assert.match(reports[0][0], /Music is unavailable/)
  assert.equal(reports[0][1], undefined)
  finish([{ id: '16', error: 'The browser closed.' }])
  await nextTask()
  assert.equal(stopped, 1)
  assert.deepEqual(reports[1], ['The browser closed.', 'systemAudio'])
  await assert.rejects(engine.start('No input'), /selected apps stopped/)
  assert.ok(!calls.includes('begin'))
})
