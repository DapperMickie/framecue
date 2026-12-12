import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Run test-only JS through the same kind of launcher the desktop app installs. */
export async function writeMockLauncher(home: string, source: string): Promise<string> {
  const bin = join(home, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'mock.cjs'), source)
  const windows = process.platform === 'win32'
  const launcher = join(bin, windows ? 't3.cmd' : 't3')
  const script = windows
    ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"' +
      process.execPath.replaceAll('%', '%%') +
      '" "%~dp0mock.cjs" %*\r\n'
    : "#!/bin/sh\nexec '" +
      process.execPath.replaceAll("'", "'\"'\"'") +
      '\' "$T3CODE_HOME/bin/mock.cjs" "$@"\n'
  await writeFile(launcher, script, { mode: 0o700 })
  return launcher
}

const script = `
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const home = path.dirname(__dirname)
assert.equal(fs.realpathSync(home), fs.realpathSync(process.env.T3CODE_HOME))
const log = path.join(home, 'messages.jsonl')
const previous = fs.readFileSync(log, 'utf8').split('\\n').filter(Boolean).map(line => JSON.parse(line))
const args = process.argv.slice(2)
const [scope, action, id, source] = args
const message = fs.readFileSync(0, 'utf8')
if (scope === 'environment') {
  assert.deepEqual(args,['environment','list','--json'])
  assert.equal(message,'')
  const file=path.join(home,'links.json')
  console.log(fs.existsSync(file) ? fs.readFileSync(file,'utf8') : '[]')
  process.exitCode = 0
  return
}
assert.equal(scope, 'thread')
assert.ok(args.includes('--json'))
const value = (argv, key) => argv.includes(key) ? argv[argv.indexOf(key) + 1] : undefined
const projectId = 'p-main'
const original = { projectId, threadId: 't-main', title: 'Playback issue', status: 'idle',
  model: 'gpt-6.3-astra', updatedAt: '2026-01-01T10:00:00Z' }
const newId = index => index === 0 ? 't-new' : 't-new-' + (index + 1)
const created = previous.filter(call => call.args[1] === 'start').map((call, index) => ({
  ...original, threadId: newId(index), title: value(call.args, '--title'), model: value(call.args, '--model') || 'default'
}))
const threads = [original, ...created]
if (action === 'list') {
  assert.equal(value(args, '--project'), projectId)
  console.log(JSON.stringify(threads))
} else {
  assert.equal(source, '-')
  assert.ok(message.trim())
  const runId = 'mock-run-' + (previous.length + 1)
  let receipt
  if (action === 'start') {
    assert.equal(id, projectId)
    receipt = { projectId, runId, threadId: newId(created.length) }
  } else {
    assert.equal(action, 'send')
    assert.ok(threads.some(thread => thread.threadId === id))
    receipt = { threadId: id, runId, delivery: 'started', link: 'https://app.t3.codes/threads/mock-env/' + id }
  }
  fs.appendFileSync(log, JSON.stringify({ args, message }) + '\\n')
  console.log(JSON.stringify(receipt))
}
`

export async function mockT3(root: string) {
  const home = await mkdtemp(join(resolve(root), 'T3 test profile '))
  const data = join(home, 'userdata')
  const log = join(home, 'messages.jsonl')
  await mkdir(data)
  await writeFile(log, '')
  await writeFile(join(data, 'environment-id'), 'mock-env')
  // There is no running server in this profile. Even if the launcher goes
  // missing, a host CLI cannot resolve or contact a real T3 server here.
  await writeFile(join(data, 'server-runtime.json'), JSON.stringify({ origin: 'http://127.0.0.1:0' }))
  const database = new DatabaseSync(join(data, 'statev2.sqlite'))
  try {
    database.exec('CREATE TABLE projection_projects (project_id TEXT, title TEXT, workspace_root TEXT)')
    database
      .prepare('INSERT INTO projection_projects VALUES (?, ?, ?)')
      .run('p-main', 'Studio sandbox', resolve(root))
  } finally {
    database.close()
  }
  const launcher = await writeMockLauncher(home, script)
  const env: Record<string, string> = {
    T3CODE_HOME: home,
    T3CODE_CLI_PATH: launcher,
  }
  const messages = async (): Promise<Array<{ args: string[]; message: string }>> =>
    (await readFile(log, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  const setLinks = async (rows: unknown[]) => writeFile(join(home, 'links.json'), JSON.stringify(rows))
  return { env, messages, setLinks }
}
