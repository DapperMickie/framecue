import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'
import { AgentServer } from '../src/main/agent-server'
import { parseAgentCommand, type AgentCommand } from '../src/shared/agent'

type Endpoint = { path: string; token: string }

async function setup(
  t: TestContext,
  run: (command: AgentCommand) => Promise<unknown> = async (command) => command,
) {
  const profile = await mkdtemp(join(tmpdir(), 'framecue-control-'))
  const file = join(profile, 'agent-endpoint.json')
  const server = new AgentServer(profile, run)
  t.after(async () => {
    server.disable()
    await unlink(file).catch(() => undefined)
    await rmdir(profile)
  })
  async function cli(...args: string[]) {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [resolve('scripts/framecue.mjs'), '--profile', profile, ...args],
      { windowsHide: true, timeout: 10_000 },
    )
    assert.equal(stderr, '')
    return JSON.parse(stdout)
  }
  async function endpoint(): Promise<Endpoint> {
    return JSON.parse(await readFile(file, 'utf8'))
  }
  return { server, profile, file, endpoint, cli }
}

async function exchange({ path }: Endpoint, raw: string) {
  const client = createConnection({ path })
  client.setTimeout(3000, () => client.destroy(new Error('Control response timeout')))
  try {
    client.write(raw + '\n')
    let reply = ''
    client.setEncoding('utf8')
    for await (const part of client) reply += part
    return JSON.parse(reply)
  } finally {
    client.destroy()
  }
}

function request(endpoint: Endpoint, command: unknown, session?: string) {
  return exchange(endpoint, JSON.stringify({ token: endpoint.token, command, session }))
}

test('invalid fields, unbounded text or geometry and unrelated actions never reach the recorder', () => {
  for (const input of [
    null,
    {},
    [],
    { action: 'stop', force: true },
    { action: 'send' },
    { action: 'start', window: ' ' },
    { action: 'start', window: 82 },
    { action: 'scene', index: 0.1 },
    { action: 'scene', index: 1, transition: 'blink' },
    { action: 'point', x: 2, y: 0.5 },
    { action: 'point', x: NaN, y: 0 },
    { action: 'text', x: 0.1, y: 0, text: ' '.repeat(2) },
    { action: 'text', x: 1, y: 0.3, text: 'x'.repeat(513) },
    { action: 'arrow', x: 0, y: 0, x2: 0, y2: 0 },
    { action: 'circle', x: 0.3, y: 0.1, x2: 0.3, y2: 0.5 },
    { action: 'box', x: 0, y: 0, x2: 1, y2: -0.1 },
  ]) {
    assert.throws(() => parseAgentCommand(input))
  }
})

test('the CLI uses an isolated opt-in profile, exact titles and one-based scene positions', async (t) => {
  const { server, file, cli, endpoint } = await setup(t)
  assert.equal(server.enabled, false)
  await assert.rejects(cli('status'), /unavailable/)
  await Promise.all([server.enable(), server.enable()])
  assert.equal(server.enabled, true)
  const { path } = await endpoint()
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal((await stat(path)).mode & 0o777, 0o600)
  }
  for (const action of ['status', 'windows', 'start', 'clear', 'stop'])
    assert.deepEqual(await cli(action), { action })
  const title = 'Browser · test & comparison'
  assert.deepEqual(await cli('start', '--window', title), { action: 'start', window: title })
  assert.deepEqual(await cli('scene', '3', 'fade'), { action: 'scene', index: 2, transition: 'fade' })
  assert.deepEqual(await cli('point', '.2', '0'), { action: 'point', x: 0.2, y: 0, text: '' })
  assert.deepEqual(await cli('text', '.8', '1', 'Check this'), {
    action: 'text',
    x: 0.8,
    y: 1,
    text: 'Check this',
  })
  for (const action of ['box', 'circle', 'arrow']) {
    assert.deepEqual(await cli(action, '0', '.1', '1', '.9'), { action, x: 0, y: 0.1, x2: 1, y2: 0.9 })
  }
  server.disable()
  assert.equal(server.enabled, false)
  await assert.rejects(stat(file), { code: 'ENOENT' })
  await assert.rejects(cli('status'), /unavailable/)
})

test('session replacement invalidates old clients and rejects malformed or oversized payloads', async (t) => {
  let count = 0
  const { server, endpoint } = await setup(t, async () => ++count)
  await server.enable()
  const prior = await endpoint()
  server.disable()
  await server.enable()
  const next = await endpoint()
  assert.notEqual(prior.path, next.path)
  assert.notEqual(prior.token, next.token)
  assert.match((await request({ ...next, token: prior.token }, { action: 'status' })).error, /denied/)
  assert.match((await exchange(next, '{bad}')).error, /Invalid/)
  assert.match((await exchange(next, 'a'.repeat(17000))).error, /too large/)
  assert.match((await request(next, { action: 'start', path: '/other' })).error, /Unexpected/)
  assert.equal(count, 0)
  assert.deepEqual(await request(next, { action: 'clear' }), { ok: true, result: 1 })
})

test('commands are serialized per session and errors omit stacks', async (t) => {
  let release!: () => void, started!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const { server, endpoint } = await setup(t, async (command) => {
    if (command.action === 'clear') {
      started()
      await gate
      return 'recording'
    }
    if (command.action === 'windows') return 'x'.repeat(2 * 1024 * 1024)
    throw new Error('Already stopped.')
  })
  await server.enable()
  const link = await endpoint()
  const key = '1'.repeat(64)
  const first = request(link, { action: 'clear' }, key)
  await ready
  try {
    assert.match((await request(link, { action: 'stop' }, key)).error, /in progress/)
    assert.match((await request(link, { action: 'stop' }, '2'.repeat(64))).error, /Already stopped/)
  } finally {
    release()
  }
  assert.deepEqual(await first, { ok: true, result: 'recording' })
  assert.deepEqual(await request(link, { action: 'stop' }), { ok: false, error: 'Already stopped.' })
  assert.match((await request(link, { action: 'windows' })).error, /too large/)
})

test('disable during startup cannot publish a stale endpoint or remove another session', async (t) => {
  const { server, profile, file } = await setup(t)
  const attempt = server.enable()
  server.disable()
  await attempt
  assert.deepEqual(await readdir(profile), [])
  await server.enable()
  await writeFile(file, '{"token":"replacement"}')
  server.disable()
  assert.equal(await readFile(file, 'utf8'), '{"token":"replacement"}')
})

test('pixel boxes use the recording size and leave space around text', async (t) => {
  const { server, cli } = await setup(t, async (command) =>
    command.action === 'status' ? { width: 1216, height: 788 } : command,
  )
  await server.enable()
  assert.deepEqual(await cli('box-px', '561', '302', '664', '316'), {
    action: 'box',
    x: 552 / 1216,
    y: 293 / 788,
    x2: 673 / 1216,
    y2: 325 / 788,
  })
  assert.deepEqual(await cli('box-px', '2', '3', '1215', '787', '10'), {
    action: 'box',
    x: 0,
    y: 0,
    x2: 1,
    y2: 1,
  })
  await assert.rejects(cli('box-px', '1', '2', '1220', '20'), /inside/)
  await assert.rejects(cli('box-px', '1', '2', '20', '3', '-1'), /padding/)
})
