import { useEffect, useRef, useState } from 'react'
import { ArrowsLeftRightIcon } from '@phosphor-icons/react/ArrowsLeftRight'
import { CaretUpIcon } from '@phosphor-icons/react/CaretUp'
import {
  AppWindowIcon,
  ArrowsClockwiseIcon,
  CaretDownIcon,
  CheckIcon,
  FilmSlateIcon,
  PlusIcon,
  TrashIcon,
  XIcon,
} from '../icons'
import { Modal, Notice, Select, Spinner } from '../components'
import type { Source } from '../../shared/bridge'
import { messageOf } from '../../shared/format'
import {
  validateScenePlan,
  type Scene,
  type SceneLayout,
  type ScenePlan,
  type Transition,
} from '../../shared/scenes'
import './editor.css'

type Windows = ScenePlan['sources']

const layouts = {
  single: 'Single',
  split: 'Side by side',
  stack: 'Stacked',
  pip: 'Inset',
  grid: 'Grid',
} as const

const positions = {
  single: ['Window'],
  split: ['Left', 'Right'],
  stack: ['Top', 'Bottom'],
  pip: ['Main', 'Inset'],
}

// Generate useful starting views from the selected slots. Stop generating
// once the user has customized the set, including when reopening a preset.
function suggested(sources: Windows, transition: Transition): ScenePlan {
  const scenes: Scene[] = sources.map((_, i) => ({
    name: 'Window ' + (i + 1),
    layout: 'single',
    sources: [i],
  }))
  if (sources.length >= 2) scenes.splice(2, 0, { name: layouts.split, layout: 'split', sources: [0, 1] })
  if (sources.length >= 3)
    scenes.push({ name: layouts.grid, layout: 'grid', sources: sources.map((_, i) => i) })
  return { sources, scenes, active: Math.max(scenes.length - 1, 0), transition }
}

function withoutSlot(plan: ScenePlan, index: number) {
  // Removal is explicit. Replacing a binding never changes scene membership.
  const sources = plan.sources.filter((_, i) => i !== index)
  const scenes: Scene[] = []
  let active = 0
  plan.scenes.forEach((scene, i) => {
    const slots = scene.sources.filter((s) => s !== index).map((s) => (s > index ? s - 1 : s))
    if (!slots.length) return
    if (i <= plan.active) active = scenes.length
    scenes.push({ ...scene, layout: slots.length === 1 ? 'single' : scene.layout, sources: slots })
  })
  return { ...plan, sources, scenes, active }
}

function issue(plan: ScenePlan) {
  if (!plan.sources.length) return ''
  const missing = plan.sources.findIndex((s) => !s.id)
  if (missing !== -1) return 'Choose a window for slot ' + (missing + 1) + '.'
  try {
    validateScenePlan(plan)
    return ''
  } catch (reason) {
    return messageOf(reason)
  }
}

function LayoutIcon({ layout }: { layout: SceneLayout }) {
  return (
    <span aria-hidden className={'se-diagram se-' + layout}>
      <i />
      {layout !== 'single' && <i />}
      {layout === 'grid' && (
        <>
          <i />
          <i />
        </>
      )}
    </span>
  )
}

function PortalPicker({
  sources,
  bind,
  remove,
}: {
  sources: Windows
  bind: (item: Windows[number], slot: number) => void
  remove: (slot: number) => void
}) {
  const missing = sources.findIndex((item) => !item.id)
  const add = (slot: number) =>
    bind(
      {
        id: 'portal-window:' + crypto.randomUUID(),
        name: 'Window ' + ((slot === -1 ? sources.length : slot) + 1),
      },
      slot,
    )
  return (
    <section className="se-picker" aria-label="Window slots">
      <div className="se-heading">
        <h3>
          <AppWindowIcon /> Windows
        </h3>
        <button className="secondary small" onClick={() => add(missing)}>
          <PlusIcon size={15} weight="bold" /> Add window
        </button>
      </div>
      <p>Choose each window in order in the system dialogs when preview or recording starts.</p>
      <div className="se-library">
        {sources.map((w, i) => (
          <div key={i} className="se-position">
            <span className="se-number">{i + 1}</span>
            <span className="se-caption">{w.name}</span>
            {!w.id && (
              <button className="quiet" onClick={() => add(i)}>
                Assign slot
              </button>
            )}
            <button
              className="icon tiny delete"
              aria-label={'Remove window ' + (i + 1)}
              onClick={() => remove(i)}
            >
              <XIcon size={14} />
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}

function WindowPicker({
  sources,
  list,
  loading,
  error,
  refresh,
  bind,
  remove,
}: {
  sources: Windows
  list: Source[]
  loading: boolean
  error: string
  refresh: () => void
  bind: (item: Source, slot: number) => void
  remove: (slot: number) => void
}) {
  const [query, setQuery] = useState('')
  const [replace, setReplace] = useState<number>()
  const target = replace ?? sources.findIndex((item) => !item.id)
  const normalized = query.toLowerCase().trim()
  const items = list.filter((item) => item.name.toLowerCase().includes(normalized))
  const selected = new Map(sources.map((item, index) => [item.id, index]))

  function discard(i: number) {
    setReplace(undefined)
    remove(i)
  }

  return (
    <section className="se-picker" aria-label="Available windows">
      <div className="se-heading">
        <h3>
          <AppWindowIcon /> Windows
        </h3>
        {(list.length > 6 || query) && (
          <input
            type="search"
            aria-label="Find a window"
            placeholder="Find a window"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        <button
          className="icon"
          aria-label="Refresh windows"
          title="Refresh windows"
          disabled={loading}
          onClick={refresh}
        >
          <ArrowsClockwiseIcon size={17} />
        </button>
      </div>
      {target >= 0 && (
        <div className="se-rebind">
          Pick a window for slot {target + 1}
          {replace !== undefined && (
            <button className="quiet" onClick={() => setReplace(undefined)}>
              Cancel
            </button>
          )}
        </div>
      )}
      <div className="se-library">
        {loading ? (
          <div className="loading">
            <Spinner /> Finding windows…
          </div>
        ) : error ? (
          <Notice>{error}</Notice>
        ) : !items.length ? (
          <p>{normalized ? 'No matching windows.' : 'Open or restore a window and refresh.'}</p>
        ) : (
          <div className="se-thumbs">
            {items.map((item) => {
              const index = selected.get(item.id)
              return (
                <button
                  key={item.id}
                  className="source"
                  aria-label={item.name}
                  title={item.name}
                  aria-pressed={index !== undefined}
                  disabled={target >= 0 && index !== undefined}
                  onClick={() => {
                    if (index !== undefined) return discard(index)
                    bind(item, target)
                    setReplace(undefined)
                    setQuery('')
                  }}
                >
                  <div className="thumb">
                    {item.thumbnail ? <img src={item.thumbnail} alt="" /> : <AppWindowIcon size={27} />}
                    {index !== undefined && <span>{index + 1}</span>}
                  </div>
                  <span>{item.name}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
      {sources.length > 0 && (
        <div className="se-bindings">
          <div className="se-kicker">Selected windows · {sources.length}</div>
          <div className="se-binding-list">
            {sources.map((item, i) => (
              <div key={i} className="se-binding" data-target={target === i}>
                <button
                  type="button"
                  className="se-replace"
                  title={'Replace ' + item.name + ' in every scene'}
                  aria-label={'Replace window ' + (i + 1)}
                  aria-pressed={replace === i}
                  onClick={() => {
                    setReplace(replace === i ? undefined : i)
                    setQuery('')
                  }}
                >
                  <span className="se-number">{i + 1}</span>
                  <span className="se-caption">{item.id ? item.name : 'Choose a window'}</span>
                  <ArrowsLeftRightIcon size={15} />
                </button>
                <button
                  className="icon tiny delete"
                  title="Remove from all scenes"
                  aria-label={'Remove window ' + (i + 1)}
                  onClick={() => discard(i)}
                >
                  <XIcon size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function Assignments({
  scene,
  windows,
  change,
}: {
  scene: Scene
  windows: Windows
  change: (slots: number[]) => void
}) {
  function swap(i: number, j: number) {
    const order = [...scene.sources]
    ;[order[i], order[j]] = [order[j], order[i]]
    change(order)
  }

  if (scene.layout === 'grid') {
    const used = new Set(scene.sources)
    return (
      <div className="se-grid-slots">
        <div className="se-heading">
          <span className="se-kicker">Grid order</span>
          {used.size < windows.length && (
            <Select
              value=""
              aria-label="Add window to grid"
              onChange={(e) => change([...scene.sources, Number(e.target.value)])}
            >
              <option value="" disabled>
                Add window…
              </option>
              {windows.map(
                (w, index) =>
                  !used.has(index) && (
                    <option key={index} value={index}>
                      {index + 1} · {w.name}
                    </option>
                  ),
              )}
            </Select>
          )}
        </div>
        {scene.sources.map((slot, i) => (
          <div className="se-position" key={slot}>
            <span className="se-number">{i + 1}</span>
            <span className="se-caption" title={windows[slot].name}>
              {windows[slot].name}
            </span>
            <button
              className="icon tiny"
              aria-label={'Move window ' + (slot + 1) + ' up'}
              disabled={!i}
              onClick={() => swap(i, i - 1)}
            >
              <CaretUpIcon size={15} />
            </button>
            <button
              className="icon tiny"
              aria-label={'Move window ' + (slot + 1) + ' down'}
              disabled={i === scene.sources.length - 1}
              onClick={() => swap(i, i + 1)}
            >
              <CaretDownIcon size={15} />
            </button>
            <button
              className="icon tiny delete"
              aria-label={'Remove window ' + (slot + 1) + ' from grid'}
              disabled={used.size <= 2}
              onClick={() => change(scene.sources.filter((s) => s !== slot))}
            >
              <XIcon size={14} />
            </button>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="se-assignments">
      {positions[scene.layout].map((label, i) => (
        <div className="field" key={label}>
          <label htmlFor={'se-slot-' + i}>{label}</label>
          <Select
            id={'se-slot-' + i}
            value={scene.sources[i]}
            onChange={(event) => {
              const next = Number(event.target.value)
              const other = scene.sources.indexOf(next)
              if (other !== -1) swap(i, other)
              else change(scene.sources.map((s, j) => (i === j ? next : s)))
            }}
          >
            {windows.map((w, index) => (
              <option key={index} value={index}>
                {index + 1} · {w.name}
              </option>
            ))}
          </Select>
        </div>
      ))}
      {scene.sources.length === 2 && (
        <button
          className="icon"
          title="Swap windows"
          aria-label="Swap windows"
          onClick={() => swap(0, 1)}
        >
          <ArrowsLeftRightIcon size={18} />
        </button>
      )}
    </div>
  )
}

export function SceneEditor({
  initial,
  close,
  apply,
  portal,
}: {
  portal: boolean
  initial: ScenePlan
  close: () => void
  apply: (plan: ScenePlan) => void
}) {
  const [plan, setPlan] = useState(initial)
  const [automatic, setAutomatic] = useState(!initial.scenes.length)
  const [list, setList] = useState<Source[]>([])
  const [loading, setLoading] = useState(!portal)
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const selected = useRef<HTMLButtonElement>(null)
  const { sources, scenes, active, transition } = plan
  const scene = scenes[active]
  const problem = issue(plan)

  useEffect(() => {
    if (portal) return
    let current = true
    setLoading(true)
    setError('')
    window.studio
      .sources('window')
      .then((items) => {
        if (!current) return
        const available = new Map(items.filter((w) => w.kind === 'window').map((w) => [w.id, w]))
        setList([...available.values()])
        setPlan((old) => ({
          ...old,
          sources: old.sources.map((w) => {
            const item = available.get(w.id)
            return item ? { id: w.id, name: item.name } : { id: '', name: w.name }
          }),
        }))
      })
      .catch((reason) => {
        if (current) setError(messageOf(reason))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [revision, portal])

  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [active, scenes.length])

  function bind({ id, name }: Windows[number], slot: number) {
    if (slot >= 0) {
      setPlan({ ...plan, sources: sources.map((w, i) => (i === slot ? { id, name } : w)) })
      return
    }
    const next = [...sources, { id, name }]
    if (automatic || !sources.length) setPlan(suggested(next, transition))
    else if (sources.length === 1 && scenes.length === 1) {
      // The first window may already have a custom name when the second arrives.
      const pair = suggested(next, transition)
      pair.scenes[0] = scenes[0]
      setPlan(pair)
    } else addScene(next, sources.length)
  }

  function remove(slot: number) {
    const remaining = withoutSlot(plan, slot)
    if (portal)
      remaining.sources = remaining.sources.map((s, i) => ({ ...s, name: 'Window ' + (i + 1) }))
    setPlan(automatic ? suggested(remaining.sources, transition) : remaining)
    if (sources.length === 1) setAutomatic(true)
  }

  function addScene(next = sources, slot = scene?.sources[0] ?? 0) {
    const newSource = next.length > sources.length
    const prefix = newSource ? 'Window ' : 'Scene '
    let number = newSource ? next.length : scenes.length + 1
    const names = new Set(scenes.map((item) => item.name))
    while (names.has(prefix + number)) number++
    const name = prefix + number
    const single: Scene = { name, layout: 'single', sources: [slot] }
    setPlan({ ...plan, sources: next, scenes: [...scenes, single], active: scenes.length })
    setAutomatic(false)
  }

  function change(patch: Partial<Scene>) {
    setAutomatic(false)
    setPlan({
      ...plan,
      scenes: scenes.map((old, index) => (index === active ? { ...old, ...patch } : old)),
    })
  }

  function layout(next: SceneLayout) {
    if (next === scene.layout) return
    const order = new Set(scene.sources)
    sources.forEach((_, i) => order.add(i))
    const slots = [...order].slice(0, next === 'grid' ? sources.length : next === 'single' ? 1 : 2)
    change({
      layout: next,
      sources: slots,
      ...(scene.name === layouts[scene.layout] && { name: layouts[next] }),
    })
  }

  return (
    <Modal title="Set up scenes" close={close} wide>
      <div className="scene-editor">
        {portal ? (
          <PortalPicker sources={sources} bind={bind} remove={remove} />
        ) : (
          <WindowPicker
            sources={sources}
            list={list}
            error={error}
            loading={loading}
            refresh={() => refresh((n) => n + 1)}
            bind={bind}
            remove={remove}
          />
        )}
        <section className="se-scenes" aria-label="Scenes">
          <div className="se-heading">
            <h3>
              <FilmSlateIcon /> Scenes
            </h3>
            <button
              className="secondary small"
              aria-label="Add scene"
              disabled={!sources.length}
              onClick={() => addScene()}
            >
              <PlusIcon size={15} weight="bold" /> Add scene
            </button>
          </div>
          {!scene ? (
            <div className="se-empty">
              <div className="se-example" aria-hidden>
                <i />
                <i>
                  <span />
                  <span />
                  <span />
                </i>
              </div>
              <strong>Compare two windows</strong>
              <p>
                Pick a window to create your first scene. Pick a second for two individual views and a
                side-by-side comparison.
              </p>
            </div>
          ) : (
            <>
              <div className="se-list" aria-label="Choose the opening scene">
                {scenes.map((item, i) => (
                  <button
                    key={i}
                    ref={i === active ? selected : null}
                    title={item.name}
                    aria-label={'Edit ' + (item.name || 'scene ' + (i + 1))}
                    aria-pressed={i === active}
                    onClick={() => setPlan({ ...plan, active: i })}
                  >
                    <LayoutIcon layout={item.layout} />
                    <span className="se-caption">{item.name || 'Untitled'}</span>
                  </button>
                ))}
              </div>
              <div className="se-edit">
                <div className="field">
                  <label htmlFor="se-name">Scene name</label>
                  <div className="row">
                    <input
                      id="se-name"
                      value={scene.name}
                      onChange={(e) => change({ name: e.target.value })}
                      placeholder="Scene name"
                    />
                    <button
                      className="icon delete"
                      aria-label="Delete scene"
                      title="Delete scene"
                      disabled={scenes.length <= 1}
                      onClick={() => {
                        setAutomatic(false)
                        setPlan({
                          ...plan,
                          scenes: scenes.filter((_, i) => i !== active),
                          active: Math.min(active, scenes.length - 2),
                        })
                      }}
                    >
                      <TrashIcon size={18} />
                    </button>
                  </div>
                </div>
                <div className="field">
                  <span className="se-kicker">Layout</span>
                  <div className="se-layouts">
                    {(Object.keys(layouts) as SceneLayout[]).map((key) => (
                      <button
                        key={key}
                        aria-pressed={key === scene.layout}
                        disabled={sources.length < 2 && key !== 'single'}
                        title={key === 'pip' ? 'Picture in picture' : layouts[key]}
                        onClick={() => layout(key)}
                      >
                        <LayoutIcon layout={key} />
                        {layouts[key]}
                      </button>
                    ))}
                  </div>
                </div>
                <Assignments
                  scene={scene}
                  windows={sources}
                  change={(slots) => change({ sources: slots })}
                />
              </div>
            </>
          )}
        </section>
      </div>
      <footer className="se-footer">
        <label htmlFor="se-transition">Transition</label>
        <Select
          id="se-transition"
          value={transition}
          onChange={(e) => setPlan({ ...plan, transition: e.target.value as Transition })}
        >
          <option value="cut">Cut</option>
          <option value="fade">Fade</option>
          <option value="slide">Slide</option>
        </Select>
        <div className="se-summary" aria-live="polite">
          {problem ? (
            <span>{problem}</span>
          ) : (
            scene && (
              <>
                Start on <strong>{scene.name}</strong>
              </>
            )
          )}
        </div>
        <button className="quiet" onClick={close}>
          Cancel
        </button>
        <button
          className="primary"
          disabled={!scene || !!problem || loading || !!error}
          onClick={() => apply({ ...plan, scenes: scenes.map((s) => ({ ...s, name: s.name.trim() })) })}
        >
          <CheckIcon size={17} weight="bold" />
          Apply scenes
        </button>
      </footer>
    </Modal>
  )
}
