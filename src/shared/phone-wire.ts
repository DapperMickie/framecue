import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hexToBytes } from '@noble/ciphers/utils.js'

export const BLOCK = 1024 * 1024
export const LIMIT = 2_000_000_000
export const CODE_LENGTH = 16
export type Format = 'webm' | 'mov' | 'mp4'
export type Block = { transfer: string; format: Format; size: number; index: number }

export function describeBlock(block: Block) {
  return [block.transfer, block.format, block.size, block.index].join('.')
}

export function parseBlock(header: unknown): Block | undefined {
  if (typeof header !== 'string') return
  const match = /^([a-f0-9]{32})\.(webm|mov|mp4)\.([1-9]\d{0,9})\.(0|[1-9]\d{0,3})$/.exec(header)
  if (!match) return
  const [, transfer, format, length, number] = match
  const size = Number(length),
    index = Number(number)
  if (size > LIMIT || index * BLOCK >= size) return
  return { transfer, format: format as Format, size, index }
}

// The browser picks a fresh 128-bit file ID. A monotonically increasing block
// counter supplies the rest of each 192-bit nonce, scoped to this QR session.
export function cipher(key: Uint8Array, block: Block) {
  const nonce = new Uint8Array(24)
  nonce.set(hexToBytes(block.transfer))
  new DataView(nonce.buffer).setUint32(20, block.index)
  const aad = new TextEncoder().encode(describeBlock(block))
  return xchacha20poly1305(key, nonce, aad)
}
