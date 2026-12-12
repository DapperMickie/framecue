import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T3Paths, CliPreview } from '../shared/bridge'
import type { T3Delivery, T3Project, T3Target, T3Thread } from '../shared/types'
import { locateCli, locateHome, runCli, threadTitle } from './t3/cli'
import { modelFlags } from './t3/model'
import { commandArgs, defaultCommands, type CommandFields, type Operation } from '../shared/commands'
import { isId, manualId, projectsFor } from './t3/projects'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseThreads(data: unknown, projectId: string): T3Thread[] {
  const rows = isRecord(data) ? data.threads : data
  if (!Array.isArray(rows))
    throw new Error('T3 Code returned an unexpected thread list. Update its CLI.')
  const threads: T3Thread[] = []
  for (const row of rows) {
    if (!isRecord(row) || !isId(row.threadId) || typeof row.title !== 'string') continue
    if (row.relationshipToParent === 'subagent' || row.archivedAt || row.deletedAt) continue
    if (projectId !== manualId && row.projectId !== projectId) continue
    const waiting =
      row.waitingForInput === true ||
      Number(row.pendingRequestCount) > 0 ||
      ['waiting', 'needs input', 'needs_input'].includes(String(row.status))
    threads.push({
      id: row.threadId,
      title: row.title || 'Untitled thread',
      status: waiting ? 'waiting' : typeof row.status === 'string' ? row.status : undefined,
      model: typeof row.model === 'string' ? row.model : undefined,
      updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : undefined,
    })
  }
  return threads
}

const hosted = 'https://app.t3.codes/threads/'
const segment = (id: string) => encodeURIComponent(id).replaceAll('.', '%2E')

function threadPath(link: unknown) {
  if (typeof link !== 'string' || !link.startsWith(hosted)) return
  const parts = link.slice(hosted.length).split('/')
  if (parts.length !== 2) return
  try {
    const [environment, thread] = parts.map((segment) => decodeURIComponent(segment))
    if (isId(environment) && isId(thread)) return segment(environment) + '/' + segment(thread)
  } catch {
    // Discard malformed percent escapes.
  }
}

/** Only permit T3's thread route. Never forward a prompt, query string or arbitrary URI. */
export function desktopThreadLink(link: unknown): string | undefined {
  const path = threadPath(link)
  return path ? 't3code://threads/' + path : undefined
}

async function receipt(data: unknown, target: T3Target, home: string): Promise<T3Delivery> {
  if (
    !isRecord(data) ||
    !isId(data.threadId) ||
    (target.kind === 'existing' && data.threadId !== target.threadId) ||
    (target.kind === 'new' && target.projectId !== manualId && data.projectId !== target.projectId) ||
    data.error ||
    ['failed', 'cancelled', 'interrupted', 'rolled_back'].includes(String(data.status)) ||
    (target.kind === 'new' && !isId(data.runId)) ||
    (target.kind === 'existing' &&
      !['started', 'queued', 'steered', 'restarted', 'answered'].includes(String(data.delivery)))
  ) {
    throw new Error('Delivery was not confirmed. Check T3 Code before retrying.')
  }
  const result: T3Delivery = {
    threadId: data.threadId,
    status:
      typeof data.delivery === 'string'
        ? data.delivery
        : typeof data.status === 'string'
          ? data.status
          : 'started',
  }
  const path = threadPath(data.link)
  const thread = segment(data.threadId)
  if (path?.endsWith('/' + thread)) {
    result.link = hosted + path
  } else {
    // `thread start --json` returns the thread and run IDs but omits the
    // hosted link. Reading the local environment ID avoids another CLI call.
    const env = await readFile(join(home, 'userdata', 'environment-id'), 'utf8').catch(() => '')
    if (isId(env.trim())) result.link = hosted + segment(env.trim()) + '/' + thread
  }
  return result
}

export class T3Client {
  private readonly options: T3Paths

  constructor(options: T3Paths = {}) {
    this.options = { ...options }
  }

  private args(operation: Operation, fields: CommandFields = {}) {
    return commandArgs(
      operation,
      this.options.commands?.[operation] ?? defaultCommands[operation],
      fields,
    )
  }

  private async catalog(home: string): Promise<T3Project[]> {
    if (!this.options.commands?.projects) return projectsFor(home, this.options.projectDir)
    const cli = await locateCli(this.options)
    const data = await runCli(cli, this.args('projects'))
    const rows = isRecord(data) ? data.projects : data
    if (!Array.isArray(rows))
      throw new Error('The project command must return an array of projects in JSON.')
    const projects: T3Project[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      if (!isRecord(row) || row.archivedAt || row.deletedAt) continue
      const id = row.projectId ?? row.id
      const name = row.name ?? row.title
      const path = row.path ?? row.workspaceRoot
      if (!isId(id) || seen.has(id) || typeof name !== 'string' || !name.trim()) continue
      seen.add(id)
      const item = { id, name, ...(typeof path === 'string' && { path }) }
      if (item.path && item.path === this.options.projectDir) projects.unshift(item)
      else projects.push(item)
    }
    if (!projects.length && rows.length) throw new Error('Project entries need a projectId and name.')
    return projects
  }

  async check() {
    const { path, home } = await locateCli(this.options)
    const projects = await this.catalog(home)
    if (!projects.length)
      throw new Error('Choose a project folder or add a project in T3 Code to test the CLI.')
    const first = projects[0]
    const manual = first.id === manualId
    const response = await runCli(
      { path, home },
      this.args('list', { project: manual ? '.' : first.id }),
      manual ? first.path : undefined,
    )
    const threads = parseThreads(response, first.id)
    return { path, home, projects: projects.length, project: first.name, threads: threads.length }
  }

  async projects(): Promise<T3Project[]> {
    // Keep an explicitly selected folder visible even before the CLI is set up.
    const home = this.options.projectDir
      ? await locateHome(this.options)
      : (await locateCli(this.options)).home
    return this.catalog(home)
  }

  async linkedEnvironments(): Promise<unknown> {
    if (this.options.commands?.environments === '') return []
    return runCli(await locateCli(this.options), this.args('environments'))
  }

  private async destination(projectId: string) {
    const cli = await locateCli(this.options)
    const projects = await this.catalog(cli.home)
    const project = projects.find((item) => item.id === projectId)
    if (!project) throw new Error('Choose a project from this local T3 Code profile.')
    return {
      cli,
      project: projectId === manualId ? '.' : projectId,
      cwd: projectId === manualId ? project.path : undefined,
    }
  }

  async threads(projectId: string): Promise<T3Thread[]> {
    const { cli, project, cwd } = await this.destination(projectId)
    const data = await runCli(cli, this.args('list', { project }), cwd)
    return parseThreads(data, projectId)
  }

  private submission(target: T3Target, project: string) {
    if (target.kind === 'existing') return this.args('send', { project, thread: target.threadId })
    return this.args('start', {
      project,
      title: threadTitle(target.title),
      modelFlags: modelFlags(target),
    })
  }

  /** Resolve names and substitute values without executing any launcher, including a project wrapper. */
  async preview(target: T3Target): Promise<CliPreview> {
    if (target.environmentId !== undefined) throw new Error('Linked environments use T3 attachments.')
    const { path } = await locateCli(this.options)
    const manual = target.projectId === manualId
    const project = manual ? '.' : target.projectId
    return {
      launcher: path,
      args: this.submission(target, project),
      ...(target.kind === 'existing' && { preflight: this.args('list', { project }) }),
      ...(manual && { cwd: this.options.projectDir }),
    }
  }

  async send(target: T3Target, message: string, signal?: AbortSignal): Promise<T3Delivery> {
    if (target.environmentId !== undefined) throw new Error('Choose a local T3 destination.')
    signal?.throwIfAborted()
    if (typeof message !== 'string' || !message.trim() || message.includes('\0')) {
      throw new Error('Enter a prompt before sending.')
    }
    const { cli, project, cwd } = await this.destination(target.projectId)
    let title: string
    let model: string | undefined
    if (target.kind === 'existing') {
      // Recheck immediately before sending. Recent t3 versions treat a send to
      // a thread with a pending question as an answer to that question.
      const data = await runCli(cli, this.args('list', { project }), cwd, undefined, signal)
      signal?.throwIfAborted()
      const thread = parseThreads(data, target.projectId).find((item) => item.id === target.threadId)
      if (!thread) throw new Error('Choose an existing thread in this project.')
      if (thread.status === 'waiting') throw new Error('Answer the pending question in T3 Code first.')
      title = thread.title
      model = thread.model
    } else if (target.kind === 'new') {
      title = threadTitle(target.title)
      model = target.model
    } else {
      throw new Error('Choose an existing or new T3 thread.')
    }
    // Never retry automatically. A lost CLI response can follow a successful send.
    const args = this.submission(target, project)
    const delivery = await receipt(await runCli(cli, args, cwd, message, signal), target, cli.home)
    return { ...delivery, title, ...(model && { model }) }
  }
}
