import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Connections } from '../src/main/t3/connection'

const origin = 'https://work.example.invalid:8443'
const endpoint = origin + '/mcp'
const id = 'environment-1'
const token = 'simulated-bearer-1707'
const identity = 't3_environment_links'

// The SDK runs unchanged. Only the HTTPS server and the system keychain are
// simulated. Browser callbacks use the real, ephemeral IPv4 loopback listener.
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'framecue-oauth-'))
  const folder = join(root, 'profile', 'first')
  const clients: Connections[] = []
  const keys = new Map<string, string>()
  const failures: unknown[] = []
  const calls: string[] = []
  const pages: URL[] = []
  const invalidCallbacks: number[] = []
  const paths: string[] = []
  const mock = {
    identity: id,
    authorize: origin + '/oauth/mcp/authorize',
    issuer: origin,
    mode: 'approve',
    status: 200,
    callback: '',
    result: { content: [{ type: 'text', text: '{"text":true}' }] } as Record<string, unknown>,
  }
  t.after(async () => {
    await Promise.all(clients.map((client) => client.close()))
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
    if (failures.length) throw failures[0]
  })
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret' as const,
    encryptStringAsync: async (value: string) => {
      const key = randomUUID()
      keys.set(key, value)
      return Buffer.from(key)
    },
    decryptStringAsync: async (bytes: Buffer) => ({
      result: keys.get(bytes.toString())!,
      shouldReEncrypt: false,
    }),
  }

  async function browser(raw: string) {
    try {
      const url = new URL(raw)
      pages.push(url)
      assert.equal(url.origin + url.pathname, origin + '/oauth/mcp/authorize')
      const query = url.searchParams
      assert.equal(query.get('client_id'), 'test-client')
      assert.equal(query.get('code_challenge_method'), 'S256')
      assert.equal(query.get('resource'), endpoint)
      assert.match(query.get('state')!, /^[a-zA-Z0-9_-]{43}$/)
      const callback = query.get('redirect_uri')!
      assert.equal(callback, mock.callback)
      assert.match(callback, /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
      if (mock.mode === 'wait') return
      const params = new URLSearchParams({ state: query.get('state')!, code: 'fake-code', iss: origin })
      const submit = (value: URLSearchParams) => fetch(callback + '?' + value, { redirect: 'error' })
      if (mock.mode === 'probe') {
        for (const [field, value] of [
          ['state', 'wrong'],
          ['iss', 'https://other.invalid'],
          ['code', ''],
        ]) {
          const wrong = new URLSearchParams(params)
          wrong.set(field, value)
          const res = await submit(wrong)
          invalidCallbacks.push(res.status)
          await res.body?.cancel()
        }
      }
      if (mock.mode === 'deny') {
        params.delete('code')
        params.set('error', 'access_denied')
      }
      const res = await submit(params)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.doesNotMatch(await res.text(), /fake-code|simulated-bearer/)
    } catch (error) {
      failures.push(error)
      throw error
    }
  }

  async function fetcher(input: URL | string, init?: RequestInit): Promise<Response> {
    try {
      const url = new URL(input)
      paths.push(url.pathname)
      assert.equal(url.origin, origin)
      assert.equal(init?.redirect, 'error')
      assert.equal(init?.credentials, 'omit')
      const headers = new Headers(init.headers)
      assert.equal(headers.get('Authorization'), url.href === endpoint ? 'Bearer ' + token : null)
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return Response.json({ resource: endpoint, authorization_servers: [mock.issuer] })
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: origin,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          authorization_endpoint: mock.authorize,
          registration_endpoint: origin + '/oauth/mcp/register',
          token_endpoint: origin + '/oauth/mcp/token',
          token_endpoint_auth_methods_supported: ['none'],
        })
      }
      if (url.pathname === '/oauth/mcp/register') {
        const registration = JSON.parse(String(init.body))
        mock.callback = registration.redirect_uris[0]
        assert.equal(registration.token_endpoint_auth_method, 'none')
        assert.deepEqual(registration.grant_types, ['authorization_code'])
        return Response.json({ ...registration, client_id: 'test-client' }, { status: 201 })
      }
      if (url.pathname === '/oauth/mcp/token') {
        const params = new URLSearchParams(String(init.body))
        assert.equal(params.get('code'), 'fake-code')
        assert.equal(params.get('redirect_uri'), mock.callback)
        const hash = createHash('sha256').update(params.get('code_verifier')!).digest('base64url')
        assert.equal(hash, pages.at(-1)?.searchParams.get('code_challenge'))
        return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 3600 })
      }
      assert.equal(url.href, endpoint)
      if (init.method === 'GET') return new Response(null, { status: 405 })
      const message = JSON.parse(String(init.body))
      const answer = (result: unknown) => Response.json({ jsonrpc: '2.0', id: message.id, result })
      if (message.method === 'initialize') {
        return answer({
          protocolVersion: message.params.protocolVersion,
          serverInfo: { name: 'synthetic', version: '1' },
          capabilities: { tools: {} },
        })
      }
      if (message.method === 'notifications/initialized' || message.method === 'notifications/cancelled')
        return new Response(null, { status: 202 })
      assert.equal(message.method, 'tools/call')
      calls.push(message.params.name)
      if (message.params.name === identity)
        return answer({ content: [], structuredContent: { environmentId: mock.identity } })
      if (mock.status !== 200)
        return new Response(token, {
          status: mock.status,
          headers: { location: 'https://redirect.invalid/' },
        })
      return answer(mock.result)
    } catch (error) {
      failures.push(error)
      throw error
    }
  }

  function create(persist = true, authorizationMs?: number) {
    const client = new Connections(folder, browser, {
      fetch: fetcher,
      storage: persist ? storage : undefined,
      authorizationMs,
    })
    clients.push(client)
    return client
  }
  return { create, mock, paths, pages, calls, invalidCallbacks, folder }
}

test('explicit PKCE sign-in rejects incorrect callbacks and verifies identity before user data', async (t) => {
  const { create, mock, calls, paths, pages, invalidCallbacks } = await fixture(t)
  const client = create()
  await assert.rejects(client.call(id, endpoint, 't3_thread_launch', {}), /Connect/)
  assert.equal(paths.length, 0)
  mock.mode = 'probe'
  await Promise.all([client.connect(id, endpoint), client.connect(id, endpoint)])
  assert.equal(pages.length, 1)
  assert.deepEqual(invalidCallbacks, [400, 400, 400])
  assert.equal(client.isConnected(id, endpoint), true)
  assert.deepEqual(calls, [identity])
  assert.deepEqual(await client.call(id, endpoint, 't3_project_list', {}), { text: true })
  mock.result.structuredContent = { projects: [] }
  assert.deepEqual(await client.call(id, endpoint, 't3_project_list', {}), { projects: [] })
  await assert.rejects(
    client.call(id, endpoint, 't3_thread_launch', { environmentId: 'other' }),
    /different environment/,
  )
  assert.deepEqual(calls, [identity, 't3_project_list', 't3_project_list'])
})

test('encrypted sign-ins survive a restart and stay bound to the exact environment and HTTPS endpoint', async (t) => {
  const { create, calls, pages, folder, paths } = await fixture(t)
  const first = create()
  await first.connect(id, endpoint)
  const files = await readdir(folder)
  assert.equal(files.length, 1)
  assert.equal((await readFile(join(folder, files[0]))).includes(token), false)
  await first.close()
  const restarted = create()
  const count = paths.length
  await assert.rejects(restarted.call('other', endpoint, 't3_project_list', {}), /Connect/)
  await assert.rejects(restarted.call(id, 'https://other.invalid/mcp', 't3_project_list', {}), /Connect/)
  assert.equal(paths.length, count)
  await restarted.call(id, endpoint, 't3_project_list', {})
  assert.deepEqual(calls, [identity, identity, 't3_project_list'])
  assert.equal(pages.length, 1)
  await assert.rejects(
    restarted.call(id, 'https://other.invalid/mcp', 't3_project_list', {}),
    /Disconnect/,
  )
  await restarted.disconnect(id)
  assert.deepEqual(await readdir(folder), [])
  assert.equal(restarted.isConnected(id, endpoint), false)
  await assert.rejects(restarted.call(id, endpoint, 't3_thread_launch', {}), /Connect/)
  assert.equal(pages.length, 1)
})

test('lack of a keychain keeps the grant in memory only, never in plaintext', async (t) => {
  const { create, pages, folder } = await fixture(t)
  const client = create(false)
  await client.connect(id, endpoint)
  await client.call(id, endpoint, 't3_project_list', {})
  await assert.rejects(readdir(folder), { code: 'ENOENT' })
  await client.close()
  await assert.rejects(create(false).call(id, endpoint, 't3_project_list', {}), /Connect/)
  assert.equal(pages.length, 1)
})

test('a different server identity refuses access before any customer payload or stored grant', async (t) => {
  const { create, mock, calls, folder } = await fixture(t)
  mock.identity = 'someone-else'
  const client = create()
  await assert.rejects(client.connect(id, endpoint), /different environment/)
  await assert.rejects(client.call(id, endpoint, 't3_thread_launch', { message: 'private' }), /Connect/)
  assert.deepEqual(calls, [identity])
  assert.equal(client.isConnected(id, endpoint), false)
  await assert.rejects(readdir(folder), { code: 'ENOENT' })
})

test('invalid endpoints and third-party authorization, metadata and redirect paths never open a browser', async (t) => {
  const { create, mock, paths, pages } = await fixture(t)
  const client = create()
  for (const unsafe of [
    'http://host.invalid/mcp',
    'javascript:alert(1)',
    'https://user@host.invalid/mcp',
    endpoint + '?x',
    endpoint + '#',
    origin + '/other',
    origin + '/../mcp',
    endpoint + '/',
  ]) {
    await assert.rejects(client.connect(id, unsafe), /HTTPS/)
  }
  await assert.rejects(client.connect('../traversal', endpoint), /HTTPS/)
  assert.equal(paths.length, 0)
  for (const url of [
    'https://other.invalid/oauth/mcp/authorize',
    origin + '/redirect',
    origin + '/oauth/mcp/authorize?next=evil',
  ]) {
    mock.authorize = url
    await assert.rejects(client.connect(id, endpoint), /authorize/)
  }
  mock.issuer = 'https://other.invalid'
  await assert.rejects(client.connect(id, endpoint), /authorize/)
  assert.deepEqual(pages, [])
  assert.ok(!paths.includes('/oauth/mcp/register'))
})

test('a denied sign-in, deadline or closed profile stops the loopback server and saves nothing', async (t) => {
  const { create, mock, pages, paths } = await fixture(t)
  mock.mode = 'deny'
  await assert.rejects(create().connect(id, endpoint), /cancelled|denied/)
  mock.mode = 'wait'
  await assert.rejects(create(true, 400).connect(id, endpoint), /timed out/)
  const pending = create()
  const connecting = assert.rejects(pending.connect(id, endpoint), /cancelled/)
  while (pages.length < 3) await new Promise((resolve) => setTimeout(resolve, 10))
  await pending.close()
  await connecting
  await assert.rejects(pending.connect(id, endpoint), /closed/)
  await assert.rejects(fetch(mock.callback, { redirect: 'error' }))
  assert.ok(!paths.includes('/oauth/mcp/token'))
})

test('aborted, rejected, redirected or unauthorized sends never auto-retry or expose responses', async (t) => {
  const { create, mock, pages, calls } = await fixture(t)
  const client = create()
  await client.connect(id, endpoint)
  const send = (signal?: AbortSignal) =>
    client.call(id, endpoint, 't3_thread_launch', { message: 'private' }, signal)
  await assert.rejects(send(AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(calls, [identity])
  mock.result = { isError: true, content: [{ type: 'text', text: token }] }
  await assert.rejects(send(), /declined/)
  mock.status = 307
  await assert.rejects(send(), /did not confirm/)
  mock.status = 401
  await assert.rejects(send(), /Connect/)
  assert.equal(client.isConnected(id, endpoint), false)
  assert.equal(pages.length, 1)
  assert.equal(calls.filter((name) => name === 't3_thread_launch').length, 3)
})
