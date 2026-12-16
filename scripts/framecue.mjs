#!/usr/bin/env node
import { lstatSync, readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const usage = [
  'node scripts/framecue.mjs [--profile <directory>] [--session <key>] <command>',
  'start returns a private session key. Use --session <key> or FRAMECUE_SESSION for all edits and stop.',
  'status | windows | stop | clear',
  'start [--window <exact title or ID>]',
  'scene <number starting at 1> [cut|fade|slide]',
  'point <x> <y> [label]',
  'text <x> <y> <label>',
  'box-px <left> <top> <right> <bottom> [padding]  (recorded frame pixels)',
  'box|circle|arrow <x> <y> <x2> <y2>',
  'Coordinates run from 0 to 1, with (0,0) at the top left.',
].join('\n')

function defaultProfile() {
  const home = homedir()
  if (process.platform === 'win32')
    return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Framecue')
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'Framecue')
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'Framecue')
}

function coordinate(raw) {
  const value = Number(raw)
  if (!raw?.trim() || !Number.isFinite(value) || value < 0 || value > 1)
    throw new Error('Use coordinates between 0 and 1.')
  return value
}

function pixelBox(args, { width, height }) {
  if (!(width > 0 && height > 0))
    throw new Error('Start a recording and use its session before drawing.')
  const [left, top, right, bottom, padding = Math.ceil(Math.max(6, Math.min(width, height) / 90))] =
    args.map(Number)
  if (
    args.length < 4 ||
    args.length > 5 ||
    args.some((v) => !v.trim() || !Number.isFinite(Number(v))) ||
    left < 0 ||
    top < 0 ||
    right > width ||
    bottom > height ||
    left >= right ||
    top >= bottom ||
    padding < 0
  )
    throw new Error(
      'Use left top right bottom inside the ' +
        width +
        ' × ' +
        height +
        ' recording and nonnegative padding.',
    )
  return {
    action: 'box',
    x: Math.max(0, left - padding) / width,
    y: Math.max(0, top - padding) / height,
    x2: Math.min(width, right + padding) / width,
    y2: Math.min(height, bottom + padding) / height,
  }
}

function commandFor([action, ...args]) {
  const [a, b, c, d] = args
  switch (action) {
    case 'status':
    case 'stop':
    case 'windows':
    case 'clear':
      if (!args.length) return { action }
      break
    case 'start':
      if (!args.length) return { action }
      if (args.length === 2 && a === '--window' && b.trim()) return { action, window: b }
      break
    case 'scene':
      if (
        args.length <= 2 &&
        Number.isSafeInteger(Number(a)) &&
        Number(a) > 0 &&
        (!b || ['cut', 'fade', 'slide'].includes(b))
      )
        return { action, index: Number(a) - 1, transition: b }
      break
    case 'point':
    case 'text':
      if (args.length >= 2 && (action === 'point' || c))
        return { action, x: coordinate(a), y: coordinate(b), text: args.slice(2).join(' ') }
      break
    case 'box':
    case 'circle':
    case 'arrow':
      if (args.length === 4)
        return { action, x: coordinate(a), y: coordinate(b), x2: coordinate(c), y2: coordinate(d) }
      break
  }
  throw new Error(usage)
}

function endpoint(profile) {
  const file = join(profile, 'agent-endpoint.json')
  try {
    const stat = lstatSync(file)
    if (
      !stat.isFile() ||
      stat.size > 4096 ||
      (process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077))
    )
      throw new Error()
    const { path, token } = JSON.parse(readFileSync(file, 'utf8'))
    const local =
      process.platform === 'win32'
        ? /^\\\\\.\\pipe\\framecue-[a-f0-9]{48}$/
        : /^\/tmp\/framecue-[A-Za-z0-9_-]{6}\/control\.sock$/
    if (!local.test(path) || !/^[a-f0-9]{64}$/.test(token)) throw new Error()
    return { path, token }
  } catch {
    throw new Error(
      'Framecue agent control is unavailable. Open Framecue and enable agent control for this profile.',
    )
  }
}

async function invoke({ path, token }, command, session) {
  const data = JSON.stringify({ token, command, session }) + '\n'
  if (Buffer.byteLength(data) > 16384) throw new Error('Framecue command too large.')
  const socket = createConnection({ path })
  socket.setTimeout(90_000, () =>
    socket.destroy(new Error('Framecue timed out. Check status before trying again.')),
  )
  try {
    socket.write(data)
    const chunks = []
    let size = 0
    for await (const chunk of socket) {
      size += chunk.length
      if (size > 2 * 1024 * 1024 + 1) throw new Error('Framecue response too large.')
      chunks.push(chunk)
    }
    if (!size) throw new Error('Framecue disconnected. Check status before trying again.')
    const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!reply.ok) throw new Error(reply.error || 'Framecue command failed.')
    return reply.result
  } catch (error) {
    if (error.code)
      throw new Error('Cannot reach Framecue. Check the profile and agent control setting.')
    throw error
  } finally {
    socket.destroy()
  }
}

try {
  const args = process.argv.slice(2)
  let profile = defaultProfile()
  if (args[0] === '--profile') {
    if (!args[1]?.trim()) throw new Error(usage)
    profile = resolve(args[1])
    args.splice(0, 2)
  }
  let session = process.env.FRAMECUE_SESSION
  if (args[0] === '--session') {
    session = args[1]
    if (!session) throw new Error(usage)
    args.splice(0, 2)
  }
  if (args[0] === '--help' || args[0] === '-h') console.log(usage)
  else {
    const command =
      args[0] === 'box-px'
        ? pixelBox(args.slice(1), await invoke(endpoint(profile), { action: 'status' }, session))
        : commandFor(args)
    console.log(
      JSON.stringify(
        await invoke(endpoint(profile), command, command.action === 'start' ? undefined : session),
      ),
    )
  }
} catch (error) {
  console.error(JSON.stringify({ error: error.message }))
  process.exitCode = 1
}
