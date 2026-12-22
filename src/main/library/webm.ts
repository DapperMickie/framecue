import { spawn } from 'node:child_process'
import { chmod, lstat, mkdir, open, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Keep well below the 512 MB per-file Video Understanding limit.
export const MAX_PART_BYTES = 500_000_000
// T3's upload endpoint allows 50 MiB per file. Local prompts can use larger files.
export const MAX_UPLOAD_BYTES = 50_000_000

export async function inspect(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export async function discardFile(path: string) {
  try {
    await unlink(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function readRecord(path: string) {
  const file = await inspect(path)
  if (!file?.isFile() || file.size > 512_000) throw new Error('Missing or invalid recording metadata.')
  return JSON.parse(await readFile(path, 'utf8'))
}

/** Force Matroska input and the local filesystem. No playlists, remote protocols, or shell. */
async function copyStreams(
  ffmpeg: string,
  input: string,
  bytes: number,
  cwd: string,
  output: string[],
  voiceOnly: boolean,
): Promise<number> {
  const args = [
    '-nostdin',
    '-n',
    '-v',
    'error',
    '-nostats',
    '-abort_on',
    'empty_output',
    '-progress',
    'pipe:1',
    '-protocol_whitelist',
    'file',
    '-f',
    'matroska',
    '-i',
    input,
    ...(voiceOnly ? ['-map', '0:a:0'] : ['-map', '0:v:0', '-map', '0:a:0?']),
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-c',
    'copy',
    ...output,
  ]
  return new Promise((resolve, reject) => {
    const process = spawn(ffmpeg, args, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: Math.max(60_000, Math.min(1_800_000, Math.ceil(bytes / 2_000))),
      killSignal: 'SIGKILL',
    })
    let tail = ''
    process.stdout.setEncoding('utf8')
    process.stdout.on('data', (text: string) => {
      tail = (tail + text).slice(-4096)
    })
    process.once('error', reject)
    process.once('close', (code) => {
      const progress =
        tail
          .trim()
          .split(/\r?\nprogress=continue\r?\n/)
          .at(-1) ?? ''
      // FFmpeg 6+ can omit the frame count entirely for stream-copy output.
      if (code !== 0 || !progress.includes('progress=end')) {
        reject(new Error('FFmpeg could not finish processing the recording.'))
        return
      }
      const microseconds = Number(progress.match(/^out_time_us=(\d+)/m)?.[1] ?? 0)
      resolve(Math.round(microseconds / 1000))
    })
  })
}

/** Muxing into a regular file adds duration and a seek index without transcoding. */
export async function indexWebm(
  ffmpeg: string,
  input: string,
  bytes: number,
  output: string,
  voiceOnly = false,
) {
  await discardFile(output)
  const durationMs = await copyStreams(
    ffmpeg,
    input,
    bytes,
    dirname(input),
    ['-f', 'webm', output],
    voiceOnly,
  )
  const file = await open(output, 'r+')
  try {
    if ((await file.stat()).size === 0) throw new Error('FFmpeg returned an empty recording.')
    await file.chmod(0o600)
    await file.sync()
  } finally {
    await file.close()
  }
  return durationMs
}

const PART_NAME = /^part-\d{6}\.webm$/
const INDEX = 'index.json'

/** Never follow a replaced directory, recurse, or delete an unfamiliar file. */
export async function discardParts(directory: string) {
  const info = await inspect(directory)
  if (!info) return
  if (!info.isDirectory()) throw new Error('Invalid recording parts folder.')
  const names = await readdir(directory)
  const owned = names.filter((name) => name === INDEX || PART_NAME.test(name))
  for (const name of owned) await discardFile(join(directory, name))
  if (owned.length === names.length) await rmdir(directory)
}

async function inspectParts(directory: string) {
  const paths: string[] = []
  const sizes: number[] = []
  let largest = 0
  for (const name of (await readdir(directory)).filter((name) => PART_NAME.test(name)).sort()) {
    const path = join(directory, name)
    const info = await inspect(path)
    const expected = `part-${String(paths.length).padStart(6, '0')}.webm`
    if (name !== expected || !info?.isFile() || info.size === 0)
      throw new Error('One of the recording parts is missing.')
    largest = Math.max(largest, info.size)
    paths.push(path)
    sizes.push(info.size)
  }
  return { paths, sizes, largest }
}

export async function splitForDelivery(
  ffmpeg: string | undefined,
  path: string,
  durationMs: number,
  directory: string,
  limit: number,
  voiceOnly = false,
): Promise<string[]> {
  const source = await inspect(path)
  if (!source?.isFile() || !source.size) throw new Error('Recording file is missing.')
  if (source.size <= limit) return [path]

  // The index is published last. Missing or invalid indexes indicate interrupted splits.
  const index = join(directory, INDEX)
  if ((await inspect(directory))?.isDirectory()) {
    const cached = await readRecord(index).catch(() => undefined)
    if (cached?.mtimeMs === source.mtimeMs && cached.size === source.size) {
      const result = await inspectParts(directory).catch(() => undefined)
      if (
        result &&
        result.paths.length > 1 &&
        Array.isArray(cached.sizes) &&
        result.paths.length === cached.sizes.length &&
        result.sizes.every((size, index) => cached.sizes[index] === size) &&
        result.largest <= limit
      ) {
        return result.paths
      }
    }
  }
  if (!ffmpeg) throw new Error('This recording needs FFmpeg to split it into smaller files for AI.')

  // Stream-copy can only start a new part at a keyframe. Leave headroom for uneven bitrate,
  // verify every actual output size, and retry with shorter segments if needed.
  let seconds = durationMs / 1000 / Math.ceil(source.size / (limit * 0.85))
  for (let attempt = 0; attempt < 5; attempt++) {
    await discardParts(directory)
    await mkdir(directory, { mode: 0o700 })
    try {
      await copyStreams(
        ffmpeg,
        path,
        source.size,
        directory,
        [
          '-f',
          'segment',
          '-segment_format',
          'webm',
          '-reset_timestamps',
          '1',
          '-segment_time',
          Math.max(seconds, 0.1).toFixed(3),
          'part-%06d.webm',
        ],
        voiceOnly,
      )
      const { largest, paths, sizes } = await inspectParts(directory)
      if (paths.length > 1 && largest <= limit) {
        for (const part of paths) await chmod(part, 0o600)
        const cache = { mtimeMs: source.mtimeMs, size: source.size, sizes }
        await writeFile(index, JSON.stringify(cache), { flag: 'wx', mode: 0o600, flush: true })
        return paths
      }
      seconds *= Math.min(0.65, (limit * 0.8) / largest)
    } catch (error) {
      await discardParts(directory)
      throw error
    }
  }
  await discardParts(directory)
  throw new Error('Could not make small enough parts. The full recording is still saved.')
}
