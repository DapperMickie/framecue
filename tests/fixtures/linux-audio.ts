import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

interface LinuxFixture {
  programs: { name: string; key: string; frequency: number }[]
  env: Record<string, string>
}

/** Run a private PulseAudio server with one null sink and no hardware modules. */
export async function linuxAudioSources() {
  if (process.platform !== 'linux' || process.env.FRAMECUE_NATIVE_AUDIO !== '1') {
    throw new Error('The Linux audio test requires explicit opt-in.')
  }
  const script = resolve(import.meta.dirname, '../../native/audio/linux/test.py')
  const child = spawn('python3', ['-B', script, '--mixer'], {
    detached: true,
    stdio: 'pipe',
    shell: false,
  })
  child.stdin.on('error', () => {})
  let errors = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (text: string) => {
    errors = (errors + text).slice(-2000)
  })
  const ended = new Promise<void>((done) => child.once('close', () => done()))
  const lines = createInterface({ input: child.stdout })
  async function close() {
    lines.close()
    child.stdin.end()
    const timer = setTimeout(() => child.kill('SIGTERM'), 2000)
    const force = setTimeout(() => {
      // Only address the private session created above if normal cleanup stalls.
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // The session exited between the check and the signal.
        }
      }
    }, 8000)
    await ended
    clearTimeout(timer)
    clearTimeout(force)
  }
  try {
    const ready = await new Promise<string>((done, reject) => {
      const timer = setTimeout(() => reject(new Error('Private PulseAudio startup timed out.')), 15000)
      child.once('error', reject)
      child.once('close', () => {
        clearTimeout(timer)
        reject(new Error('Could not launch the private PulseAudio fixture. ' + errors.trim()))
      })
      lines.once('line', (line) => {
        clearTimeout(timer)
        done(line)
      })
    })
    const fixture = JSON.parse(ready) as LinuxFixture
    if (
      fixture.programs.length !== 2 ||
      !fixture.env.PULSE_SERVER?.startsWith('unix:/') ||
      !fixture.env.PULSE_SERVER.endsWith('/native') ||
      Object.keys(fixture.env).some((key) => !key.startsWith('PULSE_'))
    ) {
      throw new Error('Invalid private audio fixture.')
    }
    return { ...fixture, close }
  } catch (error) {
    await close()
    throw error
  }
}
