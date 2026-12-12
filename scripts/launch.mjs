import { spawn } from 'node:child_process'
import electron from 'electron'

// T3 and other Electron-based terminal hosts sometimes pass this through.
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(electron, ['.', ...process.argv.slice(2)], { env, stdio: 'inherit' })
child.on('close', (code) => {
  process.exitCode = code ?? 1
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
