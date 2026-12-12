import { astra, defaultsFor, levels, modelPreset, presets, providers } from '../shared/models'
import type { NewThreadSettings } from '../shared/types'
import { Select, Toggle } from './components'
import { CpuIcon } from '@phosphor-icons/react/Cpu'
import { LightningIcon } from '@phosphor-icons/react/Lightning'
import { GaugeIcon } from '@phosphor-icons/react/Gauge'

export function ModelFields({
  settings,
  setSettings,
}: {
  settings: NewThreadSettings
  setSettings: (next: NewThreadSettings) => void
}) {
  const model = modelPreset(settings)
  const custom = !model && settings.model !== undefined
  const options = settings.options || {}
  const fast =
    model?.fast === 'serviceTier' ? options.serviceTier === 'priority' : options.fastMode === true
  const update = (key: string, value: string | boolean) =>
    setSettings({ ...settings, options: { ...options, [key]: value } })
  const toggleFast = () =>
    model?.fast === 'serviceTier'
      ? update('serviceTier', fast ? 'default' : 'priority')
      : update('fastMode', !fast)
  return (
    <>
      <div className="field has-symbol">
        <label htmlFor="model">Model</label>
        <CpuIcon className="field-symbol" size={17} aria-hidden="true" />
        <Select
          id="model"
          value={custom ? 'custom' : settings.model || ''}
          onChange={(event) => setSettings(defaultsFor(event.target.value))}
        >
          <option value="">Project default</option>
          {Object.entries(providers).map(([id, name]) => (
            <optgroup key={id} label={name}>
              {presets
                .filter((item) => item.provider === id)
                .map((item) => (
                  <option value={item.model} key={item.model}>
                    {item.label} · {name}
                  </option>
                ))}
            </optgroup>
          ))}
          <option value="custom">Custom provider and model…</option>
        </Select>
      </div>
      {custom && (
        <div className="custom-model">
          <div className="field">
            <label htmlFor="provider-id">Provider ID</label>
            <input
              id="provider-id"
              value={settings.provider || ''}
              maxLength={128}
              placeholder="codex"
              spellCheck={false}
              onChange={(event) => setSettings({ ...settings, provider: event.target.value.trim() })}
            />
          </div>
          <div className="field">
            <label htmlFor="model-id">Model ID</label>
            <input
              id="model-id"
              value={settings.model || ''}
              maxLength={256}
              placeholder={astra}
              spellCheck={false}
              onChange={(event) => setSettings({ ...settings, model: event.target.value.trim() })}
            />
          </div>
        </div>
      )}
      {model?.effort && (
        <div className="model-options">
          <div className="field effort has-symbol">
            <label htmlFor="effort">Effort</label>
            <GaugeIcon className="field-symbol" size={17} aria-hidden="true" />
            <Select
              id="effort"
              value={String(options[model.effort] || model.defaultLevel)}
              onChange={(event) => update(model.effort!, event.target.value)}
            >
              {model.levels.map((value) => (
                <option key={value} value={value}>
                  {levels[value]}
                </option>
              ))}
            </Select>
          </div>
          {model.fast && (
            <div className="fast-mode" title="Priority processing may use more of your allowance">
              <LightningIcon size={16} aria-hidden="true" weight={fast ? 'fill' : 'regular'} />
              <span>Fast mode</span>
              <Toggle label="Fast mode" checked={fast} onChange={toggleFast} />
            </div>
          )}
        </div>
      )}
      {model?.ultracode && (
        <div className="setting-row">
          <span>Ultracode</span>
          <Toggle
            label="Ultracode"
            checked={options.ultracode === true}
            onChange={() => update('ultracode', options.ultracode !== true)}
          />
        </div>
      )}
      {(custom || (model && model.model !== astra) || fast) && (
        <small className="model-hint">
          {fast && 'Fast mode may use more of your allowance. '}
          {(custom || model?.model !== astra) &&
            'Check that your provider and model support video and audio.'}
        </small>
      )}
    </>
  )
}
