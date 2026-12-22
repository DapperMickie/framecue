import { useEffect, useRef, useState } from 'react'
import type { LiveConfig, RelayState, Source, StudioInfo } from '../shared/bridge'
import { defaultTitle, messageOf } from '../shared/format'
import type { CapturePreview, Clip } from '../shared/types'
import { readMix, type AudioMix } from '../shared/audio'
import { CaptureEngine } from './capture'
import type { SceneCommand } from '../shared/bridge'
import { validateScenePlan, type ScenePlan, type Transition } from '../shared/scenes'
import { loadPreset, savePreset } from './scenes/preset'

export type Config = {
  maxHeight: number
  fps: number
  microphone: boolean
  systemAudio: boolean
  micId: string
  autoPreview: boolean
  compact: boolean
  mix: AudioMix
}
export type LiveDestination = LiveConfig & { label: string }
export type Phase = 'idle' | 'opening' | 'preview' | 'starting' | 'recording' | 'paused' | 'saving'
export type AudioKey = 'microphone' | 'systemAudio'
const api = window.studio
const defaults = (info: StudioInfo): Config => {
  let saved: Partial<Config> = {}
  try {
    saved = JSON.parse(localStorage.getItem('framecue.inputs') || '{}') ?? {}
  } catch {
    /* use defaults */
  }
  const mix = readMix(saved.mix)
  return {
    mix,
    microphone: saved.microphone !== false,
    micId: typeof saved.micId === 'string' ? saved.micId : '',
    systemAudio:
      (mix.mode === 'apps' ? mix.apps.length > 0 : info.systemAudio) && saved.systemAudio === true,
    maxHeight: [0, 720, 1080, 1440, 2160].includes(saved.maxHeight ?? -1) ? saved.maxHeight! : 1080,
    fps: [15, 24, 30, 60].includes(saved.fps ?? 0) ? saved.fps! : 30,
    autoPreview: saved.autoPreview === true,
    compact: typeof saved.compact === 'boolean' ? saved.compact : info.platform === 'win32',
  }
}

export function useRecorder(info: StudioInfo, onSaved: (clip: Clip, quick: boolean) => void) {
  const [config, setConfig] = useState(() => defaults(info))
  const [phase, setPhase] = useState<Phase>('idle')
  const [advanced, setAdvanced] = useState(false)
  const [plan, setPlan] = useState(loadPreset)
  const [sceneKeys, setSceneKeys] = useState<string[]>([])
  const [voiceOnly, setVoiceMode] = useState(false)
  const usingScenes = advanced && !voiceOnly
  const configured = plan.sources.length > 0 && plan.sources.every((source) => !!source.id)
  const sceneIndex = useRef(plan.active)
  const [source, setSource] = useState<Source>(() => ({
    id: 'primary',
    kind: 'screen',
    name: info.usePortal ? 'System picker' : 'Main display',
  }))
  const [preview, setPreview] = useState<CapturePreview>()
  const [live, setLive] = useState<LiveDestination>()
  const [relay, setRelay] = useState<RelayState>()
  const [compact, setCompact] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [drawingKey, setDrawingKey] = useState('')
  const [drawingStarted, setDrawingStarted] = useState(false)
  const [quickSaving, setQuickSaving] = useState(false)
  const quickTake = useRef(false)
  const [warning, setWarning] = useState('')
  const [muted, setMuted] = useState({ microphone: false, systemAudio: false })
  const [duration, setDuration] = useState(0)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const meter = useRef<HTMLDivElement>(null)
  const mixer = useRef<HTMLDivElement>(null)
  const state = useRef<Phase>('idle')
  const interrupted = useRef<(reason: string) => void>(() => {})
  const stopOnceStarted = useRef(false)
  const generation = useRef(0)
  const refreshId = useRef(0)
  const audioWarnings = useRef<string[]>([])
  const [engine] = useState(
    () =>
      new CaptureEngine(api, {
        onTime: (ms) => setDuration(Math.floor(ms / 1000) * 1000),
        onLevels(mic, system, apps) {
          mixer.current?.querySelectorAll<HTMLElement>('[data-meter]').forEach((el) => {
            const key = el.dataset.meter!
            const value =
              key === 'microphone' ? mic : key === 'systemAudio' ? system : apps?.get(key.slice(4))
            el.style.setProperty('--level', String(value ?? 0))
            if (key.startsWith('app.')) el.toggleAttribute('data-missing', !!apps && value == null)
          })
          meter.current?.style.setProperty('--mic', String(mic))
          meter.current?.style.setProperty('--system', String(system))
        },
        onWarning: (text: string, key?: AudioKey) => {
          audioWarnings.current.push(text)
          setWarning(text)
          if (key) setPreview((previous) => previous && { ...previous, [key]: false })
        },
        onEnded: () => interrupted.current('The capture source closed.'),
        onError: (error) => interrupted.current(messageOf(error)),
      }),
  )
  const recording = phase === 'recording' || phase === 'paused'
  const busy = phase === 'starting' || phase === 'saving' || phase === 'opening'
  const locked = busy || recording

  function transition(next: Phase) {
    state.current = next
    setPhase(next)
  }

  async function refreshInputs() {
    const request = ++refreshId.current
    try {
      const inputs = await navigator.mediaDevices.enumerateDevices()
      if (request !== refreshId.current) return
      setDevices(
        inputs.filter(
          (device) =>
            device.kind === 'audioinput' &&
            device.deviceId &&
            !['default', 'communications'].includes(device.deviceId),
        ),
      )
    } catch {
      /* System default is still usable on some platforms. */
    }
  }

  useEffect(() => {
    void refreshInputs()
    navigator.mediaDevices.addEventListener('devicechange', refreshInputs)
    const unsubscribe = api.onRelay(setRelay)
    return () => {
      unsubscribe()
      navigator.mediaDevices.removeEventListener('devicechange', refreshInputs)
      void engine.close().catch(() => undefined)
    }
  }, [engine])

  useEffect(() => {
    localStorage.setItem('framecue.inputs', JSON.stringify(config))
  }, [config])

  function adjust(change: Partial<Config>, nextSource?: Source) {
    if (!['idle', 'preview'].includes(state.current)) return
    const next = { ...config, ...change }
    setConfig(next)
    if (nextSource) setSource({ ...nextSource, thumbnail: undefined })
    if (state.current === 'preview' && !('compact' in change) && !('autoPreview' in change))
      void open(false, next, nextSource || source)
  }

  async function closePreview() {
    if (!['opening', 'preview', 'idle'].includes(state.current)) return
    generation.current++
    setPreview(undefined)
    setWarning('')
    if (info.usePortal) setSource({ id: 'primary', name: 'System picker', kind: 'screen' })
    transition('idle')
    await engine.close().catch((error) => setWarning(messageOf(error)))
  }

  async function open(
    start: boolean,
    settings = config,
    chosen = source,
    shortcut = false,
    voice = voiceOnly,
  ) {
    if (!['idle', 'preview'].includes(state.current)) return
    const scenes = advanced && !voice ? plan : undefined
    setVoiceMode(voice)
    if (voice) setLive(undefined)
    if (scenes && !configured) {
      if (shortcut) void api.window('focus')
      return setWarning('Set up scenes and choose the windows to record first.')
    }

    quickTake.current = shortcut
    const current =
      start && state.current === 'preview' && Boolean(preview?.voiceOnly) === voice ? preview : undefined
    const request = ++generation.current
    if (!current) audioWarnings.current = []
    transition(start ? 'starting' : 'opening')
    stopOnceStarted.current = false
    setWarning('')
    setRelay(undefined)
    setMuted({ microphone: false, systemAudio: false })
    try {
      if (!current) setPreview(undefined)
      const input =
        current ||
        (await engine.preview({
          ...settings,
          ...(voice ? { voiceOnly: true, microphone: true, systemAudio: false } : {}),
          plan: scenes,
          frame: voice || scenes ? undefined : chosen.frame,
          sourceId: voice ? 'microphone' : (scenes?.sources[0].id ?? chosen.id),
          sourceName: voice
            ? 'Voice note'
            : scenes
              ? 'Scenes · ' +
                scenes.sources.length +
                ' window' +
                (scenes.sources.length === 1 ? '' : 's')
              : chosen.name,
        }))
      if (request !== generation.current) return
      setPreview(input)
      void refreshInputs()
      setWarning([...input.warnings, ...audioWarnings.current].join(' '))
      if (!start) {
        transition('preview')
        return
      }
      await api.armLive(voice ? null : (live ?? null))
      await engine.start(defaultTitle(new Date(), voice ? 'Voice note' : info.files.filenamePrefix))
      transition('recording')
      void api
        .info()
        .then((settings) => {
          if (request === generation.current) {
            setDrawingKey(settings.drawingShortcut)
            setSceneKeys(settings.sceneKeys)
          }
        })
        .catch(() => undefined)
      if (stopOnceStarted.current) {
        await stop()
        return
      }
      if (settings.compact) await minimize(true).catch((error) => setWarning(messageOf(error)))
    } catch (error) {
      if (request !== generation.current || state.current === 'idle') return
      await engine.close().catch(() => undefined)
      await api.armLive(null).catch(() => undefined)
      setWarning(messageOf(error))
      setPreview(undefined)
      if (shortcut) void api.window('focus')
      if (info.usePortal) setSource({ id: 'primary', name: 'System picker', kind: 'screen' })
      transition('idle')
    }
  }

  async function stop(reason?: string, shortcut = false) {
    if (shortcut) quickTake.current = true
    if (state.current === 'starting') {
      stopOnceStarted.current = true
      if (reason) setWarning(reason)
      return
    }
    if (!['recording', 'paused'].includes(state.current)) return
    transition('saving')
    setDrawing(false)
    setDrawingKey('')
    setDrawingStarted(false)
    setCompact(false)
    setPreview(undefined)
    setLive(undefined)
    const quick = quickTake.current
    setQuickSaving(quick)
    try {
      // Stop and release screen and microphone before raising the send window.
      const saved = engine.stop()
      void api.window(quick ? 'handoff' : 'restore')
      const clip = await saved
      const warnings = new Set(
        [reason, ...audioWarnings.current, ...(preview?.warnings ?? []), clip.warning].filter(Boolean),
      )
      if (warnings.size) clip.warning = Array.from(warnings).join(' ')
      setWarning('')
      onSaved(clip, quick)
      return clip
    } catch (error) {
      void api.window('restore').then(() => api.window('focus'))
      setWarning(messageOf(error))
    } finally {
      quickTake.current = false
      setQuickSaving(false)
      setSceneKeys([])
      transition('idle')
      setMuted({ microphone: false, systemAudio: false })
      setDuration(0)
      if (info.usePortal) setSource({ id: 'primary', name: 'System picker', kind: 'screen' })
    }
  }

  interrupted.current = (reason) => {
    if (['recording', 'paused', 'starting'].includes(state.current)) void stop(reason)
    else void closePreview().then(() => setWarning(reason))
  }

  async function minimize(enable: boolean) {
    if (enable && !['recording', 'paused'].includes(state.current)) return
    const mini = await api.window(enable ? 'compact' : 'restore')
    setCompact(mini && ['recording', 'paused'].includes(state.current))
  }

  const [quickSelect, setQuickSelect] = useState(false)
  async function toggleDrawing(quick = false) {
    if (state.current !== 'recording' || (!voiceOnly && !preview?.drawing)) return
    const request = generation.current
    try {
      if (voiceOnly) return await api.screenshot(Math.round(engine.elapsed))
      if (preview?.drawing === 'display') return await api.toggleOverlay(quick)
      if (quick && drawing) return
      setQuickSelect(quick)
      if (!drawing) {
        if (compact) await minimize(false)
        if (request !== generation.current || state.current !== 'recording') return
        await api.window('focus')
        if (request !== generation.current || state.current !== 'recording') return
        setDrawingStarted(true)
      }
      setDrawing(!drawing)
    } catch (error) {
      setWarning(messageOf(error))
    }
  }

  function pause() {
    if (state.current === 'paused') {
      engine.resume()
      transition('recording')
    } else if (state.current === 'recording') {
      setDrawing(false)
      engine.pause()
      transition('paused')
    }
  }

  function setLevels(mix: AudioMix) {
    if (busy) return
    const next = readMix(mix)
    engine.setMix(next)
    setConfig((old) => ({ ...old, mix: next }))
  }

  function applyPlan(next: ScenePlan) {
    if (state.current !== 'idle') return
    validateScenePlan(next)
    setAdvanced(true)
    sceneIndex.current = next.active
    setPlan(next)
    try {
      savePreset(next)
    } catch {
      setWarning('This layout can only be used for this session.')
    }
  }

  function switchScene(command: SceneCommand, effect = plan.transition) {
    if (!usingScenes || !configured || busy) return
    const count = plan.scenes.length
    const index =
      typeof command === 'number'
        ? command
        : (sceneIndex.current + (command === 'next' ? 1 : count - 1)) % count
    if (!Number.isInteger(index) || !plan.scenes[index]) throw new Error('Scene number is out of range.')
    if (index !== sceneIndex.current) {
      engine.updateInk(null)
      setDrawing(false)
      setDrawingStarted(false)
      engine.switchScene(index, effect)
      sceneIndex.current = index
    }
    setPlan((current) => ({ ...current, active: index, transition: effect }))
  }

  async function changeMode(value: boolean) {
    if (locked || value === advanced) return
    await closePreview()
    setAdvanced(value)
  }

  function toggleAudio(key: AudioKey) {
    if (!recording) adjust({ [key]: !config[key] })
    else if (preview?.[key]) {
      engine.setMuted(key, !muted[key])
      setMuted({ ...muted, [key]: !muted[key] })
    }
  }

  return {
    advanced: usingScenes,
    voiceOnly,
    changeVoiceOnly: async (value: boolean) => {
      if (locked || value === voiceOnly) return
      await closePreview()
      if (value) setLive(undefined)
      setVoiceMode(value)
    },
    changeMode,
    applyPlan,
    plan,
    configured,
    sceneKeys,
    switchScene,
    setTransition: (transition: Transition) => setPlan((current) => ({ ...current, transition })),
    phase,
    locked,
    busy,
    recording,
    config: voiceOnly ? { ...config, microphone: true, systemAudio: false } : config,
    muted,
    preview,
    source,
    devices,
    duration,
    warning,
    quickSaving,
    startShortcut: (voice = false) => open(true, config, source, true, voice),
    live,
    relay,
    compact,
    drawing,
    quickSelect,
    drawingKey,
    drawingStarted,
    toggleDrawing,
    highlight: (item: import('../shared/selection').SelectionInfo) => {
      if (state.current === 'recording')
        void api.highlight({ ...item, ms: engine.elapsed }).catch((e) => setWarning(messageOf(e)))
    },
    updateInk: engine.updateInk,
    meter,
    mixer,
    setLevels,
    open,
    closePreview,
    stop,
    pause,
    adjust,
    setWarning,
    setLive,
    setRelay,
    minimize,
    toggleAudio,
    stopLive: async () => {
      await api.stopLive()
      setLive(undefined)
    },
  }
}

export type Recorder = ReturnType<typeof useRecorder>
