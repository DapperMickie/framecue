import { useEffect, useRef, useState } from 'react'
import { HardDriveIcon } from '@phosphor-icons/react/HardDrive'
import {
  ArrowLeftIcon,
  CaretRightIcon,
  CheckIcon,
  CornersOutIcon,
  FileVideoIcon,
  FilmSlateIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  MonitorIcon,
  PauseIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlusIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  TrashIcon,
  WaveformIcon,
  XIcon,
} from './icons'
import type { Clip } from '../shared/types'
import type { RelayState } from '../shared/bridge'
import { bytes, elapsed, messageOf } from '../shared/format'
import { LocalFile, Modal, Notice, Spinner } from './components'
import { Delivery } from './Delivery'
import './voice.css'

const api = window.studio
const videoSource = (clip: Clip) => 'framecue-video://clip/' + clip.id
const date = (createdAt: string) =>
  new Date(createdAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })

// Keep a small frame in memory while its row is visible, never a library of
// open video decoders. No thumbnail files or extra copies of recordings.
function Thumbnail({ clip, compact = false }: { clip: Clip; compact?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    let media: HTMLVideoElement | undefined
    function release() {
      if (!media) return
      media.onloadeddata = media.onerror = null
      media.removeAttribute('src')
      media.load()
      media = undefined
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) {
        release()
        return
      }
      if (media) return
      const video = document.createElement('video')
      media = video
      video.muted = true
      video.preload = 'auto'
      video.onloadeddata = () => {
        if (video !== media) return
        const ctx = canvas.getContext('2d')
        if (ctx && video.videoWidth && video.videoHeight) {
          const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight)
          const w = video.videoWidth * scale
          const h = video.videoHeight * scale
          ctx.fillStyle = '#090c11'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h)
        }
        observer.disconnect()
        release()
      }
      video.onerror = () => {
        observer.disconnect()
        release()
      }
      video.src = videoSource(clip)
    })
    observer.observe(canvas)
    return () => {
      observer.disconnect()
      release()
    }
  }, [clip.id, clip.voiceOnly])
  if (clip.voiceOnly)
    return (
      <span className="clip-still voice-still" aria-hidden="true">
        <WaveformIcon size={compact ? 27 : 34} />
        {!compact && <span className="still-time">{elapsed(clip.durationMs)}</span>}
      </span>
    )
  return (
    <span className="clip-still" aria-hidden="true">
      <FileVideoIcon size={22} />
      <canvas ref={ref} width={240} height={135} />
      <span className="still-play">
        <PlayIcon weight="fill" size={compact ? 12 : 15} />
      </span>
      {!compact && <span className="still-time">{elapsed(clip.durationMs)}</span>}
    </span>
  )
}

function AudioTracks({ clip }: { clip: Clip }) {
  const imported = clip.sourceName === 'Imported video'
  return (
    <span className="audio-info">
      {clip.microphone && (
        <span title={imported ? 'Audio included' : 'Microphone included'}>
          {imported ? (
            <SpeakerHighIcon aria-label="Audio included" />
          ) : (
            <MicrophoneIcon aria-label="Microphone included" />
          )}
        </span>
      )}
      {clip.systemAudio && (
        <span title="System audio included">
          <SpeakerHighIcon aria-label="System audio included" />
        </span>
      )}
      {!clip.microphone && !clip.systemAudio && (
        <span title="No audio">
          <SpeakerSlashIcon aria-label="No audio" />
        </span>
      )}
    </span>
  )
}

export function Library({ open, back }: { open: (clip: Clip) => void; back: () => void }) {
  const [clips, setClips] = useState<Clip[]>()
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    void api
      .list()
      .then(setClips)
      .catch((reason) => setError(messageOf(reason)))
  }, [])
  const list = clips?.filter((c) =>
    [c.title, c.sourceName, c.voiceOnly ? 'voice only audio' : '', date(c.createdAt)]
      .join(' ')
      .toLowerCase()
      .includes(search.toLowerCase()),
  )
  return (
    <main className="library">
      <div className="library-head">
        <h1>Recordings</h1>
        {!!clips?.length && <span className="library-count">{clips.length}</span>}
        {!!clips?.length && (
          <label className="search">
            <MagnifyingGlassIcon />
            <input
              type="search"
              aria-label="Search recordings"
              placeholder="Search recordings"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        )}
        <button
          className="secondary"
          onClick={() => void api.reveal().catch((reason) => setError(messageOf(reason)))}
        >
          <FolderOpenIcon />
          Open folder
        </button>
      </div>
      {error && <Notice>{error}</Notice>}
      {!clips && !error && (
        <div className="loading">
          <Spinner />
          Loading recordings
        </div>
      )}
      {clips && !clips.length && (
        <div className="empty-library">
          <FilmSlateIcon size={44} weight="duotone" />
          <h2>No recordings yet</h2>
          <p>Your recordings and imported videos will appear here.</p>
          <button className="secondary" onClick={back}>
            <PlusIcon />
            Open studio
          </button>
        </div>
      )}
      {!!clips?.length && list?.length === 0 && (
        <div className="loading">
          No matching recordings.
          <button className="quiet" onClick={() => setSearch('')}>
            Clear search
          </button>
        </div>
      )}
      <div className="clip-list">
        {!!list?.length && (
          <div className="clip-columns" aria-hidden="true">
            <span>Recording</span>
            <span>Saved</span>
            <span>Audio</span>
            <span>Size</span>
          </div>
        )}
        {list?.map((clip) => (
          <button key={clip.id} className="clip-row" onClick={() => open(clip)}>
            <Thumbnail clip={clip} />
            <span className="grow">
              <strong title={clip.title}>{clip.title}</strong>
              <small>
                {clip.recovered ? 'Recovered · ' : ''}
                {clip.voiceOnly
                  ? 'Voice only · Opus'
                  : clip.sourceName + ' · ' + clip.width + ' × ' + clip.height}
              </small>
            </span>
            <time dateTime={clip.createdAt}>{date(clip.createdAt)}</time>
            <AudioTracks clip={clip} />
            <span className="clip-size">{bytes(clip.sizeBytes)}</span>
            <CaretRightIcon />
          </button>
        ))}
      </div>
    </main>
  )
}

function Player({ clip, fail }: { clip: Clip; fail: (text: string) => void }) {
  const Media = clip.voiceOnly ? 'audio' : 'video'
  const ref = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(clip.durationMs / 1000)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(1)
  const audio = clip.microphone || clip.systemAudio
  const shot = clip.screenshots?.findLastIndex((ms) => ms <= position * 1000 + 0.5) ?? -1
  const fraction = Math.min(1, position / (duration || 1))
  const toggle = () => {
    const video = ref.current
    if (!video) return
    if (video.paused)
      void video.play().catch((error) => {
        if (error.name !== 'AbortError')
          fail('Could not start playback. Open the recording in its folder.')
      })
    else video.pause()
  }
  const jump = (seconds: number) => {
    if (ref.current) ref.current.currentTime = Math.max(0, Math.min(duration, seconds))
  }
  async function fullscreen() {
    const video = ref.current
    if (!video) return
    video.controls = true
    try {
      await video.requestFullscreen()
    } catch {
      video.controls = false
      fail('Full screen is unavailable.')
    }
  }
  useEffect(() => {
    const video = ref.current
    const reset = () => {
      if (video && document.fullscreenElement !== video) video.controls = false
    }
    document.addEventListener('fullscreenchange', reset)
    return () => document.removeEventListener('fullscreenchange', reset)
  }, [])
  return (
    <div className="player">
      <div className={clip.voiceOnly ? 'player-screen voice-player' : 'player-screen'}>
        {shot >= 0 && (
          <img
            className="voice-shot"
            alt={`Screenshot ${shot + 1}`}
            src={videoSource(clip) + '?shot=' + shot}
          />
        )}
        {clip.voiceOnly && shot < 0 && (
          <div className="voice-time" aria-hidden="true">
            <WaveformIcon weight="duotone" />
            {elapsed(position * 1000)}
          </div>
        )}
        <Media
          ref={ref}
          aria-label="Recording playback"
          playsInline
          preload="auto"
          src={videoSource(clip)}
          onDurationChange={(e) => {
            if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration)
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
          onVolumeChange={(e) => {
            setVolume(e.currentTarget.volume)
            setMuted(e.currentTarget.muted)
          }}
          onRateChange={(e) => setRate(e.currentTarget.playbackRate)}
          onError={() =>
            fail('Could not preview this file. Open it from the recordings folder to check it.')
          }
        />
        <button
          className="screen-toggle"
          aria-label={
            clip.voiceOnly
              ? playing
                ? 'Pause audio'
                : 'Play audio'
              : playing
                ? 'Pause video'
                : 'Play video'
          }
          onClick={toggle}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault()
              jump(position + (e.key === 'ArrowRight' ? 5 : -5))
            }
          }}
        >
          {shot < 0 && (!playing || clip.voiceOnly) && (
            <span>
              {playing ? <PauseIcon size={24} weight="fill" /> : <PlayIcon size={24} weight="fill" />}
            </span>
          )}
        </button>
      </div>
      <div className="player-controls">
        {!!clip.screenshots?.length && (
          <div className="shot-markers">
            {clip.screenshots.map((ms, i) => (
              <button
                key={i}
                title={`Screenshot ${i + 1} · ${elapsed(ms)}`}
                aria-label={`Jump to screenshot ${i + 1}`}
                aria-pressed={i === shot}
                style={{ left: Math.min(100, ms / (duration * 10)) + '%' }}
                onClick={() => jump(ms / 1000)}
              />
            ))}
          </div>
        )}
        <input
          className="scrubber"
          type="range"
          min={0}
          step="any"
          max={duration || 1}
          value={Math.min(position, duration)}
          aria-label="Playback position"
          aria-valuetext={elapsed(position * 1000)}
          style={{ backgroundSize: 100 * fraction + '% 3px,100% 3px' }}
          onChange={(e) => jump(e.currentTarget.valueAsNumber)}
        />
        <button
          className="icon"
          aria-label={playing ? 'Pause playback' : 'Play recording'}
          onClick={toggle}
        >
          {playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
        </button>
        <span className="player-time">
          {elapsed(position * 1000)} <span>/ {elapsed(duration * 1000)}</span>
        </span>
        {audio && (
          <>
            <button
              className="icon"
              aria-label={muted || !volume ? 'Unmute playback' : 'Mute playback'}
              onClick={() => {
                const video = ref.current
                if (!video) return
                if (!volume) {
                  video.volume = 1
                  video.muted = false
                } else video.muted = !muted
              }}
            >
              {muted || !volume ? <SpeakerSlashIcon /> : <SpeakerHighIcon />}
            </button>
            <input
              type="range"
              className="player-volume"
              min={0}
              max={1}
              step={0.01}
              aria-label="Playback volume"
              value={muted ? 0 : volume}
              style={{ backgroundSize: 100 * (muted ? 0 : volume) + '% 3px,100% 3px' }}
              onChange={(e) => {
                if (ref.current) {
                  ref.current.volume = e.currentTarget.valueAsNumber
                  ref.current.muted = false
                }
              }}
            />
          </>
        )}
        <select
          aria-label="Playback speed"
          title="Playback speed"
          value={rate}
          onChange={(e) => {
            if (ref.current) ref.current.playbackRate = Number(e.target.value)
          }}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((speed) => (
            <option key={speed} value={speed}>
              {speed}×
            </option>
          ))}
        </select>
        {!clip.voiceOnly && (
          <button
            className="icon"
            aria-label="Full screen"
            title="Full screen"
            onClick={() => void fullscreen()}
          >
            <CornersOutIcon />
          </button>
        )}
      </div>
    </div>
  )
}

export function Review({
  clip,
  relay,
  setClip,
  leave,
  settings,
  busy,
  onBusy,
  profile,
  quick,
  expand,
  dismiss,
}: {
  clip: Clip
  relay?: RelayState
  setClip: (clip: Clip) => void
  leave: () => void
  settings: () => void
  busy: boolean
  onBusy: (busy: boolean) => void
  profile: string
  quick: boolean
  expand: () => void
  dismiss: () => void
}) {
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(clip.title)
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState('')
  const root = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!quick || !root.current) return
    const observer = new ResizeObserver((entries) => {
      void api.fit(Math.ceil(entries[0].contentRect.height) + 2)
    })
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [quick])
  async function rename() {
    setError('')
    setSaving(true)
    try {
      setClip(await api.rename(clip.id, title))
      setEditing(false)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setSaving(false)
    }
  }
  async function remove() {
    setError('')
    setSaving(true)
    try {
      await api.remove(clip.id)
      leave()
    } catch (reason) {
      setError(messageOf(reason))
      setDeleting(false)
    } finally {
      setSaving(false)
    }
  }
  return (
    <main ref={root} className="review">
      {quick ? (
        <section className="quick-head">
          <button
            className="quick-play"
            aria-label="Review recording"
            title="Review recording"
            onClick={expand}
          >
            <Thumbnail clip={clip} compact />
          </button>
          <div className="grow">
            <strong title={clip.title}>{clip.title}</strong>
            <small>
              <CheckIcon size={13} weight="bold" />{' '}
              {clip.voiceOnly ? (
                <>
                  <span>{clip.screenshots?.length ? 'Voice + screenshots' : 'Voice only'}</span> · Saved
                </>
              ) : (
                'Saved locally'
              )}{' '}
              <span>·</span> {elapsed(clip.durationMs)} <span>·</span> {bytes(clip.sizeBytes)}
            </small>
          </div>
          <button className="quiet" onClick={expand}>
            Review
          </button>
          <button
            className="icon"
            title="Dismiss and keep the saved clip (Esc)"
            aria-label="Dismiss send window"
            disabled={busy}
            onClick={dismiss}
          >
            <XIcon />
          </button>
        </section>
      ) : (
        <section className="playback">
          <div className="playback-head">
            <button
              className="icon"
              aria-label="Back to recordings"
              title="Back to recordings"
              disabled={busy}
              onClick={leave}
            >
              <ArrowLeftIcon />
            </button>
            {editing ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void rename()
                }}
              >
                <input
                  value={title}
                  aria-label="Recording title"
                  autoFocus
                  maxLength={160}
                  onChange={(event) => setTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setEditing(false)
                  }}
                />
                <button
                  className="icon"
                  disabled={saving || !title.trim()}
                  aria-label="Save title"
                  type="submit"
                >
                  <CheckIcon />
                </button>
                <button
                  className="icon"
                  type="button"
                  aria-label="Cancel"
                  onClick={() => setEditing(false)}
                >
                  <XIcon />
                </button>
              </form>
            ) : (
              <>
                <h2 title={clip.title}>{clip.title}</h2>
                <button
                  className="icon"
                  aria-label="Rename recording"
                  disabled={busy}
                  title="Rename recording"
                  onClick={() => {
                    setTitle(clip.title)
                    setEditing(true)
                  }}
                >
                  <PencilSimpleIcon size={18} />
                </button>
              </>
            )}
            <button
              className="icon delete"
              title="Delete recording"
              disabled={busy || saving}
              aria-label="Delete recording"
              onClick={() => setDeleting(true)}
            >
              <TrashIcon />
            </button>
          </div>
          <Player clip={clip} fail={setError} />
          <div className="specs">
            {clip.voiceOnly ? (
              <>
                <span>
                  <MicrophoneIcon /> Voice only
                </span>
                <span>Opus · WebM</span>
                {!!clip.screenshots?.length && (
                  <span>
                    {clip.screenshots.length}{' '}
                    {clip.screenshots.length === 1 ? 'screenshot' : 'screenshots'}
                  </span>
                )}
              </>
            ) : (
              <>
                <span>
                  <MonitorIcon />
                  {clip.width} × {clip.height}
                </span>
                <span>{clip.fps} fps</span>
              </>
            )}
            <span>{bytes(clip.sizeBytes)}</span>
            {!clip.voiceOnly && <AudioTracks clip={clip} />}
          </div>
          <div className="saved-line">
            <HardDriveIcon size={20} />
            <div className="grow">
              <strong>Saved on this computer</strong>
              <LocalFile>{clip.path}</LocalFile>
            </div>
            <button
              className="icon"
              title="Show in folder"
              aria-label="Show in folder"
              onClick={() => void api.reveal(clip.id).catch((reason) => setError(messageOf(reason)))}
            >
              <FolderOpenIcon />
            </button>
          </div>
          {(error || clip.warning) && <Notice>{error || clip.warning}</Notice>}
        </section>
      )}
      <Delivery
        key={profile}
        clip={clip}
        relay={relay}
        settings={settings}
        busy={busy}
        onBusy={onBusy}
        note={note}
        setNote={setNote}
        quick={quick}
        dismiss={dismiss}
      />
      {deleting && (
        <Modal
          title="Delete this recording?"
          subtitle="This permanently removes the local recording, screenshots and any live clips or split files. Chats that use those paths will lose access."
          busy={saving}
          close={() => setDeleting(false)}
        >
          <div className="dialog-actions">
            <button className="secondary" disabled={saving} onClick={() => setDeleting(false)}>
              Cancel
            </button>
            <button className="primary" disabled={saving} onClick={() => void remove()}>
              Delete permanently
            </button>
          </div>
        </Modal>
      )}
    </main>
  )
}
