import { randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { T3Delivery, T3Project, T3Target, T3Thread } from '../../shared/types'
import { modelFlags } from './model'
import { isId } from './projects'

type Fields = Record<string, unknown>
type Call = (name: string, args: Fields, signal?: AbortSignal) => Promise<unknown>
const record = (value: unknown): value is Fields =>
  !!value && typeof value === 'object' && !Array.isArray(value)

// AgentChatFileAttachment in T3's packages/contracts/src/chatAttachment.ts.
const maxBytes = 50 * 1024 * 1024
const accepted = new Set(['preparing', 'queued', 'starting', 'running', 'waiting', 'completed'])
const uncertain = 'Delivery was not confirmed. Check the selected T3 environment before retrying.'

async function recording(path: string, voiceOnly: boolean) {
  const name = basename(path)
  const screenshot = voiceOnly && /^Framecue-[a-f0-9-]{36}-shot-\d+\.png$/.test(name)
  const file =
    isAbsolute(path) &&
    (screenshot || /\.webm$/i.test(name)) &&
    name.length <= 255 &&
    !/[\\\p{Cc}]/u.test(name) &&
    (await lstat(path, { bigint: true }).catch(() => undefined))
  if (!file || !file.isFile() || !file.size)
    throw new Error('Choose an available WebM recording from the library.')
  if (file.size > maxBytes)
    throw new Error('Each remote recording attachment must be 50 MiB or smaller.')
  const item = {
    type: 'file',
    name,
    mimeType: screenshot ? 'image/png' : voiceOnly ? 'audio/webm' : 'video/webm',
    sizeBytes: Number(file.size),
  }
  return { path, file, item }
}

function httpsUrl(value: unknown, base?: URL) {
  if (typeof value === 'string' && value.trim() && URL.canParse(value, base)) {
    const url = new URL(value, base)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (!base || url.origin === base.origin)
    )
      return url
  }
  throw new Error('The upload URL must belong to the selected HTTPS environment.')
}

async function upload(url: URL, source: Awaited<ReturnType<typeof recording>>, signal?: AbortSignal) {
  try {
    // The signed grant can arrive much later than validation. Reject even a
    // same-size replacement. Node also checks the file-backed Blob between reads.
    const { path, file, item } = source
    const body = await openAsBlob(path, { type: item.mimeType })
    const current = await lstat(path, { bigint: true })
    if (
      !current.isFile() ||
      current.dev !== file.dev ||
      current.ino !== file.ino ||
      current.ctimeNs !== file.ctimeNs ||
      current.mtimeNs !== file.mtimeNs ||
      body.size !== item.sizeBytes
    )
      throw new Error()
    const timeout = AbortSignal.timeout(300_000)
    // The signed upload URL alone authorizes this POST. Never forward MCP credentials.
    const response = await fetch(url, {
      method: 'POST',
      body,
      credentials: 'omit',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    await response.body?.cancel()
    if (!response.ok || response.redirected) throw new Error()
  } catch {
    signal?.throwIfAborted()
    throw new Error(
      'Could not upload the recording. Check the connection and the environment’s file limit.',
    )
  }
}

function launchArgs(target: Extract<T3Target, { kind: 'new' }>) {
  modelFlags(target) // Same provider, model and option validation as the local launcher.
  const { projectId, model, provider, options } = target
  return {
    projectId,
    title: target.title.trim() || 'Screen recording',
    clientRequestId: randomUUID(),
    ...(model && {
      modelSelection: { instanceId: provider ?? 'codex', model, ...(options && { options }) },
    }),
  }
}

/** The authenticated call is bound to the selected host. Never delegate to a second environment. */
export class RemoteT3 {
  private readonly endpoint: URL
  constructor(
    endpoint: string,
    private readonly call: Call,
  ) {
    this.endpoint = httpsUrl(endpoint)
  }

  private async *rows(key: 'projects' | 'threads', signal?: AbortSignal, projectId?: string) {
    const tool = key === 'projects' ? 't3_project_list' : 't3_thread_list'
    const filter = projectId ? { projectId, includeSubagents: false } : {}
    let cursor = 0
    for (let page = 0; page < 1000; page++) {
      signal?.throwIfAborted()
      const data = await this.call(tool, { ...filter, cursor, limit: 100 }, signal)
      const rows = record(data) && data[key]
      if (
        !record(data) ||
        !Array.isArray(rows) ||
        data.error ||
        (projectId && data.projectId != null && data.projectId !== projectId)
      )
        throw new Error('T3 returned an unexpected list of ' + key + '.')
      for (const row of rows) if (record(row) && !row.archivedAt && !row.deletedAt) yield row
      const next = data.nextCursor
      if (next == null) return
      if (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= cursor) break
      cursor = next
    }
    throw new Error('T3 returned an incomplete list of ' + key + '. Refresh and try again.')
  }

  async projects(signal?: AbortSignal): Promise<T3Project[]> {
    const projects = new Map<string, T3Project>()
    for await (const row of this.rows('projects', signal)) {
      if (isId(row.id) && typeof row.title === 'string' && row.title.trim())
        projects.set(row.id, {
          id: row.id,
          name: row.title,
          ...(typeof row.workspaceRoot === 'string' && { path: row.workspaceRoot }),
        })
    }
    return [...projects.values()]
  }

  async threads(projectId: string, signal?: AbortSignal): Promise<T3Thread[]> {
    if (!isId(projectId)) throw new Error('Choose a project in this T3 environment.')
    const threads = new Map<string, T3Thread>()
    for await (const row of this.rows('threads', signal, projectId)) {
      if (
        row.projectId !== projectId ||
        row.relationshipToParent === 'subagent' ||
        !isId(row.threadId) ||
        typeof row.title !== 'string'
      )
        continue
      const waiting =
        row.waitingForInput ||
        Number(row.pendingRequestCount) > 0 ||
        ['waiting', 'needs_input', 'needs input'].includes(String(row.status))
      threads.set(row.threadId, {
        id: row.threadId,
        title: row.title || 'Untitled thread',
        status: waiting ? 'waiting' : typeof row.status === 'string' ? row.status : undefined,
        ...(typeof row.model === 'string' && { model: row.model }),
        ...(typeof row.updatedAt === 'string' && { updatedAt: row.updatedAt }),
      })
    }
    return [...threads.values()]
  }

  private async destination(target: Extract<T3Target, { kind: 'existing' }>, signal?: AbortSignal) {
    const thread = (await this.threads(target.projectId, signal)).find(
      (row) => row.id === target.threadId,
    )
    if (!thread) throw new Error('Choose an existing thread in this project.')
    if (thread.status === 'waiting') throw new Error('Answer the pending question in T3 Code first.')
    return thread
  }

  async send(
    target: T3Target,
    message: string,
    files: string[],
    signal?: AbortSignal,
    voiceOnly = false,
  ): Promise<T3Delivery> {
    signal?.throwIfAborted()
    if (!message.trim() || message.length > 120_000 || message.includes('\0'))
      throw new Error('Enter a prompt of up to 120,000 characters.')
    if (files.length < 1 || files.length > 100)
      throw new Error('Send between 1 and 100 recording files at a time.')
    const launch = target.kind === 'new' ? launchArgs(target) : undefined
    if (!launch && target.kind !== 'existing') throw new Error('Choose a new or existing thread.')
    const metadata = await Promise.all(files.map((file) => recording(file, voiceOnly)))
    if (!(await this.projects(signal)).some((row) => row.id === target.projectId))
      throw new Error('Choose a project in this T3 environment.')
    if (target.kind === 'existing') await this.destination(target, signal)

    const pending = new Set<string>()
    const attachments = []
    let dispatched = false
    try {
      for (const source of metadata) {
        const { item } = source
        signal?.throwIfAborted()
        const grant = await this.call('t3_attachment_prepare_upload', { upload: item }, signal)
        if (
          !record(grant) ||
          typeof grant.attachmentId !== 'string' ||
          !/^[a-z0-9_-]{1,128}$/i.test(grant.attachmentId) ||
          pending.has(grant.attachmentId)
        )
          throw new Error('T3 did not prepare a valid attachment.')
        const id = grant.attachmentId
        pending.add(id)
        signal?.throwIfAborted()
        if (grant.error || (typeof grant.expiresAt === 'number' && grant.expiresAt <= Date.now()))
          throw new Error('T3 did not prepare a valid attachment.')
        const url = httpsUrl(grant.uploadUrl ?? grant.relativeUrl, this.endpoint)
        await upload(url, source, signal)
        attachments.push({ ...item, id })
      }

      // Uploads can take minutes. A thread might now be awaiting the user's answer.
      const thread = target.kind === 'existing' ? await this.destination(target, signal) : undefined
      const tool = launch ? 't3_thread_launch' : 't3_thread_send_attachments'
      const args = { ...(launch ?? { threadId: thread?.id }), message, attachments }
      signal?.throwIfAborted()
      dispatched = true
      // Once dispatched the server may have accepted the turn. Don't race it
      // with cancellation, retry or delete uploads after a lost response.
      const result = await this.call(tool, args)
      if (
        !record(result) ||
        result.error ||
        !isId(result.threadId) ||
        !isId(result.runId) ||
        typeof result.status !== 'string' ||
        !accepted.has(result.status) ||
        (launch
          ? result.projectId !== target.projectId
          : result.threadId !== thread?.id || !isId(result.messageId))
      )
        throw new Error(uncertain)
      const selected = record(result.modelSelection) && result.modelSelection.model
      const model =
        thread?.model ?? (typeof selected === 'string' ? selected : launch?.modelSelection?.model)
      const env = target.environmentId
      return {
        threadId: result.threadId,
        status: result.status,
        title: launch?.title ?? thread?.title,
        ...(model && { model }),
        ...(isId(env) && {
          environmentId: env,
          link:
            'https://app.t3.codes/threads/' +
            encodeURIComponent(env) +
            '/' +
            encodeURIComponent(result.threadId),
        }),
      }
    } catch (error) {
      if (dispatched) throw new Error(uncertain)
      const cleanup = AbortSignal.timeout(5000)
      await Promise.allSettled(
        [...pending].map(async (attachmentId) =>
          this.call('t3_attachment_discard', { attachmentId }, cleanup),
        ),
      )
      throw error
    }
  }
}
