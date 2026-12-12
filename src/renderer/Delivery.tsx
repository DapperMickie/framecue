import { useEffect, useRef, useState } from 'react'
import { InfoIcon } from '@phosphor-icons/react/Info'
import {
  ArrowSquareOutIcon,
  BroadcastIcon,
  CheckCircleIcon,
  CheckIcon,
  CopyIcon,
  PaperPlaneTiltIcon,
  QrCodeIcon,
  TerminalWindowIcon,
  UploadSimpleIcon,
} from './icons'
import { argumentPreview } from '../shared/commands'
import type { CliPreview, LiveConfig, RelayState } from '../shared/bridge'
import type { Clip, T3Delivery, T3Target } from '../shared/types'
import { defaultTitle, messageOf } from '../shared/format'
import { Modal, Notice, Select, Spinner } from './components'
import type { LiveDestination } from './useRecorder'

import { TargetFields, useDestinations } from './Destinations'

const api = window.studio

function CommandPreview({ target, settings }: { target: () => T3Target; settings: () => void }) {
  const [preview, setPreview] = useState<CliPreview>()
  const [error, setError] = useState('')
  const [open, show] = useState(false)
  const readable = (args: string[]) => (
    <code className="command-example">{argumentPreview([preview!.launcher, ...args])}</code>
  )
  async function inspect() {
    setError('')
    setPreview(undefined)
    show(true)
    try {
      setPreview(await api.previewCli(target()))
    } catch (error) {
      setError(messageOf(error))
    }
  }
  return (
    <>
      <button
        className="preview-command"
        type="button"
        aria-label="Preview CLI command"
        onClick={() => void inspect()}
      >
        <TerminalWindowIcon size={15} />
        View command
      </button>
      {open && (
        <Modal
          title="T3 CLI command"
          close={() => show(false)}
          subtitle="Preview only. Framecue sends your instructions and the local recording path through stdin when you choose Send."
        >
          {error ? (
            <Notice>{error}</Notice>
          ) : preview ? (
            <div className="form-stack">
              {preview.cwd && (
                <div className="command-preview">
                  <span>Working folder</span>
                  <code className="command-example">{preview.cwd}</code>
                </div>
              )}
              {preview.preflight && (
                <div className="command-preview">
                  <span>Check thread status</span>
                  {readable(preview.preflight)}
                </div>
              )}
              <div className="command-preview">
                <span>{preview.preflight ? 'Send to thread' : 'Start new thread'}</span>
                {readable(preview.args)}
              </div>
            </div>
          ) : (
            <div className="loading">
              <Spinner />
              Resolving launcher…
            </div>
          )}
          <div className="dialog-actions">
            <button
              className="secondary small"
              onClick={() => {
                show(false)
                settings()
              }}
            >
              Edit commands
            </button>
            <button className="primary" onClick={() => show(false)}>
              Done
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

function Note({
  value,
  change,
  target,
  settings,
}: {
  value: string
  change: (value: string) => void
  target?: () => T3Target
  settings: () => void
}) {
  return (
    <div className="field note-field">
      <div className="label-row">
        <label htmlFor="note">
          Instructions <span className="muted">Optional</span>
        </label>
        {target && <CommandPreview target={target} settings={settings} />}
      </div>
      <textarea
        id="note"
        maxLength={6000}
        rows={3}
        value={value}
        onChange={(event) => change(event.target.value)}
        placeholder="What should the AI look for or help you change?"
      />
    </div>
  )
}

export function LiveSetup({
  close,
  apply,
  settings,
}: {
  close: () => void
  apply: (live: LiveDestination) => void
  settings: () => void
}) {
  const d = useDestinations()
  const [note, setNote] = useState('')
  const [seconds, setSeconds] = useState<LiveConfig['seconds']>(60)
  const remote = d.environment
  return (
    <Modal
      title="Live clips to T3 Code"
      close={close}
      subtitle="During your next recording, send consecutive video clips to one thread. You can stop sharing while you keep recording."
    >
      <div className="form-stack live-composer">
        <TargetFields d={d} settings={settings} live />
        <div className="field">
          <label htmlFor="interval">Send a clip about every</label>
          <Select
            id="interval"
            value={seconds}
            onChange={(e) => setSeconds(Number(e.target.value) as LiveConfig['seconds'])}
          >
            <option value="30">30 seconds</option>
            <option value="60">1 minute</option>
            <option value="120">2 minutes</option>
          </Select>
        </div>
        <Note
          value={note}
          change={setNote}
          target={d.eligible && !d.environmentId ? () => d.getTarget(defaultTitle()) : undefined}
          settings={settings}
        />
        <p className="fine live-disclosure">
          {d.environmentId ? (
            <>
              Starting your next recording uploads each clip, including recorded audio, to{' '}
              <bdi>{remote?.host || 'the selected environment'}</bdi>.{' '}
            </>
          ) : (
            <>Your AI may upload clips to analyze them. </>
          )}
          Each clip starts or queues a T3 turn and can use your provider’s allowance. Only share content
          you have permission to send.
        </p>
        <button
          className="primary full"
          disabled={!d.eligible}
          onClick={() =>
            apply({
              seconds,
              note,
              target: d.getTarget(defaultTitle()),
              label: [remote?.label, d.project?.name, d.selected?.title || 'New thread']
                .filter(Boolean)
                .join(' · '),
            })
          }
        >
          <BroadcastIcon />
          {d.environmentId ? 'Enable live uploads' : 'Enable for next recording'}
        </button>
      </div>
    </Modal>
  )
}

function OpenThread({ link }: { link: string }) {
  const [error, setError] = useState('')
  const [qr, setQr] = useState('')
  return (
    <>
      <button
        className="secondary full"
        onClick={() =>
          void api.openThread(link).catch(() => setError('Open T3 Code to view the thread.'))
        }
      >
        Open in T3 Code <ArrowSquareOutIcon />
      </button>
      <button
        className="secondary full"
        onClick={async () => {
          setError('')
          try {
            setQr(await api.threadQr(link))
          } catch {
            setError('Could not generate the phone link. Open the thread in T3 Code instead.')
          }
        }}
      >
        Open on phone <QrCodeIcon />
      </button>
      {qr && (
        <Modal
          title="Open on phone"
          close={() => setQr('')}
          subtitle="Scan with your phone camera to open this thread. Connect T3 Code to the same environment on your phone."
        >
          <div className="import-panel">
            <img className="qr" src={qr} alt="Scan to open the T3 Code thread" />
            <p className="fine">
              This code contains the thread link only. If your browser opens, choose Open in T3 Code or
              find the thread in the app.
            </p>
          </div>
        </Modal>
      )}
      {error && <Notice>{error}</Notice>}
    </>
  )
}

export function Delivery({
  clip,
  relay,
  settings,
  busy,
  onBusy,
  note,
  setNote,
  quick,
  dismiss,
}: {
  clip: Clip
  relay?: RelayState
  settings: () => void
  busy: boolean
  onBusy: (busy: boolean) => void
  note: string
  setNote: (value: string) => void
  quick: boolean
  dismiss: () => void
}) {
  const d = useDestinations()
  const [sent, setSent] = useState<T3Delivery>()
  const [error, setError] = useState('')
  const [action, setAction] = useState<'copy' | 'send'>()
  const [copied, setCopied] = useState(0)
  const [another, setAnother] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(copyTimer.current), [])
  useEffect(() => setError(''), [d.environmentId])

  const liveDone = !another && relay?.phase === 'complete' && relay.sent > 0
  const remote = Boolean(d.environmentId)
  const sendLabel = remote ? 'Upload to T3 Code' : 'Send to T3 Code'
  useEffect(() => {
    // The local send shortcut must never upload a video to another computer.
    if (remote) return
    function submit(event: KeyboardEvent) {
      if (
        event.key !== 'Enter' ||
        !(event.ctrlKey || event.metaKey) ||
        event.repeat ||
        event.isComposing ||
        (!quick && (!(event.target instanceof Element) || !event.target.closest('.destination'))) ||
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement ||
        sent ||
        liveDone ||
        busy ||
        !d.eligible ||
        document.querySelector('[role=dialog]')
      )
        return
      event.preventDefault()
      void doAction('send')
    }
    window.addEventListener('keydown', submit)
    return () => window.removeEventListener('keydown', submit)
  })
  async function doAction(operation: 'copy' | 'send') {
    if (busy) return
    setError('')
    onBusy(true)
    setAction(operation)
    try {
      if (operation === 'send') setSent(await api.send(clip.id, d.getTarget(clip.title), note))
      else {
        const count = await api.copy(clip.id, note)
        setCopied(count)
        clearTimeout(copyTimer.current)
        copyTimer.current = setTimeout(() => setCopied(0), 3500)
      }
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      onBusy(false)
      setAction(undefined)
    }
  }

  if (sent || liveDone) {
    const link = sent ? sent.link : relay?.link
    const destination = sent ? (sent.environmentId ?? d.environmentId) : relay?.environmentId
    const host = d.linked.find((entry) => entry.id === destination)?.host
    return (
      <aside className="destination success">
        <CheckCircleIcon size={46} weight="duotone" />
        <h2>
          {liveDone
            ? 'Live clips delivered'
            : sent?.status === 'queued'
              ? 'Queued in T3 Code'
              : 'Sent to T3 Code'}
        </h2>
        {sent?.title && (
          <strong className="sent-to" title={sent.title}>
            {sent.title}
          </strong>
        )}
        <p>
          {destination ? (
            <>
              {liveDone
                ? `${relay.sent} clip${relay.sent === 1 ? '' : 's'} uploaded`
                : 'Recording uploaded'}{' '}
              to <bdi>{host || 'the linked environment'}</bdi> and attached to the thread. Deleting your
              local copy won’t remove the upload.
            </>
          ) : (
            <>
              {liveDone
                ? `${relay.sent} clip${relay.sent === 1 ? '' : 's'} sent to the same thread.`
                : 'The thread received a prompt with the local recording path.'}{' '}
              Keep the recording here while the AI reviews it.
            </>
          )}
        </p>
        {sent?.status === 'answered' && (
          <Notice>
            T3 used the recording as an answer to a pending question. Check the thread before sending
            more.
          </Notice>
        )}
        {link && <OpenThread link={link} />}
        {quick && (
          <button className="primary full" onClick={dismiss}>
            Done
          </button>
        )}
        <button
          className="quiet"
          onClick={() => {
            d.refresh()
            setSent(undefined)
            setAnother(true)
          }}
        >
          Share full recording again
        </button>
      </aside>
    )
  }

  return (
    <aside className="destination">
      {quick && clip.warning && <Notice>{clip.warning}</Notice>}
      {relay?.phase === 'error' && (
        <Notice>
          Live delivery stopped. Clips confirmed · {relay.sent}. {relay.reason}
        </Notice>
      )}
      {relay?.phase === 'stopped' && (
        <p className="fine">Live sharing stopped. Clips confirmed · {relay.sent}.</p>
      )}
      {relay?.link && ['error', 'stopped'].includes(relay.phase) && <OpenThread link={relay.link} />}
      <fieldset className="form-stack" disabled={busy}>
        <TargetFields d={d} settings={settings} />
        <Note
          value={note}
          target={d.eligible && !remote ? () => d.getTarget(clip.title) : undefined}
          settings={settings}
          change={(v) => {
            setNote(v)
            setCopied(0)
          }}
        />
        {error && <Notice>{error}</Notice>}
        <p className="fine send-info">
          <InfoIcon size={16} aria-hidden="true" />
          <span>
            {remote ? (
              <>
                {clip.voiceOnly
                  ? 'Uploads the voice recording to '
                  : 'Uploads the recording, including any audio, to '}
                <bdi>{d.environment?.host || 'the selected environment'}</bdi>. Copy prompt uses only the
                local file path.
              </>
            ) : (
              <>
                Shares the local path for{' '}
                {clip.voiceOnly
                  ? 'audio'
                  : clip.microphone || clip.systemAudio
                    ? 'video and audio'
                    : 'video'}{' '}
                review. Your AI provider may upload the recording.
              </>
            )}
          </span>
        </p>
        <div className="delivery-actions">
          <button
            className="primary full"
            disabled={!d.eligible}
            title={
              remote
                ? 'Upload recording to ' + (d.environment?.host || 'the selected environment')
                : 'Send to T3 Code (Ctrl or Cmd + Enter)'
            }
            onClick={() => void doAction('send')}
          >
            {action === 'send' ? (
              <>
                <Spinner />
                {remote ? 'Uploading…' : 'Sending…'}
              </>
            ) : (
              <>
                {remote ? (
                  <UploadSimpleIcon size={17} />
                ) : (
                  <PaperPlaneTiltIcon weight="fill" size={17} />
                )}
                {sendLabel}
                {!remote && (
                  <kbd aria-hidden="true" className="send-key">
                    <span>Ctrl</span>
                    <span>⌘</span> ↵
                  </kbd>
                )}
              </>
            )}
          </button>
          <button className="secondary full" onClick={() => void doAction('copy')}>
            {action === 'copy' ? (
              <>
                <Spinner />
                Preparing prompt…
              </>
            ) : copied ? (
              <>
                <CheckIcon />
                Prompt copied{copied > 1 ? ` · ${copied} parts` : ''}
              </>
            ) : (
              <>
                <CopyIcon />
                Copy prompt
              </>
            )}
          </button>
          {copied > 0 && (
            <span role="status" className="fine">
              Paste into a chat with access to local files.
            </span>
          )}
        </div>
      </fieldset>
    </aside>
  )
}
