import { CaptureEngine } from './capture'
import { defaultTitle } from '../shared/format'
import type { Clip } from '../shared/types'
import type { ScenePlan } from '../shared/scenes'

import type { AgentCommand } from '../shared/agent'
import type { Recorder } from './useRecorder'
import { paint } from './ink/geometry'

type Annotation = Extract<AgentCommand, { x: number }>

export function annotate(canvas: HTMLCanvasElement, command: Annotation) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Drawing is unavailable.')
  const { x, y } = command
  const color = '#ffda38'
  if ('text' in command) {
    const start =
      command.action === 'point'
        ? { x: x + (x < 0.5 ? 0.14 : -0.14), y: y + (y < 0.5 ? 0.16 : -0.16) }
        : { x, y }
    if (command.action === 'point')
      paint(ctx, { tool: 'arrow', points: [start, { x, y }], weight: 9, color })
    if (command.text)
      paint(ctx, {
        tool: 'text',
        start: command.action === 'point' && start.y < y ? { x: start.x, y: start.y - 0.07 } : start,
        text: command.text,
        color,
        weight: 5,
      })
  } else {
    const tool =
      command.action === 'box' ? 'rectangle' : command.action === 'circle' ? 'ellipse' : 'arrow'
    paint(ctx, {
      tool,
      points: [
        { x, y },
        { x: command.x2, y: command.y2 },
      ],
      weight: 8,
      color,
    })
  }
}

interface Take {
  name: string
  engine: CaptureEngine
  plan?: ScenePlan
  width: number
  height: number
  duration: number
  ink: HTMLCanvasElement | null
  saving?: Promise<Clip>
}

export class AgentSessions {
  readonly takes = new Map<string, Take>()
  private opening = Promise.resolve()
  private queued = 0
  constructor(
    private changed: (clip?: Clip) => void,
    private failed: (error: unknown) => void,
  ) {}
  get busy() {
    return !!(this.queued || this.takes.size)
  }

  stop(key: string) {
    const take = this.takes.get(key)
    if (!take) throw new Error('No matching agent recording.')
    this.changed()
    return (take.saving ??= take.engine.stop().then(
      (clip) => {
        this.takes.delete(key)
        this.changed(clip)
        return clip
      },
      (error) => {
        this.takes.delete(key)
        this.changed()
        this.failed(error)
        throw error
      },
    ))
  }
  stopAll() {
    for (const key of this.takes.keys()) void this.stop(key).catch(() => {})
  }

  async run(rec: Recorder, command: AgentCommand, key: string, blocked: boolean) {
    const api = window.studio
    const take = this.takes.get(key)
    if (command.action === 'windows')
      return (await api.sources('window'))
        .filter((w) => w.kind === 'window')
        .map(({ id, name }) => ({ id, name }))
    if (command.action === 'status') {
      const plan = take ? take.plan : rec.advanced ? rec.plan : undefined
      return {
        agent: key ? !!take : !!this.takes.size,
        phase: take?.saving
          ? 'saving'
          : take
            ? 'recording'
            : key
              ? 'idle'
              : this.takes.size
                ? 'recording'
                : rec.phase,
        scenes: plan?.scenes.map((s) => s.name) ?? [],
        scene: plan ? plan.active + 1 : undefined,
        width: take?.width,
        height: take?.height,
      }
    }
    if (command.action === 'start') {
      const releasePreview = rec.config.autoPreview && rec.phase === 'preview'
      if (
        blocked ||
        (rec.phase !== 'idle' && !releasePreview) ||
        rec.live ||
        document.querySelector('[role=dialog]')
      )
        throw new Error('Close dialogs, preview and live delivery first.')
      this.queued++
      this.changed()
      // Electron consumes one shared source grant per getDisplayMedia request.
      const start = this.opening.then(async () => {
        const plan = !command.window && rec.advanced ? structuredClone(rec.plan) : undefined
        let target = rec.source
        if (command.window) {
          const matches = (await api.sources('window')).filter(
            (w) => w.kind === 'window' && (w.id === command.window || w.name === command.window),
          )
          if (matches.length !== 1) throw new Error('Choose a unique open window by ID or exact title.')
          target = matches[0]
        }
        if (
          plan
            ? !rec.configured || plan.sources.some((s) => !s.id.startsWith('window:'))
            : target.kind !== 'window'
        )
          throw new Error('Select a window first or specify --window.')
        const name = plan ? 'Scenes · ' + plan.sources.length + ' windows' : target.name
        const ended = () => {
          if (this.takes.has(key)) void this.stop(key).catch(() => {})
        }
        if (releasePreview) await rec.closePreview()
        const engine = new CaptureEngine(
          { ...api, begin: (meta) => api.beginAgent(meta) },
          {
            onTime: (ms) => {
              const active = this.takes.get(key)
              if (active && Math.floor(ms / 1000) !== Math.floor(active.duration / 1000)) {
                active.duration = ms
                this.changed()
              }
            },
            onLevels: () => {},
            onEnded: ended,
            onError: (error) => {
              this.failed(error)
              ended()
            },
          },
        )
        try {
          const { width, height } = await engine.preview({
            ...rec.config,
            sourceId: plan?.sources[0].id ?? target.id,
            sourceName: name,
            plan,
            microphone: false,
            systemAudio: false,
          })
          await engine.start(defaultTitle(new Date(), 'Agent'))
          this.takes.set(key, { engine, plan, name, width, height, duration: 0, ink: null })
          return { session: key, width, height, scene: plan ? plan.active + 1 : undefined }
        } catch (error) {
          await engine.close()
          throw error
        }
      })
      this.opening = start.then(
        () => {},
        () => {},
      )
      try {
        return await start
      } finally {
        this.queued--
        this.changed()
      }
    }
    if (!take || take.saving)
      throw new Error('Provide --session with the key returned by start for your active recording.')
    if (command.action === 'stop') {
      const { path, durationMs, warning } = await this.stop(key)
      return { path, durationMs, warning }
    }
    if (command.action === 'scene') {
      const plan = take.plan
      if (!plan?.scenes[command.index]) throw new Error('Choose a configured scene.')
      plan.transition = command.transition ?? plan.transition
      take.engine.switchScene(command.index, plan.transition)
      plan.active = command.index
      take.ink = null
      take.engine.updateInk(null)
      return { scene: command.index + 1 }
    }
    if (command.action === 'clear') take.ink = null
    else {
      take.ink ??= Object.assign(document.createElement('canvas'), {
        width: take.width,
        height: take.height,
      })
      annotate(take.ink, command)
    }
    take.engine.updateInk(take.ink)
    return { ok: true }
  }
}
