import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T3Paths } from '../../shared/bridge'
import type { T3Delivery, T3Environment, T3Target } from '../../shared/types'
import { SendHistory, profileKey } from '../history'
import type { T3Client } from '../t3'
import type { Connections } from './connection'
import { isId } from './projects'
import { RemoteT3 } from './remote'

type Link = Omit<T3Environment, 'connected'> & { endpoint?: string }
type Sessions = Pick<Connections, 'connect' | 'disconnect' | 'call' | 'isConnected' | 'close'>
type Host = Pick<T3Client, 'linkedEnvironments' | 'projects' | 'threads' | 'send'>

export function checkedEnvironment(value: unknown): string {
  if (!isId(value)) throw new Error('Choose a linked T3 environment.')
  return value
}

// Keep full URLs and credentials out of IPC. Only trust the HTTPS origin of a
// link listed by the configured host. The remote connection also verifies the ID.
function endpointOf(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !['/', '/mcp', '/mcp/'].includes(url.pathname)
    )
      return
    return new URL('/mcp', url.origin)
  } catch {
    return
  }
}

export function parseEnvironments(data: unknown): Map<string, Link> {
  const links = Array.isArray(data) ? data : (data as { links?: unknown } | null)?.links
  const result = new Map<string, Link>()
  if (!Array.isArray(links)) return result
  const repeated = new Set<string>()
  for (const row of links) {
    if (!isId(row?.environmentId)) continue
    const id = row.environmentId
    if (result.has(id)) {
      repeated.add(id)
      continue
    }
    const label =
      typeof row.label === 'string'
        ? row.label
            .replace(/[\p{Cc}\p{Cf}]/gu, '')
            .trim()
            .slice(0, 100)
        : ''
    const url: URL | undefined = Array.isArray(row.urls)
      ? row.urls.map(endpointOf).find(Boolean)
      : undefined
    const expired =
      row.status === 'expired' || (row.expiresAt != null && Date.parse(row.expiresAt) <= Date.now())
    const status = expired
      ? 'expired'
      : row.access === 'read-only'
        ? 'read-only'
        : !url
          ? 'unsupported'
          : row.status === 'reachable'
            ? 'reachable'
            : 'unreachable'
    result.set(id, {
      id,
      label: label || url?.host || id,
      host: url?.host ?? '',
      status,
      endpoint: url?.href,
    })
  }
  for (const id of repeated) result.delete(id)
  return result
}

export class Destinations {
  private readonly histories = new Map<string, SendHistory>()
  private readonly preference: string
  private links = new Map<string, Link>()
  private refreshing?: Promise<void>

  constructor(
    private readonly folder: string,
    private readonly paths: T3Paths,
    private readonly host: Host,
    private readonly sessions: Sessions,
  ) {
    this.preference = join(folder, 'environment-' + profileKey(paths) + '.json')
  }

  private historyFor(id?: string) {
    const key = id === undefined ? '' : checkedEnvironment(id)
    let history = this.histories.get(key)
    if (!history) {
      history = new SendHistory(this.folder, this.paths, id)
      this.histories.set(key, history)
    }
    return history
  }

  async history(id?: string) {
    const history = await this.historyFor(id).read()
    // Load the last machine from disk before any slower CLI discovery resolves.
    const lastEnvironmentId = id === undefined ? await this.last() : undefined
    return lastEnvironmentId ? { ...history, lastEnvironmentId } : history
  }

  private async last() {
    try {
      const record = JSON.parse(await readFile(this.preference, 'utf8'))
      return checkedEnvironment(record.environmentId)
    } catch {
      return undefined
    }
  }

  private async remember(target: T3Target, receipt: T3Delivery) {
    await this.historyFor(target.environmentId).remember(target, receipt)
    const tmp = this.preference + '.' + randomUUID() + '.tmp'
    try {
      if (target.environmentId === undefined) {
        await unlink(this.preference)
      } else {
        await writeFile(tmp, JSON.stringify({ environmentId: target.environmentId }), {
          flag: 'wx',
          mode: 0o600,
        })
        await rename(tmp, this.preference)
      }
    } catch {
      // A receipt remains valid even when preferences cannot be saved.
      await unlink(tmp).catch(() => undefined)
    }
  }

  private async refresh() {
    this.refreshing ??= this.host
      .linkedEnvironments()
      .then((data) => {
        this.links = parseEnvironments(data)
      })
      .catch(() => {
        this.links.clear()
      }) // An older CLI still supports local sends.
      .finally(() => {
        this.refreshing = undefined
      })
    return this.refreshing
  }

  async environments() {
    const [lastEnvironmentId] = await Promise.all([this.last(), this.refresh()])
    const linked = [...this.links.values()].map(({ endpoint, ...item }) => ({
      ...item,
      connected: !!endpoint && this.sessions.isConnected(item.id, endpoint),
    }))
    return { linked, lastEnvironmentId }
  }

  private endpoint(id: string) {
    const item = this.links.get(checkedEnvironment(id))
    if (item?.status !== 'reachable' || !item.endpoint)
      throw new Error(
        'This environment is unavailable. Check linked environments in T3 Code, then refresh.',
      )
    return item.endpoint
  }

  private async recheck(id: string) {
    // Refuse to upload to a machine that was unlinked or changed after selection.
    const expected = this.endpoint(id)
    await this.refresh()
    if (this.endpoint(id) !== expected)
      throw new Error('The environment address changed. Refresh and sign in again.')
    return expected
  }

  async connect(id: string) {
    return this.sessions.connect(id, await this.recheck(id))
  }

  async disconnect(id: string) {
    await this.sessions.disconnect(checkedEnvironment(id))
    if ((await this.last()) === id) await unlink(this.preference).catch(() => undefined)
  }

  private remote(id: string, endpoint = this.endpoint(id)) {
    return new RemoteT3(endpoint, (name, args, signal) =>
      this.sessions.call(id, endpoint, name, args, signal),
    )
  }

  async projects(id?: string) {
    return id === undefined ? this.host.projects() : this.remote(id).projects()
  }

  async threads(projectId: string, id?: string) {
    return id === undefined ? this.host.threads(projectId) : this.remote(id).threads(projectId)
  }

  async send(
    target: T3Target,
    text: string,
    signal?: AbortSignal,
    files: string[] = [],
    voiceOnly = false,
  ): Promise<T3Delivery> {
    const { environmentId: id } = target
    signal?.throwIfAborted()
    let receipt: T3Delivery
    if (id === undefined) {
      receipt = await this.host.send(target, text, signal)
    } else {
      if (!files.length) throw new Error('The selected environment needs a recording attachment.')
      const remote = this.remote(id, await this.recheck(id))
      signal?.throwIfAborted()
      receipt = { ...(await remote.send(target, text, files, signal, voiceOnly)), environmentId: id }
    }
    if (receipt.status !== 'answered') await this.remember(target, receipt)
    return receipt
  }

  close() {
    return this.sessions.close()
  }
}
