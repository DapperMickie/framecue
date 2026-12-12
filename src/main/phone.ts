import { randomBytes } from 'node:crypto'
import { mkdtemp, open, rmdir, unlink, type FileHandle } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { BLOCK, CODE_LENGTH, cipher, parseBlock, type Block } from '../shared/phone-wire'

export interface PhoneOptions {
  address: string
  page: string
  script: string
  tmp: string
  progress: (percent: number) => void
  expireMs?: number
}

export function privateAddress(address: string) {
  if (!isIPv4(address)) return false
  const [a, b] = address.split('.').map(Number)
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32)
}

export function networks() {
  const seen = new Set<string>()
  const entries = Object.entries(networkInterfaces()).flatMap(([name, group]) =>
    (group || []).flatMap(({ internal, address }) => {
      if (internal || !privateAddress(address) || seen.has(address)) return []
      seen.add(address)
      return [{ name, address }]
    }),
  )
  // Prefer hardware interfaces over common virtual bridges on developer machines.
  const rank = (name: string) =>
    /virtual|vethernet|docker|bridge|vbox|vmnet|wsl|vpn/i.test(name)
      ? 2
      : /wi-?fi|wlan|^en0|wireless/i.test(name)
        ? 0
        : 1
  return entries.sort((a, b) => rank(a.name) - rank(b.name))
}

type Transfer = Pick<Block, 'transfer' | 'format' | 'size'> & {
  path: string
  file: FileHandle
  next: number
}

/**
 * Explicit, single-file receiver. No discovery, directory serving, T3 calls,
 * or persistent network service. The secret never enters the HTTP request.
 */
export async function receivePhone(options: PhoneOptions) {
  if (options.address !== '127.0.0.1' && !privateAddress(options.address))
    throw new Error('Choose a private network address.')
  const secret = randomBytes(32)
  const folder = await mkdtemp(join(options.tmp, 'framecue-receive-'))
  let transfer: Transfer | undefined
  let host = ''
  let done = false
  let saving: Promise<void> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let finish!: (file: string) => void
  let fail!: (error: Error) => void
  const received = new Promise<string>((resolve, reject) => {
    finish = resolve
    fail = reject
  })
  // Listeners may attach after QR rendering finishes.
  void received.catch(() => {})
  const server = createServer(
    {
      maxHeaderSize: 4096,
      requestTimeout: 45_000,
      headersTimeout: 10_000,
      keepAliveTimeout: 4_000,
    },
    (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      // Keep Origin on a same-origin POST. The pairing secret is only in the URL fragment.
      res.setHeader('Referrer-Policy', 'same-origin')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      )
      if (done || req.headers.host !== host) return reply(res, 403)
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(options.page)
        return
      }
      if (req.method === 'GET' && req.url === '/send.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(options.script)
        return
      }
      if (req.url !== '/receive' || req.method !== 'POST') return reply(res, 404)
      if (
        req.headers.origin !== 'http://' + host ||
        req.headers['content-type'] !== 'application/octet-stream'
      )
        return reply(res, 403)
      if (saving) return reply(res, 409)
      const block = parseBlock(req.headers['x-framecue-block'])
      if (!block) return reply(res, 400)
      const length = Math.min(BLOCK, block.size - BLOCK * block.index) + CODE_LENGTH
      if (Number(req.headers['content-length']) !== length) return reply(res, 413)
      if (
        transfer
          ? transfer.transfer !== block.transfer ||
            transfer.size !== block.size ||
            transfer.format !== block.format ||
            transfer.next !== block.index
          : block.index !== 0
      )
        return reply(res, 409)
      saving = accept(req, res, block, length)
        .catch(() => {
          reply(res, 500)
          end(new Error('The transfer was interrupted. Start a new phone transfer.'))
        })
        .finally(() => {
          saving = undefined
        })
    },
  )
  server.maxConnections = 8
  server.setTimeout(45_000)
  function reply(res: ServerResponse, status: number) {
    if (!res.headersSent && !res.destroyed) res.writeHead(status).end()
  }

  function end(error?: Error) {
    if (done) return
    done = true
    clearTimeout(timeout)
    server.close()
    secret.fill(0)
    if (error) {
      server.closeAllConnections()
      fail(error)
    } else if (transfer) finish(transfer.path)
  }

  function resetTimeout() {
    clearTimeout(timeout)
    timeout = setTimeout(
      () => end(new Error('Phone transfer expired. Start a new transfer.')),
      options.expireMs ?? 5 * 60_000,
    )
    timeout.unref()
  }

  async function accept(req: IncomingMessage, res: ServerResponse, block: Block, length: number) {
    const payload = Buffer.allocUnsafe(length)
    let offset = 0
    for await (const chunk of req) {
      if (done || offset + chunk.length > length) return reply(res, 400)
      payload.set(chunk, offset)
      offset += chunk.length
    }
    if (done || offset !== length) return reply(res, 400)
    let data: Uint8Array
    try {
      data = cipher(secret, block).decrypt(payload)
    } catch {
      return reply(res, 403)
    }

    if (!transfer) {
      const path = join(folder, 'Phone recording.' + block.format)
      const file = await open(path, 'wx', 0o600)
      transfer = { ...block, path, file, next: 0 }
    }
    if (done) return
    await transfer.file.writeFile(data)
    if (done) return
    transfer.next++
    resetTimeout()
    const bytes = BLOCK * block.index + data.length
    options.progress(Math.floor((100 * bytes) / transfer.size))
    if (bytes === transfer.size) {
      await transfer.file.close()
      reply(res, 201)
      end()
    } else reply(res, 204)
  }

  async function dispose() {
    end(new DOMException('Transfer cancelled.', 'AbortError'))
    await saving
    if (transfer) {
      await transfer.file.close().catch(() => undefined)
      await unlink(transfer.path).catch(() => undefined)
    }
    await rmdir(folder).catch(() => undefined)
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, options.address, () => {
        server.removeListener('error', reject)
        server.on('error', () => end(new Error('The network connection closed.')))
        resolve()
      })
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No local address.')
    host = options.address + ':' + address.port
    resetTimeout()
    return { url: 'http://' + host + '/#' + secret.toString('hex'), received, dispose }
  } catch {
    await dispose()
    throw new Error(
      'Could not start phone transfer on this address. Try a different network or import a file.',
    )
  }
}
