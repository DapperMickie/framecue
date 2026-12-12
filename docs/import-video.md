# Import a phone recording

Record a walkthrough using your phone's screen recorder. Include microphone audio if you want to explain the steps aloud. Transfer the resulting MP4, MOV or WebM file to the desktop app. The original stays in place. Review the saved clip and choose where to send it, just as you would with a desktop capture.

## What the importer keeps

- The first video stream, excluding cover art, and the first audio stream if present. A phone export can already contain a mix of app sound and narration. Framecue marks that mix as a single audio input. Silent recordings work too.
- The rotation stored in the video's display matrix. Portrait video stays portrait. Framecue fits the result within 1080 × 1920 or 1920 × 1080 at up to 30 fps without enlarging small videos.
- A local WebM copy encoded as VP8 and optional Opus. The library stores a seek index and reads the converted dimensions, frame rate, duration and audio presence from the generated [WebM header](https://www.matroska.org/technical/elements.html). HDR inputs are converted to 8-bit video, so color and brightness may differ.

The title comes from the original filename when available. Anonymous uploads get a timestamped title. Rename the clip before sending if the filename contains information you want to keep private. The conversion discards chapters, subtitles, location tags and other source metadata.

## Limits and recovery

The importer accepts local regular files up to 2 GB (2,000,000,000 bytes). The converted file must also fit within 2 GB. Keep free space available for the conversion, the library copy and the seek index. Close any other recording before importing.

The desktop app runs its bundled FFmpeg directly, allows only local file input, forces the MOV or Matroska demuxer and disables [external MOV track references](https://ffmpeg.org/ffmpeg-formats.html#mov_002fmp4_002f3gp). The original never becomes a library path. Framecue stages the conversion privately, then writes it to the library in ordered chunks of up to 1 MiB. Cancelling during conversion stops the encoder. Cancelling while saving discards the new library entry after any pending write or indexing operation completes.

An unreadable, encrypted or unsupported file may fail conversion. Try exporting an unencrypted H.264 MP4 with AAC audio from the phone and importing that copy.
