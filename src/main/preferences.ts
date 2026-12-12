import { app, type BrowserWindow, dialog } from 'electron'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { FileOverrides, PickerKey, T3Paths } from '../shared/bridge'
import { normalizedCommands } from '../shared/commands'
import { launcherName, localPath } from './t3/cli'
import { validatePrefix } from './library'

const pickers = {
  cliPath: 'Select the T3 Code launcher or wrapper',
  baseDir: 'Select your T3 data folder (usually .t3)',
  projectDir: 'Choose a project already registered in T3 Code',
  directory: 'Choose a recordings folder',
  audioPath: 'Select the app audio helper',
  ffmpegPath: 'Select FFmpeg',
}

function settingFile(name: string) {
  return join(app.getPath('userData'), name + '.json')
}

async function read(name: string) {
  try {
    const data = JSON.parse(await readFile(settingFile(name), 'utf8'))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch {
    // Default settings apply on first launch.
  }
  return {}
}

async function save(name: string, settings: object) {
  const file = settingFile(name)
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(settings), { mode: 0o600, flag: 'wx', flush: true })
    await rename(temp, file)
  } finally {
    await unlink(temp).catch(() => undefined)
  }
}

function value(input: unknown) {
  if (input === undefined) return ''
  if (typeof input !== 'string' || input.length > 4096 || /[\p{Cc}]/u.test(input))
    throw new Error('Enter a valid path or leave the field blank.')
  return input.trim()
}

export function checkedPaths(input: T3Paths) {
  const paths: T3Paths = {}
  const command = value(input.cliPath)
  if (command) paths.cliPath = isAbsolute(command) ? localPath(command) : launcherName(command)
  for (const key of ['projectDir', 'baseDir'] as const) {
    const path = value(input[key])
    if (path) paths[key] = localPath(path)
  }
  const commands = normalizedCommands(input.commands)
  if (commands) paths.commands = commands
  return paths
}

export async function readPaths(): Promise<T3Paths> {
  return checkedPaths(await read('t3-paths'))
}

export async function savePaths(input: T3Paths) {
  const settings = checkedPaths(input)
  await save('t3-paths', settings)
  return settings
}

function checkedFiles(input: FileOverrides) {
  const files: FileOverrides = {}
  const prefix = value(input.filenamePrefix)
  if (prefix && prefix !== 'Framecue') files.filenamePrefix = validatePrefix(prefix)
  for (const key of ['directory', 'ffmpegPath', 'audioPath'] as const) {
    const path = value(input[key])
    if (path) files[key] = localPath(path)
  }
  return files
}

export async function readFiles(): Promise<FileOverrides> {
  return checkedFiles(await read('media-settings'))
}

export async function validateFiles(input: FileOverrides) {
  const files = checkedFiles(input)
  for (const key of ['audioPath', 'ffmpegPath'] as const) {
    const path = files[key]
    if (!path) continue
    const usable = await stat(path)
      .then((s) => s.isFile())
      .catch(() => false)
    const executable =
      process.platform === 'win32'
        ? /\.exe$/i.test(path)
        : await access(path, constants.X_OK)
            .then(() => true)
            .catch(() => false)
    if (!usable || !executable) {
      throw new Error(
        'Choose an executable for ' +
          (key === 'ffmpegPath' ? 'FFmpeg' : 'app audio') +
          ' or reset the field.',
      )
    }
  }
  return files
}

export async function saveFiles(input: FileOverrides) {
  await save('media-settings', input)
}

export async function chooseSetting(
  win: BrowserWindow,
  key: PickerKey,
  current: T3Paths & FileOverrides,
) {
  if (!Object.hasOwn(pickers, key)) throw new Error('Unknown file setting.')
  const file = ['cliPath', 'ffmpegPath', 'audioPath'].includes(key)
  const result = await dialog.showOpenDialog(win, {
    title: pickers[key],
    defaultPath: current[key] && isAbsolute(current[key]!) ? current[key] : undefined,
    properties: [
      file ? 'openFile' : 'openDirectory',
      'showHiddenFiles',
      ...(key === 'directory' ? ['createDirectory' as const] : []),
    ],
  })
  if (result.canceled || !result.filePaths.length) return undefined
  return localPath(result.filePaths[0])
}
