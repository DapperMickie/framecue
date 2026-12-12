import type { NewThreadSettings } from './types'

export type ModelPreset = {
  label: string
  provider: string
  model: string
  effort?: 'reasoningEffort' | 'effort' | 'thought_level'
  levels: string[]
  defaultLevel?: string
  fast?: 'serviceTier' | 'fastMode'
  ultracode?: boolean
}

export const providers: Record<string, string> = {
  codex: 'Codex',
  claudeAgent: 'Claude',
  antigravity: 'Antigravity',
}

export const levels: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
  ultrathink: 'Ultrathink',
}

function codex(model: string, label: string, defaultLevel = 'low', max = 'ultra'): ModelPreset {
  const values = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
  return {
    model,
    label,
    provider: 'codex',
    effort: 'reasoningEffort',
    levels: values.slice(0, values.indexOf(max) + 1),
    defaultLevel,
    fast: 'serviceTier',
  }
}

function claude(model: string, label: string, fast = false, defaultLevel = 'medium'): ModelPreset {
  return {
    model,
    label,
    provider: 'claudeAgent',
    effort: 'effort',
    levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink'],
    defaultLevel,
    fast: fast ? 'fastMode' : undefined,
    ultracode: true,
  }
}

function gemini(model: string, label: string, extra = false): ModelPreset {
  return {
    model,
    label,
    provider: 'antigravity',
    effort: 'thought_level',
    levels: extra ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high'],
    defaultLevel: 'high',
  }
}

// A snapshot of the options advertised by T3 Code. The host CLI has no catalog
// method. Users can also supply their own instance/model IDs or inherit a project.
export const presets: ModelPreset[] = [
  codex('gpt-6.3-astra', 'GPT-6.3 Astra', 'medium', 'persistent'),
  codex('gpt-6.2-sol', 'GPT-6.2 Sol'),
  codex('gpt-6.2-astra', 'GPT-6.2 Astra'),
  codex('gpt-6.1-terra', 'GPT-6.1 Terra'),
  codex('gpt-6.1-sol', 'GPT-6.1 Sol'),
  codex('gpt-6-astra', 'GPT-6 Astra', 'medium'),
  codex('gpt-6-luna', 'GPT-6 Luna', 'medium', 'max'),
  claude('claude-opus-5-5', 'Claude Opus 5.5', true),
  claude('claude-sonnet-5-5', 'Claude Sonnet 5.5', false, 'high'),
  claude('claude-fable-5-2', 'Claude Fable 5.2', true),
  claude('claude-haiku-5-5', 'Claude Haiku 5.5'),
  gemini('gemini-4-neon', 'Gemini 4 Neon', true),
  gemini('gemini-4-carbon', 'Gemini 4 Carbon'),
  gemini('gemini-4-hydrogen', 'Gemini 4 Hydrogen', true),
]

export const astra = presets[0].model

export function defaultsFor(model: string): NewThreadSettings {
  const item = presets.find((p) => p.model === model)
  if (model === 'custom') return { provider: 'codex', model: '' }
  if (!item) return {}
  return {
    provider: item.provider,
    model: item.model,
    options: {
      ...(item.effort && item.defaultLevel ? { [item.effort]: item.defaultLevel } : {}),
      ...(item.fast ? { [item.fast]: item.fast === 'serviceTier' ? 'default' : false } : {}),
      ...(item.ultracode ? { ultracode: false } : {}),
    },
  }
}

export function modelPreset(settings: NewThreadSettings) {
  return presets.find((p) => p.model === settings.model && p.provider === settings.provider)
}

export function restoreSettings(saved?: NewThreadSettings): NewThreadSettings {
  if (!saved) return defaultsFor(astra)
  if (!saved.model && !saved.provider) return {}
  if (typeof saved.model !== 'string' || typeof saved.provider !== 'string') return defaultsFor(astra)
  const preset = modelPreset(saved)
  if (!preset) return { provider: saved.provider, model: saved.model }
  const choices = defaultsFor(preset.model)
  const options = choices.options!
  const effort = preset.effort && saved.options?.[preset.effort]
  if (preset.effort && typeof effort === 'string' && preset.levels.includes(effort))
    options[preset.effort] = effort
  if (preset.fast === 'serviceTier' && saved.options?.serviceTier === 'priority')
    options.serviceTier = 'priority'
  if (preset.fast === 'fastMode' && saved.options?.fastMode === true) options.fastMode = true
  if (preset.ultracode && saved.options?.ultracode === true) options.ultracode = true
  return choices
}
