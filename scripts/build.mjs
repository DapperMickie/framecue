import { build as bundle } from 'esbuild'
import { build as buildUI } from 'vite'
import { resolve } from 'node:path'
import { chmod, copyFile, mkdir, unlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { writeNotices } from './notices.mjs'

const main = resolve('dist/main')
const media = resolve('dist/media')
const audioName = 'framecue-audio' + (process.platform === 'win32' ? '.exe' : '')
const audioSource = resolve('native/audio/out', process.platform + '-' + process.arch, audioName)
await mkdir(media, { recursive: true })
for (const name of ['framecue-audio', 'framecue-audio.exe']) {
  const file = resolve(media, name)
  if (existsSync(file)) await unlink(file)
}
if (existsSync(audioSource)) {
  await copyFile(audioSource, resolve(media, audioName))
  await chmod(resolve(media, audioName), 0o755)
} else {
  console.warn('Per-app audio unavailable in this build. Run npm run build:audio to enable it.')
}
await mkdir(main, { recursive: true })
const mainBuild = bundle({
  entryPoints: ['src/main/index.ts', 'src/main/preload.ts', 'src/main/ink-preload.ts'],
  metafile: true,
  bundle: true,
  format: 'cjs',
  outdir: main,
  outExtension: { '.js': '.cjs' },
  external: ['electron'],
  platform: 'node',
  target: 'node24',
  logLevel: 'info',
})
const rendererBuild = buildUI({
  root: resolve('src/renderer'),
  configFile: false,
  base: './',
  build: {
    target: 'chrome146',
    outDir: resolve('dist/renderer'),
    emptyOutDir: true,
    rolldownOptions: {
      input: [resolve('src/renderer/index.html'), resolve('src/renderer/ink.html')],
      onwarn(warning, show) {
        // All studio code is client-side. Radix includes directives for server components.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client')) return
        show(warning)
      },
    },
  },
})
const phoneBuild = bundle({
  entryPoints: ['src/phone/send.ts'],
  platform: 'browser',
  format: 'iife',
  bundle: true,
  minify: true,
  metafile: true,
  target: ['safari15', 'chrome100'],
  outfile: resolve(main, 'phone.js'),
})
const [host, renderer, phone] = await Promise.all([
  mainBuild,
  rendererBuild,
  phoneBuild,
  copyFile('build/icon.png', resolve(main, 'icon.png')),
  copyFile('build/recording.png', resolve(main, 'recording.png')),
  copyFile('src/phone/index.html', resolve(main, 'phone.html')),
])
await writeNotices(host, renderer, phone)
