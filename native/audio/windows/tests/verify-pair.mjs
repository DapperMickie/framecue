// Optional smoke test for the two uniquely keyed Playwright mixer sources.
// Run after build.ps1 -Verify, with Node 22.18+ and project dependencies.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { nativeAudioSources } from '../../../../tests/fixtures/native-audio.ts'

const helper = resolve(import.meta.dirname, '../../out/win32-x64/framecue-audio.exe')
const temp = await mkdtemp(join(tmpdir(), 'Framecue mixer test '))
try {
  const sources = await nativeAudioSources(temp)
  try {
    await delay(250)
    const programs = JSON.parse(execFileSync(helper, ['list'], { windowsHide: true, encoding: 'utf8' }))
    const keys = new Set(sources.programs.map((program) => program.key))
    assert.equal(keys.size, 2)
    assert.deepEqual(
      sources.programs.map((program) => program.frequency),
      [710, 1790],
    )
    for (const program of sources.programs) {
      assert.match(program.key, /^framecue-[ab]-[0-9a-f]{16}\.exe$/)
      const rows = programs.filter((row) => row.key === program.key)
      assert.equal(rows.length, 1)
      assert.equal(rows[0].name, program.name)
      assert.match(rows[0].id, /^[1-9]\d*$/)
    }
  } finally {
    await Promise.all([sources.close(), sources.close()])
  }
  assert.deepEqual(await readdir(temp), [])
  console.log('Verified two distinct fixture names and keys, listed PIDs, and idempotent cleanup.')
} finally {
  await rmdir(temp)
}
