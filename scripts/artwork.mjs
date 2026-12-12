// Regenerate the desktop icons with node scripts/artwork.mjs.
import { Resvg } from '@resvg/resvg-js'
import { mkdir, writeFile } from 'node:fs/promises'

const raster = (source, width) =>
  new Resvg(source, {
    fitTo: { mode: 'width', value: width },
    font: { loadSystemFonts: false },
  })
    .render()
    .asPng()

await mkdir('build', { recursive: true })
await mkdir('src/renderer/art', { recursive: true })
const brand = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
  <defs>
    <linearGradient id="glass" x1="20%" y1="0%" x2="75%" y2="100%">
      <stop stop-color="#73b3ff"/><stop offset=".46" stop-color="#427dff"/><stop offset="1" stop-color="#2549d7"/>
    </linearGradient>
    <linearGradient id="edge" x1="0%" y1="0%" x2="2%" y2="100%">
      <stop stop-color="#b3d4ff"/><stop offset="1" stop-color="#274fe3"/>
    </linearGradient>
  </defs>
  <rect x="3" y="3" width="90" height="90" rx="25" fill="url(#glass)" stroke="url(#edge)" stroke-width="2"/>
  <g fill="none" stroke="#fff" stroke-width="6.8" stroke-linejoin="round" stroke-linecap="round">
    <path d="M22 37v-6a9 9 0 0 1 9-9h6m22 0h6a9 9 0 0 1 9 9v6M22 59v6a9 9 0 0 0 9 9h6m22 0h6a9 9 0 0 0 9-9v-6"/>
  </g>
  <path d="M39 36.5c0-3.1 3.2-5 5.9-3.5L65 44.6a3.95 3.95 0 0 1 0 6.8L44.9 63c-2.7 1.5-5.9-.4-5.9-3.5z" fill="#fff"/>
</svg>`

await writeFile('build/icon.png', raster(brand, 1024))
await writeFile(
  'build/recording.png',
  raster(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="30" fill="#f3384f" stroke="#fff" stroke-width="3" />
    <rect x="20" y="20" width="24" height="24" rx="4" fill="#fff"/>
  </svg>`,
    96,
  ),
)
await writeFile('src/renderer/art/framecue.svg', brand + '\n')
