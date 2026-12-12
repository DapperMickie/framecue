import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { SendHistory } from '../src/main/history'
import { T3Client } from '../src/main/t3'
import { launcherName, locateCli, runCli } from '../src/main/t3/cli'
import {
  argumentPreview,
  commandArgs,
  defaultCommands,
  normalizedCommands,
} from '../src/shared/commands'
import { writeMockLauncher } from './fixtures/cli'

const windows = process.platform === 'win32'
const templates = {
  projects: 'workspaces --format="named json"',
  list: "sessions --in={project} --group 'Framecue tests'",
  start: 'compose {modelFlags} --name="{title}" --in {project} --stdin -',
  send: 'publish --to={thread} --workspace {project} --stdin -',
}
const target = { kind: 'new', projectId: 'p-main', title: 'Review clip {thread}' } as const
const prompt = '  Review "C:\\work & 100%\\clip.webm"\r\n\n%PATH% !x! ^ | & < > {title} — 🎙️\n'

// The renamed executable speaks only this fixture's command dialect. Responses,
// invocations and history belong to a fresh profile with no T3 database.
const script = `
const fs = require('node:fs')
const path = require('node:path')
const home = path.dirname(__dirname)
require('node:assert/strict').equal(fs.realpathSync(home), fs.realpathSync(process.env.T3CODE_HOME))
const args = process.argv.slice(2)
const input = fs.readFileSync(0, 'utf8')
fs.appendFileSync(path.join(home, 'calls.jsonl'), JSON.stringify({ args, input }) + '\\n')
const replies = JSON.parse(fs.readFileSync(path.join(home, 'replies.json'), 'utf8'))
process.stdout.write(JSON.stringify(replies[args[0]]))
`

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'Framecue commands (100%) & test! '))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
  const original = await writeMockLauncher(home, script)
  const cliPath = join(dirname(original), 'My local wrapper' + (windows ? '.cmd' : ''))
  await rename(original, cliPath)
  const options = { baseDir: home, cliPath, commands: templates, projectDir: home }
  const replies = {
    workspaces: {
      projects: [
        { id: 'p-other', name: 'Another project' },
        { projectId: 'p-main', title: 'Studio', workspaceRoot: home },
        { id: 'p-main', name: 'Duplicate' },
        { id: 'p-old', name: 'Archived', archivedAt: '2026-01-01' },
        { id: '--help', name: 'Invalid' },
      ],
    },
    sessions: {
      threads: [
        { projectId: 'p-main', threadId: 't-main', title: 'Bug report', model: 'review:local' },
        { projectId: 'p-other', threadId: 't-wrong', title: 'Other project' },
      ],
    },
    compose: { projectId: 'p-main', threadId: 't-new', runId: 'run' },
    publish: { threadId: 't-main', delivery: 'queued' },
  }
  const configure = (overrides = {}) =>
    writeFile(join(home, 'replies.json'), JSON.stringify({ ...replies, ...overrides }))
  await configure()
  const log = join(home, 'calls.jsonl')
  await writeFile(log, '')
  const calls = async (): Promise<{ args: string[]; input: string }[]> =>
    (await readFile(log, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  return { home, options, client: new T3Client(options), calls, configure }
}

test('a renamed launcher can check the profile and list projects without SQLite or a send', async (t) => {
  const { home, options, client, calls, configure } = await fixture(t)
  assert.deepEqual(await client.projects(), [
    { id: 'p-main', name: 'Studio', path: home },
    { id: 'p-other', name: 'Another project' },
  ])
  assert.deepEqual(await client.check(), {
    home,
    path: options.cliPath,
    projects: 2,
    project: 'Studio',
    threads: 1,
  })
  const history = await calls()
  assert.deepEqual(history.at(-1), {
    args: ['sessions', '--in=p-main', '--group', 'Framecue tests'],
    input: '',
  })
  for (const call of history.slice(0, -1))
    assert.deepEqual(call, { args: ['workspaces', '--format=named json'], input: '' })
  await configure({ workspaces: [{ id: 'p-single', name: 'Single' }] })
  assert.deepEqual(await client.projects(), [{ id: 'p-single', name: 'Single' }])
  await configure({ workspaces: { projects: 'not an array' } })
  await assert.rejects(client.projects(), /array of projects/)
  await configure({ workspaces: [{ projectId: '--help', name: 'Invalid' }] })
  await assert.rejects(client.send(target, prompt), /projectId and name/)
  assert.ok((await calls()).every((call) => !call.input))
})

test('custom subcommands expand model options in place and preserve prompt bytes only on stdin', async (t) => {
  const { client, calls, options } = await fixture(t)
  const model = 'gpt-6.3-astra'
  const created = await client.send(
    {
      ...target,
      provider: 'codex',
      model,
      options: { reasoningEffort: 'high', serviceTier: 'priority' },
    },
    prompt,
  )
  assert.deepEqual(created, { threadId: 't-new', title: target.title, model, status: 'started' })
  const existing = { kind: 'existing', projectId: target.projectId, threadId: 't-main' } as const
  assert.deepEqual(await client.send(existing, prompt), {
    threadId: 't-main',
    status: 'queued',
    title: 'Bug report',
    model: 'review:local',
  })
  await assert.rejects(client.send({ ...existing, threadId: 't-wrong' }, prompt), /existing thread/)
  const defaults = new T3Client({
    ...options,
    commands: { ...templates, start: 'compose --in {project} -' },
  })
  await assert.rejects(defaults.send({ ...target, model }, prompt), /modelFlags/)
  assert.equal((await defaults.send(target, prompt)).model, undefined)
  const history = await calls()
  assert.deepEqual(
    history.filter((call) => call.input),
    [
      {
        args: [
          'compose',
          '--provider',
          'codex',
          '--model',
          model,
          '--option',
          'reasoningEffort=high',
          '--option',
          'serviceTier=priority',
          '--name=Review clip {thread}',
          '--in',
          'p-main',
          '--stdin',
          '-',
        ],
        input: prompt,
      },
      { args: ['publish', '--to=t-main', '--workspace', 'p-main', '--stdin', '-'], input: prompt },
      { args: ['compose', '--in', 'p-main', '-'], input: prompt },
    ],
  )
  const send = history.findIndex((call) => call.args[0] === 'publish')
  assert.equal(history[send - 1].args[0], 'sessions')
})

test('a custom launcher name resolves from PATH with spaces and Windows extensions', async (t) => {
  const { home, options, calls } = await fixture(t)
  const dir = join(home, 'other tools')
  await mkdir(dir)
  const name = 'framecue-test-' + randomUUID()
  const path = join(dir, name + (windows ? '.cmd' : ''))
  await rename(options.cliPath, path)
  if (windows) await copyFile(join(home, 'bin', 'mock.cjs'), join(dir, 'mock.cjs'))
  const prior = process.env.PATH
  try {
    process.env.PATH = [dir, prior].filter(Boolean).join(delimiter)
    const config = { ...options, cliPath: name }
    assert.deepEqual(await locateCli(config), { home, path })
    assert.equal((await new T3Client(config).projects())[0].id, 'p-main')
    assert.equal((await calls()).length, 1)
  } finally {
    if (prior === undefined) delete process.env.PATH
    else process.env.PATH = prior
  }
})

test('validation rejects unknown, malformed or missing placeholders and unsupported shell syntax', () => {
  assert.equal(normalizedCommands(defaultCommands), undefined)
  assert.deepEqual(normalizedCommands({ ...defaultCommands, list: '  ' + templates.list + '   ' }), {
    list: templates.list,
  })
  assert.deepEqual(commandArgs('start', templates.start, { project: 'p', title: 'A {title}' }), [
    'compose',
    '--name=A {title}',
    '--in',
    'p',
    '--stdin',
    '-',
  ])
  assert.equal(argumentPreview(['open', 'two words', '']), 'open "two words" ""')
  assert.throws(() => commandArgs('send', templates.send, { thread: 't' }), /Missing.*project/)
  for (const invalid of [
    { list: 'sessions' },
    { send: 'publish {project}' },
    { start: 'compose {title}' },
    { projects: 'workspaces {project}' },
    { send: 'send {thread} {title}' },
    { list: 'list {project} {prompt}' },
    { list: 'list {{project}}' },
    { list: 'list {project} {' },
    { start: 'start {project} --opt={modelFlags}' },
    { start: 'start {project} {modelFlags} {modelFlags}' },
    { list: 'list "{project}' },
    { list: 'list {project}\nnext' },
    { list: 'list {project} ' + 'x'.repeat(1024) },
    { send: 'send {thread} ' + 'x '.repeat(64) },
  ])
    assert.throws(
      () => normalizedCommands(invalid),
      /List projects|List threads|Start a new thread|Send to a thread/,
    )
  for (const operator of ['|', '&&', ';', '>', '<', '`', '$HOME'])
    assert.throws(() => normalizedCommands({ send: 'publish {thread} "' + operator + '"' }), /shell/)
  for (const name of ['', '../launcher', '.\\bin\\app', 'two words', 't3 --debug', 'command&', '--help'])
    assert.throws(() => launcherName(name), /launcher name/)
})

test(
  'a Windows batch wrapper rejects expansion, quoting and redirection before execution',
  { skip: !windows },
  async (t) => {
    const { home, options, calls } = await fixture(t)
    for (const arg of ['%PATH%', '!variable!', 'bad"arg', '^', 'x&y', 'a>b', 'x\ny']) {
      await assert.rejects(
        runCli({ home, path: options.cliPath }, ['workspaces', arg]),
        /Invalid T3 command argument/,
      )
    }
    assert.deepEqual(await calls(), [])
  },
)

test('remembered thread and model remain isolated by launcher, command dialect and data folder', async (t) => {
  const { home, options } = await fixture(t)
  const current = new SendHistory(home, options)
  await current.remember({ ...target, model: 'astra' }, { threadId: 't-a', status: 'started' })
  for (const override of [
    { baseDir: join(home, 'another profile') },
    { cliPath: 'another-wrapper' },
    { commands: undefined },
    { commands: { ...templates, send: 'post {thread} -' } },
  ])
    assert.deepEqual(await new SendHistory(home, { ...options, ...override }).read(), {})
  const original = await new SendHistory(home, options).read()
  assert.equal(original.last?.threadId, 't-a')
  assert.equal(original.settings?.model, 'astra')
})
