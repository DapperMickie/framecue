import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  AppWindowIcon,
  ArrowUpRightIcon,
  BroadcastIcon,
  CaretDownIcon,
  ChatCenteredDotsIcon,
  CircleIcon,
  CornersInIcon,
  CornersOutIcon,
  DotsSixVerticalIcon,
  EyeIcon,
  EyeSlashIcon,
  FilmSlateIcon,
  KeyboardIcon,
  MicrophoneIcon,
  MicrophoneSlashIcon,
  MonitorIcon,
  PauseIcon,
  PencilSimpleIcon,
  PictureInPictureIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  SquareIcon,
  TimerIcon,
  VideoCameraIcon,
  WaveformIcon,
  XIcon,
} from './icons'
import type { StudioInfo } from '../shared/bridge'
import { elapsed } from '../shared/format'
import { Notice, Select, Shortcut, Spinner, Toggle } from './components'
import type { Recorder } from './useRecorder'
import { InkSurface } from './ink/InkSurface'
import { shortcutParts } from '../shared/shortcuts'
import { SceneStrip } from './scenes/SceneStrip'
import './voice.css'

function Stream({ stream, onResize }: { stream: MediaStream; onResize: (ratio: number) => void }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = ref.current!
    const resize = () => onResize(video.videoHeight ? video.videoWidth / video.videoHeight : 0)
    video.addEventListener('resize', resize)
    video.srcObject = stream
    resize()
    return () => {
      video.removeEventListener('resize', resize)
      video.srcObject = null
    }
  }, [stream, onResize])
  return <video ref={ref} className="stream" autoPlay muted playsInline />
}

function DrawButton({ rec, mini = false }: { rec: Recorder; mini?: boolean }) {
  const key = rec.drawingKey && shortcutParts(rec.drawingKey, false).join('+')
  const label = rec.voiceOnly
    ? 'Select an area and draw on a screenshot'
    : rec.preview?.drawing === 'display'
      ? 'Draw on the recorded display'
      : 'Draw on the live preview'
  return (
    <button
      className={mini ? 'icon draw-button' : 'keys-wrap draw-button'}
      disabled={rec.phase !== 'recording' || (!rec.voiceOnly && !rec.preview?.drawing)}
      title={rec.phase === 'paused' ? 'Resume recording to draw' : label + (key ? ' (' + key + ')' : '')}
      aria-label={rec.voiceOnly ? 'Add screenshot' : 'Draw on recording'}
      aria-pressed={rec.drawing}
      onClick={() => void rec.toggleDrawing()}
    >
      <PencilSimpleIcon size={18} />
      {!mini && (
        <>
          {rec.voiceOnly ? 'Screenshot' : rec.drawing ? 'Done' : 'Draw'}
          {rec.drawingKey && <Shortcut shortcut={rec.drawingKey} mac={false} />}
        </>
      )}
    </button>
  )
}

function Meter({ name, enabled }: { name: 'mic' | 'system'; enabled: boolean }) {
  return (
    <div aria-hidden className={`meter ${enabled ? '' : 'off'}`}>
      <span style={{ transform: `scaleX(var(--${name}, 0))` }} />
    </div>
  )
}

function VoiceStage({ rec }: { rec: Recorder }) {
  const { preview, phase, busy, meter, muted } = rec
  const view = useRef<HTMLCanvasElement>(null)
  const listening = preview?.microphone && !muted.microphone && phase !== 'paused'
  useEffect(() => {
    const canvas = view.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !listening) return
    // Sample the post-mute meter. Never open another microphone stream for the display.
    const levels = new Float32Array(99)
    const gradient = ctx.createLinearGradient(0, 0, canvas.width, 0)
    gradient.addColorStop(0, '#548dff')
    gradient.addColorStop(1, '#93ecff')
    ctx.fillStyle = gradient
    const timer = window.setInterval(() => {
      levels.copyWithin(0, 1)
      levels[levels.length - 1] = Number(meter.current?.style.getPropertyValue('--mic') || 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      levels.forEach((value, i) => {
        const height = 8 + Math.min(1, value) * (canvas.height - 8)
        ctx.beginPath()
        ctx.roundRect(i * 12, (canvas.height - height) / 2, 8, height, 4)
        ctx.fill()
      })
    }, 50)
    return () => window.clearInterval(timer)
  }, [listening, meter])
  if (phase === 'paused') return null
  return (
    <div className="voice-stage">
      {phase === 'recording' && <DrawButton rec={rec} />}
      {listening ? (
        <canvas ref={view} width={1188} height={180} aria-label="Microphone levels" />
      ) : (
        <div className="voice-emblem">
          {muted.microphone && preview ? <MicrophoneSlashIcon /> : <MicrophoneIcon />}
        </div>
      )}
      {busy ? (
        <span>
          <Spinner /> {phase === 'saving' ? 'Saving audio' : 'Connecting microphone'}
        </span>
      ) : !preview ? (
        <button className="preview-btn" onClick={() => void rec.open(false)}>
          Test microphone
        </button>
      ) : (
        <strong>
          {muted.microphone
            ? 'Microphone muted'
            : !preview.microphone
              ? 'Microphone unavailable'
              : phase === 'preview'
                ? 'Mic test · Speak to check your level'
                : 'Recording voice'}
        </strong>
      )}
    </div>
  )
}

function AudioMixer({ rec, info, open }: { rec: Recorder; info: StudioInfo; open: () => void }) {
  const { config, recording, preview, muted, devices, busy } = rec
  const apps = config.mix.mode === 'apps'
  const mic = recording ? preview?.microphone && !muted.microphone : rec.voiceOnly || config.microphone
  const system = recording ? preview?.systemAudio && !muted.systemAudio : config.systemAudio
  return (
    <section className="mixer" ref={rec.meter}>
      <h3>
        <WaveformIcon weight="bold" />
        {rec.voiceOnly ? 'Voice input' : 'Audio mixer'}
        {!rec.voiceOnly && (
          <button
            className="advanced-mixer"
            aria-label="Advanced audio"
            title="Adjust volume and record individual apps"
            onClick={open}
            disabled={busy}
          >
            <SlidersHorizontalIcon weight="bold" />
            <span>Advanced</span>
          </button>
        )}
      </h3>
      <div className="audio-block">
        <div className="audio-line">
          {mic ? <MicrophoneIcon /> : <MicrophoneSlashIcon />}
          <span>Microphone</span>
          <Meter name="mic" enabled={Boolean(mic)} />
          <Toggle
            label="Microphone"
            checked={Boolean(mic)}
            disabled={busy || (rec.voiceOnly && !recording) || (recording && !preview?.microphone)}
            onChange={() => rec.toggleAudio('microphone')}
          />
        </div>
        <Select
          aria-label="Microphone device"
          value={config.micId}
          disabled={rec.locked || (!rec.voiceOnly && !config.microphone)}
          onChange={(event) => rec.adjust({ micId: event.target.value })}
        >
          <option value="">System default</option>
          {config.micId && !devices.some((d) => d.deviceId === config.micId) && (
            <option value={config.micId}>Previous microphone</option>
          )}
          {devices.map((d, i) => (
            <option value={d.deviceId} key={d.deviceId}>
              {d.label || `Microphone ${i + 1}`}
            </option>
          ))}
        </Select>
      </div>
      {!rec.voiceOnly && (
        <div className="audio-block">
          <div
            className="audio-line"
            title={
              apps
                ? config.mix.apps.map((app) => app.name).join(', ') || 'Choose apps in Advanced audio'
                : info.systemAudio
                  ? 'Includes sounds from all applications'
                  : 'System audio is unavailable on this platform'
            }
          >
            {system ? <SpeakerHighIcon /> : <SpeakerSlashIcon />}
            <span>{apps ? `App audio · ${config.mix.apps.length}` : 'System audio'}</span>
            <Meter name="system" enabled={Boolean(system)} />
            <Toggle
              label={apps ? 'App audio' : 'System audio'}
              checked={Boolean(system)}
              disabled={(!apps && !info.systemAudio) || busy || (recording && !preview?.systemAudio)}
              onChange={() =>
                apps && !config.mix.apps.length ? open() : rec.toggleAudio('systemAudio')
              }
            />
          </div>
          {!apps && !info.systemAudio && (
            <small>
              {info.appAudio
                ? 'Select apps in Advanced audio.'
                : 'Choose a monitor input to capture output audio.'}
            </small>
          )}
        </div>
      )}
    </section>
  )
}

function VideoSettings({ rec, select }: { rec: Recorder; select: () => void }) {
  const { source, locked, config, advanced, configured, plan } = rec
  if (rec.voiceOnly)
    return (
      <section className="video-source">
        <h3>
          <MicrophoneIcon />
          Voice recording
        </h3>
        <p className="voice-copy">Record your microphone. Add screenshots while recording.</p>
        <button className="secondary" disabled={locked} onClick={() => void rec.changeVoiceOnly(false)}>
          <VideoCameraIcon /> Switch to video
        </button>
      </section>
    )
  const InputIcon = advanced ? FilmSlateIcon : source.kind === 'window' ? AppWindowIcon : MonitorIcon
  const label = advanced ? (configured ? 'Edit scenes' : 'Set up scenes') : 'Choose screen or window'
  const name = advanced ? label : source.name
  return (
    <section className="video-source">
      <div className="video-mode">
        <h3>
          <VideoCameraIcon />
          Video
        </h3>
        <div role="group" aria-label="Capture mode">
          {['Basic', 'Advanced'].map((mode, i) => (
            <button
              key={mode}
              aria-label={mode + ' mode'}
              aria-pressed={advanced === Boolean(i)}
              disabled={locked}
              onClick={() => void rec.changeMode(Boolean(i))}
              title={i ? 'Combine windows and switch scenes' : 'Capture one display or window'}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>
      <button
        className="source-button"
        disabled={locked}
        onClick={select}
        aria-label={label}
        title={advanced && configured ? plan.sources.map((s) => s.name).join(' · ') : name}
      >
        <InputIcon size={19} />
        <span className="grow">{name}</span>
        {advanced && configured && (
          <small>
            {plan.sources.length} window{plan.sources.length === 1 ? '' : 's'}
          </small>
        )}
        <CaretDownIcon size={14} weight="bold" />
      </button>
      <div className="video-settings">
        <div className="field">
          <label htmlFor="size">Resolution</label>
          <Select
            id="size"
            disabled={locked}
            value={config.maxHeight}
            onChange={(event) => rec.adjust({ maxHeight: Number(event.target.value) })}
          >
            {[720, 1080, 1440, 2160, 0].map((height) => (
              <option value={height} key={height}>
                {height ? height + 'p' : 'Native'}
              </option>
            ))}
          </Select>
        </div>
        <div className="field">
          <label htmlFor="fps">Frame rate</label>
          <Select
            id="fps"
            disabled={locked}
            value={config.fps}
            onChange={(event) => rec.adjust({ fps: Number(event.target.value) })}
          >
            {[15, 24, 30, 60].map((fps) => (
              <option value={fps} key={fps}>
                {fps} fps
              </option>
            ))}
          </Select>
        </div>
      </div>
    </section>
  )
}

function Pause({ rec }: { rec: Recorder }) {
  const paused = rec.phase === 'paused'
  return (
    <button
      className="secondary pause"
      onClick={rec.pause}
      title={paused ? 'Resume' : 'Pause'}
      aria-label={paused ? 'Resume recording' : 'Pause recording'}
    >
      {paused ? <PlayIcon weight="fill" /> : <PauseIcon weight="fill" />}
    </button>
  )
}

function MainAction({ rec }: { rec: Recorder }) {
  const { recording, phase } = rec
  return (
    <button
      className={`record ${recording ? 'stop' : ''}`}
      disabled={rec.busy || (!recording && !rec.voiceOnly && rec.advanced && !rec.configured)}
      onClick={() => (recording ? void rec.stop() : void rec.open(true))}
    >
      {rec.busy ? (
        <Spinner />
      ) : (
        <span className="record-mark" aria-hidden="true">
          {recording ? <SquareIcon weight="fill" size={11} /> : <CircleIcon weight="fill" size={12} />}
        </span>
      )}
      {recording
        ? 'Stop recording'
        : phase === 'starting'
          ? 'Starting…'
          : phase === 'saving'
            ? 'Saving…'
            : 'Start recording'}
    </button>
  )
}

function Timer({ rec }: { rec: Recorder }) {
  return (
    <div className={`timer ${rec.recording ? 'running' : ''} ${rec.phase === 'paused' ? 'paused' : ''}`}>
      {rec.recording ? <span className="light" /> : <TimerIcon size={23} />}
      <span>{elapsed(rec.duration)}</span>
    </div>
  )
}

export function Mini({ rec, info }: { rec: Recorder; info: StudioInfo }) {
  const stop = rec.voiceOnly ? info.voiceShortcut : info.shortcut
  const draw = (rec.voiceOnly || rec.preview?.drawing) && rec.drawingKey
  const mac = info.platform === 'darwin'
  const sceneKeys = rec.sceneKeys
    .map((key) => key.split('+').at(-1))
    .join(' / ')
    .replace('PageUp', 'PgUp')
    .replace('PageDown', 'PgDn')
  const mic = rec.preview?.microphone
  return (
    <main className="mini-studio">
      <div className="mini">
        <DotsSixVerticalIcon className="grip" />
        <div className="mini-status">
          <Timer rec={rec} />
          {rec.voiceOnly ? (
            <span className={rec.warning || rec.muted.microphone ? 'mini-error' : 'mini-live'}>
              {rec.warning
                ? 'Check microphone'
                : rec.muted.microphone
                  ? 'Microphone muted'
                  : 'Voice only'}
            </span>
          ) : rec.relay?.phase === 'error' || rec.warning ? (
            <span className="mini-error">Check inputs or T3</span>
          ) : (
            rec.live && <span className="mini-live">Live to T3 · {rec.relay?.sent || 0} sent</span>
          )}
        </div>
        {rec.voiceOnly ? (
          <>
            <DrawButton rec={rec} mini />
            <div ref={rec.meter} className="mini-voice">
              <Meter name="mic" enabled={!!mic && !rec.muted.microphone} />
            </div>
          </>
        ) : (
          <DrawButton rec={rec} mini />
        )}
        {mic && (
          <button
            className="icon"
            aria-label="Toggle microphone"
            aria-pressed={!rec.muted.microphone}
            onClick={() => rec.toggleAudio('microphone')}
          >
            {rec.muted.microphone ? <MicrophoneSlashIcon /> : <MicrophoneIcon />}
          </button>
        )}
        <Pause rec={rec} />
        <button className="record stop" aria-label="Stop recording" onClick={() => void rec.stop()}>
          <SquareIcon weight="fill" size={14} />
          Stop
        </button>
        <button
          className="icon"
          onClick={() => void rec.minimize(false)}
          title="Expand studio"
          aria-label="Expand studio"
        >
          <CornersOutIcon />
        </button>
      </div>
      <div className="mini-shortcuts">
        {stop ? (
          <div>
            Stop <Shortcut shortcut={stop} mac={mac} />
          </div>
        ) : (
          <span title="Choose an available shortcut in Settings after recording">
            {rec.voiceOnly ? 'No Stop shortcut' : 'Stop shortcut unavailable'}
          </span>
        )}
        {draw && (
          <div>
            {rec.voiceOnly ? 'Screenshot' : 'Draw'} <Shortcut shortcut={draw} mac={mac} />
          </div>
        )}
        {!draw && (rec.voiceOnly || rec.preview?.drawing) && (
          <span>{rec.voiceOnly ? 'Screenshot' : 'Draw'} shortcut unavailable</span>
        )}
      </div>
      {!rec.voiceOnly && rec.advanced && rec.configured && (
        <>
          <SceneStrip rec={rec} mini />
          {sceneKeys && (
            <div className="mini-scenes">
              Scenes · {shortcutParts('Control+Shift', mac).join(' + ')} + {sceneKeys}
            </div>
          )}
        </>
      )}
    </main>
  )
}

function DeliveryMode({ rec, open, info }: { rec: Recorder; open: () => void; info: StudioInfo }) {
  const { live, relay, locked, recording } = rec
  if (rec.voiceOnly)
    return (
      <div className="mode-copy">
        <strong>Send after recording</strong>
        <p>Review the audio, choose a thread or copy a prompt when you stop. Live clips are off.</p>
      </div>
    )
  if (relay?.phase === 'error' && recording) {
    return <Notice>Live clips stopped. {relay.reason} Your local recording continues.</Notice>
  }
  if (live)
    return (
      <>
        <div className="mode-copy armed">
          <strong>
            <BroadcastIcon size={17} />
            {recording
              ? `${relay?.sent || 0} sent · every ${live.seconds}s`
              : `Live clips · every ${live.seconds}s`}
          </strong>
          <p title={live.label}>{live.label}</p>
        </div>
        <button className="secondary live-mode" disabled={rec.busy} onClick={() => void rec.stopLive()}>
          <XIcon size={17} />
          Stop live sharing
        </button>
      </>
    )
  return (
    <>
      <div className="mode-copy">
        <strong>Send after recording</strong>
        <p>Choose a thread or copy a prompt when you stop.</p>
      </div>
      {info.liveAvailable ? (
        <button
          className="secondary live-mode"
          disabled={locked}
          onClick={open}
          aria-label="Set up live clips"
        >
          <BroadcastIcon size={19} />
          <span>Set up live clips</span>
          <ArrowUpRightIcon size={16} />
        </button>
      ) : (
        <small>Live clips need the bundled FFmpeg tool.</small>
      )}
    </>
  )
}

export function Studio({
  rec,
  info,
  select,
  openLive,
  openMixer,
  settings,
}: {
  rec: Recorder
  info: StudioInfo
  select: () => void
  openLive: () => void
  openMixer: () => void
  settings: () => void
}) {
  const { preview, phase, config, recording, voiceOnly } = rec
  const shortcut = voiceOnly ? info.voiceShortcut : info.shortcut
  const [wide, setWide] = useState(false)
  const [ratio, setRatio] = useState(0)
  const expanded = wide || rec.drawing
  const live = Boolean(!voiceOnly && rec.live && recording && rec.relay?.phase !== 'error')
  const setup = rec.advanced && !rec.configured
  const caption = {
    idle: 'Standby',
    opening: 'Connecting',
    preview: 'Preview',
    starting: 'Starting',
    recording: live ? 'Live to T3' : 'Recording',
    paused: 'Paused',
    saving: 'Saving',
  }[phase]
  useEffect(() => {
    if (!wide || rec.drawing) return
    const exit = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role=dialog]')) setWide(false)
    }
    window.addEventListener('keydown', exit)
    return () => window.removeEventListener('keydown', exit)
  }, [wide, rec.drawing])
  return (
    <main className={`studio ${expanded ? 'wide-stage' : ''}`}>
      <section
        className={`canvas ${preview ? 'on' : ''} ${voiceOnly ? 'voice-canvas' : ''}`}
        aria-label="Recording preview"
      >
        <div className="stage">
          {voiceOnly ? (
            <VoiceStage rec={rec} />
          ) : (
            preview && <Stream stream={preview.stream} onResize={setRatio} />
          )}
          {preview && rec.drawingStarted && (
            <div
              className="ink-image"
              style={{ '--image-ratio': ratio || preview.width / preview.height } as CSSProperties}
            >
              <InkSurface
                active={rec.drawing}
                quick={rec.quickSelect}
                onSelection={rec.highlight}
                onChange={rec.updateInk}
                onDone={() => void rec.toggleDrawing()}
              />
            </div>
          )}
          <div className="stage-top" hidden={rec.drawing}>
            <div className={`badge ${phase}`} role="status">
              <span className="light" />
              {caption}
            </div>
            <div className="stage-tools">
              {!recording && (
                <button
                  className="stage-action voice-toggle"
                  disabled={rec.locked}
                  aria-pressed={voiceOnly}
                  aria-label="Voice only"
                  title={
                    voiceOnly
                      ? 'Switch back to video'
                      : rec.live
                        ? 'Switching to voice clears your live clip setup'
                        : 'Record just your microphone'
                  }
                  onClick={() => void rec.changeVoiceOnly(!voiceOnly)}
                >
                  <MicrophoneIcon size={16} />
                  Voice only
                </button>
              )}
              {phase === 'preview' && (
                <button className="stage-action" onClick={() => void rec.closePreview()}>
                  <EyeSlashIcon size={16} />
                  Close preview
                </button>
              )}
              {recording && (
                <button
                  className="stage-action"
                  onClick={() => void rec.minimize(true)}
                  title="Keep controls on top"
                >
                  <PictureInPictureIcon size={16} />
                  Mini controls
                </button>
              )}
              {phase === 'opening' && (
                <button className="stage-action" onClick={() => void rec.closePreview()}>
                  Cancel
                </button>
              )}
              {voiceOnly ? (
                <div className="stage-spec">
                  Opus
                  <i aria-hidden />
                  WebM
                </div>
              ) : (
                <div className="stage-spec">
                  {preview
                    ? `${preview.width} × ${preview.height}`
                    : config.maxHeight
                      ? `${config.maxHeight}p`
                      : 'Native'}
                  <i aria-hidden />
                  {config.fps} fps
                </div>
              )}
              <button
                className="stage-action expand"
                aria-label={wide ? 'Show controls' : 'Expand preview'}
                title={wide ? 'Show controls (Esc)' : 'Expand preview'}
                onClick={() => setWide(!wide)}
              >
                {wide ? <CornersInIcon size={18} /> : <CornersOutIcon size={18} />}
              </button>
            </div>
          </div>
          {!voiceOnly && !preview && (
            <div className="empty-stage">
              {rec.busy ? (
                <div className="preview-btn">
                  <Spinner />
                  {phase === 'saving' ? 'Finishing video' : 'Connecting inputs'}
                </div>
              ) : setup ? (
                <button className="preview-btn" onClick={select}>
                  <FilmSlateIcon size={20} />
                  {rec.plan.sources.length ? 'Reconnect windows' : 'Choose windows'}
                </button>
              ) : (
                <button className="preview-btn" onClick={() => void rec.open(false)}>
                  <EyeIcon size={20} />
                  Preview source
                </button>
              )}
            </div>
          )}
          {phase === 'paused' && (
            <div className="paused-stage">
              <button className="preview-btn" onClick={rec.pause}>
                <PlayIcon weight="fill" />
                Resume recording
              </button>
            </div>
          )}
          {rec.warning && (
            <div className="stage-warning">
              <Notice close={() => rec.setWarning('')}>{rec.warning}</Notice>
            </div>
          )}
        </div>

        {!voiceOnly && rec.advanced && rec.configured && <SceneStrip rec={rec} />}
        <div className="transport">
          <Timer rec={rec} />
          <div className="transport-actions">
            {recording && <Pause rec={rec} />}
            <MainAction rec={rec} />
          </div>
          {recording ? (
            voiceOnly ? (
              <button
                className="keys-wrap draw-button"
                aria-label="Toggle microphone"
                aria-pressed={!rec.muted.microphone}
                onClick={() => rec.toggleAudio('microphone')}
              >
                {rec.muted.microphone ? (
                  <>
                    <MicrophoneSlashIcon />
                    Unmute
                  </>
                ) : (
                  <>
                    <MicrophoneIcon />
                    Mute
                  </>
                )}
              </button>
            ) : (
              <DrawButton rec={rec} />
            )
          ) : (
            <button
              type="button"
              className="keys-wrap"
              onClick={settings}
              disabled={rec.locked}
              aria-label="Recording shortcut settings"
              title="Start or stop from any app. Change shortcut in Settings."
            >
              <KeyboardIcon size={20} />
              {shortcut ? (
                <Shortcut shortcut={shortcut} mac={info.platform === 'darwin'} />
              ) : (
                <span>Set shortcut</span>
              )}
            </button>
          )}
        </div>
      </section>
      <aside className="control-desk" aria-label="Recording controls" hidden={expanded}>
        <VideoSettings rec={rec} select={select} />
        <AudioMixer rec={rec} info={info} open={openMixer} />
        <section className="mode-section">
          <h3>
            <ChatCenteredDotsIcon />
            T3 Code
          </h3>
          <DeliveryMode rec={rec} open={openLive} info={info} />
        </section>
      </aside>
    </main>
  )
}
