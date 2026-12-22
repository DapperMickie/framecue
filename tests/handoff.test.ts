import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SendHistory } from '../src/main/history'
import { cleanNote, livePrompt, recordingPrompt } from '../src/main/prompt'
import { modelFlags } from '../src/main/t3/model'
import { parseRange, videoResponse } from '../src/main/video'
import { astra, defaultsFor, presets, restoreSettings } from '../src/shared/models'
import { defaultShortcut, shortcutParts } from '../src/shared/shortcuts'
import type { Clip, T3Target } from '../src/shared/types'

test('keyboard defaults are platform independent and labels match accelerator', () => {
  assert.equal(defaultShortcut, 'Control+Shift+F8')
  assert.deepEqual(shortcutParts(defaultShortcut, false), ['Ctrl', 'Shift', 'F8'])
  assert.deepEqual(shortcutParts(defaultShortcut, true), ['⌃', '⇧', 'F8'])
  assert.deepEqual(shortcutParts('CommandOrControl+Shift+8', true), ['⌘', '⇧', '8'])
})

test('all offered model and effort values are valid launch settings', () => {
  const base = { kind: 'new' as const, projectId: 'test', title: 'Clip' }
  for (const item of presets) {
    for (const effort of item.levels) {
      const settings = defaultsFor(item.model)
      settings.options![item.effort!] = effort
      const flags = modelFlags({ ...base, ...restoreSettings(settings) })
      assert.ok(flags.includes(item.model))
      assert.ok(flags.includes(item.provider))
      assert.ok(flags.includes(item.effort + '=' + effort))
    }
  }
  assert.deepEqual(modelFlags({ ...base, ...restoreSettings({}) }), [])
  const custom = { model: 'acme/vision', provider: 'my-server' }
  assert.deepEqual(restoreSettings(custom), custom)
  assert.equal(restoreSettings().model, astra)
  assert.equal(
    restoreSettings({ model: astra, provider: 'codex', options: { reasoningEffort: 'unsupported' } })
      .options?.reasoningEffort,
    'medium',
  )
})

test('send history survives restarts and is isolated by project overrides and profile', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'framecue-history-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const profile = { baseDir: 'primary' }
  const history = new SendHistory(dir, profile)
  assert.deepEqual(await history.read(), {})
  const settings = {
    provider: 'codex',
    model: astra,
    options: { serviceTier: 'priority', reasoningEffort: 'persistent' },
  }
  const target: T3Target = { kind: 'new', projectId: 'one', title: 'Layout issue', ...settings }
  await history.remember(target, {
    threadId: 'aaa',
    title: target.title,
    link: 'https://example.com/hidden',
  })
  assert.deepEqual((await new SendHistory(dir, profile).read()).settings, settings)
  const files = await readdir(dir)
  assert.equal(files.length, 1)
  assert.doesNotMatch(await readFile(join(dir, files[0]), 'utf8'), /hidden/)
  await history.remember(
    { kind: 'existing', projectId: 'two', threadId: 'bbb' },
    { threadId: 'bbb', title: 'A different thread', model: 'other' },
  )
  const saved = await new SendHistory(dir, profile).read()
  assert.deepEqual(saved.last, {
    projectId: 'two',
    threadId: 'bbb',
    title: 'A different thread',
    model: 'other',
  })
  assert.deepEqual(saved.settings, settings)
  assert.deepEqual(await new SendHistory(dir, { baseDir: 'other' }).read(), {})
  assert.deepEqual(await new SendHistory(dir, { ...profile, projectDir: 'another folder' }).read(), {})
  await writeFile(join(dir, files[0]), 'bad json')
  assert.deepEqual(await new SendHistory(dir, profile).read(), {})
})

test('prompts distinguish silent clips, ordered parts, and spoken context', () => {
  const clip = { durationMs: 70500, systemAudio: false, microphone: false } as Clip
  const prompt = recordingPrompt(
    clip,
    ['first name.webm', 'second name.webm'],
    '  Look at the sidebar. ',
  )
  assert.match(prompt, /no audio input/)
  assert.match(prompt, /first name.webm\nsecond name.webm/)
  assert.match(prompt, /00:01:10/)
  assert.ok(prompt.endsWith('Look at the sidebar.'))
  assert.match(recordingPrompt({ ...clip, systemAudio: true }, ['d.webm'], ''), /Listen to the audio/)
  assert.throws(() => recordingPrompt(clip, [], ''))
  assert.throws(() => cleanNote('x'.repeat(6001)))
  assert.throws(() => cleanNote('\0'))
  assert.match(
    livePrompt({ path: 'test', audio: true, number: 4, offsetSeconds: 90, note: '', last: true }),
    /Final clip 4.*00:01:30/,
  )
})

test('voice prompts describe audio only and hide local paths on upload', () => {
  const clip = { durationMs: 5300, systemAudio: false, microphone: true, voiceOnly: true } as Clip
  const paths = ['private/one.webm', 'private/two.webm']
  const local = recordingPrompt(clip, paths, '')
  assert.match(local, /local WebM voice recording/)
  assert.match(local, /private\/one.webm\nprivate\/two.webm/)
  assert.match(local, /Review in order/)
  assert.doesNotMatch(local, /frame|screen|video|walkthrough/i)
  const remote = recordingPrompt(clip, paths, '  Focus on the first request.  ', true)
  assert.match(remote, /attached WebM voice recording/)
  assert.match(remote, /one.webm\ntwo.webm/)
  assert.doesNotMatch(remote, /private/)
  assert.ok(remote.endsWith('Focus on the first request.'))
})

test('the playback protocol supports seeks, suffixes, HEAD and range errors', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'framecue-player-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'video.webm')
  await writeFile(file, '0123456789')
  const url = 'framecue-video://clip/123'
  assert.deepEqual(parseRange('bytes=-3', 10), [7, 9])
  assert.deepEqual(parseRange('bytes=4-', 10), [4, 9])
  assert.deepEqual(parseRange('bytes=1-20', 10), [1, 9])
  for (const invalid of ['bytes=-', 'bytes=10-', 'bytes=8-5', 'bytes=0-1,4-7', 'bytes=-0', 'bits=1-2'])
    assert.equal(parseRange(invalid, 10), null)
  const read = await videoResponse(new Request(url, { headers: { range: 'bytes=3-5' } }), file)
  assert.equal(read.status, 206)
  assert.equal(read.headers.get('content-type'), 'video/webm')
  const voice = await videoResponse(new Request(url, { headers: { range: 'bytes=-3' } }), file, true)
  assert.equal(voice.headers.get('content-type'), 'audio/webm')
  assert.equal(await voice.text(), '789')
  assert.equal(read.headers.get('content-range'), 'bytes 3-5/10')
  assert.equal(await read.text(), '345')
  const head = await videoResponse(new Request(url, { method: 'HEAD' }), file)
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), '10')
  assert.equal(head.body, null)
  const refused = await videoResponse(new Request(url, { headers: { range: 'bytes=10-' } }), file)
  assert.equal(refused.status, 416)
  assert.equal(refused.headers.get('content-range'), 'bytes */10')
})

test('voice screenshot timestamps refer to local paths or uploaded names', () => {
  const clip = { durationMs: 5300, voiceOnly: true, screenshots: [1250] } as Clip
  const shots = ['private/shot.png']
  const audio = ['private/note.webm']
  assert.match(recordingPrompt(clip, audio, '', false, shots), /1\.250s · private\/shot.png/)
  const remote = recordingPrompt(clip, audio, '', true, shots)
  assert.match(remote, /1\.250s · shot.png/)
  assert.doesNotMatch(remote, /private|split into/)
})
