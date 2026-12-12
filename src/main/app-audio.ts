import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import {
  AUDIO_RATE,
  FRAME_BYTES,
  MAX_APPS,
  validAudioKey,
  type AudioPacket,
  type AudioProgram,
  type AudioStream,
} from '../shared/audio'

const run = promisify(execFile)
const maxBytes = (AUDIO_RATE * FRAME_BYTES) / 4
const unsupported = 'App audio isn’t available. Check the audio helper in Advanced settings.'
const maxStreams = 16

export function parseAudioStreams(text: string): AudioStream[] {
  const values = JSON.parse(text)
  if (!Array.isArray(values)) throw new Error('Invalid application list.')
  const found = new Set<string>()
  const streams: AudioStream[] = []
  for (const item of values) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !/^\d{1,15}$/.test(item.id) ||
      found.has(item.id) ||
      !validAudioKey(item.key) ||
      typeof item.name !== 'string'
    )
      continue
    const name = item.name
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim()
      .slice(0, 120)
    if (!name) continue
    found.add(item.id)
    streams.push({ id: item.id, key: item.key, name })
  }
  return streams
}

function reason(value: unknown) {
  const error = value as { stderr?: unknown; code?: unknown }
  if (error?.code === 'ENOENT' || error?.code === 'EACCES') return unsupported
  if (typeof error?.stderr === 'string') {
    const first = error.stderr.trim().split(/\r?\n/)[0]?.slice(0, 250)
    if (first) return first
  }
  return 'Could not list app audio. Check audio permissions and try refreshing.'
}

// The renderer pulls one batch at a time. Even if rendering stalls, native
// pipes keep draining and only the newest 250 ms per stream stay in memory.
export class AudioQueue {
  private buffers = new Map<string, Buffer>()
  private errors: AudioPacket[] = []
  private read?: (value: AudioPacket[]) => void
  private timer?: ReturnType<typeof setTimeout>
  private closed = false

  push(id: string, chunk: Buffer) {
    if (this.closed || !chunk.length) return
    const previous = this.buffers.get(id)
    let bytes = previous ? Buffer.concat([previous, chunk]) : chunk
    if (bytes.length > maxBytes) {
      const skip = Math.ceil((bytes.length - maxBytes) / FRAME_BYTES) * FRAME_BYTES
      bytes = bytes.subarray(skip)
    }
    this.buffers.set(id, bytes)
    if (bytes.length >= FRAME_BYTES) this.schedule()
  }

  fail(id: string, error: string) {
    if (this.closed) return
    this.errors.push({ id, error })
    this.schedule()
  }

  pull(): Promise<AudioPacket[]> {
    if (this.closed) return Promise.resolve([])
    if (this.read) throw new Error('Audio read already in progress.')
    return new Promise((resolve) => {
      this.read = resolve
      if (this.errors.length || [...this.buffers.values()].some((b) => b.length >= FRAME_BYTES))
        this.schedule()
    })
  }

  private schedule() {
    if (!this.read || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const packets: AudioPacket[] = []
      for (const [id, bytes] of this.buffers) {
        const size = bytes.length - (bytes.length % FRAME_BYTES)
        if (!size) continue
        packets.push({ id, pcm: new Uint8Array(bytes.subarray(0, size)) })
        if (size === bytes.length) this.buffers.delete(id)
        else this.buffers.set(id, bytes.subarray(size))
      }
      packets.push(...this.errors.splice(0))
      if (packets.length) {
        this.read?.(packets)
        this.read = undefined
      }
    }, 15)
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    this.read?.([])
    this.read = undefined
    this.buffers.clear()
    this.errors = []
  }
}

class Session {
  readonly queue = new AudioQueue()
  private children = new Set<ChildProcessWithoutNullStreams>()
  stopped = false

  constructor(readonly id: string) {}

  async open(file: string, source: AudioStream) {
    if (this.stopped) throw new Error('App audio was cancelled.')
    const child = spawn(file, ['capture', source.id, source.key], {
      windowsHide: true,
      shell: false,
      stdio: 'pipe',
    })
    this.children.add(child)
    return new Promise<void>((resolve, reject) => {
      let ready = false
      let failed = false
      let status = ''
      const failure = () => {
        if (failed) return
        failed = true
        clearTimeout(deadline)
        const detail = status.trim().split(/\r?\n/)[0]?.slice(0, 180)
        const error = ready
          ? source.name + ' stopped sending audio.'
          : 'Could not capture ' +
            source.name +
            '. ' +
            (detail || 'Play sound in the app and refresh the mixer.')
        if (!ready) reject(new Error(error))
        else if (!this.stopped) this.queue.fail(source.id, error)
      }
      const deadline = setTimeout(failure, 12_000)
      child.once('error', failure)
      child.once('close', () => {
        this.children.delete(child)
        failure()
      })
      child.stdin.on('error', () => {}) // A child can exit as the controller closes its pipe.
      child.stdout.on('error', failure)
      child.stderr.on('error', failure)
      child.stdout.on('data', (data: Buffer) => {
        if (!failed) this.queue.push(source.id, data)
      })
      child.stderr.on('data', (data: Buffer) => {
        if (failed || ready) return
        status = (status + data.toString('utf8')).slice(0, 1024)
        if (!status.includes('\n')) return
        if (!/^READY\r?\n/.test(status)) {
          failure()
          return
        }
        ready = true
        clearTimeout(deadline)
        resolve()
      })
    })
  }

  close() {
    if (this.stopped) return
    this.stopped = true
    this.queue.close()
    for (const child of this.children) {
      child.stdin.end()
      // Always allow the helper to release its capture session before forcing a stop.
      const timeout = setTimeout(() => child.kill('SIGKILL'), 700)
      timeout.unref()
      child.once('close', () => clearTimeout(timeout))
    }
  }
}

export class AppAudio {
  private current?: Session
  constructor(private readonly file?: string) {}

  private async enumerate() {
    if (!this.file) throw new Error(unsupported)
    try {
      const { stdout } = await run(this.file, ['list'], {
        shell: false,
        windowsHide: true,
        timeout: 8000,
        maxBuffer: 1_048_576,
        encoding: 'utf8',
      })
      return parseAudioStreams(stdout)
    } catch (error) {
      throw new Error(reason(error))
    }
  }

  async programs(): Promise<AudioProgram[]> {
    const items = new Map<string, AudioProgram>()
    for (const { key, name } of await this.enumerate()) items.set(key, { key, name })
    return [...items.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  async start(session: string, keys: string[]) {
    if (!this.file) throw new Error(unsupported)
    if (
      typeof session !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(session) ||
      !Array.isArray(keys) ||
      !keys.length ||
      keys.length > MAX_APPS ||
      !keys.every(validAudioKey) ||
      new Set(keys).size !== keys.length
    )
      throw new Error('Select one or more apps in the audio mixer.')
    if (this.current) throw new Error('App audio is already in use.')
    const group = (this.current = new Session(session))
    try {
      // Only a freshly enumerated local identity can become a helper argument.
      const selected = (await this.enumerate()).filter(({ key }) => keys.includes(key))
      if (group.stopped) throw new Error('App audio was cancelled.')
      if (!selected.length)
        throw new Error(
          'None of your selected apps are playing. Play audio or change the selection in Advanced audio.',
        )
      if (selected.length > maxStreams)
        throw new Error('Too many active audio streams. Select fewer apps.')
      await Promise.all(selected.map((source) => group.open(this.file!, source)))
      if (group.stopped) throw new Error('App audio was cancelled.')
      return selected
    } catch (error) {
      if (this.current === group) this.stop()
      throw error
    }
  }

  async read(id: string) {
    return this.current && id === this.current.id ? this.current.queue.pull() : []
  }

  stop(id?: string) {
    if (!this.current || (id !== undefined && id !== this.current.id)) return
    this.current.close()
    this.current = undefined
  }
}
