import type { Transition } from './scenes'

export type AgentCommand =
  | { action: 'status' }
  | { action: 'windows' }
  | { action: 'start'; window?: string }
  | { action: 'scene'; index: number; transition?: Transition }
  | { action: 'point' | 'text'; x: number; y: number; text: string }
  | { action: 'box' | 'circle' | 'arrow'; x: number; y: number; x2: number; y2: number }
  | { action: 'clear' }
  | { action: 'stop' }

function coordinate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
    throw new Error('Use coordinates between 0 and 1.')
  return value
}

/** Parse untrusted JSON into plain, explicitly allowlisted commands. */
export function parseAgentCommand(value: unknown): AgentCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a Framecue command.')
  const input = value as Record<string, unknown>
  const { action } = input
  function fields(...allowed: string[]) {
    if (Object.keys(input).some((key) => key !== 'action' && !allowed.includes(key)))
      throw new Error('Unexpected field in Framecue command.')
  }
  switch (action) {
    case 'status':
    case 'windows':
    case 'clear':
    case 'stop':
      fields()
      return { action }
    case 'start': {
      fields('window')
      const target = input.window
      if (target === undefined) return { action }
      if (typeof target !== 'string' || !target.trim() || target.length > 2048 || target.includes('\0'))
        throw new Error('Provide an exact window title or window ID.')
      return { action, window: target }
    }
    case 'scene': {
      fields('index', 'transition')
      const { index, transition } = input
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0)
        throw new Error('Choose a valid scene number.')
      if (transition === undefined) return { action, index }
      if (transition !== 'cut' && transition !== 'fade' && transition !== 'slide')
        throw new Error('Choose cut, fade or slide.')
      return { action, index, transition }
    }
    case 'point':
    case 'text': {
      fields('x', 'y', 'text')
      const text = action === 'point' && input.text === undefined ? '' : input.text
      if (
        typeof text !== 'string' ||
        text.length > 512 ||
        text.includes('\0') ||
        (action === 'text' && !text.trim())
      )
        throw new Error('Provide a label up to 512 characters long.')
      return { action, x: coordinate(input.x), y: coordinate(input.y), text }
    }
    case 'box':
    case 'circle':
    case 'arrow': {
      fields('x', 'y', 'x2', 'y2')
      const x = coordinate(input.x),
        y = coordinate(input.y)
      const x2 = coordinate(input.x2),
        y2 = coordinate(input.y2)
      if (action === 'arrow' ? x === x2 && y === y2 : x === x2 || y === y2)
        throw new Error('Choose distinct coordinates for a visible mark.')
      return { action, x, y, x2, y2 }
    }
    default:
      throw new Error('Unknown Framecue command.')
  }
}
