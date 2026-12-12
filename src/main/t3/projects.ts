import { stat } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import type { T3Project } from '../../shared/types'
import { localPath } from './cli'

export const isId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9._:-]{0,255}$/.test(id)

// Project paths stay out of cmd.exe. The manual option is invoked as "." with
// the chosen working directory, which the CLI resolves to a registered project.
export const manualId = '@selected-folder'

async function catalog(home: string): Promise<T3Project[]> {
  const dir = join(home, 'userdata')
  const current = join(dir, 'statev2.sqlite')
  const path = (await stat(current).catch(() => null)) ? current : join(dir, 'state.sqlite')
  // The host CLI has no project list command. Keep this optional read-only
  // compatibility query limited to the project picker, never thread contents.
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const columns = db
      .prepare('PRAGMA table_info(projection_projects)')
      .all()
      .map((row) => row.name)
    const active = ['deleted_at', 'archived_at']
      .filter((c) => columns.includes(c))
      .map((c) => c + ' IS NULL')
    const order = columns.includes('updated_at') ? 'updated_at DESC, title' : 'title'
    const where = active.length ? 'WHERE ' + active.join(' AND ') : ''
    const rows = db
      .prepare(
        'SELECT project_id, title, workspace_root FROM projection_projects ' +
          where +
          ' ORDER BY ' +
          order,
      )
      .all()
    const result: T3Project[] = []
    for (const { project_id, title, workspace_root } of rows) {
      if (!isId(project_id) || typeof workspace_root !== 'string' || typeof title !== 'string') continue
      result.push({ id: project_id, name: title || basename(workspace_root), path: workspace_root })
    }
    return result
  } finally {
    db.close()
  }
}

export async function projectsFor(home: string, projectDir?: string) {
  let projects: T3Project[]
  try {
    projects = await catalog(home)
  } catch {
    if (!projectDir) {
      throw new Error('Could not read T3 projects. Open T3 Code, or choose an existing project folder.')
    }
    projects = []
  }
  const preferred = projectDir ? localPath(projectDir) : process.cwd()
  const index = projects.findIndex((project) => project.path && relative(preferred, project.path) === '')
  if (index >= 0) {
    projects.unshift(...projects.splice(index, 1))
  } else if (projectDir) {
    projects.unshift({ id: manualId, name: basename(preferred) || preferred, path: preferred })
  }
  return projects
}
