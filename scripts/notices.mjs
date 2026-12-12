import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

// Collect notices for the dependencies in the actual bundles, including
// browser-only code such as the cipher used by the phone transfer page.
export async function writeNotices(host, renderer, phone) {
  const sources = [...Object.keys(host.metafile.inputs), ...Object.keys(phone.metafile.inputs)]
  for (const result of [renderer].flat()) {
    for (const chunk of result.output ?? []) {
      if (chunk.type === 'chunk') sources.push(...Object.keys(chunk.modules))
    }
  }
  const packages = new Set()
  for (const source of sources) {
    const file = source.replaceAll('\\', '/').replace(/^\0/, '')
    const match = /^(.*?node_modules\/(?:.*?node_modules\/)?(?:@[^/]+\/)?[^/]+)\//.exec(file)
    if (match) packages.add(resolve(match[1]))
  }
  const sections = await Promise.all(
    [...packages].map(async (folder) => {
      const pkg = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'))
      const license = (await readdir(folder)).find((item) =>
        /^(?:license|licence|copying)(?:\.md|\.txt)?$/i.test(item),
      )
      const body = license
        ? (await readFile(join(folder, license), 'utf8')).trim()
        : 'See https://www.npmjs.com/package/' + pkg.name + '/v/' + pkg.version
      return pkg.name + ' ' + pkg.version + ' (' + pkg.license + ')\n\n' + body
    }),
  )
  const header =
    'Framecue third-party notices\n\nSee the Electron distribution notices and the separate FFmpeg license in the media directory.'
  await writeFile(
    'dist/Third-party-notices.txt',
    [header, ...sections.sort()].join('\n\n-----------------\n\n') + '\n',
  )
}
