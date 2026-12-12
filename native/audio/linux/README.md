# Linux application audio

Start playing sound in the apps you want to record before opening **Advanced audio → Selected apps**. Framecue lists active playback streams and groups them by application ID or executable name. The sliders affect the recording. The helper leaves desktop volume, device settings and application routing alone.

The helper needs `libpulse.so.0` and a local PulseAudio or PipeWire-Pulse server with per-stream monitoring support. An app that exits, moves to a different device or replaces its playback stream may need to be selected again. Streams opened directly through ALSA or a separate audio server may be absent.

## Build

Use a Linux C compiler, pkg-config and the PulseAudio development headers. Ubuntu packages these as `build-essential`, `pkg-config` and `libpulse-dev`. From the project root, run the following before packaging.

```sh
npm run build:audio
npm run build
```

The first command runs `sh native/audio/linux/build.sh`. The script writes `native/audio/out/linux-x64/framecue-audio` on x86-64 or `native/audio/out/linux-arm64/framecue-audio` on AArch64. The app copies the binary for the build host to the package's `resources/media` directory. Rebuild on the intended architecture.

## Protocol

- `framecue-audio list` returns JSON with one string-valued `id`, `name` and `key` per playback stream. ID zero is valid.
- `framecue-audio capture <id> [key]` verifies the playback identity, sets the [specific sink input monitor](https://freedesktop.org/software/pulseaudio/doxygen/stream_8h.html) and connects to the corresponding monitor source. With PipeWire-Pulse it also checks the target node. A missing target fails closed.
- Keep stdin open while capturing. The helper writes `READY` followed by a newline to stderr and interleaved stereo signed 16-bit little-endian PCM at 48 kHz to stdout. Close stdin to stop. A disconnected target, invalid key or stalled receiver produces a nonzero exit.

## Isolated tests

With Python 3 and the `pulseaudio`, `pacat` and `pactl` tools available, run the following from the project root. Use an isolated test environment if installing these tools would conflict with the desktop's audio server.

```sh
python3 native/audio/linux/test.py
FRAMECUE_NATIVE_AUDIO=1 npm run test:e2e -- tests/native-mix.e2e.ts
```

The first test starts two concurrent captures on a private server with a single virtual sink. It checks frequency isolation in both channels, invalid targets, disconnect handling and shutdown when the reader stops draining the pipe.

The Playwright test also needs a graphical session or Xvfb. It starts two quiet synthetic programs on a fresh null sink, records through the app and decodes each saved WebM to measure selection, volume changes and mute. It uses a synthetic window, microphone and desktop sound, with a mock T3 CLI. Set `FRAMECUE_EXECUTABLE` to an absolute packaged executable path to exercise the packaged version.
