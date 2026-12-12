import { useLayoutEffect, useRef } from 'react'
import type { Transition } from '../../shared/scenes'
import { shortcutParts } from '../../shared/shortcuts'
import { Select } from '../components'
import { CaretRightIcon } from '../icons'
import type { Recorder } from '../useRecorder'
import './strip.css'

export function SceneStrip({ rec, mini = false }: { rec: Recorder; mini?: boolean }) {
  const { plan, sceneKeys, busy } = rec
  const active = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [plan.active])

  function hint(name: string, suffix: string) {
    const key = sceneKeys.find((key) => key.endsWith('+' + suffix))
    return key ? name + ' (' + shortcutParts(key, false).join('+') + ')' : name
  }
  const step = (direction: 'previous' | 'next') => {
    const prev = direction === 'previous'
    const label = prev ? 'Previous scene' : 'Next scene'
    return (
      <button
        className="scene-step"
        aria-label={label}
        disabled={busy || plan.scenes.length < 2}
        title={hint(label, prev ? 'PageUp' : 'PageDown')}
        onClick={() => rec.switchScene(direction)}
      >
        <CaretRightIcon
          size={15}
          weight="bold"
          style={prev ? { transform: 'rotate(180deg)' } : undefined}
        />
      </button>
    )
  }
  return (
    <nav className="scene-strip" aria-label="Scenes">
      {step('previous')}
      <div className="scene-track">
        {plan.scenes.map((scene, i) => {
          const current = i === plan.active
          const number = String(i + 1)
          const title =
            scene.name + ' · ' + scene.sources.map((slot) => plan.sources[slot].name).join(' + ')
          return (
            <button
              key={i}
              ref={current ? active : null}
              disabled={busy}
              aria-pressed={current}
              aria-label={'Scene ' + number}
              title={hint(title, number)}
              onClick={() => rec.switchScene(i)}
            >
              <span>{number}</span>
              <b>{scene.name}</b>
            </button>
          )
        })}
      </div>
      {step('next')}
      {!mini && (
        <div className="scene-effect">
          <label htmlFor="studio-transition">Transition</label>
          <Select
            id="studio-transition"
            value={plan.transition}
            disabled={busy}
            onChange={(event) => rec.setTransition(event.target.value as Transition)}
          >
            <option value="cut">Cut</option>
            <option value="fade">Fade</option>
            <option value="slide">Slide</option>
          </Select>
        </div>
      )}
    </nav>
  )
}
