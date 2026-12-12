import { spawn } from 'node:child_process'

export const MAX_VIDEO_BYTES = 2_000_000_000
export const OUTPUT_NAME = 'converted.webm'

// FFmpeg autorotates input frames before filters run. Keep portrait footage
// upright and fit it to the same pixel budget as a landscape 1080p recording.
const fit =
  "scale=w='min(iw,if(gte(iw,ih),1920,1080))':h='min(ih,if(gte(iw,ih),1080,1920))':" +
  'force_original_aspect_ratio=decrease:force_divisible_by=2'

// Keep one sample per 1/30 s bin and the original presentation timestamps.
// Phone screen recorders often encode just one frame per second while idle.
// Forcing a constant rate turns those long holds into thousands of duplicates.
const thin = "select='isnan(prev_selected_t)+gt(floor(t*30+0.001),floor(prev_selected_t*30+0.001))'"

interface Conversion {
  path: string
  format: 'mov' | 'matroska'
  ffmpegPath: string
  directory: string
  signal?: AbortSignal
  progress: (percent: number) => void
}

export async function transcode({ path, format, ffmpegPath, directory, signal, progress }: Conversion) {
  signal?.throwIfAborted()
  // Never probe arbitrary playlists or follow MOV references, even references
  // to other local files. Map just the first non-cover video and optional audio.
  // prettier-ignore
  const args = [
    '-hide_banner', '-nostdin', '-nostats', '-n', '-xerror',
    '-abort_on', 'empty_output', '-progress', 'pipe:1',
    '-max_alloc', '268435456', '-max_pixels', '36000000', '-max_streams', '32', '-filter_threads', '2',
    '-threads', '2', '-protocol_whitelist', 'file', '-f', format,
    ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
    '-i', path,
    '-map', '0:V:0', '-map', '0:a:0?',
    '-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1',
    '-vf', thin + ',' + fit, '-fps_mode:v', 'vfr', '-enc_time_base:v', '1/1000',
    '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-threads', '4',
    '-b:v', '3M', '-crf', '10', '-g', '60', '-pix_fmt', 'yuv420p',
    '-c:a', 'libopus', '-b:a', '96k', '-ac', '2', '-ar', '48000',
    // Let the muxer cross the acceptance limit so a truncated -fs output
    // can never be mistaken for a successful, complete import.
    '-fs', String(MAX_VIDEO_BYTES + 1_000_000), '-f', 'webm', OUTPUT_NAME,
  ]
  return new Promise<number>((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      cwd: directory,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 2 * 60 * 60_000,
      killSignal: 'SIGKILL',
    })
    const stop = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', stop, { once: true })
    let failed = false
    let durationUs = 0
    let diagnostic = ''
    let tail = ''
    child.stderr.setEncoding('utf8')
    child.stdout.setEncoding('utf8')
    // Only use input duration as a progress estimate. Never include a path,
    // metadata string or FFmpeg diagnostics in user-visible errors.
    child.stderr.on('data', (text: string) => {
      if (durationUs) return
      diagnostic = (diagnostic + text).slice(-4096)
      const match = diagnostic.match(/^\s*Duration: (\d+):(\d+):(\d+\.\d+)/m)
      if (match) durationUs = (+match[1] * 3600 + +match[2] * 60 + +match[3]) * 1_000_000
    })
    child.stdout.on('data', (text: string) => {
      tail = (tail + text).slice(-4096)
      if (!durationUs) return
      const time = tail.match(/^out_time_us=\d+/gm)?.at(-1)
      if (time) progress(Math.min(92, Math.floor((Number(time.slice(12)) / durationUs) * 92)))
    })
    const fail = () => {
      failed = true
      stop()
    }
    child.stdout.once('error', fail)
    child.stderr.once('error', fail)
    child.once('error', () => {
      failed = true
    })
    // Wait for close, including after cancellation, before removing files.
    child.once('close', (code) => {
      signal?.removeEventListener('abort', stop)
      const frames = Number(
        tail
          .match(/^frame=\s*\d+/gm)
          ?.at(-1)
          ?.slice(6),
      )
      if (failed || code !== 0 || frames === 0 || !tail.includes('progress=end')) {
        reject(new Error('Video conversion failed.'))
      } else {
        resolve(frames)
      }
    })
  })
}
