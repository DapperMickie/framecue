import { validateScenePlan, type ScenePlan } from '../../shared/scenes'

const key = 'framecue.scenes'

// Native window IDs are short-lived and can be reused by an unrelated app.
// Save the layout and user labels, never window titles, grants or thumbnails.
export function savePreset(plan: ScenePlan) {
  const { active, transition, scenes } = plan
  localStorage.setItem(key, JSON.stringify({ active, transition, scenes, slots: plan.sources.length }))
}

export function loadPreset(): ScenePlan {
  try {
    const { active, transition, scenes, slots } = JSON.parse(localStorage.getItem(key) || 'null')
    if (
      !Array.isArray(scenes) ||
      !Number.isSafeInteger(slots) ||
      slots < 1 ||
      slots > scenes.reduce((n, s) => n + s.sources.length, 0)
    )
      throw new Error('Invalid preset.')
    const sources = Array.from({ length: slots }, (_, i) => ({
      id: String(i),
      name: 'Window ' + (i + 1),
    }))
    const plan = { active, transition, scenes, sources }
    validateScenePlan(plan)
    for (const source of sources) source.id = ''
    return plan
  } catch {
    return { sources: [], scenes: [], active: 0, transition: 'fade' }
  }
}
