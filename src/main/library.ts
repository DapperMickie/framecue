import { cleanEvent, type EventInfo, type SelectionInfo } from '../shared/selection'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, realpath, rename, writeFile, type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Clip, ClipMeta } from '../shared/types'
import {
  discardFile,
  discardParts,
  indexWebm,
  inspect,
  MAX_PART_BYTES,
  MAX_UPLOAD_BYTES,
  readRecord,
  splitForDelivery,
} from './library/webm'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MAX_CHUNK = 32 * 1024 * 1024
const EBML_HEADER = [0x1a, 0x45, 0xdf, 0xa3]
const DEFAULT_PREFIX = 'Framecue'
type RecordInfo = Omit<Clip, 'path' | 'sizeBytes'> & { filenamePrefix?: string }

interface Writer {
  record: RecordInfo
  handle: FileHandle
  sequence: number
  received: number
  pendingBytes: number
  pendingWrites: number
  writes: Promise<void>
  closing: boolean
}

function validateId(id: string) {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid recording ID.')
}

export function validatePrefix(input: string): string {
  const prefix = typeof input === 'string' ? input.trim() : ''
  if (!/^[A-Za-z0-9 _-]{1,48}$/.test(prefix))
    throw new Error(
      'Use 1–48 letters (A–Z), digits, spaces, underscores or hyphens for the filename prefix.',
    )
  return prefix
}

function titleOf(title: string) {
  if (typeof title !== 'string' || title.includes('\0') || title.trim().length > 160)
    throw new Error('Use a title up to 160 characters.')
  return title.trim().replace(/\s+/gu, ' ')
}

function clipMeta(value: ClipMeta): ClipMeta {
  const { title, sourceName, width, height, fps, microphone, systemAudio, voiceOnly } = value
  const validMedia =
    voiceOnly === true
      ? width === 0 && height === 0 && fps === 0 && microphone === true && systemAudio === false
      : (voiceOnly === undefined || voiceOnly === false) &&
        [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 32768) &&
        Number.isFinite(fps) &&
        fps > 0 &&
        fps <= 240
  if (
    typeof sourceName !== 'string' ||
    sourceName.length > 2048 ||
    !validMedia ||
    typeof microphone !== 'boolean' ||
    typeof systemAudio !== 'boolean'
  )
    throw new Error('Invalid recording settings.')
  return {
    title: titleOf(title),
    sourceName,
    width,
    height,
    fps,
    microphone,
    systemAudio,
    ...(voiceOnly && { voiceOnly }),
  }
}

function validDuration(ms: number) {
  return Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER
}

export class RecordingLibrary {
  private directory: string
  private readonly filenamePrefix: string
  private readonly ffmpeg?: string
  private readonly limit: number
  private startup?: Promise<void>
  private preparing = 0
  private writers = new Map<string, Writer>()
  private readonly editing = new Set<string>()

  constructor(options: {
    directory: string
    filenamePrefix?: string
    ffmpegPath?: string
    maxPartBytes?: number
  }) {
    this.directory = resolve(options.directory)
    this.filenamePrefix =
      options.filenamePrefix === undefined ? DEFAULT_PREFIX : validatePrefix(options.filenamePrefix)
    this.ffmpeg = options.ffmpegPath
    this.limit = Math.min(MAX_PART_BYTES, options.maxPartBytes ?? MAX_PART_BYTES)
    if (!Number.isSafeInteger(this.limit) || this.limit < 1024)
      throw new Error('Invalid video part limit.')
  }

  private get data() {
    return join(this.directory, '.framecue')
  }

  // The working files and sidecar always use the ID, even after a prefix change.
  private paths(id: string) {
    validateId(id)
    const base = join(this.data, id)
    return {
      meta: `${base}.json`,
      raw: `${base}.partial`,
      indexed: `${base}.indexing`,
      parts: `${base}.parts`,
      uploads: `${base}.uploads`,
    }
  }

  // Only accept a canonical basename fragment. Never use a path from IPC or JSON.
  private mediaPath({ id, filenamePrefix = DEFAULT_PREFIX }: RecordInfo) {
    validateId(id)
    return join(this.directory, `${validatePrefix(filenamePrefix)}-${id}.webm`)
  }

  private async save(record: RecordInfo) {
    const { meta } = this.paths(record.id)
    const stage = meta + '.tmp'
    await discardFile(stage)
    await writeFile(stage, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true })
    await rename(stage, meta)
  }

  private async read(id: string): Promise<RecordInfo> {
    const value = await readRecord(this.paths(id).meta)
    if (
      value?.id !== id ||
      (value.filenamePrefix !== undefined &&
        validatePrefix(value.filenamePrefix) !== value.filenamePrefix) ||
      !validDuration(value.durationMs) ||
      typeof value.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(value.createdAt)) ||
      new Date(value.createdAt).toISOString() !== value.createdAt
    ) {
      throw new Error('Invalid recording metadata.')
    }
    return {
      ...clipMeta(value),
      ...(Array.isArray(value.selections) && {
        selections: value.selections.slice(0, 256).map(cleanEvent).filter(Boolean),
      }),
      ...(value.voiceOnly &&
        Array.isArray(value.screenshots) &&
        value.screenshots.every((ms: number) => Number.isSafeInteger(ms) && ms >= 0) && {
          screenshots: value.screenshots,
        }),
      id,
      createdAt: value.createdAt,
      durationMs: value.durationMs,
      ...(value.filenamePrefix !== undefined && { filenamePrefix: value.filenamePrefix }),
      ...(value.recovered === true && { recovered: true }),
      ...(typeof value.warning === 'string' && { warning: value.warning }),
    }
  }

  private async ids() {
    return (await readdir(this.data))
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -5))
      .filter((id) => ID.test(id))
  }

  init(): Promise<void> {
    return (this.startup ??= this.recover())
  }

  private async checkDirectories() {
    if (!(await inspect(this.directory))?.isDirectory() || !(await inspect(this.data))?.isDirectory()) {
      throw new Error('Invalid recording data folder.')
    }
  }

  private async recover() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    this.directory = await realpath(this.directory)
    await mkdir(this.data, { recursive: true, mode: 0o700 })
    await this.checkDirectories()
    for (const id of await this.ids()) {
      const { raw, indexed } = this.paths(id)
      try {
        if (!(await inspect(raw))?.isFile()) continue
        const record = await this.read(id)
        const final = await inspect(this.mediaPath(record))
        if (!final) await this.publish(record, true)
        else if (record.durationMs && final.isFile() && final.size > 0) {
          // A crash between publishing the indexed file and removing the working copy.
          await discardFile(raw)
          await discardFile(indexed)
        }
      } catch {
        // Keep unreadable originals in place. One corrupt or locked clip must not block startup.
      }
    }
  }

  async begin(meta: ClipMeta, parallel = false): Promise<string> {
    await this.init()
    if (!parallel && (this.writers.size || this.preparing))
      throw new Error('There is already a recording in progress.')
    this.preparing++
    try {
      await this.checkDirectories()
      const now = new Date()
      const record = {
        ...clipMeta(meta),
        id: randomUUID(),
        createdAt: now.toISOString(),
        durationMs: 0,
        ...(this.filenamePrefix !== DEFAULT_PREFIX && { filenamePrefix: this.filenamePrefix }),
      }
      record.title ||= `Recording ${now.toLocaleString()}`
      const { raw } = this.paths(record.id)
      const handle = await open(raw, 'wx', 0o600)
      try {
        // Commit the recovery information before accepting the first byte.
        await this.save(record)
      } catch (error) {
        await handle.close()
        await discardFile(raw)
        throw error
      }
      this.writers.set(record.id, {
        record,
        handle,
        sequence: 0,
        received: 0,
        pendingBytes: 0,
        pendingWrites: 0,
        writes: Promise.resolve(),
        closing: false,
      })
      return record.id
    } finally {
      this.preparing--
    }
  }

  private current(id: string) {
    validateId(id)
    const writer = this.writers.get(id)
    if (!writer || writer.closing) throw new Error('Recording is not active.')
    return writer
  }

  screenshotPath(id: string, index: number) {
    validateId(id)
    return join(this.directory, `Framecue-${id}-shot-${index}.png`)
  }

  highlight(id: string, item: EventInfo) {
    const { record } = this.current(id)
    const event = cleanEvent(item)
    if (event && (record.selections?.length ?? 0) < 256) (record.selections ??= []).push(event)
  }
  async addScreenshot(id: string, ms: number, bytes: Uint8Array, notes: SelectionInfo[] = []) {
    const { record } = this.current(id)
    const times = record.screenshots ?? []
    if (
      !record.voiceOnly ||
      !Number.isSafeInteger(ms) ||
      ms < 0 ||
      times.length >= 1000 ||
      !(bytes instanceof Uint8Array) ||
      bytes.length > MAX_UPLOAD_BYTES ||
      !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    )
      throw new Error('Invalid screenshot or screenshot limit reached.')
    await this.checkDirectories()
    const path = this.screenshotPath(id, times.length)
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
    try {
      const screenshots = [...times, ms]
      const selections = [
        ...(record.selections ?? []),
        ...notes.map((n) => cleanEvent({ ...n, ms })).filter((n): n is EventInfo => !!n),
      ].slice(0, 256)
      await this.save({ ...record, screenshots, ...(selections.length && { selections }) })
      if (selections.length) record.selections = selections
      record.screenshots = screenshots
    } catch (error) {
      await discardFile(path)
      throw error
    }
  }

  async append(id: string, sequence: number, bytes: Uint8Array): Promise<void> {
    const writer = this.current(id)
    if (sequence !== writer.sequence) throw new Error('Out-of-order recording data.')
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_CHUNK) {
      throw new Error('Invalid recording chunk.')
    }
    if (writer.pendingBytes + bytes.byteLength > MAX_CHUNK || writer.pendingWrites >= 128)
      throw new Error('Recording writes are falling behind.')
    const chunk = Buffer.from(bytes)
    for (let i = 0; i < chunk.length && writer.received + i < EBML_HEADER.length; i++) {
      if (chunk[i] !== EBML_HEADER[writer.received + i]) throw new Error('Expected a WebM recording.')
    }
    writer.sequence++
    writer.received += chunk.length
    writer.pendingBytes += chunk.length
    writer.pendingWrites++
    // A failed write poisons the chain. Never append later data after a hole in the stream.
    writer.writes = writer.writes.then(() => writer.handle.writeFile(chunk))
    try {
      await writer.writes
    } finally {
      writer.pendingBytes -= chunk.length
      writer.pendingWrites--
    }
  }

  async finish(id: string, durationMs: number): Promise<Clip> {
    if (!validDuration(durationMs)) throw new Error('Invalid recording duration.')
    const writer = this.current(id)
    const clip = await this.close(writer, Math.round(durationMs), false)
    if (!clip)
      throw new Error(
        `The recording ended before any ${writer.record.voiceOnly ? 'audio' : 'video'} was captured.`,
      )
    return clip
  }

  async abort(id: string): Promise<void> {
    validateId(id)
    if (!this.writers.has(id)) return
    await this.close(this.current(id), 0, true)
  }

  private async close(writer: Writer, durationMs: number, interrupted: boolean) {
    writer.closing = true
    try {
      try {
        await writer.writes
        await writer.handle.sync()
      } catch {
        interrupted = true
      } finally {
        await writer.handle.close()
      }
      return await this.publish({ ...writer.record, durationMs }, interrupted)
    } finally {
      this.writers.delete(writer.record.id)
    }
  }

  private async publish(record: RecordInfo, interrupted: boolean) {
    await this.checkDirectories()
    const { raw, indexed, meta } = this.paths(record.id)
    const media = this.mediaPath(record)
    const source = await inspect(raw)
    if (!source?.isFile() || (await inspect(media))) throw new Error('Unexpected recording file.')
    if (source.size < EBML_HEADER.length) {
      for (const index of record.screenshots?.keys() ?? [])
        await discardFile(this.screenshotPath(record.id, index))
      await discardFile(raw)
      await discardFile(meta)
      return undefined
    }

    let indexedMs: number | undefined
    if (this.ffmpeg) {
      try {
        indexedMs = await indexWebm(this.ffmpeg, raw, source.size, indexed, record.voiceOnly)
      } catch {
        await discardFile(indexed)
      }
    }
    const hints: string[] = []
    if (interrupted) {
      record.recovered = true
      hints.push('Recovered an interrupted recording. The end may be missing.')
    }
    if (indexedMs === undefined)
      hints.push('Saved the original WebM. Playback or seeking may be limited.')
    if (hints.length) record.warning = hints.join(' ')
    record.durationMs ||=
      indexedMs || Math.max(1, Math.round(source.mtimeMs - Date.parse(record.createdAt)))
    // Indexing can take minutes. A file created in the meantime is not ours.
    if (await inspect(media)) throw new Error('Unexpected recording file.')
    await this.save(record)
    await rename(indexedMs === undefined ? raw : indexed, media)
    if (indexedMs !== undefined) await discardFile(raw).catch(() => undefined)
    return this.describe(record.id)
  }

  private async describe(id: string): Promise<Clip> {
    const record = await this.read(id)
    if (!record.durationMs && (await inspect(this.paths(id).raw)))
      throw new Error('Recording has not been published.')
    const media = this.mediaPath(record)
    const file = await inspect(media)
    if (!file?.isFile() || !file.size) throw new Error('Recording file is missing.')
    return { ...record, path: media, sizeBytes: file.size }
  }

  async get(id: string): Promise<Clip> {
    await this.init()
    await this.checkDirectories()
    return this.describe(id)
  }

  async list(): Promise<Clip[]> {
    await this.init()
    await this.checkDirectories()
    const clips: Clip[] = []
    for (const id of await this.ids()) {
      const clip = await this.describe(id).catch(() => undefined)
      if (clip) clips.push(clip)
    }
    return clips.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  private async edit<T>(id: string, action: (clip: Clip) => Promise<T>): Promise<T> {
    validateId(id)
    if (this.writers.has(id) || this.editing.has(id)) throw new Error('This recording is busy.')
    this.editing.add(id)
    try {
      return await action(await this.get(id))
    } finally {
      this.editing.delete(id)
    }
  }

  async rename(id: string, title: string): Promise<Clip> {
    const name = titleOf(title)
    if (!name) throw new Error('Enter a recording title.')
    return this.edit(id, async (clip) => {
      const { path, sizeBytes, ...record } = clip
      await this.save({ ...record, title: name })
      return { ...clip, title: name }
    })
  }

  async deliveryParts(id: string, upload = false): Promise<string[]> {
    // Keep previously shared local paths and their contents stable when the
    // same recording is later split for a host with a smaller attachment cap.
    const { parts, uploads } = this.paths(id)
    return this.edit(id, (clip) =>
      splitForDelivery(
        this.ffmpeg,
        clip.path,
        clip.durationMs,
        upload ? uploads : parts,
        upload ? Math.min(MAX_UPLOAD_BYTES, this.limit) : this.limit,
        clip.voiceOnly,
      ),
    )
  }

  async remove(id: string): Promise<void> {
    return this.edit(id, async (clip) => {
      const { meta, raw, indexed, parts, uploads } = this.paths(id)
      await discardParts(parts)
      await discardParts(uploads)
      for (const index of clip.screenshots?.keys() ?? [])
        await discardFile(this.screenshotPath(id, index))
      for (const path of [raw, indexed, meta + '.tmp', clip.path, meta]) await discardFile(path)
    })
  }
}
