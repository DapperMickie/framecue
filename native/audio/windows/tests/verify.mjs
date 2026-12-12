// Run via build.ps1 -Verify. No capture request ever targets a process from
// enumeration. All IDs come directly from our own synthetic source launches.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import ffmpeg from 'ffmpeg-static'

const helper = resolve(import.meta.dirname, '../../out/win32-x64/framecue-audio.exe')
const tone = resolve(import.meta.dirname, '../.tools/framecue-tone.exe')
const children = new Set()

function launch(path, args) {
  const child = spawn(path, args, { windowsHide: true, stdio: 'pipe' })
  children.add(child)
  const result = { child, stdout: [], size: 0, errors: '', exited: false, code: null }
  child.stdout.on('data', (data) => {
    if (result.size < 2_000_000) result.stdout.push(data)
    result.size += data.length
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    result.errors += chunk
  })
  child.once('exit', (code) => {
    result.exited = true
    result.code = code
    children.delete(child)
  })
  return result
}

async function until(proc, condition, message, timeout = 10000) {
  const end = Date.now() + timeout
  while (!condition()) {
    if (proc.exited || Date.now() > end) {
      throw new Error(message + ' (exit ' + proc.code + ') ' + proc.errors)
    }
    await delay(20)
  }
}

async function startTone(mode) {
  const proc = launch(tone, [mode])
  await until(proc, () => proc.size > 0, 'Unable to render a quiet test tone on the default output')
  const sessionId = Number(Buffer.concat(proc.stdout).toString('ascii').trim())
  assert.ok(Number.isInteger(sessionId) && sessionId > 0)
  return { ...proc, proc, sessionId, pid: proc.child.pid }
}

async function listen(source, key = 'framecue-tone.exe') {
  assert.ok(!source.proc.exited && children.has(source.child))
  const proc = launch(helper, ['capture', String(source.pid), ...(key ? [key] : [])])
  await until(proc, () => proc.errors.includes('\n'), 'Activation timed out', 15000)
  assert.equal(proc.errors, 'READY\n')
  return proc
}

function magnitude(pcm, hz, channel) {
  const samples = 4800
  let sum = 0,
    blocks = 0
  for (let base = 0; base + samples * 4 <= pcm.length; base += samples * 4) {
    let a = 0,
      b = 0
    for (let i = 0; i < samples; i++) {
      const v = pcm.readInt16LE(base + 4 * i + channel * 2)
      const phase = i * ((2 * Math.PI * hz) / 48000)
      a += v * Math.cos(phase)
      b += v * Math.sin(phase)
    }
    sum += (2 * Math.hypot(a, b)) / samples
    blocks++
  }
  return sum / blocks
}

function verifyTone(pcm, wanted, unwanted) {
  for (const channel of [0, 1]) {
    const signal = magnitude(pcm, wanted, channel)
    const leakage = magnitude(pcm, unwanted, channel)
    console.log(
      wanted +
        ' Hz, channel ' +
        channel +
        ', peak ' +
        signal.toFixed(2) +
        ', other ' +
        leakage.toFixed(2),
    )
    assert.ok(signal > 1, 'Expected application tone is missing')
    assert.ok(leakage < signal * 0.1, 'Another process was audible')
  }
}

function opusRoundTrip(pcm) {
  const run = (input, args) =>
    execFileSync(ffmpeg, ['-v', 'error', '-nostdin', ...args], {
      input,
      windowsHide: true,
      maxBuffer: 3_000_000,
    })
  const format = ['-ar', '48000', '-ac', '2', '-f', 's16le']
  const encoded = run(pcm, [
    ...format,
    '-i',
    'pipe:0',
    '-c:a',
    'libopus',
    '-b:a',
    '96k',
    '-f',
    'webm',
    'pipe:1',
  ])
  return run(encoded, ['-i', 'pipe:0', ...format, 'pipe:1'])
}

try {
  const [a, b] = await Promise.all([startTone('tree'), startTone('other')])
  assert.notEqual(a.sessionId, a.pid)
  assert.equal(b.sessionId, b.pid)
  await delay(280)
  const list = JSON.parse(execFileSync(helper, ['list'], { windowsHide: true, encoding: 'utf8' }))
  for (const source of [a, b]) {
    const programs = list.filter((entry) => entry.id === String(source.pid))
    assert.equal(programs.length, 1, 'Expected a single entry for the synthetic process tree')
    assert.equal(programs[0].key, 'framecue-tone.exe')
    assert.ok(programs[0].name)
  }
  assert.ok(!list.some((entry) => entry.id === String(a.sessionId)), 'Child session was listed twice')
  const wrong = launch(helper, ['capture', String(b.pid), 'different.exe'])
  await until(wrong, () => wrong.exited, 'Incorrect identity was accepted')
  assert.notEqual(wrong.code, 0)
  assert.equal(wrong.size, 0)
  assert.ok(!wrong.errors.includes('READY'))
  const [left, right] = await Promise.all([listen(a), listen(b, '')])
  await Promise.all([left, right].map((proc) => until(proc, () => proc.size >= 48000 * 4, 'No PCM')))
  const tree = Buffer.concat(left.stdout).subarray(0, 48000 * 4)
  const other = Buffer.concat(right.stdout).subarray(0, 48000 * 4)
  verifyTone(tree, 710, 1790)
  verifyTone(other, 1790, 710)
  left.child.stdin.end()
  right.child.stdout.destroy()
  await Promise.all(
    [left, right].map(async (proc) => {
      await until(proc, () => proc.exited, 'Pipe shutdown stalled', 1800)
      assert.equal(proc.code, 0)
    }),
  )
  const blocked = await listen(a)
  blocked.child.stdout.pause()
  await delay(900)
  blocked.child.stdin.end()
  await until(blocked, () => blocked.exited, 'Blocked writer did not stop', 1800)
  blocked.child.stdout.resume()
  assert.equal(blocked.code, 0)
  const closing = await listen(b)
  b.child.stdin.end()
  await until(closing, () => closing.exited, 'Application exit did not stop capture', 2500)
  assert.notEqual(closing.code, 0)
  a.child.stdin.end()
  console.log('After a stereo WebM/Opus round trip at 96 kb/s')
  verifyTone(opusRoundTrip(tree), 710, 1790)
  verifyTone(opusRoundTrip(other), 1790, 710)
  console.log('Verified process grouping, identity, isolated stereo PCM, host disconnects and app exit.')
} finally {
  for (const child of children) child.stdin.end()
  await delay(250)
  for (const child of children) child.kill()
}
