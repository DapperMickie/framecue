import { useEffect, useState, type CSSProperties } from 'react'
import { MAX_APPS, type AppFader, type AudioProgram } from '../shared/audio'
import type { StudioInfo } from '../shared/bridge'
import { messageOf } from '../shared/format'
import { Modal, Notice, Select, Spinner } from './components'
import {
  AppWindowIcon,
  ArrowsClockwiseIcon,
  CheckIcon,
  EyeIcon,
  EyeSlashIcon,
  MicrophoneIcon,
  MicrophoneSlashIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  XIcon,
} from './icons'
import type { Recorder, AudioKey } from './useRecorder'

function Fader({
  name,
  channel,
  value,
  disabled,
  muted,
  toggle,
  change,
  remove,
  locked,
  offline,
}: {
  name: string
  channel: string
  value: number
  disabled: boolean
  muted: boolean
  toggle: () => void
  change: (value: number) => void
  remove?: () => void
  locked?: boolean
  offline?: boolean
}) {
  const spoken = (muted ? 'Unmute ' : 'Mute ') + name
  const Icon =
    channel === 'microphone'
      ? muted
        ? MicrophoneSlashIcon
        : MicrophoneIcon
      : muted
        ? SpeakerSlashIcon
        : SpeakerHighIcon
  const reset = () => change(100)
  return (
    <div className={`channel${muted ? ' muted-channel' : ''}${remove ? ' app-channel' : ''}`}>
      <button
        className="icon channel-toggle"
        aria-label={spoken}
        title={spoken}
        aria-pressed={muted}
        onClick={toggle}
        disabled={disabled}
      >
        <Icon size={20} />
      </button>
      <div className="channel-main">
        <div className="row channel-title">
          <strong title={name}>{name}</strong>
          <div className="meter" data-meter={channel} aria-hidden>
            <span />
          </div>
          {offline && <small>Offline</small>}
        </div>
        <input
          aria-label={name + ' volume'}
          type="range"
          min="0"
          max="200"
          step="1"
          disabled={disabled && !locked}
          value={value}
          aria-valuetext={value + '%'}
          style={{ '--value': value / 2 + '%' } as CSSProperties}
          onChange={(e) => change(Number(e.currentTarget.value))}
          onDoubleClick={reset}
        />
      </div>
      <button
        className="channel-percent"
        aria-label={'Reset ' + name + ' to 100%'}
        title="Reset to 100%"
        onClick={reset}
        disabled={disabled && !locked}
      >
        {value}%
      </button>
      {remove && (
        <button
          className="icon tiny delete"
          aria-label={'Remove ' + name}
          title="Remove from mix"
          onClick={remove}
          disabled={locked}
        >
          <XIcon size={14} weight="bold" />
        </button>
      )}
    </div>
  )
}

export function AdvancedAudio({
  rec,
  info,
  close,
}: {
  rec: Recorder
  info: StudioInfo
  close: () => void
}) {
  const { config, recording, preview, muted, busy, locked } = rec
  const { mix } = config
  const selected = mix.mode === 'apps'
  const [available, setAvailable] = useState<AudioProgram[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [revision, refresh] = useState(0)

  useEffect(() => {
    if (!selected || !info.appAudio || recording) return
    let current = true
    setLoading(true)
    setError('')
    void window.studio
      .audioPrograms()
      .then((list) => {
        if (current) setAvailable(list)
      })
      .catch((reason) => {
        if (current) setError(messageOf(reason))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [selected, info.appAudio, recording, revision])

  function routing(apps: AppFader[]) {
    rec.adjust({
      systemAudio: apps.length > 0 && (config.systemAudio || apps.length > mix.apps.length),
      mix: { ...mix, apps },
    })
  }

  function adjust(key: string, change: Partial<Pick<AppFader, 'volume' | 'muted'>>) {
    rec.setLevels({
      ...mix,
      apps: mix.apps.map((app) => (app.key === key ? { ...app, ...change } : app)),
    })
  }

  function master(channel: AudioKey, name: string) {
    const active = recording ? preview?.[channel] && !muted[channel] : config[channel]
    const noRoute = channel === 'systemAudio' && (selected ? !mix.apps.length : !info.systemAudio)
    return (
      <Fader
        channel={channel}
        name={name}
        value={mix[channel]}
        muted={!active}
        disabled={busy || noRoute || (recording && !preview?.[channel])}
        toggle={() => rec.toggleAudio(channel)}
        change={(value) => rec.setLevels({ ...mix, [channel]: value })}
      />
    )
  }

  const choices = available.filter(({ key }) => !mix.apps.some((app) => app.key === key))
  return (
    <Modal
      title="Advanced audio"
      close={close}
      subtitle="Set recording levels without changing what you hear. Click a percentage to reset it."
    >
      <div className="advanced-audio" ref={rec.mixer}>
        {master('microphone', 'Microphone')}
        <div className="audio-routing">
          <div className="segment" aria-label="Desktop audio source">
            <button
              aria-pressed={!selected}
              disabled={locked}
              onClick={() => {
                if (selected) rec.adjust({ systemAudio: false, mix: { ...mix, mode: 'system' } })
              }}
            >
              <SpeakerHighIcon />
              All desktop audio
            </button>
            <button
              aria-pressed={selected}
              disabled={locked}
              onClick={() => {
                if (!selected)
                  rec.adjust({ systemAudio: !!mix.apps.length, mix: { ...mix, mode: 'apps' } })
              }}
            >
              <AppWindowIcon />
              Selected apps
            </button>
          </div>
          <small>
            {selected
              ? 'Only the apps below are included. Other desktop sounds stay out.'
              : info.systemAudio
                ? 'Enable system audio to include all apps and notifications.'
                : 'On Linux, use Selected apps or choose a monitor as the microphone input.'}
          </small>
        </div>
        {(!selected || mix.apps.length > 0) &&
          master('systemAudio', selected ? 'App mix' : 'System audio')}
        {selected && (
          <div className="app-channels">
            {mix.apps.map((app) => (
              <Fader
                key={app.key}
                name={app.name}
                value={app.volume}
                channel={'app.' + app.key}
                muted={app.muted}
                disabled={busy}
                locked={locked}
                offline={
                  !recording && !loading && !error && !available.some((source) => source.key === app.key)
                }
                toggle={() => adjust(app.key, { muted: !app.muted })}
                change={(volume) => adjust(app.key, { volume })}
                remove={() => routing(mix.apps.filter(({ key }) => key !== app.key))}
              />
            ))}
            {!info.appAudio ? (
              <Notice>Choose the app audio helper in Settings → Advanced to enable this input.</Notice>
            ) : (
              !recording && (
                <div className="app-chooser">
                  <div className="row">
                    <Select
                      value=""
                      aria-label="Add an app"
                      disabled={loading || busy || !choices.length || mix.apps.length >= MAX_APPS}
                      onChange={(event) => {
                        const program = choices.find((item) => item.key === event.target.value)
                        if (program) routing([...mix.apps, { ...program, volume: 100, muted: false }])
                      }}
                    >
                      <option value="" disabled>
                        {loading
                          ? 'Finding apps…'
                          : mix.apps.length >= MAX_APPS
                            ? 'Mixing 8 apps'
                            : choices.length
                              ? 'Add an app…'
                              : mix.apps.length
                                ? 'No other apps available'
                                : 'No apps available'}
                      </option>
                      {choices.map(({ key, name }) => (
                        <option key={key} value={key}>
                          {name}
                        </option>
                      ))}
                    </Select>
                    <button
                      className="secondary small"
                      disabled={loading || busy}
                      onClick={() => refresh((r) => r + 1)}
                      title="Refresh apps"
                      aria-label="Refresh apps"
                    >
                      {loading ? <Spinner /> : <ArrowsClockwiseIcon size={18} />}
                    </button>
                  </div>
                  {error ? (
                    <Notice>{error}</Notice>
                  ) : (
                    <small>Missing an app? Play a sound in it, then refresh.</small>
                  )}
                </div>
              )
            )}
          </div>
        )}
        {rec.warning && <Notice>{rec.warning}</Notice>}
      </div>
      <div className="mixer-footer">
        {recording ? (
          <span className="mix-live">
            <span className="light" />
            {rec.phase === 'paused' ? 'Paused' : 'Recording'}
          </span>
        ) : (
          <button
            className="quiet"
            disabled={busy}
            onClick={() => (preview ? void rec.closePreview() : void rec.open(false))}
          >
            {busy ? <Spinner /> : preview ? <EyeSlashIcon size={17} /> : <EyeIcon size={17} />}
            {busy ? 'Connecting…' : preview ? 'Close preview' : 'Preview source'}
          </button>
        )}
        <button className="primary" onClick={close}>
          <CheckIcon weight="bold" size={16} />
          Done
        </button>
      </div>
    </Modal>
  )
}
