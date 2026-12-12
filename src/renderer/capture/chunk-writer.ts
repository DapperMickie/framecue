// Timeslices are not a size guarantee. A renderer waking from sleep can
// receive one very large Blob. Read it in pieces, in the order it arrived.
const PACKET_BYTES = 1024 * 1024
const BACKLOG_BYTES = 32 * PACKET_BYTES

export async function withDeadline<T>(
  work: Promise<T>,
  milliseconds: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export class ChunkWriter {
  private next = 0
  private queued = 0
  private tail = Promise.resolve()
  private failure?: Error

  constructor(
    private readonly append: (index: number, bytes: Uint8Array) => Promise<void>,
    private readonly onError: (cause: Error) => void,
  ) {}

  push(blob: Blob): void {
    if (!blob.size || this.failure) return
    if (this.queued && this.queued + blob.size > BACKLOG_BYTES) {
      this.fail(
        new Error(
          "The disk couldn't keep up with the recording. Check free space and try a lower resolution.",
        ),
      )
      return
    }

    this.queued += blob.size
    this.tail = this.tail.then(async () => {
      try {
        for (let offset = 0; offset < blob.size && !this.failure; offset += PACKET_BYTES) {
          const part = blob.slice(offset, offset + PACKET_BYTES)
          await withDeadline(
            part.arrayBuffer().then((bytes) => {
              if (!this.failure) return this.append(this.next++, new Uint8Array(bytes))
            }),
            30_000,
            'The recording folder stopped responding.',
          )
        }
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)))
      } finally {
        this.queued -= blob.size
      }
    })
  }

  // Call after MediaRecorder's stop event, which follows its final data event.
  async drain(): Promise<void> {
    await this.tail
    if (this.failure) throw this.failure
    if (!this.next)
      throw new Error('No video was captured. Wait for the preview to appear and try again.')
  }

  private fail(error: Error): void {
    if (this.failure) return
    this.failure = error
    this.onError(error)
  }
}
