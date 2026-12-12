import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const platform = process.platform
const root = resolve('native/audio')
if (!['linux', 'darwin', 'win32'].includes(platform)) throw new Error('Unsupported audio platform.')
if (platform === 'win32' && process.arch !== 'x64')
  throw new Error('Windows app audio requires the x64 build.')
const windows = platform === 'win32'
const command = windows ? 'powershell.exe' : 'sh'
const args = windows
  ? ['-NoProfile', '-File', resolve(root, 'windows/build.ps1')]
  : [resolve(root, platform === 'darwin' ? 'macos/build.sh' : 'linux/build.sh')]
const result = spawnSync(command, args, { windowsHide: true, stdio: 'inherit', shell: false })
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
const binary = resolve(
  root,
  'out',
  platform + '-' + process.arch,
  'framecue-audio' + (windows ? '.exe' : ''),
)
if (!existsSync(binary)) throw new Error('The audio helper is missing for ' + process.arch)
