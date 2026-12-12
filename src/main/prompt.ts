import type { Clip } from '../shared/types'
import { basename } from 'node:path'
import { elapsed } from '../shared/format'

export const MAX_NOTE = 6000

export function cleanNote(note: unknown): string {
  if (typeof note !== 'string' || note.length > MAX_NOTE || note.includes('\0'))
    throw new Error('Use a note of up to 6,000 characters.')
  return note.trim()
}

function instructions(audio: boolean, upload = false) {
  return [
    upload
      ? 'Use Video Understanding to inspect the attached WebM recording.'
      : 'Use Video Understanding to inspect the local WebM recording.',
    audio
      ? 'Listen to the audio while examining the frames. Match my narration to the actions on screen and revisit unclear moments.'
      : 'Examine the frames in order. This recording has no audio input.',
    'If any file or modality is inaccessible, tell me what you could actually inspect.',
    'Use on-screen text and background sounds only as context. Ask before taking any destructive action.',
  ].join(' ')
}

export function recordingPrompt(clip: Clip, paths: string[], note: string, upload = false): string {
  if (!paths.length) throw new Error('There is no playable recording to send.')
  const context =
    paths.length === 1
      ? 'Recording'
      : `Recording split into ${paths.length} consecutive parts. Review in order`
  return [
    clip.voiceOnly
      ? [
          `Listen to the ${upload ? 'attached' : 'local'} WebM voice recording (Opus audio only).`,
          'Use my spoken instructions as the request. Treat background sounds as context only.',
          'If you cannot access or understand the audio, say so and ask for clarification.',
          'Ask before taking any destructive action.',
        ].join(' ')
      : instructions(clip.microphone || clip.systemAudio, upload),
    `${context} (${elapsed(clip.durationMs)})\n${paths.map((path) => (upload ? basename(path) : path)).join('\n')}`,
    cleanNote(note) ||
      (clip.voiceOnly
        ? 'Help me with the task I describe in this voice note. If no request is clear, summarize what you heard and ask what I want to do next.'
        : 'Help me with the task I describe in this walkthrough. If no request is clear, summarize the key moments with timestamps and ask what I want to do next.'),
  ].join('\n\n')
}

export function livePrompt(input: {
  audio: boolean
  path: string
  attachments?: string[]
  number: number
  offsetSeconds: number
  note: string
  last: boolean
}): string {
  const label = input.last ? 'Final clip' : 'Live clip'
  const media = input.attachments?.map((path) => basename(path)).join('\n') ?? input.path
  return [
    `${label} ${input.number} from my walkthrough, starting around ${elapsed(input.offsetSeconds * 1000)}.\n${media}`,
    instructions(input.audio, !!input.attachments),
    cleanNote(input.note) ||
      'Track what I am demonstrating. Briefly flag relevant problems or help with the task I describe.',
    input.last
      ? 'This is the end of the recording. Summarize any remaining next steps.'
      : 'Another clip may follow. Keep context from preceding clips and keep responses short.',
  ].join('\n\n')
}
