import type { Frame } from './types'
export type Target = Frame & { app?: string; role?: string; name?: string }
export type SelectionInfo = Target & { effect: string }
export type EventInfo = SelectionInfo & { ms: number }
export function cleanTarget(raw: unknown): Target | undefined {
  if (!raw || typeof raw !== 'object') return
  const { x, y, width, height, app, role, name } = raw as Target
  if (
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1.00001 ||
    y + height > 1.00001
  )
    return
  const clean = (s: unknown) =>
    typeof s === 'string' ? s.replace(/[\x00-\x1f]/g, ' ').slice(0, 64) : undefined
  return { x, y, width, height, app: clean(app), role: clean(role), name: clean(name) }
}
export function cleanEvent(raw: EventInfo): EventInfo | undefined {
  const target = cleanTarget(raw)
  if (!target || !Number.isSafeInteger(raw.ms) || raw.ms < 0 || typeof raw.effect !== 'string') return
  if (raw.effect === 'Blur') delete target.name
  return { ...target, effect: raw.effect.slice(0, 24), ms: raw.ms }
}
