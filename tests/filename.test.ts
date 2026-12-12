import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { RecordingLibrary, validatePrefix } from '../src/main/library'
import type { ClipMeta } from '../src/shared/types'

const meta: ClipMeta = {
  title: 'Bug walkthrough',
  sourceName: 'Display 1',
  width: 160,
  height: 90,
  fps: 15,
  microphone: false,
  systemAudio: false,
}

// Exercise the library's original-bytes path without invoking an encoder.
const bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80])

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'framecue filename '))
  t.after(async () => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const directory = join(await realpath(root), 'Takes')
  const data = join(directory, '.framecue')
  const library = (filenamePrefix?: string) => new RecordingLibrary({ directory, filenamePrefix })
  const sidecar = (id: string) => join(data, id + '.json')
  const read = async (id: string) => JSON.parse(await readFile(sidecar(id), 'utf8'))
  return { directory, data, library, sidecar, read }
}

async function record(library: RecordingLibrary) {
  const id = await library.begin(meta)
  await library.append(id, 0, bytes)
  return library.finish(id, 1000)
}

test('filename prefixes accept only trimmed, bounded ASCII filename fragments', () => {
  for (const prefix of ['X', 'a'.repeat(48), 'My demo_04-A', 'a  b', '0', '-']) {
    assert.equal(validatePrefix(prefix), prefix)
    assert.equal(validatePrefix('  ' + prefix + '  '), prefix)
  }
  for (const value of [
    '',
    ' ',
    'a'.repeat(49),
    'a.b',
    '..',
    '../Demo',
    'a/b',
    'a\\b',
    'C:Demo',
    'a\tb',
    'a\nb',
    'a\0b',
    'Démo',
    '🎬',
    'a&b',
    42,
    null,
    {},
    ['Demo'],
  ]) {
    const filenamePrefix = value as string
    assert.throws(() => validatePrefix(filenamePrefix), /filename prefix/)
    assert.throws(() => new RecordingLibrary({ directory: '.', filenamePrefix }), /filename prefix/)
  }
})

test('old and custom names coexist after changes, renames, delivery and deletion', async (t) => {
  const { directory, library, read } = await fixture(t)
  const legacy = await record(library())
  assert.equal(legacy.path, join(directory, 'Framecue-' + legacy.id + '.webm'))
  assert.equal('filenamePrefix' in (await read(legacy.id)), false)
  const demo = library('  Demo 7_x-y  ')
  const first = await record(demo)
  const second = await record(demo)
  assert.equal(basename(first.path), 'Demo 7_x-y-' + first.id + '.webm')
  assert.notEqual(first.path, second.path)
  assert.equal((await read(first.id)).filenamePrefix, 'Demo 7_x-y')

  const changed = library('Another')
  assert.deepEqual(await changed.get(legacy.id), legacy)
  assert.equal((await changed.list()).length, 3)
  const renamed = await changed.rename(first.id, 'New title')
  assert.equal(renamed.title, 'New title')
  assert.equal(renamed.path, first.path)
  assert.equal((await read(first.id)).filenamePrefix, 'Demo 7_x-y')
  assert.deepEqual(await library().deliveryParts(first.id), [first.path])

  await changed.remove(first.id)
  await assert.rejects(stat(first.path), { code: 'ENOENT' })
  assert.deepEqual(await readFile(second.path), bytes)
  assert.deepEqual(await readFile(legacy.path), bytes)
  await changed.remove(legacy.id)
  assert.deepEqual(await library().list(), [second])
})

test('restart recovery publishes the prefix recorded before the first byte', async (t) => {
  const { library, data, sidecar, read } = await fixture(t)
  const original = library('Original')
  const id = await original.begin(meta)
  const started = await read(id)
  assert.equal(started.filenamePrefix, 'Original')
  await original.append(id, 0, bytes)
  const clip = await original.finish(id, 1000)
  // Recreate the state left behind when the process dies after its last append.
  const raw = join(data, id + '.partial')
  await rename(clip.path, raw)
  await writeFile(sidecar(id), JSON.stringify(started))
  const recovered = await library('New').get(id)
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.path, clip.path)
  assert.deepEqual(await readFile(clip.path), bytes)
  await assert.rejects(stat(raw), { code: 'ENOENT' })
  assert.deepEqual(await library().get(id), recovered)
})

test('tampered prefixes never choose an outside file, even during recovery and removal', async (t) => {
  const { library, data, directory, sidecar, read } = await fixture(t)
  const original = library('Original')
  const clip = await record(original)
  const info = await read(clip.id)
  const outside = join(dirname(directory), 'Other-' + clip.id + '.webm')
  await writeFile(outside, 'untouched')
  const raw = join(data, clip.id + '.partial')
  await writeFile(raw, bytes)
  for (const filenamePrefix of ['../Other', '..\\Other', ' Original ', 'Original\n', '', null, {}, 3]) {
    const bad = { ...info, filenamePrefix, path: outside }
    await writeFile(sidecar(clip.id), JSON.stringify(bad))
    const restarted = library()
    assert.deepEqual(await restarted.list(), [])
    await assert.rejects(restarted.get(clip.id))
    await assert.rejects(restarted.rename(clip.id, 'Edited'))
    await assert.rejects(restarted.deliveryParts(clip.id))
    await assert.rejects(restarted.remove(clip.id))
    assert.deepEqual(await readFile(clip.path), bytes)
    assert.deepEqual(await readFile(raw), bytes)
    assert.equal(await readFile(outside, 'utf8'), 'untouched')
  }
})

test('a pre-existing namesake prevents publication without replacing or claiming the file', async (t) => {
  const { directory, library, data } = await fixture(t)
  const current = library('Demo')
  const id = await current.begin(meta)
  await current.append(id, 0, bytes)
  const occupied = join(directory, 'Demo-' + id + '.webm')
  await writeFile(occupied, 'unrelated')
  await assert.rejects(current.finish(id, 1000), /Unexpected recording file/)
  const restarted = library('Other')
  assert.deepEqual(await restarted.list(), [])
  await assert.rejects(restarted.remove(id))
  assert.equal(await readFile(occupied, 'utf8'), 'unrelated')
  assert.deepEqual(await readFile(join(data, id + '.partial')), bytes)
})
