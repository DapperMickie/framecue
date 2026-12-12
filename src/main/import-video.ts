import { lstat, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, parse } from 'node:path'
import type { Clip } from '../shared/types'
import type { RecordingLibrary } from './library'
import { MAX_VIDEO_BYTES, OUTPUT_NAME, transcode } from './import-video/transcode'
import { webmInfo } from './import-video/webm-info'

interface ImportOptions {
  path: string
  ffmpegPath: string
  library: RecordingLibrary
  signal?: AbortSignal
  onProgress?: (percent: number) => void
}

class ImportError extends Error {}

function localPath(path: string) {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path)) return false
  return process.platform !== 'win32' || (/^[a-z]:[\\/]/i.test(path) && !path.slice(2).includes(':'))
}

async function sourceFile(path: string) {
  const invalid = new ImportError('Choose a local MP4, MOV or WebM video.')
  if (!localPath(path) || !(await lstat(path)).isFile()) throw invalid
  const resolved = await realpath(path)
  if (!localPath(resolved)) throw invalid
  const file = await open(resolved, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size) throw invalid
    if (stat.size > MAX_VIDEO_BYTES) throw new ImportError('Choose a video of 2 GB or less.')
    // Receivers can stage uploads without a filename extension. Force a
    // specific demuxer based on the file signature, never an untrusted suffix.
    const header = Buffer.alloc(8)
    if ((await file.read(header)).bytesRead !== header.length) throw invalid
    if (header.readUInt32BE() === 0x1a45dfa3) return { path: resolved, format: 'matroska' as const }
    if (/^(ftyp|wide|moov|mdat|free|skip)$/.test(header.toString('latin1', 4))) {
      return { path: resolved, format: 'mov' as const }
    }
    throw invalid
  } finally {
    await file.close()
  }
}

function titleFor(path: string) {
  const { name, ext } = parse(path)
  const title = name
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (/^\.(mp4|mov|webm)$/i.test(ext) && title && !/^[a-f0-9-]{24,}$/i.test(title)) {
    return title.slice(0, 160)
  }
  return 'Imported video ' + new Date().toLocaleString()
}

async function publish(
  staged: string,
  frameCount: number,
  { path, library, signal }: ImportOptions,
  progress: (percent: number) => void,
): Promise<Clip> {
  let id: string | undefined
  try {
    const file = await open(staged, 'r')
    let duration: number
    try {
      const { size } = await file.stat()
      if (size > MAX_VIDEO_BYTES)
        throw new ImportError('Converted video exceeds 2 GB. Try a shorter clip.')
      const buffer = Buffer.allocUnsafe(1024 * 1024)
      const { bytesRead } = await file.read(buffer, 0, 64 * 1024, 0)
      const { audio, durationMs, ...video } = webmInfo(buffer.subarray(0, bytesRead), frameCount)
      duration = durationMs
      signal?.throwIfAborted()
      id = await library.begin({
        ...video,
        title: titleFor(path),
        sourceName: 'Imported video',
        // A phone export has a single mix. The library uses these booleans
        // to tell the receiving AI whether there is anything to listen to.
        microphone: audio,
        systemAudio: false,
      })
      let sequence = 0
      let offset = 0
      while (offset < size) {
        signal?.throwIfAborted()
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset)
        if (!bytesRead) throw new Error('Incomplete file.')
        signal?.throwIfAborted()
        await library.append(id, sequence++, buffer.subarray(0, bytesRead))
        offset += bytesRead
        progress(94 + Math.floor((offset / size) * 5))
      }
    } finally {
      await file.close()
      // Free staging space before the library creates its indexed copy.
      // The outer finally retries this if another process temporarily holds the file.
      await unlink(staged).catch(() => undefined)
    }
    signal?.throwIfAborted()
    const clip = await library.finish(id, duration)
    signal?.throwIfAborted()
    if (clip.recovered) throw new Error('Incomplete import.')
    return clip
  } catch (error) {
    if (id) {
      // RecordingLibrary deliberately salvages partial recordings on abort.
      // The original import is still intact, so discard that partial copy.
      await library.abort(id).catch(() => undefined)
      await library.remove(id).catch(() => undefined)
    }
    if (error instanceof ImportError) throw error
    throw new ImportError('Could not save the imported video. Check available disk space and try again.')
  }
}

export async function importVideo(options: ImportOptions): Promise<Clip> {
  const { path, ffmpegPath, signal, onProgress } = options
  let last = -1
  const progress = (percent: number) => {
    if (percent <= last || signal?.aborted) return
    last = percent
    try {
      onProgress?.(percent)
    } catch {
      // An unavailable progress UI must not interrupt file cleanup.
    }
  }
  let directory: string | undefined
  try {
    progress(0)
    signal?.throwIfAborted()
    const source = await sourceFile(path)
    directory = await mkdtemp(join(tmpdir(), 'framecue-import-'))
    progress(1)
    const frameCount = await transcode({ ...source, ffmpegPath, directory, signal, progress })
    progress(94)
    signal?.throwIfAborted()
    const clip = await publish(join(directory, OUTPUT_NAME), frameCount, options, progress)
    progress(100)
    return clip
  } catch (error) {
    if (signal?.aborted) {
      const cancelled = new Error('Video import cancelled.')
      cancelled.name = 'AbortError'
      throw cancelled
    }
    if (error instanceof ImportError) throw error
    throw new Error('Could not read or convert this video. Try a different MP4, MOV or WebM file.')
  } finally {
    if (directory) {
      await unlink(join(directory, OUTPUT_NAME)).catch(() => undefined)
      await rmdir(directory).catch(() => undefined)
    }
  }
}
