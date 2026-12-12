import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { version } from '../../../package.json'
import { isId } from './projects'

const REQUEST_MS = 60_000
const CONNECT = 'Connect this T3 Code environment to continue.'
const IDENTITY = 'T3 Code returned a different environment. Check the saved address.'
const AUTH = 'Could not authorize this T3 Code environment. Try connecting again.'

// Never forward a server response, OAuth URL or SDK exception to the renderer.
class Notice extends Error {}
type Credential = { id: string; endpoint: string; token: string; expires?: number }
type Session = {
  endpoint: string
  stop: AbortController
  credential?: Credential
  opening?: Promise<Client>
  client?: Client
}

type Storage = Pick<
  Electron.SafeStorage,
  | 'isAsyncEncryptionAvailable'
  | 'getSelectedStorageBackend'
  | 'encryptStringAsync'
  | 'decryptStringAsync'
>
type Options = { fetch?: FetchLike; storage?: Storage; authorizationMs?: number }

function target(id: string, endpoint: string) {
  const url = typeof endpoint === 'string' && URL.canParse(endpoint) ? new URL(endpoint) : undefined
  if (!isId(id) || !url || url.protocol !== 'https:' || endpoint !== url.origin + '/mcp')
    throw new Notice('Choose a saved T3 Code environment with a secure HTTPS address.')
  return url
}

function usable(value: Credential | undefined, id: string, endpoint: string): value is Credential {
  return (
    value?.id === id &&
    value.endpoint === endpoint &&
    typeof value.token === 'string' &&
    /^[\x21-\x7e]{1,16384}$/.test(value.token) &&
    (value.expires === undefined || (Number.isFinite(value.expires) && value.expires > Date.now()))
  )
}

function restrictedFetch(
  fetcher: FetchLike,
  origin: string,
  signal: AbortSignal,
  paths: string[],
): FetchLike {
  return async (input, init) => {
    const url = new URL(input)
    if (!paths.some((path) => url.href === origin + path)) throw new Error('Unexpected request URL.')
    const signals = [signal, AbortSignal.timeout(REQUEST_MS)]
    if (init?.signal) signals.push(init.signal)
    const response = await fetcher(url, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any(signals),
    })
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel()
      throw new Error('Unexpected redirect.')
    }
    return response
  }
}

// T3 registers public PKCE clients and issues only an access token. Keep the
// verifier and registration in this one explicit sign-in, never on disk.
async function authorize(
  url: URL,
  openExternal: (url: string) => Promise<void>,
  fetcher: FetchLike,
  signal: AbortSignal,
) {
  const state = randomBytes(32).toString('base64url')
  const origin = url.origin
  let receive!: (code: string) => void
  const reply = new Promise<string>((resolve) => {
    receive = resolve
  })
  const cancel = () => receive('')
  let redirectUrl = ''
  let done = false
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 10_000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Connection', 'close')
    if (
      !done &&
      req.method === 'GET' &&
      req.url?.startsWith('/callback?') &&
      'http://' + req.headers.host + '/callback' === redirectUrl
    ) {
      const fields = new URLSearchParams(req.url.slice('/callback?'.length))
      const code = fields.get('code')
      if (
        fields.getAll('state').length === 1 &&
        fields.get('state') === state &&
        fields.getAll('iss').length === 1 &&
        fields.get('iss') === origin &&
        (fields.has('error') || (code && fields.getAll('code').length === 1))
      ) {
        done = true
        res.end('Return to Framecue to finish connecting. You can close this tab.')
        receive(fields.has('error') ? '' : code!)
        return
      }
    }
    res.writeHead(400).end('Invalid or expired callback.')
  })
  server.maxConnections = 8
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    server.listen({ host: '127.0.0.1', port: 0, signal })
    await once(server, 'listening', { signal })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Notice(AUTH)
    redirectUrl = 'http://127.0.0.1:' + address.port + '/callback'
    const flow: {
      client?: OAuthClientInformationMixed
      discovery?: OAuthDiscoveryState
      tokens?: OAuthTokens
    } = {}
    let verifier = ''
    const provider: OAuthClientProvider = {
      redirectUrl,
      clientMetadata: {
        client_name: 'Framecue',
        redirect_uris: [redirectUrl],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
        response_types: ['code'],
      },
      state: () => state,
      discoveryState: () => flow.discovery,
      saveDiscoveryState(info) {
        const metadata = info.authorizationServerMetadata
        if (
          info.authorizationServerUrl !== origin ||
          info.resourceMetadata?.resource !== url.href ||
          metadata?.issuer !== origin ||
          metadata.authorization_endpoint !== origin + '/oauth/mcp/authorize' ||
          metadata.registration_endpoint !== origin + '/oauth/mcp/register' ||
          metadata.token_endpoint !== origin + '/oauth/mcp/token'
        )
          throw new Notice(AUTH)
        flow.discovery = info
      },
      clientInformation: () => flow.client,
      saveClientInformation(client) {
        flow.client = client
      },
      tokens: () => flow.tokens,
      saveTokens(tokens) {
        flow.tokens = tokens
      },
      saveCodeVerifier(value) {
        verifier = value
      },
      codeVerifier: () => verifier,
      redirectToAuthorization(page) {
        signal.throwIfAborted()
        if (
          page.origin !== origin ||
          page.pathname !== '/oauth/mcp/authorize' ||
          page.searchParams.get('redirect_uri') !== redirectUrl ||
          page.searchParams.get('state') !== state
        )
          throw new Notice(AUTH)
        void openExternal(page.href).catch(cancel)
      },
    }
    const options = {
      serverUrl: url,
      fetchFn: restrictedFetch(fetcher, origin, signal, [
        '/.well-known/oauth-protected-resource/mcp',
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-authorization-server',
        '/oauth/mcp/register',
        '/oauth/mcp/token',
      ]),
    }
    if ((await auth(provider, options)) !== 'REDIRECT') throw new Notice(AUTH)
    const authorizationCode = await reply
    signal.throwIfAborted()
    if (!authorizationCode) throw new Notice('T3 Code sign-in was cancelled or denied.')
    await auth(provider, { ...options, authorizationCode })
    if (
      !flow.tokens ||
      flow.tokens.issuer !== origin ||
      flow.tokens.token_type.toLowerCase() !== 'bearer'
    )
      throw new Notice(AUTH)
    return flow.tokens
  } catch (error) {
    if (signal.aborted) throw new Notice('T3 Code sign-in was cancelled or timed out.')
    throw error instanceof Notice ? error : new Notice(AUTH)
  } finally {
    signal.removeEventListener('abort', cancel)
    server.close()
    server.closeAllConnections()
  }
}

async function invoke(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted()
  const result = await client.callTool({ name, arguments: args }, undefined, {
    signal,
    timeout: REQUEST_MS,
  })
  const details = result.structuredContent
  if (
    name === 't3_environment_links' &&
    result.isError &&
    details &&
    typeof details === 'object' &&
    !('environmentId' in details) &&
    'code' in details &&
    details.code === 'capability_denied'
  )
    return invoke(client, 't3_environment_read', {}, signal)
  if (result.isError)
    throw new Notice('T3 Code declined this action. Check the environment’s permissions.')
  if (result.structuredContent !== undefined) return result.structuredContent
  const block = Array.isArray(result.content) && result.content.find((part) => part?.type === 'text')
  if (typeof block?.text === 'string') {
    try {
      return JSON.parse(block.text)
    } catch {
      /* No opaque text in IPC errors. */
    }
  }
  throw new Notice('The T3 Code environment returned an unexpected response.')
}

export class Connections {
  private readonly sessions = new Map<string, Session>()
  private readonly fetcher: FetchLike
  private closed = false

  constructor(
    private readonly folder: string,
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly options: Options = {},
  ) {
    this.fetcher = options.fetch ?? fetch
  }

  private path(id: string) {
    return join(this.folder, 't3-session-' + createHash('sha256').update(id).digest('hex') + '.bin')
  }

  private async storage() {
    const store =
      this.options.storage ??
      (process.versions.electron ? (await import('electron')).safeStorage : undefined)
    if (!store || !(await store.isAsyncEncryptionAvailable())) return
    if (
      process.platform === 'linux' &&
      ['basic_text', 'unknown'].includes(store.getSelectedStorageBackend())
    )
      return
    return store
  }

  private async load(id: string, endpoint: string) {
    try {
      const path = this.path(id)
      const file = await lstat(path)
      if (!file.isFile() || file.size > 65536) return
      const store = await this.storage()
      if (!store) return
      const value = JSON.parse((await store.decryptStringAsync(await readFile(path))).result)
      if (usable(value, id, endpoint)) return value as Credential
    } catch {
      /* Missing, locked or corrupt keychains require an explicit sign-in. */
    }
  }

  private async save(value: Credential) {
    const path = this.path(value.id)
    const temp = path + '.' + randomUUID()
    try {
      const store = await this.storage()
      if (!store) return
      const bytes = await store.encryptStringAsync(JSON.stringify(value))
      await mkdir(this.folder, { recursive: true, mode: 0o700 })
      await writeFile(temp, bytes, { mode: 0o600, flag: 'wx', flush: true })
      await rename(temp, path)
    } catch {
      /* Keep this session in memory only. */
    } finally {
      await unlink(temp).catch(() => undefined)
    }
  }

  private async verify(id: string, url: URL, token: string, signal: AbortSignal) {
    const client = new Client({ name: 'Framecue', version })
    // No interactive provider on this transport. In particular a 401 cannot
    // pop up a browser or automatically replay a thread send.
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
      fetch: restrictedFetch(this.fetcher, url.origin, signal, ['/mcp']),
    })
    try {
      await client.connect(transport, { signal, timeout: REQUEST_MS })
      // Some T3 servers hide the links tool when the linked environments
      // experiment is off. Only fall back for an unavailable tool, never a mismatch.
      const identity = await invoke(client, 't3_environment_links', {}, signal).catch((error) => {
        if (
          error instanceof McpError &&
          (error.code === ErrorCode.MethodNotFound || error.code === ErrorCode.InvalidParams)
        )
          return invoke(client, 't3_environment_read', {}, signal)
        throw error
      })
      if (
        !identity ||
        typeof identity !== 'object' ||
        !('environmentId' in identity) ||
        identity.environmentId !== id
      )
        throw new Notice(IDENTITY)
      return client
    } catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }
  }

  private async initialize(id: string, url: URL, session: Session, interactive: boolean) {
    const signal = session.stop.signal
    const saved = await this.load(id, url.href)
    signal.throwIfAborted()
    if (saved) {
      try {
        session.client = await this.verify(id, url, saved.token, signal)
        session.credential = saved
        return session.client
      } catch (error) {
        if (!(error instanceof StreamableHTTPError && error.code === 401)) throw error
      }
    }
    if (!interactive) throw new Notice(CONNECT)
    const tokens = await authorize(
      url,
      this.openExternal,
      this.fetcher,
      AbortSignal.any([signal, AbortSignal.timeout(this.options.authorizationMs ?? 180_000)]),
    )
    const value = {
      id,
      endpoint: url.href,
      token: tokens.access_token,
      expires: tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000,
    }
    if (!usable(value, id, url.href)) throw new Notice(AUTH)
    signal.throwIfAborted()
    session.client = await this.verify(id, url, value.token, signal)
    session.credential = value
    await this.save(value)
    return session.client
  }

  private async acquire(id: string, endpoint: string, interactive: boolean): Promise<Session> {
    const url = target(id, endpoint)
    if (this.closed) throw new Notice('T3 Code connections are closed.')
    let session = this.sessions.get(id)
    if (session && session.endpoint !== endpoint)
      throw new Notice('Disconnect the previous T3 Code address first.')
    if (session?.credential && !usable(session.credential, id, endpoint)) {
      await this.drop(id, session)
      return this.acquire(id, endpoint, interactive)
    }
    if (!session) {
      session = { endpoint, stop: new AbortController() }
      this.sessions.set(id, session)
    }
    try {
      session.opening ??= this.initialize(id, url, session, interactive)
      await session.opening
      session.stop.signal.throwIfAborted()
      if (!usable(session.credential, id, endpoint)) throw new Notice(CONNECT)
      return session
    } catch (error) {
      await this.drop(id, session)
      throw error instanceof Notice ? error : new Notice('Could not reach this T3 Code environment.')
    }
  }

  isConnected(id: string, endpoint: string) {
    const session = this.sessions.get(id)
    return Boolean(
      session?.client && !session.stop.signal.aborted && usable(session.credential, id, endpoint),
    )
  }

  async connect(id: string, endpoint: string): Promise<void> {
    await this.acquire(id, endpoint, true)
  }

  async call(
    id: string,
    endpoint: string,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted()
    if (args.environmentId !== undefined && args.environmentId !== id) throw new Notice(IDENTITY)
    const session = await this.acquire(id, endpoint, false)
    // The SDK listens for cancellation for the lifetime of the signal. Give
    // each call its own signal so completed lookups do not retain listeners.
    const active = AbortSignal.any(signal ? [signal, session.stop.signal] : [session.stop.signal])
    try {
      return await invoke(session.client!, name, args, active)
    } catch (error) {
      if (active.aborted) throw new DOMException('T3 Code request cancelled.', 'AbortError')
      if (error instanceof Notice) throw error
      await this.drop(id, session)
      if (error instanceof StreamableHTTPError && error.code === 401) throw new Notice(CONNECT)
      throw new Notice('T3 Code did not confirm the action. Check the destination before retrying.')
    }
  }

  private async drop(id: string, session: Session) {
    session.stop.abort()
    if (this.sessions.get(id) === session) this.sessions.delete(id)
    await session.client?.close().catch(() => undefined)
  }

  async disconnect(id: string) {
    const session = this.sessions.get(id)
    if (session) {
      await this.drop(id, session)
      await session.opening?.catch(() => undefined)
    }
    await unlink(this.path(id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw new Notice('Could not remove the saved T3 Code sign-in.')
    })
  }

  async close() {
    this.closed = true
    await Promise.all(
      [...this.sessions].map(async ([id, session]) => {
        await this.drop(id, session)
        await session.opening?.catch(() => undefined)
      }),
    )
  }
}
