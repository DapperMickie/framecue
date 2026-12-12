import assert from 'node:assert/strict'
import { once } from 'node:events'
import { watch } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { desktopThreadLink, T3Client } from '../src/main/t3'
import { mockT3, writeMockLauncher } from './fixtures/cli'

// These tests run a separate process, including a real .cmd wrapper on Windows.
// Neither the real T3 CLI nor a real project database can be selected here.
const script = `
const fs = require('node:fs')
const path = require('node:path')
const home = process.env.T3CODE_HOME
const args = process.argv.slice(2)
const input = fs.readFileSync(0, 'utf8')
const { reply, bad, error, hold } = JSON.parse(fs.readFileSync(path.join(home, 'responses.json'), 'utf8'))[args[1]]
fs.appendFileSync(path.join(home, 'calls.jsonl'), JSON.stringify({ args, input, cwd: process.cwd() }) + '\\n')
if (hold) {
  const timer = setTimeout(() => process.exit(1), 7000)
  const release = path.join(home, 'release')
  const watcher = fs.watch(home, check)
  function check() {
    if (fs.existsSync(release)) {
      watcher.close()
      clearTimeout(timer)
      process.stdout.write(JSON.stringify(reply))
    }
  }
  check()
} else if (error) {
  process.stderr.write(error)
  process.exitCode = 1
} else {
  process.stdout.write(bad || JSON.stringify(reply))
}
`
const existing = { kind: 'existing', projectId: 'p-main', threadId: 't-main' } as const
const create = { kind: 'new', projectId: 'p-main', title: 'Reproduce playback issue' } as const
const row = { threadId: 't-main', title: 'Video review', projectId: 'p-main', model: 'gpt-6.3-astra' }
const link = 'https://app.t3.codes/threads/local/t-main'

async function fixture(t: TestContext, catalog: 'current' | 'legacy' | 'none' = 'current') {
  const home = await mkdtemp(join(tmpdir(), 'Framecue T3 & (100%)! '))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
  const data = join(home, 'userdata')
  const folder = join(home, 'A & B — test')
  const cliPath = await writeMockLauncher(home, script)
  const options = { baseDir: home, cliPath }
  await Promise.all([mkdir(data), mkdir(folder)])
  if (catalog !== 'none') {
    const db = new DatabaseSync(join(data, catalog === 'current' ? 'statev2.sqlite' : 'state.sqlite'))
    try {
      db.exec(
        'CREATE TABLE projection_projects (project_id TEXT, title TEXT, workspace_root TEXT, updated_at TEXT, deleted_at TEXT)',
      )
      const insert = db.prepare('INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?)')
      insert.run('p-main', 'Demo', folder, '2026-01-01', null)
      insert.run('p-recent', 'Recent', home, '2026-02-01', null)
      insert.run('p-gone', 'Deleted', home, '2026-03-01', '2026-03-02')
      insert.run('--help', 'Option injection', home, '2026-04-01', null)
      if (catalog === 'current') {
        db.exec(
          "ALTER TABLE projection_projects ADD COLUMN archived_at TEXT; INSERT INTO projection_projects (project_id, title, workspace_root, archived_at) VALUES ('old', 'Archived', '.', '2026-01-01')",
        )
      }
    } finally {
      db.close()
    }
  }
  const configure = async (replies: Record<string, unknown> = {}) => {
    await writeFile(
      join(home, 'responses.json'),
      JSON.stringify({
        list: { reply: [row] },
        send: { reply: { threadId: 't-main', delivery: 'queued', runId: 'r', link } },
        start: { reply: { projectId: 'p-main', threadId: 't-new', runId: 'r' } },
        ...replies,
      }),
    )
  }
  await configure()
  await writeFile(join(home, 'calls.jsonl'), '')
  const calls = async (): Promise<{ args: string[]; input: string; cwd: string }[]> =>
    (await readFile(join(home, 'calls.jsonl'), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  return { home, data, folder, options, client: new T3Client(options), configure, calls }
}

for (const schema of ['current', 'legacy'] as const) {
  test(
    'reads active ' + schema + ' projects and prioritizes the selected folder without duplicates',
    async (t) => {
      const { client, folder, options, home, calls } = await fixture(t, schema)
      const main = { id: 'p-main', name: 'Demo', path: folder }
      const recent = { id: 'p-recent', name: 'Recent', path: home }
      assert.deepEqual(await client.projects(), [recent, main])
      assert.deepEqual(await new T3Client({ ...options, projectDir: folder }).projects(), [main, recent])
      assert.deepEqual(await calls(), [])
    },
  )
}

test('discovers the launcher beside a selected profile and filters thread metadata', async (t) => {
  const { home, calls, configure } = await fixture(t)
  await configure({
    list: {
      reply: [
        { ...row, status: 'running', updatedAt: '2026-01-01' },
        { ...row, threadId: 't-wait', waitingForInput: true },
        { ...row, threadId: 't-pending', pendingRequestCount: 1 },
        { ...row, threadId: 't-child', relationshipToParent: 'subagent' },
        { ...row, threadId: 't-old', archivedAt: '2026' },
        { ...row, threadId: 't-other', projectId: 'p-recent' },
        { ...row, threadId: '-bad-arg' },
        null,
      ],
    },
  })
  const threads = await new T3Client({ baseDir: home }).threads('p-main')
  assert.deepEqual(
    threads.map((x) => [x.id, x.status]),
    [
      ['t-main', 'running'],
      ['t-wait', 'waiting'],
      ['t-pending', 'waiting'],
    ],
  )
  assert.equal(threads[0].model, 'gpt-6.3-astra')
  assert.deepEqual((await calls())[0].args, ['thread', 'list', '--project', 'p-main', '--json'])
})

test('selected folder works without a catalog and never enters a shell argument', async (t) => {
  const { folder, options, calls, client } = await fixture(t, 'none')
  await assert.rejects(client.projects(), /project folder/)
  const manual = new T3Client({ ...options, projectDir: folder })
  const [picked] = await manual.projects()
  assert.deepEqual(picked, { id: picked.id, name: basename(folder), path: folder })
  assert.equal((await manual.threads(picked.id))[0].id, row.threadId)
  await manual.send({ ...create, projectId: picked.id }, 'Review')
  const [list, start] = await calls()
  assert.equal(await realpath(list.cwd), await realpath(folder))
  assert.equal(await realpath(start.cwd), await realpath(folder))
  assert.equal(list.args[3], '.')
  assert.equal(start.args[2], '.')
})

test('hands exact multiline prompts to stdin and preserves existing thread settings', async (t) => {
  const { client, calls } = await fixture(t)
  const prompt =
    'Watch "C:\\work & 100%\\film.webm"\n%PATH% !USER! ^ & | < > 🔉 \r\n' + 'x'.repeat(35_000)
  assert.deepEqual(await client.send(existing, prompt), {
    threadId: 't-main',
    status: 'queued',
    link,
    title: row.title,
    model: row.model,
  })
  const [list, send] = await calls()
  assert.equal(list.args[1], 'list')
  assert.equal(list.input, '')
  assert.deepEqual(send.args, ['thread', 'send', 't-main', '-', '--json'])
  assert.equal(send.input, prompt)
})

test('creates a new thread with Astra only when selected, and uses a safe one-line title', async (t) => {
  const { client, calls } = await fixture(t)
  const model = 'gpt-6.3-astra'
  assert.deepEqual(
    await client.send({ ...create, model, title: '--Title "demo" & 100% (今日)!\n' }, 'One'),
    { threadId: 't-new', status: 'started', title: 'Title demo 100 今日', model },
  )
  assert.deepEqual(await client.send(create, 'Two'), {
    threadId: 't-new',
    status: 'started',
    title: create.title,
  })
  const [astra, defaults] = await calls()
  assert.deepEqual(astra.args, [
    'thread',
    'start',
    'p-main',
    '-',
    '--title',
    'Title demo 100 今日',
    '--json',
    '--provider',
    'codex',
    '--model',
    model,
  ])
  assert.equal(astra.input, 'One')
  assert.deepEqual(defaults.args, ['thread', 'start', 'p-main', '-', '--title', create.title, '--json'])
  assert.equal(defaults.input, 'Two')
})

test('passes provider-specific model options as separate repeated CLI flags, including explicit false', async (t) => {
  const { client, calls } = await fixture(t)
  await client.send(
    {
      ...create,
      provider: 'codex',
      model: 'gpt-6.3-astra',
      options: { reasoningEffort: 'persistent', serviceTier: 'priority' },
    },
    'One',
  )
  await client.send(
    {
      ...create,
      provider: 'claudeAgent',
      model: 'claude-opus-4-7',
      options: { effort: 'high', ultracode: false, fastMode: true },
    },
    'Two',
  )
  await client.send(
    {
      ...create,
      provider: 'custom:local',
      model: 'vendor/model:variant',
    },
    'Three',
  )
  const [codex, claude, custom] = await calls()
  assert.deepEqual(codex.args.slice(7), [
    '--provider',
    'codex',
    '--model',
    'gpt-6.3-astra',
    '--option',
    'reasoningEffort=persistent',
    '--option',
    'serviceTier=priority',
  ])
  assert.deepEqual(claude.args.slice(7), [
    '--provider',
    'claudeAgent',
    '--model',
    'claude-opus-4-7',
    '--option',
    'effort=high',
    '--option',
    'ultracode=false',
    '--option',
    'fastMode=true',
  ])
  assert.deepEqual(custom.args.slice(7), [
    '--provider',
    'custom:local',
    '--model',
    'vendor/model:variant',
  ])
  assert.deepEqual([codex.input, claude.input, custom.input], ['One', 'Two', 'Three'])
})

test('rejects incomplete or unsafe model options before launching a CLI process', async (t) => {
  const { client, calls } = await fixture(t)
  const target = { ...create, model: 'gpt-6.3-astra' }
  await assert.rejects(client.send({ ...create, provider: 'codex' }, 'One'), /Choose a model/)
  await assert.rejects(client.send({ ...create, options: { effort: 'high' } }, 'Two'), /Choose a model/)
  for (const provider of ['--help', 'codex & echo', 'local%PATH%', '']) {
    await assert.rejects(client.send({ ...target, provider }, 'Three'), /provider/)
  }
  for (const options of [
    { '--worktree': 'x' },
    { 'effort=x': 'y' },
    { effort: 'high\n--wait' },
    { effort: 'low & echo' },
    { effort: '%PATH%' },
    { effort: '--help' },
    { constructor: 'high' },
    { effort: 42 },
    { fastMode: {} },
    [],
    null,
    Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['k' + i, true])),
  ]) {
    await assert.rejects(client.send({ ...target, options: options as never }, 'Four'), /model options/)
  }
  assert.deepEqual(await calls(), [])
})

test('does not send to a missing, cross-project or waiting thread, even if the state changed', async (t) => {
  const { client, configure, calls } = await fixture(t)
  assert.equal((await client.threads('p-main')).length, 1)
  await configure({ list: { reply: [{ ...row, waitingForInput: true }] } })
  await assert.rejects(client.send(existing, 'A'), /pending question/)
  await assert.rejects(client.send({ ...existing, threadId: 'fake' }, 'B'), /existing thread/)
  await assert.rejects(client.send({ ...existing, projectId: 'p-recent' }, 'C'), /existing thread/)
  assert.ok((await calls()).every((call) => call.args[1] === 'list' && call.input === ''))
})

test('rejects unknown projects, invalid models, empty prompts and network destinations', async (t) => {
  const { client, data, calls } = await fixture(t)
  await assert.rejects(client.send({ ...create, projectId: '--help' }, 'A'), /local T3 Code profile/)
  await assert.rejects(client.send({ ...create, model: '--option' }, 'A'), /Codex model/)
  await assert.rejects(client.send({ ...create, model: 'a & b' }, 'A'), /Codex model/)
  await assert.rejects(client.send(create, '  '), /prompt/)
  await writeFile(join(data, 'server-runtime.json'), JSON.stringify({ origin: 'https://example.org' }))
  await assert.rejects(client.send(create, 'A'), /local server/)
  assert.deepEqual(await calls(), [])
})

test('withholds untrusted links and never retries an ambiguous delivery', async (t) => {
  const { client, calls, configure } = await fixture(t)
  await configure({ send: { reply: { threadId: 't-main', delivery: 'started', link: 'file:///bad' } } })
  const result = await client.send(existing, 'A')
  assert.equal(result.link, undefined)
  await configure({ start: { bad: 'invalid' } })
  await assert.rejects(client.send(create, 'B'), /before retrying/)
  await configure({
    start: { reply: { projectId: 'p-recent', threadId: 'unexpected', runId: 'other' } },
  })
  await assert.rejects(client.send(create, 'C'), /before retrying/)
  assert.deepEqual(
    (await calls()).map((call) => call.args[1]),
    ['list', 'send', 'start', 'start'],
  )
})

test('keeps diagnostic text private and suggests fixes for a stopped server or missing CLI', async (t) => {
  const { client, options, home, configure } = await fixture(t)
  await configure({ list: { error: 'No running T3 Code server uses SOME_PRIVATE_TEXT.' } })
  await assert.rejects(client.threads('p-main'), (e: Error) => {
    assert.match(e.message, /Open T3 Code/)
    assert.doesNotMatch(e.message, /PRIVATE/)
    return true
  })
  const missing = new T3Client({ ...options, cliPath: join(home, 'missing_cli') })
  await assert.rejects(missing.projects(), /CLI not found/)
})

test('builds the native thread link for a new conversation and refuses unrelated routes', async (t) => {
  const { client, data, configure } = await fixture(t)
  await writeFile(join(data, 'environment-id'), 'machine-1\n')
  await configure({ start: { reply: { projectId: 'p-main', threadId: 'mcp:1', runId: 'run:1' } } })
  const sent = await client.send(create, 'A')
  assert.equal(sent.link, 'https://app.t3.codes/threads/machine-1/mcp%3A1')
  assert.equal(desktopThreadLink(sent.link), 't3code://threads/machine-1/mcp%3A1')
  assert.equal(desktopThreadLink(link), 't3code://threads/local/t-main')
  for (const unsafe of [
    link + '?prompt=surprise',
    link + '#fragment',
    link + '/extra',
    link + '%2F',
    link.replace('/local/', '/%2E%2E/'),
    link.replace('app.t3.codes', 'example.com'),
    link.replace('threads', 'new'),
    link + '%',
    'file:///local',
    undefined,
  ])
    assert.equal(desktopThreadLink(unsafe), undefined)
})

test('isolated studio fixture records a new thread and routes the next clip to it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'Framecue integration '))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const { env, messages } = await mockT3(root)
  const client = new T3Client({ baseDir: env.T3CODE_HOME, cliPath: env.T3CODE_CLI_PATH })
  const [project] = await client.projects()
  assert.equal(project.name, 'Studio sandbox')
  assert.equal((await client.threads(project.id))[0].title, 'Playback issue')
  const first = await client.send({ ...create, model: 'gpt-6.3-astra' }, 'One')
  assert.equal(first.link, 'https://app.t3.codes/threads/mock-env/t-new')
  const next = await client.send({ ...existing, threadId: first.threadId }, 'Two')
  assert.equal(next.threadId, first.threadId)
  assert.deepEqual(
    (await messages()).map(({ args, message }) => [args[1], args[2], message]),
    [
      ['start', 'p-main', 'One'],
      ['send', 't-new', 'Two'],
    ],
  )
})

for (const command of ['list', 'start'] as const) {
  test(
    'abort while the ' + command + ' process is running respects the dispatch boundary',
    async (t) => {
      const { client, home, configure, calls } = await fixture(t)
      const controller = new AbortController()
      await configure({
        list: { hold: true, reply: [row] },
        start: { hold: true, reply: { projectId: 'p-main', threadId: 't-new', runId: 'r' } },
      })
      const watcher = watch(join(home, 'calls.jsonl'))
      const invoked = once(watcher, 'change', { signal: AbortSignal.timeout(6000) })
      const pending = client.send(command === 'list' ? existing : create, 'A', controller.signal)
      try {
        await invoked
        controller.abort()
      } finally {
        watcher.close()
        await writeFile(join(home, 'release'), '')
      }
      if (command === 'list') await assert.rejects(pending, { name: 'AbortError' })
      else assert.equal((await pending).threadId, 't-new')
      assert.deepEqual(
        (await calls()).map((call) => call.args[1]),
        [command],
      )
      await assert.rejects(client.send(create, 'B', controller.signal), { name: 'AbortError' })
      assert.equal((await calls()).length, 1)
    },
  )
}
