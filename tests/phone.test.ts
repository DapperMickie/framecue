import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, readdir, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { privateAddress, receivePhone } from '../src/main/phone'
import { BLOCK, LIMIT, cipher, describeBlock, parseBlock, type Block } from '../src/shared/phone-wire'

test('the phone picker only offers private IPv4 networks', async () => {
  for (const address of [
    '127.0.0.1',
    '0.0.0.0',
    '::',
    '::1',
    '192.169.0.1',
    '172.32.0.1',
    'not an IP',
    '8.8.8.8',
  ]) {
    assert.equal(privateAddress(address), false)
  }
  for (const address of ['192.168.10.11', '172.16.0.2', '172.31.0.34', '10.0.0.1']) {
    assert.equal(privateAddress(address), true)
  }
  await assert.rejects(
    receivePhone({ address: '0.0.0.0', tmp: tmpdir(), page: '', script: '', progress: () => {} }),
    /private network/,
  )
})

const file = 'abc0123456789def'.repeat(2)

test('wire format limits filenames, block indices and transfer length', () => {
  for (const header of [
    undefined,
    [],
    file + '.mkv.10.0',
    file + '.mov.1.1',
    file + '.mov.1.00',
    file + '.mp4.' + (LIMIT + 1) + '.0',
    file + '.mov.0.0',
    file + '.mp4.10.0/..',
    file + '.webm.-1.0',
  ]) {
    assert.equal(parseBlock(header), undefined)
  }
  const last = {
    transfer: file,
    format: 'mp4' as const,
    size: LIMIT,
    index: Math.floor((LIMIT - 1) / BLOCK),
  }
  assert.deepEqual(parseBlock(describeBlock(last)), last)
})

async function launch(expireMs?: number) {
  const tmp = await mkdtemp(join(tmpdir(), 'framecue-test-'))
  const progress: number[] = []
  const receiver = await receivePhone({
    address: '127.0.0.1',
    page: 'phone page',
    script: 'phone script',
    tmp,
    progress: (value) => progress.push(value),
    expireMs,
  })
  const { origin, hash } = new URL(receiver.url)
  const key = Buffer.from(hash.slice(1), 'hex')
  function post(block: Block, bytes: Buffer, changes: Record<string, string> = {}) {
    const body = Buffer.from(cipher(key, block).encrypt(bytes))
    return fetch(origin + '/receive', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/octet-stream',
        'X-Framecue-Block': describeBlock(block),
        ...changes,
      },
      body,
    }).then((r) => r.status)
  }
  async function close() {
    await receiver.dispose()
    assert.deepEqual(await readdir(tmp), [])
    await rmdir(tmp)
  }
  return { ...receiver, progress, origin, hash, post, close }
}

test('one encrypted multi-block video, with no path or secret served by the phone page', async () => {
  const r = await launch()
  try {
    assert.match(r.hash, /^#[a-f0-9]{64}$/)
    const page = await fetch(r.url)
    assert.equal(await page.text(), 'phone page')
    assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
    assert.equal(page.headers.get('cache-control'), 'no-store')
    assert.equal(await (await fetch(r.origin + '/send.js')).text(), 'phone script')
    assert.equal((await fetch(r.origin + '/recordings')).status, 404)
    const first = { transfer: file, format: 'mov', size: BLOCK + 8, index: 0 } satisfies Block
    const second = { ...first, index: 1 }
    const data = randomBytes(first.size)
    const part = data.subarray(0, BLOCK)
    const tail = data.subarray(BLOCK)
    assert.equal(await r.post(second, tail), 409)
    assert.equal(await r.post(first, tail), 413)
    assert.equal(await r.post(first, part, { Origin: 'https://example.org' }), 403)
    // Metadata is authenticated along with the video bytes.
    assert.equal(
      await r.post(first, part, { 'X-Framecue-Block': describeBlock({ ...first, format: 'mp4' }) }),
      403,
    )
    assert.deepEqual(r.progress, [])
    assert.equal(await r.post(first, part), 204)
    assert.equal(await r.post(first, part), 409)
    assert.equal(await r.post({ ...second, transfer: '0'.repeat(32) }, tail), 409)
    assert.equal(await r.post(second, tail), 201)
    const path = await r.received
    assert.match(path, /Phone recording\.mov$/)
    assert.deepEqual(await readFile(path), data)
    assert.deepEqual(r.progress, [99, 100])
    await assert.rejects(fetch(r.origin))
  } finally {
    await r.close()
  }
})

test('cancellation closes the listener and removes any partial upload', async () => {
  const r = await launch()
  try {
    const first = { transfer: file, format: 'webm', size: BLOCK + 1, index: 0 } satisfies Block
    assert.equal(await r.post(first, randomBytes(BLOCK)), 204)
    await r.dispose()
    await assert.rejects(r.received, { name: 'AbortError' })
    await assert.rejects(fetch(r.origin))
  } finally {
    await r.close()
  }
})

test('a stale QR closes automatically', async () => {
  const r = await launch(35)
  try {
    await assert.rejects(r.received, /expired/)
    await assert.rejects(fetch(r.origin))
  } finally {
    await r.close()
  }
})
