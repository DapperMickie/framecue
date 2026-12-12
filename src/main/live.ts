import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmod, lstat, mkdir, readdir, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { LiveConfig, RelayState } from '../shared/bridge'
import { messageOf } from '../shared/format'
import type { T3Delivery, T3Target } from '../shared/types'
import { livePrompt } from './prompt'
import { discardParts, MAX_UPLOAD_BYTES, splitForDelivery } from './library/webm'

type Delivery = (
  target: T3Target,
  message: string,
  signal: AbortSignal,
  files: string[],
) => Promise<T3Delivery>
interface Options {
  directory: string
  id: string
  ffmpegPath: string
  config: LiveConfig
  audio: boolean
  send: Delivery
  report: (state: RelayState) => void
}

const part = /^clip-(\d{6})\.webm$/
const subparts = /^clip-\d{6}\.webm\.uploads$/

function folder(root: string, id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid recording ID.')
  return join(root, 'live', id)
}

async function ensureDirectory(path: string) {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!stat) return false
  if (!stat.isDirectory()) throw new Error('Invalid live clips folder.')
  return true
}

export async function removeLiveParts(root: string, id: string) {
  const dir = folder(root, id)
  if (!(await ensureDirectory(join(root, 'live'))) || !(await ensureDirectory(dir))) return
  const files = await readdir(dir)
  for (const name of files) {
    if (part.test(name)) await unlink(join(dir, name))
    if (subparts.test(name)) await discardParts(join(dir, name))
  }
  if (!(await readdir(dir)).length) await rmdir(dir)
}

/**
 * Tee the original stream into a second muxer. Only announce clips that FFmpeg
 * has CLOSED at a keyframe boundary. The primary file never depends on T3 or
 * the speed of this pipe. Don't retry a send with an uncertain outcome.
 */
export class LiveRelay {
  private readonly controller = new AbortController()
  private child?: ChildProcessWithoutNullStreams
  private target: T3Target
  private count = 0
  private next = 0
  private pending = 0
  private ending = false
  private lastLine?: string
  private started = false
  private link?: string
  private stopped = false
  private failure?: string
  private queue = Promise.resolve()
  private closed: Promise<void> = Promise.resolve()
  private readonly dir: string

  constructor(private readonly options: Options) {
    this.target = options.config.target
    this.dir = folder(options.directory, options.id)
  }

  get error() {
    return this.failure
  }

  private notify(phase: RelayState['phase']) {
    this.options.report({
      phase,
      sent: this.count,
      reason: this.failure,
      link: this.link,
      environmentId: this.target.environmentId,
      threadId: this.target.kind === 'existing' ? this.target.threadId : undefined,
    })
  }

  async start() {
    if (this.started || this.stopped || this.ending) return
    this.started = true
    try {
      const root = join(this.options.directory, 'live')
      if (!(await ensureDirectory(root))) await mkdir(root, { mode: 0o700 })
      await mkdir(this.dir, { mode: 0o700 })
      if (this.stopped || this.ending) return
      const child = (this.child = spawn(
        this.options.ffmpegPath,
        [
          '-nostdin',
          '-n',
          '-v',
          'error',
          '-nostats',
          '-protocol_whitelist',
          'pipe',
          '-f',
          'matroska',
          '-i',
          'pipe:0',
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-c',
          'copy',
          '-f',
          'segment',
          '-segment_format',
          'webm',
          '-reset_timestamps',
          '1',
          '-segment_time',
          String(this.options.config.seconds),
          '-segment_list',
          'pipe:1',
          '-segment_list_type',
          'csv',
          'clip-%06d.webm',
        ],
        { cwd: this.dir, windowsHide: true },
      ))
      child.stderr.resume()
      child.once('error', () => this.fail('Could not launch the live clip encoder.'))
      child.stdin.once('error', () => this.fail('The live clip encoder stopped reading video.'))
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', (line) => {
        if (!this.ending) this.completed(line, false)
        else {
          // There can be several buffered segments when stdin closes.
          if (this.lastLine) this.completed(this.lastLine, false)
          this.lastLine = line
        }
      })
      this.closed = new Promise((resolve) => {
        child.once('close', (code) => {
          if (code === 0 && this.lastLine) this.completed(this.lastLine, true)
          if (!this.ending || code !== 0 || !this.next)
            this.fail('Could not finish the live video clips.')
          resolve()
        })
      })
      this.notify('active')
    } catch (error) {
      this.fail(messageOf(error))
    }
  }

  write(bytes: Uint8Array) {
    if (this.stopped || this.ending || !this.child) return
    const input = this.child.stdin
    if (input.writableLength + bytes.byteLength > 48 * 1024 * 1024) {
      this.fail('The live encoder fell behind.')
      return
    }
    try {
      input.write(bytes)
    } catch {
      this.fail('The live clip encoder stopped accepting data.')
    }
  }

  private completed(line: string, last: boolean) {
    if (this.stopped) return
    const [name, start, end] = line.split(',')
    const match = part.exec(name)
    if (
      !match ||
      Number(match[1]) !== this.next ||
      !(Number(end) > Number(start)) ||
      Number(start) < 0
    ) {
      this.fail('The live encoder reported an invalid clip.')
      return
    }
    if (this.pending >= 2) {
      this.fail('T3 Code fell behind the live recording.')
      return
    }
    const number = ++this.next
    const path = join(this.dir, name)
    this.pending++
    this.queue = this.queue
      .then(async () => {
        if (this.stopped) return
        const info = await lstat(path)
        if (!info.isFile() || !info.size || info.size > 500_000_000)
          throw new Error('The live clip is empty or too large for Video Understanding.')
        await chmod(path, 0o600)
        if (this.stopped) return
        this.notify('sending')
        const attachments =
          this.target.environmentId === undefined
            ? undefined
            : await splitForDelivery(
                this.options.ffmpegPath,
                path,
                (Number(end) - Number(start)) * 1000,
                path + '.uploads',
                MAX_UPLOAD_BYTES,
              )
        if (this.stopped) return
        const result = await this.options.send(
          this.target,
          livePrompt({
            audio: this.options.audio,
            path,
            attachments,
            number,
            offsetSeconds: Number(start),
            last,
            note: this.options.config.note,
          }),
          this.controller.signal,
          attachments ?? [],
        )
        this.count++
        this.link = result.link ?? this.link
        if (result.status === 'answered') {
          this.failure =
            'T3 treated the last clip as an answer to a pending question. Check the thread before sharing more.'
          if (this.stopped) this.notify('error')
          else this.stop()
          return
        }
        // A new thread is created once. Following clips always land in the same conversation.
        this.target = {
          kind: 'existing',
          projectId: this.target.projectId,
          threadId: result.threadId,
          ...(this.target.environmentId !== undefined && { environmentId: this.target.environmentId }),
        }
        if (this.stopped) this.notify(this.failure ? 'error' : 'stopped')
        else this.notify('active')
      })
      .catch((error) => {
        if (!this.stopped) this.fail(messageOf(error))
        else if (!this.failure && error?.name !== 'AbortError') {
          this.failure = messageOf(error)
          this.notify('error')
        }
      })
      .finally(() => {
        this.pending--
      })
  }

  private fail(reason: string) {
    if (this.stopped) return
    this.failure = reason
    this.stop()
  }

  /** No more sends are initiated. A message already handed to the CLI may still arrive. */
  stop() {
    if (this.stopped) return
    this.stopped = true
    this.controller.abort()
    if (this.child?.exitCode === null) this.child.kill('SIGKILL')
    this.notify(this.failure ? 'error' : 'stopped')
  }

  async finish() {
    this.ending = true
    if (!this.stopped) this.child?.stdin.end()
    const timer = setTimeout(() => this.fail('The live encoder did not finish in time.'), 15_000)
    try {
      await this.closed
    } finally {
      clearTimeout(timer)
    }
    await this.queue
    if (!this.stopped) this.notify('complete')
  }
}
