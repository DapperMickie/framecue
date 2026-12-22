import { test } from 'node:test'
import assert from 'node:assert/strict'
import { candidates, expanded } from '../src/renderer/ink/smart'
import { cleanEvent } from '../src/shared/selection'
import { recordingPrompt } from '../src/main/prompt'
import type { Clip } from '../src/shared/types'

test('Smart Select finds a control from local pixels and expands to its surroundings', () => {
  const data = new Uint8ClampedArray(200 * 100 * 4)
  for (let y = 30; y < 70; y++) data.fill(255, (y * 200 + 40) * 4, (y * 200 + 160) * 4)
  const options = candidates({ x: 0.5, y: 0.5 }, [], { data, width: 200, height: 100 })
  assert.deepEqual(options[0], { x: 0.2, y: 0.3, width: 0.6, height: 0.4 })
  assert.equal(options.at(-1)?.width, 1)
  const context = expanded(options[0])
  assert.ok(context.width > 0.6 && context.height > 0.4 && context.x >= 0 && context.y >= 0)
})
test('Smart Select respects nested accessible elements and ignores other controls', () => {
  const parent = { role: 'panel', x: 0, y: 0, width: 0.9, height: 0.8 }
  const child = { role: 'button', name: 'Save', x: 0.1, y: 0.3, width: 0.2, height: 0.1 }
  assert.deepEqual(candidates({ x: 0.2, y: 0.35 }, [parent, { ...child, x: 0.55 }, child]).slice(0, 2), [
    child,
    parent,
  ])
})
test('selected controls are timed and blur omits the accessible label', () => {
  const e = {
    ms: 1234,
    role: 'button',
    app: 'Sample',
    name: 'Submit',
    x: 0.1,
    y: 0.2,
    width: 0.3,
    height: 0.1,
    effect: 'Box',
  }
  assert.equal(cleanEvent({ ...e, x: -1 }), undefined)
  assert.equal(cleanEvent({ ...e, effect: 'Blur' })?.name, undefined)
  const prompt = recordingPrompt({ durationMs: 2000, selections: [e] } as Clip, ['file.webm'], '')
  assert.match(prompt, /1.234s · Box · Sample · button · "Submit" · 10%, 20%, 30%, 10%/)
})
