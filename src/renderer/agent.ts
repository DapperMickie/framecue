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

export async function runAgent(
  rec: Recorder,
  command: AgentCommand,
  blocked: boolean,
  enterStudio: () => void,
) {
  const scenes = rec.advanced ? rec.plan.scenes.map((s) => s.name) : []
  if (command.action === 'status')
    return {
      phase: rec.phase,
      agent: rec.agent,
      scenes,
      scene: scenes.length ? rec.plan.active + 1 : undefined,
      width: rec.preview?.width,
      height: rec.preview?.height,
    }
  if (command.action === 'windows')
    return (await window.studio.sources('window'))
      .filter((w) => w.kind === 'window')
      .map(({ id, name }) => ({ id, name }))
  if (command.action === 'start') {
    if (blocked || rec.phase !== 'idle' || rec.live || document.querySelector('[role=dialog]'))
      throw new Error('Close dialogs, preview and live delivery before starting an agent recording.')
    let target
    if (command.window) {
      const windows = (await window.studio.sources('window')).filter((w) => w.kind === 'window')
      const matches = windows.filter((w) => w.id === command.window || w.name === command.window)
      if (matches.length !== 1) throw new Error('Choose a unique open window by ID or exact title.')
      target = matches[0]
    } else if (!rec.advanced && rec.source.kind !== 'window')
      throw new Error('Select a window first or specify --window.')
    if (document.querySelector('[role=dialog]')) throw new Error('Close the open dialog first.')
    enterStudio()
    const result = await rec.startAgent(target)
    if (!result) throw new Error('Recording did not start.')
    return result
  }
  if (!rec.agent || !rec.recording) throw new Error('No agent recording is active.')
  if (command.action === 'stop') {
    const clip = await rec.stop()
    if (!clip) throw new Error('Unable to finalize recording. Check Framecue.')
    return { path: clip.path, durationMs: clip.durationMs, warning: clip.warning }
  }
  if (rec.phase !== 'recording') throw new Error('Recording is paused.')
  if (command.action === 'scene') {
    if (!rec.advanced) throw new Error('Configure Advanced scenes first.')
    rec.switchScene(command.index, command.transition)
    return { scene: command.index + 1 }
  }
  rec.mark(command)
  return { ok: true }
}
