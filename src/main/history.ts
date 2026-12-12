import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T3Paths } from '../shared/bridge'
import type { T3Target, T3Delivery, T3History } from '../shared/types'

// Never let user-entered notes, video paths, or thread contents enter send history.
export function afterDelivery(prior: T3History, target: T3Target, delivery: T3Delivery): T3History {
  const match = prior.last?.threadId === delivery.threadId && prior.last.projectId === target.projectId
  const created = target.kind === 'new'
  return {
    last: {
      projectId: target.projectId,
      threadId: delivery.threadId,
      title: delivery.title || (created ? target.title : (match && prior.last?.title) || 'Last thread'),
      model: delivery.model || (created ? target.model : match ? prior.last?.model : undefined),
    },
    settings: created
      ? {
          provider: target.provider,
          model: target.model,
          options: target.options,
        }
      : prior.settings,
  }
}

export function profileKey(paths: T3Paths, environmentId?: string) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        paths.baseDir || process.env.T3CODE_HOME || '',
        paths.cliPath || process.env.T3CODE_CLI_PATH || '',
        paths.projectDir || '',
        ...(paths.commands ? [paths.commands] : []),
        ...(environmentId ? [{ environmentId }] : []),
      ]),
    )
    .digest('hex')
    .slice(0, 24)
}

export class SendHistory {
  private snapshot?: T3History
  private readonly file: string

  constructor(folder: string, paths: T3Paths, environmentId?: string) {
    this.file = join(folder, 'send-' + profileKey(paths, environmentId) + '.json')
  }

  async read(): Promise<T3History> {
    if (this.snapshot) return this.snapshot
    try {
      const record = JSON.parse(await readFile(this.file, 'utf8'))
      const last = record?.last
      if (
        typeof last?.title === 'string' &&
        typeof last?.projectId === 'string' &&
        typeof last?.threadId === 'string'
      )
        this.snapshot ??= { last, settings: record.settings }
    } catch {
      /* No successful send in this T3 profile yet. */
    }
    return (this.snapshot ??= {})
  }

  async remember(target: T3Target, delivery: T3Delivery) {
    const next = afterDelivery(await this.read(), target, delivery)
    this.snapshot = next
    const temp = this.file + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
      await rename(temp, this.file)
    } catch {
      // Saving the preference must never turn a confirmed send into a failed one.
      await unlink(temp).catch(() => undefined)
    }
  }
}
