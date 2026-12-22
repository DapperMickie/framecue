import { useEffect, useRef, useState } from 'react'
import {
  AppWindowIcon,
  ArrowsClockwiseIcon,
  CheckIcon,
  CopyIcon,
  FolderOpenIcon,
  MonitorIcon,
  TerminalWindowIcon,
} from './icons'
import type { Source, SourceKind, StudioInfo } from '../shared/bridge'
import { AdvancedSettings } from './AdvancedSettings'
import { CliSettings } from './CliSettings'
import { messageOf } from '../shared/format'
import { LocalFile, Modal, Notice, Select, Spinner, Toggle } from './components'
import { drawingShortcut, shortcutChoices, shortcutParts } from '../shared/shortcuts'

export function SourceChooser({
  multiple,
  current,
  close,
  choose,
  portal,
}: {
  multiple: () => void
  current: Source
  close: () => void
  choose: (value: Source) => void
  portal: boolean
}) {
  const [mode, setMode] = useState<SourceKind | 'frame'>(current.frame ? 'frame' : current.kind)
  const kind = mode === 'frame' ? 'screen' : mode
  async function pick(source: Source) {
    if (mode !== 'frame') return choose(source)
    try {
      const frame = await window.studio.selectFrame(source.id)
      if (frame) choose({ ...source, frame, name: 'Frame · ' + source.name })
    } catch (reason) {
      setError(messageOf(reason))
    }
  }
  const [list, setList] = useState<Source[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    setList([])
    window.studio
      .sources(kind)
      .then((items) => {
        if (!active) return
        if (portal && items.length === 1) {
          choose(items[0])
          return
        }
        setList(items)
        if (!items.length) setError('No available sources. Open or restore a window and refresh.')
      })
      .catch((reason) => {
        if (active) setError(messageOf(reason))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [kind, revision])
  return (
    <Modal title="Choose a source" close={close} wide>
      <div className="chooser-header">
        {!portal && (
          <div className="segment">
            <button aria-pressed={mode === 'window'} onClick={() => setMode('window')}>
              <AppWindowIcon /> Window(s)
            </button>
            <button aria-pressed={mode === 'screen'} onClick={() => setMode('screen')}>
              <MonitorIcon />
              Full screen
            </button>
            <button aria-pressed={mode === 'frame'} onClick={() => setMode('frame')}>
              <svg
                width="18"
                height="18"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              >
                <rect x="2" y="3" width="16" height="14" rx="2" strokeDasharray="4 2" />
              </svg>
              Select frame
            </button>
          </div>
        )}
        <button
          className="icon"
          aria-label="Refresh sources"
          title="Refresh sources"
          onClick={() => refresh((n) => n + 1)}
        >
          <ArrowsClockwiseIcon />
        </button>
      </div>
      {mode === 'frame' && (
        <p>Choose a screen, then drag over the area to record. Press Esc to cancel.</p>
      )}
      {mode === 'window' && !portal && (
        <button className="secondary" onClick={multiple}>
          Combine multiple windows
        </button>
      )}
      {loading && (
        <div className="loading">
          <Spinner />
          {portal ? 'Choose a source in the system dialog' : 'Finding sources…'}
        </div>
      )}
      {error && <Notice>{error}</Notice>}
      <div className="source-grid">
        {list.map((source) => {
          const chosen =
            Boolean(current.frame) === (mode === 'frame') &&
            (current.id === source.id || (current.id === 'primary' && source.name === 'Main display'))
          return (
            <button
              key={source.id}
              className="source"
              aria-pressed={chosen}
              onClick={() => void pick(source)}
              title={source.name}
            >
              <div className="thumb">
                {source.thumbnail ? <img alt="" src={source.thumbnail} /> : <MonitorIcon size={34} />}
                {chosen && (
                  <span>
                    <CheckIcon weight="bold" />
                  </span>
                )}
              </div>
              <span>{source.name}</span>
              {source.description && <small>{source.description}</small>}
            </button>
          )
        })}
      </div>
    </Modal>
  )
}

type Panel = 'General' | 'T3 CLI' | 'Agent' | 'Advanced'

function AgentSettings({
  info,
  pending,
  setPending,
  update,
}: {
  info: StudioInfo
  pending: boolean
  setPending: (busy: boolean) => void
  update: (value: Partial<StudioInfo>) => void
}) {
  const [error, setError] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const example = useRef<HTMLElement>(null)
  // Keep the command literal in PowerShell and POSIX shells, including paths
  // containing spaces or dollar signs.
  const path =
    info.platform === 'win32'
      ? info.agentCli.replace(/[$`]/g, '`$&')
      : info.agentCli.replace(/[\\$"`]/g, '\\$&')
  const command = 'node "' + path + '" status'

  async function toggle() {
    setPending(true)
    setError('')
    try {
      const agentEnabled = await window.studio.setAgent(!info.agentEnabled)
      update({ agentEnabled })
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setPending(false)
    }
  }

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(command)
      setCopyStatus('Copied')
    } catch {
      if (example.current) window.getSelection()?.selectAllChildren(example.current)
      setCopyStatus(info.platform === 'darwin' ? 'Press ⌘C to copy' : 'Press Ctrl+C to copy')
    }
  }

  return (
    <div className="settings agent-settings">
      <div className="setting-row">
        <div className="grow">
          <strong>Allow agent control</strong>
          <small>
            {info.usePortal
              ? 'Agent control requires direct window capture. On Linux, use an X11 session.'
              : 'Allow local agents to control Framecue whenever it opens.'}
          </small>
        </div>
        <Toggle
          label="Allow agent control"
          checked={info.agentEnabled}
          disabled={pending || info.usePortal}
          onChange={toggle}
        />
      </div>
      {info.agentLoginAvailable && !info.usePortal && (
        <div className="setting-row">
          <div className="grow">
            <strong>Start at login</strong>
            <small>Open Framecue when you sign in to this computer.</small>
          </div>
          <Toggle
            label="Start at login"
            checked={info.agentStartup}
            disabled={pending}
            onChange={async () => {
              setPending(true)
              try {
                update({ agentStartup: await window.studio.setAgentStartup(!info.agentStartup) })
              } catch (reason) {
                setError(messageOf(reason))
              } finally {
                setPending(false)
              }
            }}
          />
        </div>
      )}
      {error && <Notice>{error}</Notice>}
      {!info.usePortal && (
        <>
          <p className="subtitle">
            Local apps running under your account can read window titles and record any window without
            asking again. They can switch scenes and draw on the recording.
          </p>
          <div className="command-preview">
            <span>
              <TerminalWindowIcon size={16} /> Check agent status
              <button type="button" className="preview-command" onClick={copyCommand}>
                {copyStatus === 'Copied' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
                <span aria-live="polite">{copyStatus || 'Copy command'}</span>
              </button>
            </span>
            <code ref={example} className="command-example">
              {command}
            </code>
          </div>
          <p className="fine">
            Agent recordings stay on this computer. Framecue leaves the microphone and system audio off
            and sends nothing to T3 Code.
          </p>
        </>
      )}
    </div>
  )
}

export function Settings({
  info,
  compact,
  setCompact,
  autoPreview,
  setAutoPreview,
  close,
  update,
  cli = false,
  saveFiles,
  canSwitch,
}: {
  info: StudioInfo
  autoPreview: boolean
  setAutoPreview: (checked: boolean) => void
  compact: boolean
  setCompact: (checked: boolean) => void
  close: () => void
  cli?: boolean
  canSwitch: boolean
  saveFiles: (files: StudioInfo['files']) => Promise<void>
  update: (value: Partial<StudioInfo>) => void
}) {
  const [error, setError] = useState('')
  const [panel, setPanel] = useState<Panel>(cli ? 'T3 CLI' : 'General')
  const [pending, setPending] = useState(false)
  return (
    <Modal title="Settings" close={close} busy={pending}>
      <nav className="segment settings-tabs" aria-label="Settings sections">
        {(['General', 'T3 CLI', 'Agent', 'Advanced'] as const).map((name) => (
          <button
            key={name}
            disabled={pending}
            aria-pressed={name === panel}
            onClick={() => setPanel(name)}
          >
            {name}
          </button>
        ))}
      </nav>
      {panel === 'General' && (
        <div className="settings">
          <div className="setting-row">
            <div className="grow">
              <label htmlFor="shortcut">Start or stop from any app</label>
              <small>
                Draw while recording with{' '}
                {shortcutParts(
                  drawingShortcut(info.shortcut, info.voiceShortcut),
                  info.platform === 'darwin',
                ).join(' + ')}
                .
              </small>
            </div>
            <Select
              id="shortcut"
              value={info.shortcut}
              onChange={(event) => {
                setError('')
                void window.studio
                  .shortcut(event.target.value)
                  .then((shortcut) => update({ shortcut }))
                  .catch((error) => setError(messageOf(error)))
              }}
            >
              {!info.shortcut && (
                <option disabled value="">
                  Unavailable
                </option>
              )}
              {shortcutChoices.map((key) => (
                <option key={key} value={key} disabled={key === info.voiceShortcut}>
                  {shortcutParts(key, info.platform === 'darwin').join(
                    info.platform === 'darwin' ? '' : ' + ',
                  )}
                </option>
              ))}
            </Select>
          </div>
          <div className="setting-row">
            <div className="grow">
              <label htmlFor="voice-shortcut">Voice note shortcut</label>
              <small>
                {info.blockedVoiceShortcut
                  ? 'Release the shortcut in the other app and select it again, or choose another shortcut.'
                  : 'Press once for the microphone only. Press again to save and choose a thread.'}
              </small>
            </div>
            <Select
              id="voice-shortcut"
              value={info.blockedVoiceShortcut ? 'blocked' : info.voiceShortcut}
              onChange={(event) => {
                setError('')
                void window.studio
                  .voiceShortcut(event.target.value)
                  .then((voiceShortcut) => update({ voiceShortcut, blockedVoiceShortcut: '' }))
                  .catch((error) => setError(messageOf(error)))
              }}
            >
              {info.blockedVoiceShortcut && (
                <option disabled value="blocked">
                  {shortcutParts(info.blockedVoiceShortcut, info.platform === 'darwin').join(' + ')}{' '}
                  unavailable
                </option>
              )}
              <option value="">Off</option>
              {shortcutChoices.map((key) => (
                <option key={key} value={key} disabled={key === info.shortcut}>
                  {shortcutParts(key, info.platform === 'darwin').join(
                    info.platform === 'darwin' ? '' : ' + ',
                  )}
                </option>
              ))}
            </Select>
          </div>
          {info.tray && (
            <div className="setting-row">
              <div className="grow">
                <strong>Keep running when closed</strong>
                <small>
                  Keep the shortcut active. Quit from the{' '}
                  {info.platform === 'darwin' ? 'menu bar' : 'tray'} icon.
                </small>
              </div>
              <Toggle
                label="Keep running when closed"
                checked={info.keepRunning}
                onChange={() => {
                  void window.studio
                    .keepRunning(!info.keepRunning)
                    .then((keepRunning) => update({ keepRunning }))
                    .catch((error) => setError(messageOf(error)))
                }}
              />
            </div>
          )}
          <div className="setting-row">
            <div className="grow">
              <strong>Preview on startup</strong>
              <small>Show the selected source and use enabled audio inputs when Studio opens.</small>
            </div>
            <Toggle
              label="Preview on startup"
              checked={autoPreview}
              onChange={() => setAutoPreview(!autoPreview)}
            />
          </div>
          <div className="setting-row">
            <div className="grow">
              <strong>Mini controls when recording</strong>
              <small>
                {info.platform === 'win32'
                  ? 'Keep Stop and Pause above other windows.'
                  : 'May be visible in full display recordings.'}
              </small>
            </div>
            <Toggle
              label="Mini controls when recording"
              checked={compact}
              onChange={() => setCompact(!compact)}
            />
          </div>
          <div className="setting-row">
            <div className="grow">
              <strong>Recordings folder</strong>
              <LocalFile>{info.directory}</LocalFile>
            </div>
            <button
              className="icon"
              aria-label="Open recordings folder"
              onClick={() => void window.studio.reveal().catch((reason) => setError(messageOf(reason)))}
            >
              <FolderOpenIcon />
            </button>
          </div>
          <div className="setting-row">
            <div className="grow">
              <strong>T3 Code launcher</strong>
              <LocalFile>{info.paths.cliPath || 'Detect the local t3 command automatically'}</LocalFile>
            </div>
            <button className="secondary small" onClick={() => setPanel('T3 CLI')}>
              Configure
            </button>
          </div>
          {error && <Notice>{error}</Notice>}
          <p className="fine">Framecue {info.version} · WebM video with optional Opus audio</p>
        </div>
      )}
      {panel === 'Agent' && (
        <AgentSettings info={info} update={update} pending={pending} setPending={setPending} />
      )}
      <div hidden={panel !== 'T3 CLI'}>
        <CliSettings
          info={info}
          pending={pending}
          setPending={setPending}
          saved={(paths) => {
            localStorage.removeItem('framecue.project')
            update({ paths })
            close()
          }}
        />
      </div>
      <div hidden={panel !== 'Advanced'}>
        <AdvancedSettings
          info={info}
          pending={pending}
          setPending={setPending}
          canSwitch={canSwitch}
          saved={async (files) => {
            await saveFiles(files)
            close()
          }}
        />
      </div>
    </Modal>
  )
}
