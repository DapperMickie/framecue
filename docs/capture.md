# Capture engine

The renderer's [CaptureEngine](../src/renderer/capture/index.ts) owns the display stream, optional audio inputs, encoder, and pending writes for one take. The [main process](../src/main/sources.ts) resolves the selected screen or window and grants the request through Electron. The main process owns recording filenames and validates storage overrides.

## Lifecycle

1. Call `preview(options)` after an explicit user action. This opens the selected display and any requested audio devices. The preview stream contains video only. Use `onLevels` for the microphone and system meters. A missing system audio track produces a visible warning. A requested microphone that fails to open rejects the preview so the user can choose another input.
2. Call `start(title)` with the preview open. The encoder begins collecting data during startup. Wait for the promise to resolve before enabling pause and stop. A cold encoder can take a moment to produce its first frame.
3. Use `setMuted` on an included input to silence it without replacing the encoded track. `pause()` excludes time from the recording. The preview and meters remain active. `resume()` continues the same file.
4. Call `stop()` to release devices, drain writes and return a saved clip. Simultaneous stops share a promise. Use `close()` to release a preview or abandon a take. The library may retain a recoverable partial file.

Handle errors from awaited calls directly. An asynchronous `onEnded` or `onError` needs the same stop action while recording or paused. Close the preview if recording has yet to start. An `onWarning` about a lost audio input allows video to continue. File metadata describes which inputs were available at startup. Muted portions and device loss can change what is audible.

## Audio mixer

Start with **Audio mixer → Advanced**. The microphone uses the input chosen in the studio. The desktop section has two routes.

- **All desktop audio** uses the display capture audio track when enabled and supported. This may include private notifications. On Linux you can instead select a monitor device as the microphone input if the desktop exposes one.
- **Selected apps** asks Chromium for video only and opens individual native audio streams. Add up to eight programs. Streams sharing a stable program identifier feed the same fader. Browser tabs usually share a process and cannot be separated this way. An app that replaces its stream or restarts may need to be reopened in preview. Protected media can be silent.

The master **App mix** fader affects the selected programs together. Each individual fader supports 0–200% linear gain, 100% unity and a mute button. A dynamics compressor helps with peaks when sources overlap. The app preserves gain settings and chosen program keys between launches. It looks up fresh process or stream IDs before opening each source and verifies the key again at capture. An unavailable app produces a warning. If none are available, start fails with a message so you can change the selection. Playback device levels and routing stay unchanged.

[Windows](../native/audio/windows/README.md) uses [process loopback](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/) for an application and its children. [Linux](../native/audio/linux/README.md) uses a [PulseAudio sink input monitor](https://www.freedesktop.org/software/pulseaudio/doxygen/stream_8h.html) with a PulseAudio or PipeWire-Pulse server. [macOS](../native/audio/macos/README.md) uses ScreenCaptureKit with an application filter. Allow system screen and audio recording access as needed. The Mac build still needs a native runtime test.

The helper accepts `list` to enumerate and `capture <id> <key>` to open one program stream. The app reads 48 kHz signed 16-bit stereo PCM. A bounded queue retains up to 250 ms per stream and discards complete oldest frames during a stall. The renderer schedules samples through separate [gain controls](https://developer.mozilla.org/en-US/docs/Web/API/GainNode) and meters to a [recording destination](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/createMediaStreamDestination). Closing the preview or ending a take stops each helper. Choose **Settings → Advanced** for an alternate executable supporting the same protocol.

## Encoding and storage

The display track feeds `MediaRecorder` directly. This keeps video capture independent of preview redraws while the controls are minimized. A 48 kHz Web Audio graph mixes selected audio into a single track without routing it to speakers. The recorder requests WebM with VP9 or VP8 and optional Opus, with a two-second keyframe interval. Frame rate and maximum height are capture constraints. Actual frame rate varies with screen activity and hardware.

Chromium emits incremental data at roughly one-second intervals. Each Blob is part of the same WebM stream. The writer copies at most 1 MiB per IPC call, serializes writes, and stops accepting data if queued Blobs would exceed 32 MiB. A single oversized Blob can be streamed in slices when the queue is empty. The elapsed clock uses monotonic time and excludes pauses. Only the main process finalizes the clip or produces independently playable live segments.

## Verification

Run `npx tsx --test tests/capture.test.ts` for clock, input, failure, and write-order tests. The [Playwright fixture](../tests/fixtures/desktop.ts) provides a hidden animated pattern and two synthetic tones. It restricts the source catalog to the test frame, substitutes a microphone at 880 Hz, and supplies system audio at 220 Hz when requested. The Windows-only `nativeTestWindow` variant shows the test pattern and exercises the production display handler with that window's native ID.

For platform testing, check screen-recording permission, microphone selection, mute and pause during speech, and source closure while controls are minimized. Confirm that the saved video plays to the final frame and that only enabled inputs are audible. System audio support depends on the operating system and capture source. See [Electron desktop capture](https://www.electronjs.org/docs/latest/api/desktop-capturer) and [MediaRecorder data events](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/dataavailable_event).
