export type SceneLayout = 'single' | 'split' | 'pip' | 'stack' | 'grid'
export type Transition = 'cut' | 'fade' | 'slide'

export interface Scene {
  name: string
  layout: SceneLayout
  /** Positions in the plan's source list, in display order. */
  sources: number[]
}

export interface ScenePlan {
  sources: { id: string; name: string }[]
  scenes: Scene[]
  active: number
  transition: Transition
}

/** Check the whole plan before requesting any capture permissions. */
export function validateScenePlan(plan: ScenePlan): void {
  if (!Array.isArray(plan?.sources) || !plan.sources.length)
    throw new Error('Choose a window for your first scene.')
  const selected = new Set<string>()
  for (const [index, source] of plan.sources.entries()) {
    if (typeof source?.id !== 'string' || !source.id.trim())
      throw new Error('Choose a window for source ' + (index + 1) + '.')
    if (selected.has(source.id)) throw new Error('Choose each window once and reuse it across scenes.')
    selected.add(source.id)
  }
  if (!Array.isArray(plan.scenes) || !plan.scenes.length)
    throw new Error('Add a scene before recording.')
  if (!Number.isInteger(plan.active) || !plan.scenes[plan.active])
    throw new Error('Select a starting scene.')
  if (!['cut', 'fade', 'slide'].includes(plan.transition)) throw new Error('Choose a scene transition.')
  const used = new Set<number>()
  for (const [i, scene] of plan.scenes.entries()) {
    if (typeof scene?.name !== 'string' || !scene.name.trim())
      throw new Error('Give scene ' + (i + 1) + ' a name.')
    if (!['single', 'split', 'pip', 'stack', 'grid'].includes(scene.layout))
      throw new Error('Choose a layout for ' + scene.name + '.')
    const slots = scene.sources
    const required = scene.layout === 'single' ? 1 : 2
    if (
      !Array.isArray(slots) ||
      (scene.layout === 'grid' ? slots.length < 2 : slots.length !== required)
    )
      throw new Error(
        scene.name +
          ' needs ' +
          (scene.layout === 'grid'
            ? 'at least two windows.'
            : required === 1
              ? 'one window.'
              : 'two windows.'),
      )
    for (const index of slots) {
      if (!Number.isInteger(index) || index < 0 || index >= plan.sources.length)
        throw new Error('Choose all the windows for ' + scene.name + '.')
      used.add(index)
    }
    if (new Set(slots).size !== slots.length)
      throw new Error('Choose different windows in ' + scene.name + '.')
  }
  const unused = plan.sources.findIndex((_, i) => !used.has(i))
  if (unused >= 0)
    throw new Error(
      'Add ' + (plan.sources[unused].name || 'source ' + (unused + 1)) + ' to a scene or remove it.',
    )
}

function contain(aspect: number, x: number, y: number, width: number, height: number) {
  const w = Math.min(width, height * aspect)
  const h = Math.min(height, width / aspect)
  return { x: x + (width - w) / 2, y: y + (height - h) / 2, width: w, height: h }
}

// If a phone only needs a quarter of the canvas at full height, give the
// browser the remaining space. Keep two narrow windows together in the center.
function divide(length: number, a: number, b: number) {
  const first = Math.min(a, Math.max(length / 2, length - b))
  const second = Math.min(b, length - first)
  return { first, second, offset: (length - first - second) / 2 }
}

/** All rectangles preserve source aspect and use the same units as the canvas. */
export function sceneRects(layout: SceneLayout, aspects: number[], width: number, height: number) {
  const [a, b] = aspects
  switch (layout) {
    case 'single':
      return [contain(a, 0, 0, width, height)]
    case 'split': {
      const { first, second, offset } = divide(width, height * a, height * b)
      return [contain(a, offset, 0, first, height), contain(b, offset + first, 0, second, height)]
    }
    case 'stack': {
      const { first, second, offset } = divide(height, width / a, width / b)
      return [contain(a, 0, offset, width, first), contain(b, 0, offset + first, width, second)]
    }
    case 'pip': {
      const inset = contain(b, 0, 0, width * 0.31, height * 0.42)
      const margin = Math.min(width, height) * 0.035
      inset.x = width - inset.width - margin
      inset.y = height - inset.height - margin
      return [contain(a, 0, 0, width, height), inset]
    }
    case 'grid': {
      const n = aspects.length
      const cols = Math.ceil(Math.sqrt(n))
      const rows = Math.ceil(n / cols)
      const w = width / cols,
        h = height / rows
      return aspects.map((aspect, i) => {
        const row = Math.floor(i / cols)
        const cells = Math.min(cols, n - row * cols)
        const x = (width - cells * w) / 2 + (i % cols) * w
        return contain(aspect, x, row * h, w, h)
      })
    }
  }
}
