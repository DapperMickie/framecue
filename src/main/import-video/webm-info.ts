// Only inspect the small, fixed-layout header of our own completed FFmpeg output.
// The original user file is always handled by the restricted FFmpeg demuxer.
// Element IDs and units: https://www.matroska.org/technical/elements.html
type Element = { id: number; bytes: Buffer }

function* children(bytes: Buffer): Generator<Element> {
  let offset = 0
  function vint(id: boolean) {
    const first = bytes.readUInt8(offset++)
    let mask = 0x80
    while (mask && !(first & mask)) mask >>= 1
    if (!mask) throw new Error('Invalid WebM header.')
    let value = id ? first : first - mask
    while (mask < 0x80) {
      value = value * 256 + bytes.readUInt8(offset++)
      mask <<= 1
    }
    return value
  }
  while (offset < bytes.length) {
    const id = vint(true)
    const size = vint(false)
    // The Segment contains the entire video. We only need the children before the first Cluster.
    if (id === 0x1f43b675) break
    yield { id, bytes: bytes.subarray(offset, offset + size) }
    offset += size
  }
}

function required(elements: Element[], id: number) {
  const element = elements.find((entry) => entry.id === id)
  if (!element) throw new Error('Incomplete WebM header.')
  return element.bytes
}

function unsigned(bytes: Buffer) {
  return bytes.readUIntBE(0, bytes.length)
}

export function webmInfo(header: Buffer, frameCount: number) {
  const segment = [...children(required([...children(header)], 0x18538067))]
  const info = [...children(required(segment, 0x1549a966))]
  const duration = required(info, 0x4489)
  const ticks = duration.length === 4 ? duration.readFloatBE() : duration.readDoubleBE()
  const scale = info.find((entry) => entry.id === 0x2ad7b1)
  const durationMs = Math.round((ticks * (scale ? unsigned(scale.bytes) : 1_000_000)) / 1_000_000)
  const tracks = [...children(required(segment, 0x1654ae6b))]
    .filter((entry) => entry.id === 0xae)
    .map((entry) => [...children(entry.bytes)])
  const track = tracks.find((entries) => unsigned(required(entries, 0x83)) === 1)
  if (!track || !Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error('Missing video or duration.')
  }
  const video = [...children(required(track, 0xe0))]
  // DefaultDuration is optional for variable-rate screen captures.
  const defaultDuration = track.find((entry) => entry.id === 0x23e383)
  const measured = (frameCount * 1000) / durationMs
  const nominal = defaultDuration
    ? Math.min(30, 1_000_000_000 / unsigned(defaultDuration.bytes))
    : measured
  // DefaultDuration can describe an input's peak rate even when nearly all
  // screen frames are held for longer. Show the effective rate for sparse video.
  const rate = measured < nominal * 0.9 ? measured : nominal
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Missing frame rate.')
  return {
    width: unsigned(required(video, 0xb0)),
    height: unsigned(required(video, 0xba)),
    fps: Math.round(rate * 1000) / 1000,
    audio: tracks.some((entries) => unsigned(required(entries, 0x83)) === 2),
    durationMs,
  }
}
