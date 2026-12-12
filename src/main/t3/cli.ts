import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, normalize } from 'node:path'
import type { T3Paths } from '../../shared/bridge'

const windows = process.platform === 'win32'
export function launcherName(name: string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9._+-]{0,126}$/.test(name))
    throw new Error('Enter a launcher name or an absolute path. Put arguments in the command fields.')
  return name
}
const noCli = 'T3 CLI not found. Open T3 Code to install its launcher, or choose the t3 command.'
const uncertain = 'Check T3 Code before retrying to avoid sending twice.'

export function localPath(value: string) {
  if (!isAbsolute(value) || /[\0\r\n]/.test(value) || (windows && !/^[a-z]:[\\/]/i.test(value))) {
    throw new Error('Choose an absolute path on this computer.')
  }
  return normalize(value)
}

async function available(path: string) {
  try {
    await access(path, constants.X_OK)
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

export async function locateHome(options: T3Paths) {
  const configured = options.cliPath || process.env.T3CODE_CLI_PATH
  let baseDir = options.baseDir || process.env.T3CODE_HOME
  // Portable desktop builds may keep their own home alongside their bin directory.
  if (!baseDir && configured && isAbsolute(configured) && basename(dirname(configured)) === 'bin') {
    const root = dirname(dirname(configured))
    if (await stat(join(root, 'userdata', 'server-runtime.json')).catch(() => null)) baseDir = root
  }
  return localPath(baseDir || join(homedir(), '.t3'))
}

export async function locateCli(options: T3Paths) {
  const configured = options.cliPath || process.env.T3CODE_CLI_PATH
  const home = await locateHome(options)
  if (options.cliPath && isAbsolute(options.cliPath)) {
    const path = localPath(options.cliPath)
    if (!(await available(path)))
      throw new Error(
        'T3 CLI not found at the selected path. Choose a working launcher in Settings → T3 CLI.',
      )
    return { home, path }
  }

  const name = launcherName(options.cliPath || 't3')
  const names =
    windows && !/\.(?:exe|cmd|bat)$/i.test(name) ? [name + '.exe', name + '.cmd', name + '.bat'] : [name]

  // Finder and other graphical launchers often inherit a very short PATH.
  const dirs = [
    join(home, 'bin'),
    join(homedir(), '.local', 'bin'),
    ...(windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']),
    ...(process.env.PATH || '').split(delimiter).filter(isAbsolute),
  ]
  const candidates = dirs.flatMap((dir) => names.map((name) => join(dir, name)))
  if (configured && isAbsolute(configured)) {
    candidates.splice(options.baseDir ? names.length : 0, 0, configured)
  }
  for (const path of new Set(candidates)) {
    if (await available(path)) return { home, path: localPath(path) }
  }
  throw new Error(
    options.cliPath ? 'T3 CLI not found. Check the launcher name and PATH in Settings → T3 CLI.' : noCli,
  )
}

// The t3 host CLI reads this local runtime descriptor itself. Avoid addressing a
// network host if a copied or nonstandard profile points at another computer.
async function checkLocalHost(home: string) {
  try {
    const file = await readFile(join(home, 'userdata', 'server-runtime.json'), 'utf8')
    const { origin } = JSON.parse(file)
    const url = new URL(origin)
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password
    )
      return
  } catch (error) {
    // Let t3 report a stopped server or manage its own profile on other versions.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
  }
  throw new Error('This T3 profile does not point to a local server. Choose a local T3 Code profile.')
}

function failure(stderr: string, killed: boolean, sending: boolean) {
  // CLI errors may contain local paths, command arguments, auth diagnostics or
  // stack traces. Return only known, actionable messages to the renderer.
  if (/no running T3 Code server|could not reach the T3 Code server|ECONNREFUSED/i.test(stderr)) {
    return 'Open T3 Code on this computer and check the selected T3 data folder.'
  }
  if (
    /ServerOwnsDatabaseError|unknown (?:command|option)|no t3_\w+ tool|moved or been removed/i.test(
      stderr,
    )
  ) {
    return 'Open or update T3 Code and select its matching t3 launcher.'
  }
  if (/no T3 Code project matches|project (?:not found|does not exist)/i.test(stderr)) {
    return 'Add that folder to T3 Code or choose another project.'
  }
  if (/\b(?:model|provider)\b/i.test(stderr)) {
    return 'Check the selected model and provider in T3 Code, or use the project default.'
  }
  if (/waiting on .*questions?|pending request/i.test(stderr)) {
    return 'Answer the pending question in T3 Code before sending.'
  }
  const problem = killed ? 'T3 Code took too long to respond.' : 'The T3 command failed.'
  return problem + ' ' + (sending ? uncertain : 'Check your local T3 Code installation.')
}

export function threadTitle(value: string) {
  // A .cmd shim forwards its arguments with %*. Keep the title simple, and
  // send the actual prompt and file paths over stdin without modification.
  const title = value
    .replace(/["%&|<>^!()\\\p{Cc}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^-+/, '')
    .trim()
  return Array.from(title).slice(0, 80).join('') || 'Screen recording'
}

export async function runCli(
  cli: { path: string; home: string },
  args: string[],
  cwd = homedir(),
  prompt?: string,
  signal?: AbortSignal,
): Promise<unknown> {
  await checkLocalHost(cli.home)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    T3CODE_HOME: cli.home,
    T3CODE_CLI_PATH: cli.path,
    NO_COLOR: '1',
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  delete env.T3CODE_THREAD_ID

  const batch = windows && /\.(cmd|bat)$/i.test(cli.path)
  let file = cli.path
  let argv = args
  if (batch) {
    // Windows cannot exec a .cmd directly. The launcher path comes from one
    // quoted environment variable. No free-form prompt text enters cmd.exe.
    if (args.some((arg) => /["%&|<>^!()\\\p{Cc}]/u.test(arg)) || /["\r\n]/.test(cli.path)) {
      throw new Error('Invalid T3 command argument.')
    }
    file = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
    const command = '""%T3CODE_CLI_PATH%" ' + args.map((arg) => '"' + arg + '"').join(' ') + '"'
    argv = ['/d', '/v:off', '/s', '/c', command]
  }

  // The host may already have accepted a prompt by the time execFile returns.
  // Only cancel up to dispatch, then wait for a definitive receipt if possible.
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      argv,
      {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: batch,
        encoding: 'utf8',
        timeout: 20_000,
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(failure(stderr, Boolean(error.killed), prompt !== undefined)))
          return
        }
        try {
          resolve(JSON.parse(stdout.trim()))
        } catch {
          const hint = prompt === undefined ? 'Update T3 Code and its launcher.' : uncertain
          reject(new Error('Unexpected response from T3 Code. ' + hint))
        }
      },
    )
    // A CLI exiting before reading stdin can close the pipe. Its exit status
    // and stderr above provide the useful error instead of an uncaught EPIPE.
    child.stdin?.on('error', () => {})
    child.stdin?.end(prompt)
  })
}
