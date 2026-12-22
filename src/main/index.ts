import {
  app,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  powerSaveBlocker,
  protocol,
  shell,
  type BrowserWindow,
} from 'electron'
import { Screenshot } from './screenshot'
import { inspect } from './library/webm'
import { readFile, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  FileOverrides,
  LiveConfig,
  RecorderCommand,
  RelayState,
  StudioBridge,
  StudioInfo,
} from '../shared/bridge'
import type { T3Target } from '../shared/types'
import { messageOf } from '../shared/format'
import { RecordingLibrary } from './library'
import { AppAudio } from './app-audio'
import { Importer } from './importer'
import { Hotkeys } from './hotkeys'
import { DrawingOverlay } from './drawing-overlay'
import { profileKey } from './history'
import { networks } from './phone'
import { LiveRelay, removeLiveParts } from './live'
import {
  checkedPaths,
  chooseSetting,
  readPaths,
  readFiles,
  savePaths,
  saveFiles,
  validateFiles,
} from './preferences'
import { cleanNote, recordingPrompt } from './prompt'
import { selectFrame } from './frame'
import { SourcePicker, supportSystemAudio, usePortal } from './sources'
import { AgentServer } from './agent-server'
import QRCode from 'qrcode'
import { randomUUID } from 'node:crypto'
import { desktopThreadLink, T3Client } from './t3'
import { Connections } from './t3/connection'
import { checkedEnvironment, Destinations } from './t3/destinations'
import { videoResponse } from './video'
import { createStudio, WindowControls } from './window'

const entry = join(__dirname, '../renderer/index.html')
const mac = process.platform === 'darwin'
const mediaScheme = 'framecue-video'
app.setName('Framecue')
protocol.registerSchemesAsPrivileged([
  {
    scheme: mediaScheme,
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
  },
])

function resolveMedia(binary: 'ffmpeg' | 'framecue-audio') {
  const name = binary + (process.platform === 'win32' ? '.exe' : '')
  const path = app.isPackaged
    ? join(process.resourcesPath, 'media', name)
    : binary === 'ffmpeg'
      ? join(app.getAppPath(), 'node_modules', 'ffmpeg-static', name)
      : join(app.getAppPath(), 'native', 'audio', 'out', process.platform + '-' + process.arch, name)
  return existsSync(path) ? path : undefined
}

function targetOf(value: T3Target): T3Target {
  if (!value || typeof value.projectId !== 'string' || !value.projectId)
    throw new Error('Choose a project.')
  const { projectId } = value
  const environment =
    value.environmentId === undefined ? {} : { environmentId: checkedEnvironment(value.environmentId) }
  if (value.kind === 'existing' && typeof value.threadId === 'string' && value.threadId)
    return { kind: 'existing', projectId, threadId: value.threadId, ...environment }
  if (value.kind === 'new' && typeof value.title === 'string' && value.title.length <= 160) {
    const { provider, model, options } = value
    if (
      (provider !== undefined && (typeof provider !== 'string' || provider.length > 128)) ||
      (model !== undefined && (typeof model !== 'string' || model.length > 256)) ||
      (options !== undefined &&
        (!options ||
          typeof options !== 'object' ||
          Array.isArray(options) ||
          Object.keys(options).length > 16))
    )
      throw new Error('Choose a valid model and options.')
    return { kind: 'new', projectId, title: value.title, provider, model, options, ...environment }
  }
  throw new Error('Choose a thread or create a new one.')
}

function hostCommands(win: BrowserWindow) {
  return function handle<
    K extends Exclude<keyof StudioBridge, 'onCommand' | 'onRelay' | 'onImport' | 'onAgent'>,
  >(name: K, handler: StudioBridge[K]) {
    ipcMain.handle('studio:' + name, (event, ...args: unknown[]) => {
      if (
        win.isDestroyed() ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== pathToFileURL(entry).href
      )
        throw new Error('Invalid recorder window.')
      return Reflect.apply(handler, null, args)
    })
  }
}

async function start() {
  const configuredDir = process.env.FRAMECUE_RECORDINGS
  const defaultDir =
    configuredDir && isAbsolute(configuredDir) ? configuredDir : join(app.getPath('videos'), 'Framecue')
  function media(options: FileOverrides) {
    const directory = options.directory || defaultDir
    const ffmpegPath = options.ffmpegPath || resolveMedia('ffmpeg')
    const audioPath = options.audioPath || resolveMedia('framecue-audio')
    const audio = new AppAudio(audioPath)
    const library = new RecordingLibrary({
      directory,
      ffmpegPath,
      filenamePrefix: options.filenamePrefix,
    })
    return { directory, ffmpegPath, audioPath, audio, library }
  }
  let files = await readFiles()
  let { directory, ffmpegPath, audioPath, audio, library } = media(files)
  let paths = await readPaths()
  let client = new T3Client(paths)
  function createDestinations() {
    const data = app.getPath('userData')
    const connections = new Connections(join(data, 't3', profileKey(paths)), (url) =>
      shell.openExternal(url),
    )
    return new Destinations(data, paths, client, connections)
  }
  let destinations = createDestinations()
  let active: string | undefined
  let quitting = false
  let closing = false
  let finalizing = false
  let armed: LiveConfig | undefined
  let relay: LiveRelay | undefined
  let blocker: number | undefined
  let delivery = false
  let configuring = false

  const win = createStudio()
  const controls = new WindowControls(win)
  const picker = new SourcePicker(win)
  const takes = new Map<string, number>()
  const pending = new Map<string, (result: unknown, error?: string) => void>()
  const dataDir = app.getPath('userData')
  const disabled = join(dataDir, 'agent-disabled')
  const canLogin =
    app.isPackaged &&
    ['win32', 'darwin'].includes(process.platform) &&
    !app.commandLine.hasSwitch('user-data-dir')
  const loginInitialized = join(dataDir, 'agent-at-login')
  const startup = () => canLogin && app.getLoginItemSettings().openAtLogin
  let autoEnable = !usePortal && (!existsSync(disabled) || process.argv.includes('--agent'))
  // Register once so removing Framecue in OS startup settings also sticks.
  if (canLogin && !existsSync(loginInitialized)) {
    try {
      await writeFile(loginInitialized, 'initialized', { flag: 'wx', mode: 0o600 })
      app.setLoginItemSettings({ openAtLogin: true })
    } catch (error) {
      console.warn('Could not initialize login startup', error)
    }
  }
  const agent = new AgentServer(
    app.getPath('userData'),
    (command, key) =>
      new Promise((resolve, reject) => {
        const id = randomUUID()
        const timer = setTimeout(
          () => finish(null, 'Studio timed out. Check the recording controls.'),
          85000,
        )
        function finish(result: unknown, error?: string) {
          clearTimeout(timer)
          pending.delete(id)
          if (error) reject(new Error(error))
          else resolve(result)
        }
        pending.set(id, finish)
        try {
          win.webContents.send('studio-agent', { id, key, command })
        } catch {
          finish(null, 'Studio is unavailable.')
        }
      }),
  )
  function disconnectAgent() {
    agent.disable()
    for (const finish of pending.values()) finish(null, 'Agent control stopped.')
  }
  win.webContents.on('render-process-gone', disconnectAgent)
  win.on('closed', disconnectAgent)
  app.on('will-quit', disconnectAgent)
  win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) disconnectAgent()
    if (isMainFrame && !isSameDocument) audio.stop()
  })
  win.on('closed', () => audio.stop())
  app.on('will-quit', () => {
    audio.stop()
    void destinations.close().catch(() => undefined)
  })
  let importer = new Importer(win, library, ffmpegPath)
  const handle = hostCommands(win)
  const command = (action: RecorderCommand) => {
    if (!win.isDestroyed()) win.webContents.send('studio-command', action)
  }
  const report = (state: RelayState) => {
    if (!win.isDestroyed()) win.webContents.send('studio-relay', state)
  }
  const overlay = new DrawingOverlay(win, () => command('stop'))
  const hotkeys = new Hotkeys(
    win,
    () => command('toggle'),
    (quick) => command(quick ? 'smart' : 'draw'),
    (scene) => command({ scene }),
    () => command('voice'),
  )
  await hotkeys.register()
  const background = process.argv.includes('--background') && hotkeys.available && hotkeys.shortcut
  win.on('show', () => command('shown'))
  win.on('restore', () => command('shown'))
  win.once('ready-to-show', () => {
    if (!background) win.show()
  })
  app.on('before-quit', () => {
    quitting = true
  })

  if (mac) {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
    )
  } else Menu.setApplicationMenu(null)

  let initialized = library.init()
  void initialized.catch((error) => {
    controls.reveal(false)
    dialog.showErrorBox(
      'Unable to open the recording folder',
      messageOf(error) + ' Choose a different folder in Settings → Advanced.',
    )
  })
  protocol.handle(mediaScheme, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'clip' || !['GET', 'HEAD'].includes(request.method))
        return new Response(null, { status: 403 })
      const { path, voiceOnly, screenshots, id } = await library.get(url.pathname.slice(1))
      if (url.searchParams.has('shot')) {
        const index = Number(url.searchParams.get('shot'))
        if (!Number.isSafeInteger(index) || screenshots?.[index] === undefined)
          return new Response(null, { status: 404 })
        const png = library.screenshotPath(id, index)
        if (!(await inspect(png))?.isFile()) return new Response(null, { status: 404 })
        return new Response(new Uint8Array(await readFile(png)), {
          headers: { 'Content-Type': 'image/png' },
        })
      }
      return await videoResponse(request, path, voiceOnly)
    } catch {
      return new Response(null, { status: 404 })
    }
  })

  const studioInfo = (): StudioInfo => ({
    visible: win.isVisible(),
    version: app.getVersion(),
    platform: process.platform,
    directory,
    shortcut: hotkeys.shortcut,
    voiceShortcut: hotkeys.voiceShortcut,
    blockedVoiceShortcut: hotkeys.blockedVoiceShortcut,
    drawingShortcut: hotkeys.drawingShortcut,
    sceneKeys: hotkeys.sceneShortcuts,
    agentEnabled: agent.enabled,
    agentStartup: startup(),
    agentLoginAvailable: canLogin,
    agentCli: app.isPackaged
      ? join(process.resourcesPath, 'framecue.mjs')
      : join(app.getAppPath(), 'scripts', 'framecue.mjs'),
    tray: hotkeys.available,
    keepRunning: hotkeys.keepRunning,
    systemAudio: supportSystemAudio,
    appAudio: Boolean(audioPath),
    usePortal,
    liveAvailable: Boolean(ffmpegPath),
    paths,
    files,
  })
  handle('info', async () => studioInfo())
  handle('agentReady', async () => {
    if (autoEnable) {
      autoEnable = false
      await agent.enable()
    }
    return agent.enabled
  })
  handle('setAgentStartup', async (enabled) => {
    if (!canLogin || usePortal) throw new Error('Login startup is unavailable.')
    app.setLoginItemSettings({ openAtLogin: enabled === true })
    return startup()
  })
  handle('setAgent', async (enabled) => {
    if (enabled === true) {
      if (usePortal) throw new Error('Agent capture requires native window selection.')
      await agent.enable()
      await rm(disabled, { force: true })
    } else {
      await writeFile(disabled, 'disabled', { mode: 0o600 })
      disconnectAgent()
    }
    return agent.enabled
  })
  handle('answerAgent', async (id, result, error) => {
    pending.get(id)?.(result, error)
  })
  const screenshot = new Screenshot(win)
  let savingShot: Promise<void> | undefined
  let voiceActive = false
  handle('highlight', async (item) => {
    if (active && !voiceActive && !finalizing) library.highlight(active, item)
  })
  handle('screenshot', async (ms) => {
    if (!active || !voiceActive || finalizing || savingShot) return
    const id = active
    const shot = await screenshot.take()
    if (!shot || active !== id || finalizing) return
    try {
      savingShot = library.addScreenshot(id, ms, shot.bytes, shot.notes)
      await savingShot
    } finally {
      savingShot = undefined
    }
  })
  handle('toggleOverlay', async (quick) => {
    if (!active || finalizing || picker.drawingDisplay === undefined)
      throw new Error('Choose a display and start a recording first.')
    await overlay.toggle(picker.drawingDisplay, quick)
  })
  handle('shortcut', (key) => hotkeys.rebind(key))
  handle('voiceShortcut', (key) => hotkeys.rebind(key, true))
  handle('keepRunning', (keep) => hotkeys.setKeepRunning(keep))
  handle('history', (id) => destinations.history(id))
  handle('environments', () => destinations.environments())
  handle('connectEnvironment', async (id) => {
    assertIdle()
    const activeProfile = destinations
    await activeProfile.connect(id)
    if (activeProfile !== destinations)
      throw new Error('T3 profile changed. Choose an environment again.')
  })
  handle('disconnectEnvironment', async (id) => {
    assertIdle()
    if (armed?.target.environmentId === id) armed = undefined
    await destinations.disconnect(id)
  })
  handle('fit', async (height) => controls.fit(height))
  handle('window', async (action) => {
    if (action === 'restore' || action === 'handoff') overlay.leave()
    if (action === 'dismiss' && !active && hotkeys.keepRunning && hotkeys.shortcut) {
      win.hide()
      return controls.run('restore', false)
    }
    return controls.run(action, Boolean(active), usingScenes)
  })
  handle('networks', async () => networks())
  handle('cancelImport', async () => importer.cancel())
  handle('importVideo', async (address) => {
    if (takes.size || active || delivery || importer.busy || configuring)
      throw new Error('Finish the current operation first.')
    await initialized
    try {
      return await importer.start(address)
    } finally {
      if (closing) win.close()
    }
  })
  handle('selectFrame', (id) => selectFrame(win, id))
  handle('sources', (kind) => picker.list(kind))
  handle('audioPrograms', () => audio.programs())
  handle('startAudio', (id, keys) => audio.start(id, keys))
  handle('readAudio', (id) => audio.read(id))
  handle('stopAudio', async (id) => audio.stop(id))
  handle('selectSource', (source, audio, batch) => {
    if (active) throw new Error('Stop recording before changing the source.')
    return picker.select(source, audio, batch)
  })
  handle('armLive', async (config) => {
    if (active) throw new Error('Finish this recording before changing its delivery mode.')
    armed = undefined
    if (!config) return
    if (!ffmpegPath || ![30, 60, 120].includes(config.seconds))
      throw new Error('Live delivery is unavailable.')
    armed = { target: targetOf(config.target), note: cleanNote(config.note), seconds: config.seconds }
  })
  handle('stopLive', async () => {
    armed = undefined
    relay?.stop()
  })

  let usingScenes = false
  function ended() {
    usingScenes = false
    overlay.close()
    active = undefined
    hotkeys.recording(false)
    finalizing = false
    relay = undefined
    if (blocker !== undefined && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker)
    blocker = undefined
    if (closing) win.close()
    else controls.reveal(false)
  }

  handle('begin', async (meta, sceneCount) => {
    await initialized
    if (takes.size || active || delivery || importer.busy || configuring)
      throw new Error('Finish the current operation before starting another recording.')
    const config = armed
    armed = undefined
    if (meta.voiceOnly && config) throw new Error('Voice notes cannot use live delivery.')
    const id = await library.begin(meta)
    active = id
    voiceActive = !!meta.voiceOnly
    usingScenes = !!sceneCount
    hotkeys.recording(true, sceneCount, meta.voiceOnly)
    blocker = powerSaveBlocker.start('prevent-app-suspension')
    if (config && ffmpegPath) {
      relay = new LiveRelay({
        directory,
        id,
        ffmpegPath,
        config,
        audio: meta.microphone || meta.systemAudio,
        send: (target, text, signal, files) => destinations.send(target, text, signal, files),
        report: (state) => {
          if (active === id) report(state)
        },
      })
      await relay.start()
    }
    return id
  })
  handle('beginAgent', async (meta) => {
    await initialized
    if (
      !agent.enabled ||
      active ||
      delivery ||
      importer.busy ||
      configuring ||
      closing ||
      meta.voiceOnly ||
      meta.microphone ||
      meta.systemAudio
    )
      throw new Error('Agent capture unavailable.')
    const id = await library.begin(meta, true)
    takes.set(id, powerSaveBlocker.start('prevent-app-suspension'))
    return id
  })
  function endTake(id: string) {
    const power = takes.get(id)
    takes.delete(id)
    if (power !== undefined) powerSaveBlocker.stop(power)
    if (closing && !takes.size) win.close()
  }
  handle('append', async (id, sequence, bytes) => {
    if (takes.has(id)) return library.append(id, sequence, bytes)
    if (active !== id) throw new Error('No matching recording.')
    await library.append(id, sequence, bytes)
    relay?.write(bytes)
  })
  handle('finish', async (id, duration) => {
    if (takes.has(id)) {
      try {
        return await library.finish(id, duration)
      } finally {
        endTake(id)
      }
    }
    if (active !== id || finalizing) throw new Error('No matching recording.')
    finalizing = true
    screenshot.cancel()
    await savingShot?.catch(() => undefined)
    overlay.close()
    try {
      const [clip] = await Promise.all([library.finish(id, duration), relay?.finish()])
      return clip
    } catch (error) {
      relay?.stop()
      await library.abort(id).catch(() => undefined)
      throw error
    } finally {
      ended()
    }
  })
  handle('abort', async (id) => {
    if (takes.has(id)) {
      try {
        await library.abort(id)
      } finally {
        endTake(id)
      }
      return
    }
    if (active !== id || finalizing) return
    finalizing = true
    screenshot.cancel()
    await savingShot?.catch(() => undefined)
    relay?.stop()
    try {
      await library.abort(id)
    } finally {
      ended()
    }
  })
  handle('list', () => library.list())
  handle('rename', (id, title) => library.rename(id, title))
  handle('remove', async (id) => {
    if (delivery || active === id) throw new Error('This recording is in use.')
    await library.get(id)
    await removeLiveParts(directory, id)
    await library.remove(id)
  })
  handle('reveal', async (id) => {
    if (id !== undefined) shell.showItemInFolder((await library.get(id)).path)
    else {
      await initialized
      const error = await shell.openPath(directory)
      if (error) throw new Error(error)
    }
  })
  handle('projects', (id) => destinations.projects(id))
  handle('threadQr', async (link) => {
    if (!desktopThreadLink(link)) throw new Error('This T3 thread link is invalid.')
    return QRCode.toDataURL(link, { width: 512, margin: 4, errorCorrectionLevel: 'M' })
  })
  handle('openThread', async (link) => {
    const url = desktopThreadLink(link)
    if (!url) throw new Error('This T3 thread link is invalid.')
    await shell.openExternal(url)
  })
  handle('threads', (projectId, id) => destinations.threads(projectId, id))
  function assertIdle() {
    if (takes.size || active || delivery || importer.busy || configuring)
      throw new Error('Finish the current operation first.')
  }
  handle('chooseSetting', async (key) => {
    assertIdle()
    return chooseSetting(win, key, { ...files, ...paths })
  })
  handle('previewCli', (target) => client.preview(targetOf(target)))
  handle('testCli', async (draft) => {
    assertIdle()
    return new T3Client(checkedPaths(draft)).check()
  })
  handle('saveCli', async (draft) => {
    assertIdle()
    configuring = true
    try {
      paths = await savePaths(draft)
      client = new T3Client(paths)
      const old = destinations
      destinations = createDestinations()
      await old.close().catch(() => undefined)
      armed = undefined
      return paths
    } finally {
      configuring = false
    }
  })
  handle('saveFiles', async (draft) => {
    assertIdle()
    configuring = true
    try {
      const updated = await validateFiles(draft)
      const next = media(updated)
      await next.library.init()
      await saveFiles(updated)
      audio.stop()
      files = updated
      ;({ directory, ffmpegPath, audioPath, audio, library } = next)
      initialized = library.init()
      importer = new Importer(win, library, ffmpegPath)
      armed = undefined
      return studioInfo()
    } finally {
      configuring = false
    }
  })

  async function deliver(id: string, note: string, target?: T3Target) {
    if (delivery || active || importer.busy || configuring)
      throw new Error('Finish the current operation first.')
    delivery = true
    try {
      const clip = await library.get(id)
      const upload = target?.environmentId !== undefined
      const parts = await library.deliveryParts(id, upload)
      const shots = clip.screenshots?.map((_, i) => library.screenshotPath(id, i)) ?? []
      for (const path of shots)
        if (!(await inspect(path))?.isFile())
          throw new Error('A screenshot is missing from the recording folder.')
      const prompt = recordingPrompt(clip, parts, note, upload, shots)
      if (target)
        return await destinations.send(target, prompt, undefined, [...parts, ...shots], clip.voiceOnly)
      await clipboard.writeText(prompt)
      return parts.length
    } finally {
      delivery = false
    }
  }
  handle('copy', async (id, note) => {
    const count = await deliver(id, note)
    if (typeof count !== 'number') throw new Error('Could not copy the prompt.')
    return count
  })
  handle('send', async (id, target, note) => {
    const receipt = await deliver(id, note, targetOf(target))
    if (typeof receipt === 'number') throw new Error('Delivery was not confirmed.')
    return receipt
  })

  win.on('close', (event) => {
    if (importer.busy) {
      event.preventDefault()
      closing = true
      importer.cancel()
      return
    }
    // Let an in-flight CLI invocation finish and surface its receipt or failure.
    if (delivery && !win.webContents.isCrashed()) {
      event.preventDefault()
      return
    }
    if (win.webContents.isCrashed()) return
    if (takes.size) {
      event.preventDefault()
      closing = true
      command('stop')
      return
    }
    if (!active) {
      if (!quitting && hotkeys.keepRunning) {
        event.preventDefault()
        closing = false
        win.hide()
        command('hide')
      }
      return
    }
    event.preventDefault()
    if (closing) return
    closing = true
    if (!finalizing) command('stop')
  })
  win.webContents.on('render-process-gone', () => {
    overlay.close()
    audio.stop()
    importer.cancel()
    relay?.stop()
    const saved = active && !finalizing ? library.abort(active) : Promise.resolve()
    void Promise.allSettled([saved, ...Array.from(takes.keys(), (id) => library.abort(id))]).finally(
      () => app.exit(1),
    )
  })
  app.on('second-instance', () => controls.reveal(false))
  app.on('activate', () => controls.reveal(false))
  await win.loadFile(entry)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('window-all-closed', () => app.quit())
  void app
    .whenReady()
    .then(start)
    .catch((error) => {
      dialog.showErrorBox('Framecue could not start', messageOf(error))
      app.quit()
    })
}
