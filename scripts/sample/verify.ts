import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import ffmpeg from 'ffmpeg-static'
import type { Clip } from '../../src/shared/types.ts'

// Use 10 ms RMS windows to match the four original speech files to the Opus
// track. This catches clipped words, unexpected silence and timing drift.
function envelope(samples: Buffer, rate: number) {
  const result = []
  for (let block = 0; ; block++) {
    const start = Math.round((block * rate) / 100)
    const end = Math.round(((block + 1) * rate) / 100)
    if (end * 2 > samples.length) break
    let sum = 0
    for (let i = start; i < end; i++) sum += samples.readInt16LE(i * 2) ** 2
    result.push(Math.sqrt(sum / (end - start)))
  }
  return result
}

function locate(ref: number[], result: number[]) {
  let score = 0
  let atMs = 0
  const base = ref.reduce((sum, x) => sum + x * x, 0)
  for (let shift = 0; shift + ref.length <= result.length; shift++) {
    let dot = 0,
      energy = 0
    for (let i = 0; i < ref.length; i++) {
      dot += ref[i] * result[i + shift]
      energy += result[i + shift] ** 2
    }
    const correlation = dot / Math.sqrt(energy * base)
    if (correlation > score) {
      score = correlation
      atMs = shift * 10
    }
  }
  return { atMs, score: +score.toFixed(3) }
}

export async function verify(
  clip: Clip,
  point: { x: number; y: number },
  lines: Buffer[],
  time: { starts: number[]; clickMs: number },
  root: string,
) {
  const edge = 48
  const file = join(root, 'counter.gray')
  const check = spawnSync(
    ffmpeg!,
    [
      '-hide_banner',
      '-nostdin',
      '-threads',
      '2',
      '-filter_threads',
      '1',
      '-i',
      clip.path,
      '-map',
      '0:a:0',
      '-ar',
      '8000',
      '-ac',
      '1',
      '-f',
      's16le',
      'pipe:1',
      '-map',
      '0:v:0',
      '-vf',
      'fps=12,crop=48:48:' + (point.x - 24) + ':' + (point.y - 24) + ',format=gray',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      file,
      '-map',
      '0:v:0',
      '-vf',
      'fps=1/5',
      '-threads',
      '1',
      '-q:v',
      '2',
      '-frames:v',
      '2',
      join(root, 'sample-%d.jpg'),
    ],
    { windowsHide: true, maxBuffer: 2_000_000 },
  )
  const diagnostics = check.stderr.toString()
  assert.equal(check.status, 0, diagnostics)
  assert.match(diagnostics, /Video: vp[89].*1280x720/)
  assert.match(diagnostics, /Audio: opus/)
  await mkdir('artifacts/sample', { recursive: true })
  for (const n of [1, 2])
    await copyFile(join(root, 'sample-' + n + '.jpg'), 'artifacts/sample/frame-' + n + '.jpg')
  const recorded = envelope(check.stdout, 8000)
  const speech = lines.map((wav) =>
    locate(envelope(wav.subarray(wav.indexOf('data') + 8), wav.readUInt32LE(24)), recorded),
  )
  const offsets = speech.map((line, i) => line.atMs - time.starts[i])
  const expected = offsets[1] + time.clickMs
  const pixels = await readFile(file)
  const size = edge * edge
  let changedMs = -1
  const start = pixels.subarray(0, size)
  const end = pixels.subarray(-size)
  for (let base = 0; base < pixels.length; base += size) {
    let first = 0,
      last = 0
    for (let n = 0; n < size; n++) {
      first += Math.abs(pixels[base + n] - start[n])
      last += Math.abs(pixels[base + n] - end[n])
    }
    if (last < first && first > 8000) {
      changedMs = Math.round(((base / size) * 1000) / 12)
      break
    }
  }
  const report = {
    durationMs: clip.durationMs,
    sizeBytes: clip.sizeBytes,
    video: diagnostics.match(/Video: vp[89].*?1280x720/)?.[0],
    audio: diagnostics.match(/Audio: opus.*/)?.[0],
    speech,
    expectedClickMs: Math.round(expected),
    changedMs,
  }
  const reason = JSON.stringify(report)
  assert.ok(
    speech.every((line) => line.score > 0.8),
    reason,
  )
  assert.ok(Math.max(...offsets) - Math.min(...offsets) < 400, reason)
  assert.ok(Math.abs(changedMs - expected) < 550, reason)
  assert.ok(clip.durationMs >= 8000 && clip.durationMs <= 14000, reason)
  return report
}
