import { SmartPicker } from './SmartPicker'
import { effects, type Effect } from './smart'
import type { Target, SelectionInfo } from '../../shared/selection'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { ArrowUUpLeftIcon } from '@phosphor-icons/react/ArrowUUpLeft'
import { ArrowUUpRightIcon } from '@phosphor-icons/react/ArrowUUpRight'
import { RectangleIcon } from '@phosphor-icons/react/Rectangle'
import { TextTIcon } from '@phosphor-icons/react/TextT'
import {
  ArrowUpRightIcon,
  CheckIcon,
  CircleIcon,
  DotsSixVerticalIcon,
  EyeSlashIcon,
  PencilSimpleIcon,
  SquareIcon,
  TrashIcon,
} from '../icons'
import {
  InkHistory,
  paint,
  paintLabel,
  pointInImage,
  rasterSize,
  squareEnd,
  type Label,
  type Stroke,
  type Tool,
} from './geometry'
import './ink.css'

const tools = [
  ['pen', 'Pen', 'P', PencilSimpleIcon, ''],
  ['rectangle', 'Rectangle', 'R', RectangleIcon, ' · Shift for a square'],
  ['ellipse', 'Ellipse', 'O', CircleIcon, ' · Shift for a circle'],
  ['arrow', 'Arrow', 'A', ArrowUpRightIcon, ''],
  ['text', 'Text', 'T', TextTIcon, ' · Click to type, Enter to finish'],
] as const
const colors = { Red: '#ff405f', Yellow: '#ffda38', Cyan: '#33e4ff', White: '#ffffff' }
const weights = { Thin: 2.5, Medium: 5, Thick: 10 }

interface InkProps {
  quick?: boolean
  source?: () => HTMLImageElement | HTMLVideoElement | null
  targets?: Target[]
  initial?: SelectionInfo
  onSelection?: (t: SelectionInfo) => void
  onSelections?: (t: SelectionInfo[]) => void
  active: boolean
  onDone: () => void
  onCancel?: () => void
  onChange?: (canvas: HTMLCanvasElement | null) => void
  onStop?: () => void
}

function Action({
  name,
  hint,
  pressed,
  disabled,
  run,
  children,
  variant,
}: {
  name: string
  hint?: string
  pressed?: boolean
  disabled?: boolean
  run: () => void
  children: ReactNode
  variant?: string
}) {
  return (
    <button
      type="button"
      className={variant}
      aria-label={name}
      title={hint || name}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={run}
    >
      {children}
    </button>
  )
}

// Position the palette within the available travel on each axis. A resize
// keeps both ends reachable even after the controls wrap to another row.
function Palette({ children, hidden }: { children: ReactNode; hidden: boolean }) {
  const grip = useRef<{ x: number; y: number } | null>(null)
  const [offset, setOffset] = useState({ x: 50, y: 0 })
  const { x, y } = offset
  return (
    <div className="ink-dock" hidden={hidden}>
      <div
        role="toolbar"
        aria-label="Drawing tools"
        className="ink-toolbar"
        style={{ left: x + '%', top: y + '%', transform: `translate(-${x}%, -${y}%)` }}
      >
        <div
          className="ink-grip"
          title="Drag to move · Double-click to center"
          onDoubleClick={() => setOffset({ x: 50, y: 0 })}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            const box = e.currentTarget.parentElement!.getBoundingClientRect()
            grip.current = { x: e.clientX - box.left, y: e.clientY - box.top }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (!grip.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
            const bar = e.currentTarget.parentElement!
            const dock = bar.parentElement!.getBoundingClientRect()
            const ratio = (pos: number, travel: number) =>
              travel > 0 ? Math.max(0, Math.min(100, (100 * pos) / travel)) : 50
            setOffset({
              x: ratio(e.clientX - dock.left - grip.current.x, dock.width - bar.offsetWidth),
              y: ratio(e.clientY - dock.top - grip.current.y, dock.height - bar.offsetHeight),
            })
          }}
          onLostPointerCapture={() => {
            grip.current = null
          }}
        >
          <DotsSixVerticalIcon size={18} weight="bold" />
        </div>
        {children}
      </div>
    </div>
  )
}

export function InkSurface({
  active,
  quick,
  onDone,
  onChange,
  onStop,
  onCancel,
  source,
  targets,
  initial,
  onSelection,
  onSelections,
}: InkProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const changed = useRef(onChange)
  const [history] = useState(() => {
    const h = new InkHistory()
    if (initial)
      h.add({ tool: 'rectangle', points: [], color: colors.Red, weight: 5, selection: initial })
    return h
  })
  const [smart, setSmart] = useState(false)
  const [held, setHeld] = useState(false)
  const [effect, setEffect] = useState<Effect>('Box')
  const [caption, setCaption] = useState('')
  const hover = useRef<Stroke | null>(null)
  const smartActive = active && (smart || held || quick)
  useEffect(() => {
    if (!quick || !active) return
    let ended = false
    const finish = () => {
      if (!ended) {
        ended = true
        onDone()
      }
    }
    const release = (e: KeyboardEvent) => {
      if (e.key === 'F7' || e.key === 'Control' || e.key === 'Shift') finish()
    }
    const check = (e: MouseEvent) => {
      if (!e.ctrlKey && !e.shiftKey) finish()
    }
    window.addEventListener('mousemove', check)
    window.addEventListener('keyup', release)
    return () => {
      window.removeEventListener('keyup', release)
      window.removeEventListener('mousemove', check)
    }
  }, [quick, active, onDone])
  useLayoutEffect(() => {
    if (!smartActive && hover.current) preview()
  }, [smartActive])
  function preview(t?: Target) {
    hover.current = t
      ? {
          tool: 'rectangle',
          points: [],
          color: '#58b0ff',
          weight: 4,
          selection: { ...t, effect: 'Box' },
        }
      : null
    if (canvas.current) render()
  }
  function pin(t: Target, _shift: boolean, photo?: HTMLCanvasElement) {
    const selection = { ...t, effect: quick ? 'Box' : effect }
    if (effect === 'Label' && caption.trim()) selection.name = caption.trim()
    const number =
      history.marks.filter((m) => m.tool !== 'text' && m.selection?.effect === 'Number').length + 1
    history.add({
      tool: 'rectangle',
      points: [],
      weight,
      color,
      selection,
      photo: effect === 'Blur' || effect === 'Zoom' ? photo : undefined,
      caption:
        effect === 'Number'
          ? String(number)
          : effect === 'Label'
            ? caption.trim() || t.name || t.role || 'Label'
            : undefined,
    })
    onSelection?.(selection)
    refresh()
  }
  useEffect(() => {
    if (!active) {
      setHeld(false)
      setSmart(false)
      return
    }
    const release = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 's') setHeld(false)
    }
    const blur = () => setHeld(false)
    window.addEventListener('keyup', release)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keyup', release)
      window.removeEventListener('blur', blur)
    }
  }, [active])
  const [tool, select] = useState<Tool>('pen')
  const [color, setColor] = useState(colors.Red)
  const [weight, setWeight] = useState(weights.Medium)
  const [hidden, setHidden] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [, updateButtons] = useState(0)
  const draft = useRef<{ id: number; mark: Stroke } | null>(null)
  const label = useRef<Label | null>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [typing, setTyping] = useState(false)
  const frame = useRef(0)
  // Cache completed marks once per edit. During a drag only the draft changes.
  const [base] = useState(() => document.createElement('canvas'))

  useLayoutEffect(() => {
    changed.current = onChange
  }, [onChange])

  function render() {
    cancelAnimationFrame(frame.current)
    frame.current = 0
    const target = canvas.current!
    const ctx = target.getContext('2d')!
    ctx.clearRect(0, 0, target.width, target.height)
    if (history.marks.length) ctx.drawImage(base, 0, 0)
    if (hover.current) paint(ctx, hover.current)
    if (draft.current) paint(ctx, draft.current.mark)
    if (label.current && editor.current) {
      // The canvas owns the visible text. A transparent native editor supplies
      // caret, selection, clipboard, IME composition and keyboard navigation.
      const { x, y, w, h, size } = paintLabel(ctx, label.current)
      const scale = target.getBoundingClientRect().width / target.width
      Object.assign(editor.current.style, {
        left: x * scale + 'px',
        top: y * scale + 'px',
        width: w * scale + 2 + 'px',
        height: h * scale + 'px',
        fontSize: size * scale + 'px',
        caretColor: label.current.color,
      })
    }
    changed.current?.(
      hover.current || draft.current || label.current?.text || history.marks.length ? target : null,
    )
  }

  function refresh() {
    const target = canvas.current!
    if (history.marks.length) {
      if (base.width !== target.width || base.height !== target.height) {
        base.width = target.width
        base.height = target.height
      }
      const ctx = base.getContext('2d')!
      ctx.clearRect(0, 0, base.width, base.height)
      for (const mark of history.marks) paint(ctx, mark)
    }
    render()
    onSelections?.(history.marks.flatMap((m) => (m.tool !== 'text' && m.selection ? [m.selection] : [])))
    updateButtons((n) => n + 1)
  }

  useLayoutEffect(() => {
    const target = canvas.current!
    const resize = () => {
      const bounds = target.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      const { width, height } = rasterSize(
        bounds.width,
        bounds.height,
        devicePixelRatio,
        !!changed.current,
      )
      if (target.width === width && target.height === height) {
        if (label.current) render()
        return
      }
      target.width = width
      target.height = height
      refresh()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(target, { box: 'device-pixel-content-box' })
    resize()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame.current)
      changed.current?.(null)
    }
  }, [])

  function finishText(commit = true) {
    if (!label.current) return
    if (commit && label.current.text.trim()) history.add(label.current)
    label.current = null
    setTyping(false)
    refresh()
  }

  useLayoutEffect(() => {
    if (!typing) return
    render()
    editor.current?.focus({ preventScroll: true })
  }, [typing])

  function cancel() {
    if (!draft.current) return
    const id = draft.current.id
    draft.current = null
    if (canvas.current?.hasPointerCapture(id)) canvas.current.releasePointerCapture(id)
    setDrawing(false)
    render()
  }

  function edit(action: 'undo' | 'redo' | 'clear') {
    cancel()
    history[action]()
    refresh()
  }

  useLayoutEffect(() => {
    if (!active) {
      cancel()
      finishText()
      setHidden(false)
    }
  }, [active])

  useEffect(() => {
    if (!active) return
    function keydown(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        (e.target instanceof Element &&
          e.target.closest('input, textarea, select, [contenteditable], [role="dialog"]'))
      )
        return
      const key = e.key.toLowerCase()
      const chosen = tools.find((entry) => entry[2].toLowerCase() === key)
      if (e.ctrlKey || e.metaKey) {
        if (key === 'z') edit(e.shiftKey ? 'redo' : 'undo')
        else if (key === 'y') edit('redo')
        else return
      } else if (key === 's' && !draft.current) {
        setHeld(true)
      } else if (key === 'escape') {
        if (draft.current) cancel()
        else (onCancel ?? onDone)()
      } else if (key === 'h') {
        if (!e.repeat) setHidden((current) => !current)
      } else if (key === 'c') {
        if (!e.repeat) edit('clear')
      } else if (chosen) {
        setSmart(false)
        select(chosen[0])
      } else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  })

  function move(e: PointerEvent<HTMLCanvasElement>) {
    if (e.pointerId !== draft.current?.id) return
    const { mark } = draft.current
    const bounds = e.currentTarget.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return cancel()
    if (mark.tool === 'pen') {
      const samples = e.nativeEvent.getCoalescedEvents?.()
      for (const sample of samples?.length ? samples : [e]) {
        const point = pointInImage(sample.clientX, sample.clientY, bounds)
        const last = mark.points[mark.points.length - 1]
        if (point.x !== last.x || point.y !== last.y) mark.points.push(point)
      }
    } else {
      const point = pointInImage(e.clientX, e.clientY, bounds)
      mark.points[1] =
        e.shiftKey && mark.tool !== 'arrow'
          ? squareEnd(mark.points[0], point, bounds.width, bounds.height)
          : point
    }
    if (!frame.current) frame.current = requestAnimationFrame(render)
  }

  return (
    <div
      className="ink-surface"
      data-active={active}
      onContextMenu={(e) => {
        e.preventDefault()
        setHidden(false)
      }}
    >
      <canvas
        ref={canvas}
        className="ink-canvas"
        aria-label="Recording annotations"
        style={{ cursor: tool === 'text' ? 'text' : 'crosshair' }}
        onPointerDown={(e) => {
          if (!active || draft.current || !e.isPrimary || e.button !== 0) return
          e.preventDefault()
          if (label.current) return finishText()
          const start = pointInImage(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())
          if (tool === 'text') {
            label.current = { tool, color, weight, start, text: '' }
            setTyping(true)
            return
          }
          e.currentTarget.setPointerCapture(e.pointerId)
          draft.current = { id: e.pointerId, mark: { tool, color, weight, points: [start] } }
          setDrawing(true)
          render()
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          if (e.pointerId !== draft.current?.id) return
          move(e)
          if (!draft.current) return
          const { mark } = draft.current
          const [a, b] = mark.points
          if (mark.tool === 'pen' || a.x !== b.x || a.y !== b.y) history.add(mark)
          draft.current = null
          setDrawing(false)
          refresh()
        }}
        onPointerCancel={(e) => {
          if (draft.current?.id === e.pointerId) cancel()
        }}
        onLostPointerCapture={(e) => {
          if (draft.current?.id === e.pointerId) cancel()
        }}
      />
      {smartActive && (
        <SmartPicker
          source={source ?? (() => document.querySelector<HTMLVideoElement>('video.stream'))}
          targets={targets}
          onPreview={preview}
          onPick={pin}
        />
      )}
      {typing && (
        <textarea
          ref={editor}
          className="ink-editor"
          aria-label="Drawing text"
          title="Enter to finish · Shift+Enter for a new line · Esc to cancel"
          spellCheck={false}
          maxLength={512}
          onBlur={() => finishText()}
          onInput={(event) => {
            if (!label.current) return
            label.current.text = event.currentTarget.value
            render()
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
              event.preventDefault()
              finishText(event.key === 'Enter')
            }
          }}
        />
      )}
      {active && (
        <Palette hidden={!!quick || hidden || (!!onStop && drawing)}>
          <div className="ink-group">
            <Action
              name="Smart Select"
              pressed={smartActive}
              hint="Hold S to preview · Scroll for size · Click to pin or drag manually"
              run={() => setSmart(!smart)}
            >
              Smart <kbd>S</kbd>
            </Action>
            {smartActive && (
              <select
                aria-label="Highlight style"
                value={effect}
                onChange={(e) => setEffect(e.target.value as Effect)}
              >
                {effects.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            )}
            {smartActive && effect === 'Label' && (
              <input
                aria-label="Highlight label"
                placeholder="Label"
                maxLength={60}
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
              />
            )}
            {tools.map(([id, name, key, Icon, help]) => (
              <Action
                key={id}
                name={name}
                hint={`${name} (${key})${help}`}
                pressed={!smartActive && tool === id}
                run={() => {
                  setSmart(false)
                  select(id)
                }}
              >
                <Icon size={19} weight={tool === id ? 'bold' : 'regular'} />
              </Action>
            ))}
          </div>
          <div className="ink-group">
            {Object.entries(colors).map(([name, value]) => (
              <Action
                key={name}
                name={name}
                variant="ink-color"
                pressed={value === color}
                run={() => setColor(value)}
              >
                <span style={{ backgroundColor: value }} />
              </Action>
            ))}
          </div>
          <div className="ink-group">
            {Object.entries(weights).map(([name, value]) => (
              <Action
                key={name}
                name={name}
                variant="ink-weight"
                hint={tool === 'text' ? name + ' text size' : name}
                pressed={weight === value}
                run={() => setWeight(value)}
              >
                <span style={{ width: value + 2, height: value + 2 }} />
              </Action>
            ))}
          </div>
          <div className="ink-group">
            <Action
              name="Undo"
              hint="Undo (Ctrl / ⌘ Z)"
              disabled={!history.canUndo}
              run={() => edit('undo')}
            >
              <ArrowUUpLeftIcon size={18} />
            </Action>
            <Action
              name="Redo"
              hint="Redo (Ctrl / ⌘ Shift Z)"
              disabled={!history.canRedo}
              run={() => edit('redo')}
            >
              <ArrowUUpRightIcon size={18} />
            </Action>
            <Action
              name="Clear drawings"
              hint="Clear drawings (C)"
              disabled={!history.marks.length}
              run={() => edit('clear')}
            >
              <TrashIcon size={17} />
              <kbd>C</kbd>
            </Action>
          </div>
          <div className="ink-group">
            <Action
              name="Hide tools"
              hint="Hide tools (H) · Press H or right-click to show"
              run={() => setHidden(true)}
            >
              <EyeSlashIcon size={18} />
              <kbd>H</kbd>
            </Action>
            <Action
              name={onCancel ? 'Save screenshot' : 'Done'}
              variant="ink-done"
              hint={onCancel ? 'Save screenshot' : 'Keep drawings and return to your app (Esc)'}
              run={onDone}
            >
              <CheckIcon size={15} weight="bold" />
              {onCancel ? 'Save' : 'Done'}
            </Action>
            {onCancel && (
              <Action name="Cancel screenshot" hint="Cancel screenshot (Esc)" run={onCancel}>
                Cancel
              </Action>
            )}
            {onStop && (
              <Action name="Stop recording" variant="ink-stop" run={onStop}>
                <SquareIcon size={12} weight="fill" />
              </Action>
            )}
          </div>
        </Palette>
      )}
    </div>
  )
}
