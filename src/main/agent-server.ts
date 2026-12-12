import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { parseAgentCommand, type AgentCommand } from '../shared/agent'

const requestLimit = 16 * 1024
const replyLimit = 2 * 1024 * 1024

type Session = {
  server: Server
  clients: Set<Socket>
  token: string
  ready: boolean
}

function authenticated(input: unknown, token: string) {
  if (typeof input !== 'string' || !/^[a-f0-9]{64}$/.test(input)) return false
  return timingSafeEqual(Buffer.from(input), Buffer.from(token))
}

function send(client: Socket, response: unknown) {
  if (client.destroyed) return
  const json = JSON.stringify(response)
  client.end(
    (Buffer.byteLength(json) <= replyLimit
      ? json
      : '{"ok":false,"error":"Framecue response too large."}') + '\n',
    () => client.destroy(),
  )
}

/** Opt-in, local-only control channel. The profile stores a fresh endpoint and
 * secret for each session. Neither the command line nor the port table exposes it. */
export class AgentServer {
  private readonly file: string
  private current?: Session
  private pending?: Promise<void>
  private busy = new Set<string>()

  constructor(
    private readonly dataDir: string,
    private readonly run: (command: AgentCommand, key: string) => Promise<unknown>,
  ) {
    this.file = join(dataDir, 'agent-endpoint.json')
  }

  get enabled() {
    return !!this.current?.ready
  }

  enable(): Promise<void> {
    if (this.current && this.pending) return this.pending
    const session: Session = {
      server: createServer({ allowHalfOpen: true }),
      clients: new Set(),
      token: randomBytes(32).toString('hex'),
      ready: false,
    }
    this.current = session
    this.pending = this.listen(session)
    return this.pending
  }

  private async listen(session: Session) {
    const { server, token } = session
    const temp = this.file + '.' + randomBytes(12).toString('hex')
    let directory: string | undefined
    try {
      mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
      // A short private directory avoids Unix socket path truncation for long
      // profiles. Windows uses a local named pipe with an unguessable name.
      if (process.platform !== 'win32') directory = mkdtempSync('/tmp/framecue-')
      const path = directory
        ? join(directory, 'control.sock')
        : '\\\\.\\pipe\\framecue-' + randomBytes(24).toString('hex')
      server.maxConnections = 8
      server.on('connection', (client) => this.accept(session, client))
      const listening = once(server, 'listening')
      server.listen(path)
      await listening
      if (this.current !== session) {
        server.close()
        return
      }
      if (directory) chmodSync(path, 0o600)
      server.on('error', () => {
        if (this.current === session) this.disable()
      })
      writeFileSync(temp, JSON.stringify({ path, token }), { mode: 0o600, flag: 'wx' })
      renameSync(temp, this.file)
      session.ready = true
      server.unref()
      process.once('exit', this.shutdown)
    } catch (reason) {
      if (this.current === session) this.current = undefined
      if (server.listening) server.close()
      try {
        unlinkSync(temp)
      } catch {
        /* No partial file. */
      }
      throw reason
    } finally {
      if (directory) {
        const removeDirectory = () => {
          try {
            rmdirSync(directory!)
          } catch {
            /* Never remove unrelated files. */
          }
        }
        if (session.ready) server.once('close', removeDirectory)
        else removeDirectory()
      }
    }
  }

  private readonly shutdown = () => this.disable()

  disable() {
    const session = this.current
    if (!session) return
    this.current = undefined
    this.pending = undefined
    if (!session.ready) return // listen() will close the socket before publishing.
    process.off('exit', this.shutdown)
    for (const client of session.clients) client.destroy()
    session.server.close()
    try {
      if (JSON.parse(readFileSync(this.file, 'utf8')).token === session.token) unlinkSync(this.file)
    } catch {
      // The capability no longer works, even if another instance replaced the file.
    }
  }

  private accept(session: Session, client: Socket) {
    if (!session.ready || this.current !== session) return client.destroy()
    session.clients.add(client)
    client.once('close', () => session.clients.delete(client))
    client.on('error', () => client.destroy())
    client.setTimeout(5000, () => client.destroy())
    let buffer = Buffer.alloc(0)
    client.on('data', (chunk) => {
      if (buffer.length + chunk.length > requestLimit) {
        client.pause()
        send(client, { ok: false, error: 'Framecue command too large.' })
        return
      }
      buffer = Buffer.concat([buffer, chunk])
      if (!buffer.includes(10)) return
      client.pause() // Exactly one command per connection.
      client.setTimeout(0)
      void this.dispatch(session, client, buffer.toString('utf8'))
    })
  }

  private async dispatch(session: Session, client: Socket, raw: string) {
    let request
    try {
      request = JSON.parse(raw)
    } catch {
      return send(client, { ok: false, error: 'Invalid Framecue JSON.' })
    }
    if (this.current !== session || !authenticated(request?.token, session.token))
      return send(client, { ok: false, error: 'Framecue access denied.' })
    const key = request.session ?? ''
    if (typeof key !== 'string' || (key && !/^[a-f0-9]{64}$/.test(key)))
      return send(client, { ok: false, error: 'Invalid session key.' })
    if (key && this.busy.has(key) && request.command?.action !== 'start')
      return send(client, { ok: false, error: 'Another Framecue command is in progress.' })
    const owner = request.command?.action === 'start' ? randomBytes(32).toString('hex') : key
    if (owner) this.busy.add(owner)
    try {
      const result = await this.run(parseAgentCommand(request.command), owner)
      send(client, { ok: true, result: result ?? null })
    } catch (error) {
      send(client, {
        ok: false,
        error: error instanceof Error ? error.message : 'Framecue command failed.',
      })
    } finally {
      this.busy.delete(owner)
    }
  }
}
