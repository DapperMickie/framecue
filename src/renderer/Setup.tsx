import { useEffect, useState } from 'react'
import { AppWindowIcon, ArrowsClockwiseIcon, CheckIcon, FolderOpenIcon, MonitorIcon } from './icons'
import type { Source, SourceKind, StudioInfo } from '../shared/bridge'
import { AdvancedSettings } from './AdvancedSettings'
import { CliSettings } from './CliSettings'
import { messageOf } from '../shared/format'
import { LocalFile, Modal, Notice, Select, Spinner, Toggle } from './components'
import { drawingShortcut, shortcutChoices, shortcutParts } from '../shared/shortcuts'

export function SourceChooser({
  current,
  close,
  choose,
  portal,
}: {
  current: Source
  close: () => void
  choose: (value: Source) => void
  portal: boolean
}) {
  const [kind, setKind] = useState<SourceKind>(current.kind)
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
            <button aria-pressed={kind === 'screen'} onClick={() => setKind('screen')}>
              <MonitorIcon />
              Screens
            </button>
            <button aria-pressed={kind === 'window'} onClick={() => setKind('window')}>
              <AppWindowIcon />
              Windows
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
            current.id === source.id || (current.id === 'primary' && source.name === 'Main display')
          return (
            <button
              key={source.id}
              className="source"
              aria-pressed={chosen}
              onClick={() => choose(source)}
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

type Panel = 'General' | 'T3 CLI' | 'Advanced'

export function Settings({
  info,
  compact,
  setCompact,
  close,
  update,
  cli = false,
  saveFiles,
  canSwitch,
}: {
  info: StudioInfo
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
        {(['General', 'T3 CLI', 'Advanced'] as const).map((name) => (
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
                {shortcutParts(drawingShortcut(info.shortcut), info.platform === 'darwin').join(' + ')}.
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
                <option key={key} value={key}>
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
