import { useEffect, useState } from 'react'
import {
  ArrowsClockwiseIcon,
  ChatCenteredDotsIcon,
  FolderOpenIcon,
  PlusIcon,
  SlidersHorizontalIcon,
} from './icons'
import { ClockCounterClockwiseIcon } from '@phosphor-icons/react/ClockCounterClockwise'
import { astra, restoreSettings } from '../shared/models'
import type { NewThreadSettings, T3History, T3Project, T3Target, T3Thread } from '../shared/types'
import { messageOf } from '../shared/format'
import { Notice, Select } from './components'
import { ModelFields } from './ModelFields'

const api = window.studio
type Kind = T3Target['kind'] | 'last'

export function useDestinations() {
  const [projects, setProjects] = useState<T3Project[]>([])
  const [projectId, setProject] = useState('')
  const [kind, setKind] = useState<Kind>('new')
  const [model, setModel] = useState<NewThreadSettings>(() => restoreSettings())
  const [last, setLast] = useState<T3History['last']>()
  const [threads, setThreads] = useState<T3Thread[]>([])
  const [threadId, setThread] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadingThreads, setLoadingThreads] = useState(false)
  const [problem, setProblem] = useState('')
  const [threadProblem, setThreadProblem] = useState('')
  const [revision, refresh] = useState(0)

  useEffect(() => {
    let current = true
    setLoading(true)
    setProblem('')
    async function load() {
      const history: T3History = await api.history().catch(() => ({}))
      if (!current) return
      setLast(history.last)
      if (!revision) {
        setModel(restoreSettings(history.settings))
        if (history.last) setKind('last')
      }
      const list = await api.projects()
      if (!current) return
      setProjects(list)
      setProject(
        (current) =>
          list.find((p) => p.id === current)?.id ??
          list.find((p) => p.id === history.last?.projectId)?.id ??
          list[0]?.id ??
          '',
      )
      if (!list.length) setProblem('Open a local project in T3 Code, then refresh.')
    }
    void load()
      .catch((error) => {
        if (current) {
          setProblem(messageOf(error))
          setProjects([])
          setProject('')
        }
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [revision])

  useEffect(() => {
    let current = true
    setThreads([])
    setThread('')
    setThreadProblem('')
    if (kind !== 'existing' || !projectId) return
    setLoadingThreads(true)
    api
      .threads(projectId)
      .then((list) => {
        if (current) {
          setThreads(list)
          if (!list.length) setThreadProblem('No threads yet. Create a new thread instead.')
        }
      })
      .catch((error) => {
        if (current) setThreadProblem(messageOf(error))
      })
      .finally(() => {
        if (current) setLoadingThreads(false)
      })
    return () => {
      current = false
    }
  }, [kind, projectId, revision])

  const selected =
    kind === 'last' && last
      ? { id: last.threadId, title: last.title, model: last.model, status: undefined }
      : threads.find((t) => t.id === threadId)
  const project = projects.find((p) => p.id === (kind === 'last' ? last?.projectId : projectId))
  const validModel = model.model === undefined || Boolean(model.model && model.provider)
  const eligible = Boolean(
    project &&
    !loading &&
    (kind === 'new'
      ? validModel
      : selected && (kind === 'last' || !loadingThreads) && selected.status !== 'waiting'),
  )
  function getTarget(title: string): T3Target {
    if (!eligible || !project) throw new Error('Choose a project and thread first.')
    if (kind === 'new') return { kind, projectId: project.id, title, ...model }
    return { kind: 'existing', projectId: project.id, threadId: selected!.id }
  }
  return {
    projects,
    projectId,
    project,
    setProject,
    kind,
    setKind,
    model,
    setModel,
    threads,
    threadId,
    selected,
    last,
    setThread,
    loading,
    loadingThreads,
    problem:
      problem ||
      (kind === 'existing' && threadProblem) ||
      (kind === 'last' &&
        !loading &&
        !project &&
        'The last project is unavailable. Choose a different destination.'),
    refresh: () => refresh((x) => x + 1),
    eligible,
    getTarget,
  }
}

export function TargetFields({
  d,
  settings,
  live = false,
}: {
  d: ReturnType<typeof useDestinations>
  settings: () => void
  live?: boolean
}) {
  const [search, setSearch] = useState('')
  const filtering = d.threads.length > 8
  const matching = filtering
    ? d.threads.filter((t) => t.title.toLowerCase().includes(search.trim().toLowerCase()))
    : d.threads
  const actions = (
    <div className="row target-tools">
      <button
        type="button"
        className="icon tiny"
        title="Refresh projects and threads"
        aria-label="Refresh projects and threads"
        onClick={d.refresh}
      >
        <ArrowsClockwiseIcon size={16} />
      </button>
      <button
        type="button"
        className="icon tiny"
        title="T3 Code settings"
        aria-label="T3 Code settings"
        onClick={settings}
      >
        <SlidersHorizontalIcon size={16} />
      </button>
    </div>
  )
  return (
    <>
      <div className="target-heading">
        {live ? <h3>Destination</h3> : <h2>Send to T3 Code</h2>}
        {actions}
      </div>
      <div role="group" aria-label="Thread destination" className="segment thread-modes">
        {d.last && (
          <button
            type="button"
            title="Last thread you sent to from Framecue"
            aria-pressed={d.kind === 'last'}
            onClick={() => d.setKind('last')}
          >
            <ClockCounterClockwiseIcon size={15} aria-hidden="true" />
            Last thread
          </button>
        )}
        <button type="button" aria-pressed={d.kind === 'new'} onClick={() => d.setKind('new')}>
          <PlusIcon size={15} aria-hidden="true" />
          New thread
        </button>
        <button type="button" aria-pressed={d.kind === 'existing'} onClick={() => d.setKind('existing')}>
          <ChatCenteredDotsIcon size={15} aria-hidden="true" />
          Existing thread
        </button>
      </div>
      {d.kind === 'last' && d.last ? (
        <div className="last-target">
          <ChatCenteredDotsIcon size={22} weight="duotone" />
          <div className="grow">
            <strong title={d.last.title}>{d.last.title}</strong>
            <small title={d.project?.path}>
              {d.project?.name || (d.loading ? 'Loading project…' : 'Unavailable project')}
              {d.last.model ? ' · ' + d.last.model : ''}
            </small>
          </div>
        </div>
      ) : (
        <div className="field has-symbol">
          <label htmlFor="project">Project</label>
          <FolderOpenIcon className="field-symbol" size={17} aria-hidden="true" />
          <Select
            id="project"
            value={d.projectId}
            title={d.project?.path}
            onChange={(event) => {
              setSearch('')
              d.setProject(event.target.value)
            }}
            disabled={d.loading || !d.projects.length}
          >
            {!d.projects.length && (
              <option value="">{d.loading ? 'Looking for projects…' : 'No local projects'}</option>
            )}
            {d.projects.map((p) => (
              <option value={p.id} key={p.id} title={p.path}>
                {p.name}
                {d.projects.some((other) => p.id !== other.id && p.name === other.name)
                  ? ' · ' + p.path
                  : ''}
              </option>
            ))}
          </Select>
        </div>
      )}
      {d.kind === 'new' && <ModelFields settings={d.model} setSettings={d.setModel} />}
      {d.kind === 'existing' && (
        <div className="field">
          <label htmlFor="thread">Thread</label>
          {filtering && (
            <input
              type="search"
              aria-label="Filter threads"
              value={search}
              placeholder="Filter by title"
              onChange={(event) => {
                setSearch(event.target.value)
                d.setThread('')
              }}
            />
          )}
          <Select
            id="thread"
            value={d.threadId}
            disabled={!matching.length || d.loadingThreads}
            onChange={(event) => d.setThread(event.target.value)}
          >
            <option value="">
              {d.loadingThreads
                ? 'Loading threads…'
                : filtering && !matching.length
                  ? 'No matching threads'
                  : 'Choose a thread'}
            </option>
            {matching.map((t) => (
              <option value={t.id} key={t.id} disabled={t.status === 'waiting'}>
                {t.title}
                {t.status === 'waiting' ? ' · Waiting for input' : ''}
                {t.model ? ' · ' + t.model : ''}
              </option>
            ))}
          </Select>
          {d.selected?.model && d.selected.model !== astra && (
            <small>Check that {d.selected.model} can inspect video and audio.</small>
          )}
        </div>
      )}
      {d.problem && <Notice>{d.problem}</Notice>}
    </>
  )
}
