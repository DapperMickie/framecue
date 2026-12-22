import assert from 'node:assert/strict'
import { mkdtemp, rename, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { RemoteT3 } from '../src/main/t3/remote'

const endpoint = 'https://target.invalid/mcp'
const project = { id: 'p-main', title: 'Studio', workspaceRoot: '/remote/project' }
const existing = {
  kind: 'existing',
  projectId: project.id,
  threadId: 't-old',
  environmentId: 'env-1',
} as const
const start = { kind: 'new', projectId: project.id, title: 'Show this', environmentId: 'env-1' } as const
const thread = {
  projectId: project.id,
  threadId: 't-old',
  title: 'Previous',
  status: 'idle',
  model: 'original',
}
const receipt = { threadId: 'mcp:new', projectId: project.id, status: 'running', runId: 'run:1' }
const message = 'Follow my narration.\nUse the attached clips in order. 🎬'

type Fields = Record<string, unknown>
type Reply = (args: Fields) => unknown

// Neither the MCP session nor fetch can leave this process. File bytes do
// traverse Node's actual file-backed Blob and Request stream.
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'Framecue private path '))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const files = ['Part 1.webm', 'Part 2.webm'].map((name) => join(dir, name))
  const bytes = [Buffer.alloc(153123, 0x94), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 1, 2])]
  await Promise.all(files.map((file, i) => writeFile(file, bytes[i])))
  const requests: { request: Request; data: Buffer }[] = []
  const responses: (() => Response)[] = []
  t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
    const request = new Request(input, init)
    const data = Buffer.from(await request.arrayBuffer())
    requests.push({ request, data })
    return responses.shift()?.() ?? new Response(null, { status: 204 })
  })
  let counter = 0
  const handlers: Record<string, Reply> = {
    t3_project_list: () => ({ projects: [project], nextCursor: null }),
    t3_thread_list: () => ({ projectId: project.id, threads: [thread], nextCursor: null }),
    t3_attachment_prepare_upload: () => ({
      attachmentId: 'pending-' + ++counter,
      expiresAt: Date.now() + 60_000,
      relativeUrl: '/api/attachments/upload/' + counter,
      ...(counter === 2 && {
        uploadUrl: 'https://target.invalid/api/attachments/upload/second?sig=example',
      }),
    }),
    t3_attachment_discard: () => ({}),
    t3_thread_launch: () => receipt,
    t3_thread_send_attachments: () => ({
      threadId: thread.threadId,
      status: 'queued',
      messageId: 'm-1',
      runId: 'run-1',
    }),
  }
  const calls: { name: string; args: Fields; signal?: AbortSignal }[] = []
  const client = new RemoteT3(endpoint, async (name, args, signal) => {
    calls.push({ name, args, signal })
    assert.ok(handlers[name], 'Unexpected MCP call ' + name)
    return handlers[name](args)
  })
  const argsFor = (name: string) => calls.filter((call) => call.name === name).map((call) => call.args)
  return { client, files, bytes, requests, responses, handlers, calls, argsFor, dir }
}

test('paginates only the selected host, filters other projects and subagents, and refuses stuck cursors', async (t) => {
  const { client, handlers, calls } = await fixture(t)
  handlers.t3_project_list = ({ cursor }) =>
    cursor === 0
      ? { projects: [project, { ...project, id: 'old', archivedAt: '2026' }], nextCursor: 2 }
      : {
          projects: [
            project,
            { ...project, id: 'other', deletedAt: '2026' },
            { id: 'new', title: 'Second' },
          ],
          nextCursor: null,
        }
  assert.deepEqual(await client.projects(), [
    { id: project.id, name: project.title, path: project.workspaceRoot },
    { id: 'new', name: 'Second' },
  ])
  handlers.t3_thread_list = ({ cursor }) =>
    cursor === 0
      ? {
          threads: [thread, { ...thread, threadId: 'sub', relationshipToParent: 'subagent' }],
          nextCursor: 2,
        }
      : {
          threads: [
            { ...thread, projectId: 'other', threadId: 'wrong' },
            { ...thread, threadId: 'next', pendingRequestCount: 1 },
          ],
        }
  assert.deepEqual(
    (await client.threads(project.id)).map((row) => [row.id, row.status]),
    [
      ['t-old', 'idle'],
      ['next', 'waiting'],
    ],
  )
  assert.deepEqual(
    calls.map((c) => c.args.cursor),
    [0, 2, 0, 2],
  )
  assert.ok(calls.every((c) => !('environmentId' in c.args)))
  handlers.t3_thread_list = () => ({ threads: [thread], nextCursor: 0 })
  await assert.rejects(client.threads(project.id), /incomplete/)
})

test('posts original WebM bytes in order, then launches with model options and no local paths or host override', async (t) => {
  const { client, files, bytes, requests, handlers, calls, argsFor, dir } = await fixture(t)
  const options = { reasoningEffort: 'high', serviceTier: 'priority' }
  const model = 'gpt-6.3-astra'
  handlers.t3_thread_launch = () => ({
    ...receipt,
    modelSelection: { model },
    link: 'https://other.invalid/private',
  })
  const result = await client.send({ ...start, model, options }, message, files)
  assert.deepEqual(result, {
    threadId: 'mcp:new',
    environmentId: 'env-1',
    title: start.title,
    model,
    status: 'running',
    link: 'https://app.t3.codes/threads/env-1/mcp%3Anew',
  })
  assert.deepEqual(
    requests.map(({ request }) => request.url),
    [
      'https://target.invalid/api/attachments/upload/1',
      'https://target.invalid/api/attachments/upload/second?sig=example',
    ],
  )
  for (const [i, { request, data }] of requests.entries()) {
    assert.deepEqual(data, bytes[i])
    assert.equal(request.method, 'POST')
    assert.equal(request.credentials, 'omit')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.get('content-type'), 'video/webm')
    assert.equal(request.headers.has('authorization'), false)
    assert.equal(request.headers.has('cookie'), false)
  }
  const uploads = files.map((name, i) => ({
    type: 'file',
    name: basename(name),
    sizeBytes: bytes[i].length,
    mimeType: 'video/webm',
  }))
  assert.deepEqual(
    argsFor('t3_attachment_prepare_upload'),
    uploads.map((upload) => ({ upload })),
  )
  const [submitted] = argsFor('t3_thread_launch')
  assert.match(String(submitted.clientRequestId), /^[\da-f-]{36}$/)
  assert.deepEqual(submitted, {
    projectId: project.id,
    title: start.title,
    clientRequestId: submitted.clientRequestId,
    message,
    modelSelection: { instanceId: 'codex', model, options },
    attachments: uploads.map((item, i) => ({ ...item, id: 'pending-' + (i + 1) })),
  })
  assert.deepEqual(argsFor('t3_attachment_discard'), [])
  assert.ok(calls.every((c) => !('environmentId' in c.args)))
  assert.ok(!JSON.stringify(calls).includes(basename(dir)))
})

test('voice uploads identify audio/webm consistently in grants, POST and thread attachments', async (t) => {
  const { client, files, bytes, requests, argsFor } = await fixture(t)
  await client.send(existing, 'Listen to this voice note.', files, undefined, true)
  const items = files.map((name, i) => ({
    type: 'file',
    name: basename(name),
    sizeBytes: bytes[i].length,
    mimeType: 'audio/webm',
  }))
  assert.deepEqual(
    argsFor('t3_attachment_prepare_upload'),
    items.map((upload) => ({ upload })),
  )
  for (const [i, { request, data }] of requests.entries()) {
    assert.equal(request.headers.get('content-type'), 'audio/webm')
    assert.deepEqual(data, bytes[i])
  }
  assert.deepEqual(
    argsFor('t3_thread_send_attachments')[0].attachments,
    items.map((item, i) => ({ ...item, id: 'pending-' + (i + 1) })),
  )
})

test('existing threads retain their own model and are checked before and after transfer', async (t) => {
  const { client, files, calls, argsFor } = await fixture(t)
  const result = await client.send(existing, message, [files[0]])
  assert.equal(result.title, thread.title)
  assert.equal(result.model, thread.model)
  assert.equal(result.status, 'queued')
  assert.deepEqual(
    calls.map((c) => c.name),
    [
      't3_project_list',
      't3_thread_list',
      't3_attachment_prepare_upload',
      't3_thread_list',
      't3_thread_send_attachments',
    ],
  )
  const [submitted] = argsFor('t3_thread_send_attachments')
  assert.deepEqual(submitted, { threadId: thread.threadId, message, attachments: submitted.attachments })
  assert.equal((submitted.attachments as unknown[]).length, 1)
})

test('validates every file, prompt and selected model before preparing any transfer', async (t) => {
  const { client, files, calls, dir } = await fixture(t)
  await assert.rejects(client.send({ ...start, model: '--bad' }, message, files), /model/)
  await assert.rejects(client.send(start, ' ', files), /prompt/)
  await assert.rejects(client.send(start, message, Array(101).fill(files[0])), /100/)
  await assert.rejects(client.send(start, message, [join(dir, 'private.txt')]), /WebM/)
  await truncate(files[1], 50 * 1024 * 1024 + 1)
  await assert.rejects(client.send(start, message, files), /50 MiB/)
  await truncate(files[1], 0)
  await assert.rejects(client.send(start, message, files), /WebM/)
  assert.deepEqual(calls, [])
})

test('a same-sized replacement while waiting for an upload URL does not leave the computer', async (t) => {
  const { client, files, handlers, requests, argsFor, bytes } = await fixture(t)
  handlers.t3_attachment_prepare_upload = async () => {
    await rename(files[0], files[0] + '.original')
    await writeFile(files[0], Buffer.alloc(bytes[0].length, 0x33))
    return { attachmentId: 'pending', relativeUrl: '/unused' }
  }
  await assert.rejects(client.send(start, message, files), /Could not upload/)
  assert.deepEqual(requests, [])
  assert.deepEqual(argsFor('t3_attachment_discard'), [{ attachmentId: 'pending' }])
})

test('a missing project, wrong thread or pending question never receives a file', async (t) => {
  const { client, files, handlers, argsFor } = await fixture(t)
  await assert.rejects(client.send({ ...start, projectId: 'missing' }, message, files), /project/)
  await assert.rejects(client.send({ ...existing, threadId: 'missing' }, message, files), /thread/)
  handlers.t3_thread_list = () => ({ threads: [{ ...thread, status: 'waiting' }] })
  await assert.rejects(client.send(existing, message, files), /pending question/)
  assert.deepEqual(argsFor('t3_attachment_prepare_upload'), [])
  let reads = 0
  handlers.t3_thread_list = () => ({ threads: [{ ...thread, waitingForInput: ++reads > 1 }] })
  await assert.rejects(client.send(existing, message, files), /pending question/)
  assert.deepEqual(argsFor('t3_thread_send_attachments'), [])
  assert.deepEqual(argsFor('t3_attachment_discard'), [
    { attachmentId: 'pending-1' },
    { attachmentId: 'pending-2' },
  ])
})

test('rejects credentials, insecure hosts and cross-origin grants without fetching or falling back', async (t) => {
  const { client, files, handlers, requests, argsFor } = await fixture(t)
  assert.throws(() => new RemoteT3('http://target.invalid/mcp', async () => null), /HTTPS/)
  const urls = [
    '//other.invalid/path',
    'https://target.invalid:444/file',
    'http://target.invalid/file',
    'https://user:token@target.invalid/upload',
    'data:text/plain,abc',
    'https://target.invalid.evil.invalid/file',
  ]
  for (const uploadUrl of urls) {
    handlers.t3_attachment_prepare_upload = () => ({
      attachmentId: 'pending',
      uploadUrl,
      relativeUrl: '/safe',
    })
    await assert.rejects(client.send(start, message, files), /HTTPS environment/)
  }
  assert.deepEqual(requests, [])
  assert.equal(argsFor('t3_attachment_discard').length, urls.length)
})

test('failed or redirected uploads discard all pending IDs without sending, even if cleanup fails', async (t) => {
  const { client, files, responses, handlers, argsFor } = await fixture(t)
  handlers.t3_attachment_discard = () => {
    throw new Error('cleanup failed')
  }
  responses.push(
    () => new Response(null, { status: 204 }),
    () => Response.redirect('https://other.invalid'),
  )
  await assert.rejects(client.send(start, message, files), /Could not upload/)
  assert.deepEqual(argsFor('t3_attachment_discard'), [
    { attachmentId: 'pending-1' },
    { attachmentId: 'pending-2' },
  ])
  responses.push(() => {
    throw new Error('sensitive signed URL')
  })
  await assert.rejects(client.send(start, message, files), /Could not upload/)
  assert.deepEqual(argsFor('t3_thread_launch'), [])
})

test('cancellation before dispatch uses an independent cleanup signal', async (t) => {
  const { client, files, handlers, requests, calls } = await fixture(t)
  const stop = new AbortController()
  handlers.t3_attachment_prepare_upload = () => {
    stop.abort()
    return { attachmentId: 'cancelled', relativeUrl: '/unused' }
  }
  await assert.rejects(client.send(start, message, files, stop.signal), { name: 'AbortError' })
  assert.deepEqual(requests, [])
  assert.equal(calls.at(-1)?.name, 't3_attachment_discard')
  assert.equal(calls.at(-1)?.signal?.aborted, false)
})

test('ambiguous delivery never retries, races a claim with cleanup or trusts a mismatched receipt', async (t) => {
  const { client, files, handlers, argsFor } = await fixture(t)
  const send = () => client.send(start, message, [files[0]])
  handlers.t3_thread_launch = () => {
    throw new Error('network error with private URL')
  }
  await assert.rejects(send(), /before retrying/)
  handlers.t3_thread_launch = () => ({ ...receipt, projectId: 'wrong' })
  await assert.rejects(send(), /before retrying/)
  handlers.t3_thread_send_attachments = () => ({ ...receipt, messageId: 'm-wrong' })
  await assert.rejects(client.send(existing, message, [files[0]]), /before retrying/)
  assert.equal(argsFor('t3_thread_launch').length, 2)
  assert.ok(argsFor('t3_thread_launch').every((args) => !('modelSelection' in args)))
  assert.equal(argsFor('t3_thread_send_attachments').length, 1)
  assert.deepEqual(argsFor('t3_attachment_discard'), [])
})

test('voice screenshots travel with audio as PNG attachments', async (t) => {
  const { client, dir, files, requests, argsFor } = await fixture(t)
  const name = 'Framecue-c4ffe063-95ad-432f-b04b-65927fb99594-shot-0.png'
  const path = join(dir, name)
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex')
  await writeFile(path, bytes)
  await client.send(existing, 'Voice note with a screenshot', [files[0], path], undefined, true)
  assert.equal(requests[1].request.headers.get('content-type'), 'image/png')
  assert.deepEqual(requests[1].data, bytes)
  const item = { type: 'file', name, sizeBytes: bytes.length, mimeType: 'image/png' }
  assert.deepEqual(argsFor('t3_attachment_prepare_upload')[1], { upload: item })
  assert.deepEqual((argsFor('t3_thread_send_attachments')[0].attachments as unknown[])[1], {
    ...item,
    id: 'pending-2',
  })
})
