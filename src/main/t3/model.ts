import type { T3Target } from '../../shared/types'
import { isId } from './projects'

// Some providers use a namespaced model slug, for example vendor/model:variant.
// Keep arbitrary option text and command syntax out of Windows batch launchers.
const slug = /^[A-Za-z0-9_][A-Za-z0-9_.:@+-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:@+-]*)*$/
const key = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

export function modelFlags(target: Extract<T3Target, { kind: 'new' }>): string[] {
  const { model, provider, options = {} } = target
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Choose valid T3 model options.')
  }
  const entries = Object.entries(options)
  if (model === undefined) {
    if (provider !== undefined || entries.length) {
      throw new Error('Choose a model before setting a provider or model options.')
    }
    return []
  }
  if (typeof model !== 'string' || model.length > 256 || !slug.test(model)) {
    throw new Error(provider === undefined ? 'Choose a valid Codex model.' : 'Choose a valid T3 model.')
  }
  // Saved presets from before provider selection always referred to Codex.
  const instance = provider === undefined ? 'codex' : provider
  if (!isId(instance)) throw new Error('Choose a valid T3 provider.')
  if (entries.length > 16) throw new Error('Too many T3 model options.')
  const flags = ['--provider', instance, '--model', model]
  for (const [name, value] of entries) {
    if (
      !key.test(name) ||
      name === 'prototype' ||
      Object.hasOwn(Object.prototype, name) ||
      (typeof value !== 'boolean' &&
        (typeof value !== 'string' || value.length > 128 || !slug.test(value)))
    ) {
      throw new Error('Choose valid T3 model options.')
    }
    flags.push('--option', name + '=' + String(value))
  }
  return flags
}
