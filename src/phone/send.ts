import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js'
import { BLOCK, LIMIT, cipher, describeBlock, type Format } from '../shared/phone-wire'
import { bytes } from '../shared/format'

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const input = element<HTMLInputElement>('video')
const submit = element<HTMLButtonElement>('submit')
const cancel = element('cancel')
const status = element('status')
const progress = element<HTMLProgressElement>('progress')
const form = element('form')
const keyString = window.location.hash.slice(1)
history.replaceState(null, '', '/')

function format(file: File): Format | undefined {
  const name = file.name.toLowerCase()
  if (name.endsWith('.webm') || file.type === 'video/webm') return 'webm'
  if (name.endsWith('.mov') || file.type === 'video/quicktime') return 'mov'
  if (name.endsWith('.mp4') || file.type === 'video/mp4') return 'mp4'
}

if (!/^[a-f0-9]{64}$/.test(keyString)) {
  form.hidden = true
  status.textContent = 'Scan the QR code on your computer to connect.'
}

input.onchange = () => {
  const file = input.files?.[0]
  submit.disabled = true
  status.textContent = ''
  if (!file) return
  element('choose').textContent = 'Choose a different video'
  element('meta').textContent = file.name + ' · ' + bytes(file.size)
  if (!format(file)) status.textContent = 'Select MP4, MOV or WebM video.'
  else if (!file.size || file.size > LIMIT)
    status.textContent = 'Choose a video between 1 byte and 2 GB.'
  else submit.disabled = false
}

submit.onclick = async () => {
  const file = input.files?.[0]
  if (!file || submit.disabled) return
  const type = format(file)
  if (!type) return
  const controller = new AbortController()
  cancel.onclick = () => controller.abort()
  const key = hexToBytes(keyString)
  const transfer = bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
  submit.disabled = true
  form.hidden = true
  cancel.hidden = progress.hidden = false
  element('guide').hidden = true
  status.textContent = 'Sending…'
  try {
    for (let offset = 0; offset < file.size; offset += BLOCK) {
      const block = { transfer, format: type, size: file.size, index: offset / BLOCK }
      const plain = new Uint8Array(await file.slice(offset, offset + BLOCK).arrayBuffer())
      const sealed = cipher(key, block).encrypt(plain)
      const result = await fetch('/receive', {
        method: 'POST',
        signal: controller.signal,
        mode: 'same-origin',
        credentials: 'omit',
        redirect: 'error',
        headers: {
          'X-Framecue-Block': describeBlock(block),
          'Content-Type': 'application/octet-stream',
        },
        body: new Blob([new Uint8Array(sealed)], { type: 'application/octet-stream' }),
      })
      const sent = offset + plain.length
      if (result.status !== (sent === file.size ? 201 : 204)) throw new Error('Rejected')
      progress.value = Math.floor((sent / file.size) * 100)
      status.textContent = 'Sending · ' + progress.value + '%'
    }
    element('lead').textContent =
      'Your video is on the computer. Return to Framecue to review it and choose a thread.'
    document.querySelector('h1')!.textContent = 'Video transferred'
    status.textContent = 'You can close this page.'
  } catch {
    const reason = controller.signal.aborted ? 'Transfer cancelled.' : 'Transfer interrupted.'
    status.textContent = reason + ' Start a new transfer on the computer and scan its new code.'
  } finally {
    key.fill(0)
    cancel.hidden = progress.hidden = true
    input.value = ''
  }
}
