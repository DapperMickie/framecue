import { useEffect, useRef, useState } from 'react'
import {
  ArrowsClockwiseIcon,
  ArrowSquareOutIcon,
  ChatCenteredDotsIcon,
  FolderOpenIcon,
  MonitorIcon,
  PlusIcon,
  SlidersHorizontalIcon,
} from './icons'
import { ClockCounterClockwiseIcon } from '@phosphor-icons/react/ClockCounterClockwise'
import { GlobeIcon } from '@phosphor-icons/react/Globe'
import { astra, restoreSettings } from '../shared/models'
import type {
  NewThreadSettings,
  T3Environment,
  T3History,
  T3Project,
  T3Target,
  T3Thread,
} from '../shared/types'
import { messageOf } from '../shared/format'
import { Notice, Select, Spinner } from './components'
import { ModelFields } from './ModelFields'

const api = window.studio
type Kind = T3Target['kind'] | 'last'
type Scope = { environmentId?: string }
type Projects = { scope: Scope; history: T3History; projects: T3Project[]; error?: string }
type Threads = { scope: Scope; projectId: string; threads: T3Thread[]; error?: string }
type Choice = { kind?: Kind; model?: NewThreadSettings; projectId?: string; threadId?: string }

const unavailable = {
  unreachable: 'This environment is offline. Refresh to try again or choose another environment.',
  expired: 'Link this environment again in T3 Settings → Environments, then refresh.',
  unsupported: 'This environment does not support video uploads. Choose another environment.',
  'read-only': 'This environment is read-only. Choose an environment that allows sending.',
}

export function useDestinations() {
  const [scope, setScope] = useState<Scope>({})
  const { environmentId } = scope
  const [linked, setLinked] = useState<T3Environment[]>([])
  const [discovering, setDiscovering] = useState(true)
  const [discoveryError, setDiscoveryError] = useState('')
  const [revision, rescan] = useState(0)
  const [auth, setAuth] = useState<{ id: string; action: 'connect' | 'disconnect'; error?: string }>()
  const [signedOut, setSignedOut] = useState(new Set<string>())
  const [catalog, setCatalog] = useState<Projects>()
  const [listing, setListing] = useState<Threads>()
  const [choice, choose] = useState<Choice>({})
  const interacted = useRef(false)

  function switchEnvironment(id?: string) {
    setScope({ environmentId: id })
    choose({})
  }

  // Local projects load independently. A late discovery result must never move a
  // user's in-progress draft to another machine, even while typing a note.
  useEffect(() => {
    let current = true
    const freeze = () => {
      interacted.current = true
    }
    const events = ['pointerdown', 'keydown', 'input', 'change', 'click']
    for (const event of events) window.addEventListener(event, freeze, true)
    setDiscovering(true)
    setDiscoveryError('')
    void api
      .environments()
      .then(({ linked, lastEnvironmentId }) => {
        if (!current) return
        setLinked(linked)
        if (!revision && lastEnvironmentId && !interacted.current) switchEnvironment(lastEnvironmentId)
      })
      .catch((error) => {
        if (current) setDiscoveryError('Could not check linked environments. ' + messageOf(error))
      })
      .finally(() => {
        if (current) setDiscovering(false)
      })
    return () => {
      current = false
      for (const event of events) window.removeEventListener(event, freeze, true)
    }
  }, [revision])

  const environment = linked.find((entry) => entry.id === environmentId)
  const blocked = !environmentId || discovering
    ? ''
    : !environment
      ? 'This environment is no longer linked. Choose another environment or link it again in T3 Code.'
      : environment.status === 'reachable'
        ? ''
        : unavailable[environment.status]
  const disconnected = Boolean(environmentId && signedOut.has(environmentId))
  const checking = Boolean(environmentId && (discovering || discoveryError))
  const pending = auth && !auth.error ? auth : undefined
  const working = pending?.id === environmentId ? pending?.action : undefined

  // Every switch or refresh creates a new scope. Responses, selections and
  // dispatch must match it, even when two hosts use identical project IDs.
  useEffect(() => {
    if (blocked || disconnected || checking) return
    let current = true
    const { environmentId } = scope
    async function load() {
      const history: T3History = await api.history(environmentId).catch(() => ({}))
      if (!current) return
      // The local preference is available before the linked machines respond.
      // Keep local shortcuts disabled when the previous destination was remote.
      if (!environmentId && !revision && !interacted.current && history.lastEnvironmentId) {
        switchEnvironment(history.lastEnvironmentId)
        return
      }
      try {
        // An encrypted session can still work before discovery reports connected.
        const projects = await api.projects(environmentId)
        if (current) setCatalog({ scope, history, projects })
      } catch (error) {
        if (current) setCatalog({ scope, history, projects: [], error: messageOf(error) })
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [scope, blocked, disconnected, checking, revision])

  const result = catalog?.scope === scope && !blocked && !disconnected && !checking ? catalog : undefined
  const projects = result?.projects ?? []
  const last = result?.history.last
  const kind = choice.kind ?? (last ? 'last' : 'new')
  const model = choice.model ?? restoreSettings(result?.history.settings)
  const projectId =
    projects.find((p) => p.id === choice.projectId)?.id ??
    projects.find((p) => p.id === last?.projectId)?.id ??
    projects[0]?.id ??
    ''
  const project = projects.find((p) => p.id === (kind === 'last' ? last?.projectId : projectId))
  const loading = !result && !blocked && !disconnected && !(environmentId && discoveryError)
  const connected = !disconnected && (environment?.connected || (result && !result.error))

  useEffect(() => {
    if (kind !== 'existing' || !projectId) return
    let current = true
    void api
      .threads(projectId, scope.environmentId)
      .then((threads) => {
        if (current) setListing({ scope, projectId, threads })
      })
      .catch((error) => {
        if (current) setListing({ scope, projectId, threads: [], error: messageOf(error) })
      })
    return () => {
      current = false
    }
  }, [kind, projectId, scope])

  const threadList = listing?.scope === scope && listing.projectId === projectId ? listing : undefined
  const threads = threadList?.threads ?? []
  const threadId = choice.threadId ?? ''
  const loadingThreads = kind === 'existing' && !!projectId && !threadList
  const selected =
    kind === 'last' && last
      ? { id: last.threadId, title: last.title, model: last.model, status: undefined }
      : threads.find((t) => t.id === threadId)
  const validModel = model.model === undefined || Boolean(model.model && model.provider)
  const eligible = Boolean(
    project &&
    !working &&
    !loading &&
    !blocked &&
    (kind === 'new' ? validModel : selected && !loadingThreads && selected.status !== 'waiting'),
  )
  const problem =
    (auth?.id === environmentId && auth?.error) ||
    blocked ||
    result?.error ||
    (result &&
      !projects.length &&
      (environmentId
        ? 'Open a project on this environment, then refresh.'
        : 'Open a local project in T3 Code, then refresh.')) ||
    (kind === 'existing' &&
      threadList &&
      (threadList.error || (!threads.length && 'No threads yet. Create a new thread instead.'))) ||
    (kind === 'last' &&
      result &&
      !project &&
      'The last project is unavailable. Choose a different destination.')

  async function authorize(action: 'connect' | 'disconnect') {
    if (!environmentId || pending) return
    choose({})
    setAuth({ id: environmentId, action })
    try {
      if (action === 'connect') await api.connectEnvironment(environmentId)
      else await api.disconnectEnvironment(environmentId)
      setLinked((list) =>
        list.map((item) =>
          item.id === environmentId ? { ...item, connected: action === 'connect' } : item,
        ),
      )
      setSignedOut((ids) => {
        const next = new Set(ids)
        if (action === 'connect') next.delete(environmentId)
        else next.add(environmentId)
        return next
      })
      setScope((current) => (current.environmentId === environmentId ? { ...current } : current))
      setAuth(undefined)
    } catch (error) {
      setAuth({ id: environmentId, action, error: messageOf(error) })
    }
  }
  function getTarget(title: string): T3Target {
    if (!eligible || !project) throw new Error('Choose a project and thread first.')
    const destination = environmentId ? { environmentId } : {}
    if (kind === 'new') return { kind, projectId: project.id, title, ...model, ...destination }
    return { kind: 'existing', projectId: project.id, threadId: selected!.id, ...destination }
  }
  return {
    linked,
    environmentId,
    environment,
    switchEnvironment,
    discovering,
    discoveryError,
    connected,
    working,
    pending,
    authorize,
    projects,
    projectId,
    project,
    setProject: (projectId: string) => {
      if (project?.id === projectId) return
      setListing(undefined)
      choose({ ...choice, projectId, threadId: undefined })
    },
    kind,
    setKind: (kind: Kind) => {
      if (kind === choice.kind) return
      setListing(undefined)
      choose({ ...choice, kind, threadId: undefined })
    },
    model,
    setModel: (model: NewThreadSettings) => choose({ ...choice, kind: 'new', model }),
    threads,
    threadId,
    selected,
    last,
    setThread: (threadId: string) => choose({ ...choice, threadId }),
    loading,
    loadingThreads,
    problem,
    refresh: () => {
      if (auth?.error) setAuth(undefined)
      setDiscovering(true)
      choose({ ...choice, threadId: undefined })
      setScope({ ...scope })
      rescan((n) => n + 1)
    },
    eligible,
    getTarget,
  }
}

type Destination = ReturnType<typeof useDestinations>

function EnvironmentField({ d }: { d: Destination }) {
  const remote = d.environment
  const ready = remote?.status === 'reachable' && !d.discoveryError
  const Icon = d.environmentId ? GlobeIcon : MonitorIcon
  if (!d.linked.length && !d.environmentId) return null
  return (
    <div className="environment">
      <div className="field environment-picker">
        <label htmlFor="environment">Environment</label>
        <div className="has-symbol">
          <Icon className="field-symbol" size={17} aria-hidden="true" />
          <Select
            id="environment"
            value={d.environmentId ?? ''}
            title={remote?.host}
            onChange={(event) => d.switchEnvironment(event.target.value || undefined)}
          >
            <option value="">This computer</option>
            {d.environmentId && !remote && (
              <option value={d.environmentId}>
                {d.discovering ? 'Checking previous environment…' : 'Previous environment · Unavailable'}
              </option>
            )}
            {d.linked.map((entry) => (
              <option key={entry.id} value={entry.id} title={entry.host}>
                {entry.label}
                {d.linked.some((other) => other.id !== entry.id && other.label === entry.label)
                  ? ' · ' + entry.host
                  : ''}
                {entry.status === 'reachable' ? '' : ' · ' + entry.status}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {(remote?.host || d.connected) && d.environmentId && (
        <div className="environment-session">
          <bdi title={remote?.host}>{remote?.host}</bdi>
          {d.working || d.loading ? (
            <span role="status">
              <Spinner />
              {d.working === 'connect'
                ? 'Waiting for T3…'
                : d.working === 'disconnect'
                  ? 'Disconnecting…'
                  : 'Connecting…'}
            </span>
          ) : d.connected ? (
            <button
              type="button"
              className="quiet"
              disabled={!!d.pending}
              onClick={() => void d.authorize('disconnect')}
              title="Forget this environment’s sign-in on this computer"
            >
              Disconnect
            </button>
          ) : (
            ready && (
              <button
                type="button"
                className="quiet environment-connect"
                disabled={!!d.pending}
                onClick={() => void d.authorize('connect')}
              >
                Sign in with T3 <ArrowSquareOutIcon size={14} aria-hidden="true" />
              </button>
            )
          )}
        </div>
      )}
    </div>
  )
}

export function TargetFields({
  d,
  settings,
  live = false,
}: {
  d: Destination
  settings: () => void
  live?: boolean
}) {
  const actions = (
    <div className="row target-tools">
      {d.discovering && (
        <span className="environment-scan" role="status" aria-label="Checking linked environments">
          <Spinner />
        </span>
      )}
      <button
        type="button"
        className="icon tiny"
        title="Refresh projects and threads"
        aria-label="Refresh projects and threads"
        disabled={!!d.working}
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
      <EnvironmentField d={d} />
      {d.discoveryError && <Notice>{d.discoveryError}</Notice>}
      {(!d.environmentId || (d.projects.length > 0 && !d.working)) && (
        <ThreadFields key={d.environmentId} d={d} />
      )}
      {d.problem && !d.working && <Notice>{d.problem}</Notice>}
    </>
  )
}

function ThreadFields({ d }: { d: Destination }) {
  const [search, setSearch] = useState('')
  const filtering = d.threads.length > 8
  const matching = filtering
    ? d.threads.filter((t) => t.title.toLowerCase().includes(search.trim().toLowerCase()))
    : d.threads
  return (
    <>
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
    </>
  )
}
