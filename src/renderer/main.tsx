import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import {
  FilmStripIcon,
  GearSixIcon,
  MinusIcon,
  SquareIcon,
  UploadSimpleIcon,
  VideoCameraIcon,
  XIcon,
} from './icons'
import type { StudioInfo } from '../shared/bridge'
import type { Clip } from '../shared/types'
import { elapsed, messageOf } from '../shared/format'
import { Modal, Notice, Spinner } from './components'
import { LiveSetup } from './Delivery'
import { Library, Review } from './Library'
import { ImportPanel } from './ImportPanel'
import { Settings, SourceChooser } from './Setup'
import { AdvancedAudio } from './AdvancedAudio'
import { Mini, Studio } from './Studio'
import { useRecorder } from './useRecorder'
import { SceneEditor } from './scenes/SceneEditor'
import { AgentSessions } from './agent'
import logo from './art/framecue.svg'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './styles.css'
import './panels.css'
import './handoff.css'
import './mixer.css'
import './settings.css'

type View = 'studio' | 'library' | 'review'
type Dialog = 'scenes' | 'cli-settings' | 'mixer' | 'source' | 'settings' | 'live' | 'import' | null

function Framecue({ initial }: { initial: StudioInfo }) {
  const [info, setInfo] = useState(initial)
  const [view, setView] = useState<View>('studio')
  const [clip, setClip] = useState<Clip>()
  const [modal, show] = useState<Dialog>(null)
  const [busy, setBusy] = useState(false)
  const [quick, setQuick] = useState(false)
  const mac = initial.platform === 'darwin'
  const recorder = useRecorder(info, (saved, usingShortcut) => {
    show(null)
    setQuick(usingShortcut)
    setClip(saved)
    setView('review')
  })
  const [, refresh] = useState(0)
  const [agentError, setAgentError] = useState('')
  const [sessions] = useState(
    () =>
      new AgentSessions(
        (saved) => {
          refresh((n) => n + 1)
          if (saved) {
            setClip(saved)
            setView('review')
          }
        },
        (error) => setAgentError(messageOf(error)),
      ),
  )
  const [visible, setVisible] = useState(initial.visible)
  useEffect(() => {
    if (!initial.visible) void window.studio.info().then((current) => setVisible(current.visible))
  }, [])
  const autoPreview = recorder.config.autoPreview
  useEffect(() => {
    if (
      (info.usePortal && recorder.source.id === 'primary' && !recorder.advanced) ||
      !visible ||
      !autoPreview ||
      view !== 'studio' ||
      recorder.voiceOnly ||
      sessions.busy ||
      recorder.phase !== 'idle' ||
      (recorder.advanced && !recorder.configured)
    )
      return
    void recorder.open(false)
    // Only entering Studio or choosing a source should restart a dismissed preview.
  }, [
    visible,
    autoPreview,
    view,
    recorder.source.id,
    recorder.source.frame,
    recorder.plan.sources,
    recorder.advanced,
    recorder.configured,
    recorder.voiceOnly,
  ])

  const locked = recorder.locked || busy || sessions.busy
  const close = () => show(null)
  const settings = () => show('settings')
  const win = window.studio.window

  function expand() {
    setQuick(false)
    void win('restore')
  }

  function dismiss() {
    if (busy) return
    setQuick(false)
    setClip(undefined)
    setView('studio')
    recorder.setRelay(undefined)
    setVisible(false)
    void win('dismiss')
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && quick && !modal && !busy) dismiss()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  useEffect(() =>
    window.studio.onAgent(({ id, command, key }) => {
      if (command.action === 'start') setAgentError('')
      void sessions.run(recorder, command, key, !!(busy || modal || quick)).then(
        (result) => window.studio.answerAgent(id, result),
        (error) => window.studio.answerAgent(id, null, messageOf(error)),
      )
    }),
  )

  useEffect(() => {
    void window.studio
      .agentReady()
      .then((agentEnabled) => setInfo((current) => ({ ...current, agentEnabled })))
      .catch((error) => setAgentError(messageOf(error)))
  }, [])
  useEffect(() =>
    window.studio.onCommand((command) => {
      if (command === 'shown') return setVisible(true)
      if (command === 'hide') setVisible(false)
      if (sessions.busy) {
        if (command === 'stop') sessions.stopAll()
        return
      }
      if (typeof command === 'object') {
        if ('selection' in command) recorder.highlight(command.selection)
        else recorder.switchScene(command.scene)
        return
      }
      if (command === 'draw' || command === 'smart') {
        show(null)
        void recorder.toggleDrawing(command === 'smart')
      } else if (command === 'stop') {
        show(null)
        void recorder.stop()
      } else if (command === 'pause') recorder.pause()
      else if (command === 'hide') {
        void recorder.closePreview()
        document.querySelectorAll('video').forEach((video) => video.pause())
        show(null)
      } else if (recorder.recording || recorder.phase === 'starting') {
        show(null)
        void recorder.stop(undefined, true)
      } else if (
        !locked &&
        (modal === 'mixer' || (!modal && !document.querySelector('[role=dialog]')))
      ) {
        show(null)
        if (quick) expand()
        setClip(undefined)
        setView('studio')
        void recorder.startShortcut(command === 'voice')
      } else if (modal || busy) void win('focus')
    }),
  )

  function navigate(next: View) {
    if (locked || view === next) return
    void recorder.closePreview()
    recorder.setRelay(undefined)
    recorder.setLive(undefined)
    setClip(undefined)
    setView(next)
  }

  // After drawing on a window, preserve its canvas and undo history in mini mode.
  if (recorder.compact && !recorder.drawingStarted) return <Mini rec={recorder} info={info} />
  if (recorder.quickSaving)
    return (
      <div className="quick-saving">
        <Spinner />
        Saving recording…
      </div>
    )
  return (
    <>
      {recorder.compact && <Mini rec={recorder} info={info} />}
      <div
        hidden={recorder.compact}
        className={['app', mac && 'mac', quick && 'quick'].filter(Boolean).join(' ')}
      >
        <header
          className="titlebar"
          onDoubleClick={(e) => {
            if (e.target === e.currentTarget) void win('maximize')
          }}
        >
          <div className="brand">
            <img alt="" src={logo} width="32" height="32" />
            <span>Framecue</span>
          </div>
          <nav className="tabs" aria-label="Workspace">
            <button
              aria-pressed={view === 'studio'}
              disabled={locked}
              onClick={() => navigate('studio')}
            >
              <VideoCameraIcon weight={view === 'studio' ? 'fill' : 'regular'} />
              Studio
            </button>
            <button
              aria-pressed={view !== 'studio'}
              disabled={locked}
              onClick={() => navigate('library')}
            >
              <FilmStripIcon weight={view !== 'studio' ? 'fill' : 'regular'} />
              Recordings
            </button>
          </nav>
          <div className="window-actions">
            <button
              className="secondary small import"
              title="Import a video from a phone or this computer"
              aria-label="Import video"
              disabled={locked}
              onClick={() => {
                void recorder.closePreview()
                show('import')
              }}
            >
              <UploadSimpleIcon size={17} />
              <span>Import</span>
            </button>
            <button
              className="icon"
              title="Settings"
              aria-label="Settings"
              disabled={locked}
              onClick={settings}
            >
              <GearSixIcon />
            </button>
            {!mac && (
              <div className="window-controls">
                <button onClick={() => void win('minimize')} aria-label="Minimize">
                  <MinusIcon size={14} />
                </button>
                <button onClick={() => void win('maximize')} aria-label="Maximize or restore">
                  <SquareIcon size={12} />
                </button>
                <button onClick={() => void win('close')} aria-label="Close Framecue">
                  <XIcon size={15} />
                </button>
              </div>
            )}
          </div>
        </header>

        {agentError && <Notice>{agentError}</Notice>}
        {sessions.busy && (
          <section className="settings agent-takes">
            <h2>Agent recording</h2>
            {sessions.takes.size === 0 && <span>Opening window…</span>}
            {Array.from(sessions.takes, ([key, take]) => (
              <div className="setting-row" key={key}>
                <div className="grow">
                  <strong>{take.name}</strong>
                  <small>
                    {take.width} × {take.height} · Silent
                  </small>
                </div>
                <span className="timer running">{elapsed(take.duration)}</span>
                <button
                  className="secondary small"
                  disabled={!!take.saving}
                  onClick={() => void sessions.stop(key).catch(() => {})}
                >
                  Stop recording
                </button>
              </div>
            ))}
          </section>
        )}
        {!sessions.busy && view === 'studio' && (
          <Studio
            rec={recorder}
            info={info}
            select={() => {
              if (recorder.advanced) {
                void recorder.closePreview()
                show('scenes')
              } else show('source')
            }}
            openLive={() => show('live')}
            openMixer={() => show('mixer')}
            settings={settings}
          />
        )}
        {!sessions.busy && view === 'library' && (
          <Library
            key={info.directory}
            back={() => navigate('studio')}
            open={(item) => {
              setClip(item)
              setView('review')
            }}
          />
        )}
        {!sessions.busy && view === 'review' && clip && (
          <Review
            key={clip.id}
            clip={clip}
            setClip={setClip}
            relay={recorder.relay}
            busy={busy}
            quick={quick}
            expand={expand}
            dismiss={dismiss}
            onBusy={setBusy}
            profile={JSON.stringify(info.paths)}
            settings={() => show('cli-settings')}
            leave={() => navigate('library')}
          />
        )}

        {modal === 'mixer' && <AdvancedAudio info={info} rec={recorder} close={close} />}
        {modal === 'scenes' && (
          <SceneEditor
            initial={recorder.plan}
            portal={info.usePortal}
            close={close}
            apply={(value) => {
              recorder.applyPlan(value)
              close()
            }}
          />
        )}
        {modal === 'source' && (
          <SourceChooser
            multiple={async () => {
              await recorder.closePreview()
              show('scenes')
            }}
            current={recorder.source}
            close={close}
            portal={info.usePortal}
            choose={(source) => {
              recorder.adjust({}, source)
              close()
            }}
          />
        )}
        {(modal === 'settings' || modal === 'cli-settings') && (
          <Settings
            close={close}
            info={info}
            autoPreview={autoPreview}
            setAutoPreview={(enabled) => {
              recorder.adjust({ autoPreview: enabled })
              if (!enabled) void recorder.closePreview()
            }}
            compact={recorder.config.compact}
            setCompact={(compact) => recorder.adjust({ compact })}
            cli={modal === 'cli-settings'}
            canSwitch={view !== 'review'}
            update={(value) => {
              setInfo((current) => ({ ...current, ...value }))
              if (value.paths) recorder.setLive(undefined)
            }}
            saveFiles={async (files) => {
              await recorder.closePreview()
              const updated = await window.studio.saveFiles(files)
              setInfo(updated)
              recorder.setLive(undefined)
            }}
          />
        )}
        {modal === 'live' && (
          <LiveSetup
            close={close}
            apply={(live) => {
              recorder.setLive(live)
              close()
            }}
            settings={() => show('cli-settings')}
          />
        )}
        {modal === 'import' && (
          <ImportPanel
            close={close}
            imported={(video) => {
              recorder.setRelay(undefined)
              recorder.setLive(undefined)
              setClip(video)
              setView('review')
              close()
            }}
          />
        )}
      </div>
    </>
  )
}

const root = createRoot(document.getElementById('root')!)
void window.studio
  .info()
  .then((initial) => root.render(<Framecue initial={initial} />))
  .catch((error) =>
    root.render(
      <Modal title="Unable to open the studio" close={() => void window.studio.window('close')}>
        <Notice>{messageOf(error)}</Notice>
      </Modal>,
    ),
  )
