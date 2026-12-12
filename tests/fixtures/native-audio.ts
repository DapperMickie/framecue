import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'

interface TestProgram {
  name: string
  key: string
  frequency: number
}

function play(path: string, mode: 'child' | 'other') {
  const child = spawn(path, [mode], { windowsHide: true, shell: false, stdio: 'pipe' })
  const finished = new Promise<void>((resolve) => child.once('close', () => resolve()))
  child.stdin.on('error', () => {})
  child.stderr.resume()
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Synthetic audio did not start.')), 12000)
    child.once('error', () => reject(new Error('Could not launch the synthetic audio process.')))
    child.once('close', () => {
      clearTimeout(timer)
      reject(new Error('The test process could not open the default Windows sound output.'))
    })
    let line = ''
    child.stdout.setEncoding('ascii')
    child.stdout.on('data', (text: string) => {
      line += text
      if (!line.includes('\n')) return
      clearTimeout(timer)
      if (line.trim() === String(child.pid)) resolve()
      else reject(new Error('Unexpected synthetic audio process.'))
    })
  })
  return {
    ready,
    async stop() {
      child.stdin.end()
      const kill = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      }, 1200)
      await finished
      clearTimeout(kill)
    },
  }
}

/**
 * Explicit opt-in only. Make two independent, uniquely named, very quiet
 * render sessions. This fixture never enumerates or captures other processes.
 * Build the test renderer with native/audio/windows/build.ps1 -Verify first.
 */
export async function nativeAudioSources(tempDir: string): Promise<{
  programs: TestProgram[]
  close: () => Promise<void>
}> {
  if (process.platform !== 'win32') throw new Error('Native audio fixtures require Windows.')
  const renderer = resolve(import.meta.dirname, '../../native/audio/windows/.tools/framecue-tone.exe')
  await access(renderer, constants.X_OK).catch(() => {
    throw new Error('Build the test tones with native/audio/windows/build.ps1 -Verify first.')
  })
  const token = randomUUID().replaceAll('-', '').slice(0, 16)
  const programs = [710, 1790].map((frequency, index) => {
    const name = 'Framecue-' + (index ? 'B-' : 'A-') + token
    return { name, key: name.toLowerCase() + '.exe', frequency }
  })
  await mkdir(tempDir, { recursive: true })
  const directory = await mkdtemp(join(resolve(tempDir), 'quiet-tones-'))
  const files = programs.map((program) => join(directory, program.name + '.exe'))
  const active: ReturnType<typeof play>[] = []
  let closing: Promise<void> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  async function cleanup() {
    clearTimeout(deadline)
    await Promise.all(active.map((source) => source.stop()))
    for (const file of files) await rm(file, { force: true })
    await rmdir(directory)
  }
  const close = () => (closing ??= cleanup())
  try {
    for (const file of files) await copyFile(renderer, file, constants.COPYFILE_EXCL)
    active.push(play(files[0], 'child'))
    active.push(play(files[1], 'other'))
    await Promise.all(active.map((source) => source.ready))
    deadline = setTimeout(() => {
      void close().catch(() => {})
    }, 179000)
    deadline.unref()
    return { programs, close }
  } catch (error) {
    await close()
    throw error
  }
}
