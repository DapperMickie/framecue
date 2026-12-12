import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'

/** Chromium's media player makes byte range requests for metadata and seeks. */
export function parseRange(header: string, size: number): [number, number] | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2]) || size <= 0) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end) return null
  return [start, end]
}

export async function videoResponse(request: Request, path: string, voiceOnly = false) {
  const { size } = await stat(path)
  const requested = request.headers.get('range')
  const range = requested ? parseRange(requested, size) : null
  if (requested && !range)
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  const [start, end] = range || [0, size - 1]
  const headers = new Headers({
    'Content-Type': voiceOnly ? 'audio/webm' : 'video/webm',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Cache-Control': 'no-store',
  })
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
  const body =
    request.method === 'HEAD' || !size
      ? null
      : (Readable.toWeb(
          createReadStream(path, { start, end, signal: request.signal }),
        ) as ReadableStream<Uint8Array>)
  return new Response(body, { status: range ? 206 : 200, headers })
}
