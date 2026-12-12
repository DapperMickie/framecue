import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Destinations, parseEnvironments } from '../src/main/t3/destinations'
import { T3Client } from '../src/main/t3'
import { recordingPrompt } from '../src/main/prompt'
import type { Clip } from '../src/shared/types'
import { normalizedCommands } from '../src/shared/commands'
import { writeMockLauncher } from './fixtures/cli'

const machine = {
  label: 'Studio',
  environmentId: 'studio-id',
  status: 'reachable',
  urls: ['http://computer.invalid', 'https://studio.example.invalid'],
  access: 'auto',
}
const target = {
  kind: 'new',
  projectId: 'same',
  title: 'Checkout review',
  environmentId: 'studio-id',
} as const
const endpoint = 'https://studio.example.invalid/mcp'

async function temp(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'framecue-machines-'))
  t.after(async () => {
    assert.equal(dirname(resolve(folder)), resolve(tmpdir()))
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  })
  return folder
}

test('discovery only offers linked HTTPS hosts with unique IDs and no private URL fields', () => {
  const parsed = parseEnvironments({
    links: [
      machine,
      { ...machine, environmentId: 'readonly', access: 'read-only' },
      { ...machine, environmentId: 'old', expiresAt: '2020-01-01T00:00:00Z' },
      { ...machine, environmentId: 'offline', status: 'unreachable' },
      {
        ...machine,
        environmentId: 'bad',
        urls: ['data:,', 'http://other.invalid', 'https://bad.invalid/path?k=1'],
      },
      { ...machine, environmentId: 'ambiguous' },
      { ...machine, environmentId: 'ambiguous', urls: ['https://other.invalid'] },
      { ...machine, environmentId: '../unsafe' },
      undefined,
      null,
      2,
    ],
  })
  assert.equal(parsed.size, 5)
  assert.equal(parsed.get('studio-id')?.endpoint, endpoint)
  assert.equal(parsed.get('readonly')?.status, 'read-only')
  assert.equal(parsed.get('old')?.status, 'expired')
  assert.equal(parsed.get('offline')?.status, 'unreachable')
  assert.equal(parsed.get('bad')?.status, 'unsupported')
  assert.equal(parsed.get('bad')?.host, '')
})

test('custom CLI discovery uses the selected launcher and can be turned off', async (t) => {
  const folder = await temp(t)
  const cliPath = await writeMockLauncher(
    folder,
    `
    const assert=require('node:assert/strict')
    assert.deepEqual(process.argv.slice(2),['peers','--format','compact json'])
    console.log(JSON.stringify(${JSON.stringify([machine])}))
  `,
  )
  const profile = { baseDir: folder, cliPath }
  const commands = normalizedCommands({ environments: 'peers --format "compact json"' })
  const client = new T3Client({ ...profile, commands })
  assert.deepEqual(await client.linkedEnvironments(), [machine])
  const disabled = new T3Client({ ...profile, commands: normalizedCommands({ environments: '' }) })
  assert.deepEqual(await disabled.linkedEnvironments(), [])
  await assert.rejects(client.send(target, 'Never use local for remote'), /local/)
  await assert.rejects(client.preview(target), /attachments/)
})

test('a remote selection cannot silently change origin or send via a local project with the same ID', async (t) => {
  const folder = await temp(t)
  let links = [machine]
  let calls = 0
  let local = 0
  const host = {
    async linkedEnvironments() {
      return links
    },
    async projects() {
      return [{ id: 'same', name: 'Local' }]
    },
    async threads() {
      return []
    },
    async send() {
      local++
      return { threadId: 'local-thread' }
    },
  }
  const sessions = {
    async call(id: string, address: string, name: string) {
      calls++
      assert.equal(id, machine.environmentId)
      assert.equal(address, endpoint)
      assert.equal(name, 't3_project_list')
      return { projects: [{ id: 'same', title: 'Remote' }] }
    },
    isConnected() {
      return false
    },
    async close() {},
    async disconnect() {},
    async connect() {},
  }
  const d = new Destinations(folder, {}, host, sessions)
  const initial = await d.environments()
  assert.deepEqual(initial.linked, [
    {
      id: 'studio-id',
      label: 'Studio',
      host: 'studio.example.invalid',
      status: 'reachable',
      connected: false,
    },
  ])
  assert.equal((await d.projects())[0].name, 'Local')
  assert.equal((await d.projects('studio-id'))[0].name, 'Remote')
  await assert.rejects(d.projects(''), /environment/)
  await assert.rejects(d.send(target, 'prompt'), /attachment/)
  links = [{ ...machine, urls: ['https://other.example.invalid'] }]
  await assert.rejects(d.send(target, 'prompt', undefined, ['video.webm']), /changed/)
  links = []
  await assert.rejects(d.send(target, 'prompt', undefined, ['video.webm']), /unavailable/)
  assert.equal(local, 0)
  assert.equal(calls, 1)
  assert.deepEqual(await d.history('studio-id'), {})
  await d.send({ kind: 'new', projectId: 'same', title: 'local only' }, 'local')
  assert.equal(local, 1)
  assert.equal((await d.history()).last?.threadId, 'local-thread')
  assert.deepEqual(await d.history('studio-id'), {})
  assert.equal((await d.environments()).lastEnvironmentId, undefined)
})

test('remote prompts use attachment names without disclosing any local directory', () => {
  const source = join(tmpdir(), 'private-folder', 'part-000000.webm')
  const clip = { durationMs: 12000, microphone: true, systemAudio: false } as Clip
  const remote = recordingPrompt(clip, [source], 'Find the problem', true)
  assert.match(remote, /attached WebM/)
  assert.match(remote, /part-000000.webm/)
  assert.doesNotMatch(remote, /private-folder/)
  assert.ok(recordingPrompt(clip, [source], 'Find the problem').includes(source))
})
