# Application audio on macOS

Framecue uses [ScreenCaptureKit's application filter](https://developer.apple.com/documentation/screencapturekit/sccontentfilter/init(display:includingapplications:exceptingwindows:)) and [audio capture](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/capturesaudio) on macOS 13 or later. Each helper selects one running app and installs only an audio output. There is no system-wide fallback, microphone capture, or video output in this helper.

## Build on a Mac

Use Xcode or Command Line Tools with a macOS 13 or newer SDK. From the repository root, run either or both commands.

```sh
sh native/audio/macos/build.sh arm64
sh native/audio/macos/build.sh x64
```

Omit the architecture to build for the host. The script runs synthetic PCM conversion checks on the host, syntax-checks the cross-build declarations, compiles the same source with the full Apple SDK and shared ABI assertions, then signs and verifies the local executable. Build outputs live at `native/audio/out/darwin-{arm64,x64}/framecue-audio`. Package the correct CPU's executable at `Framecue.app/Contents/Resources/media/framecue-audio` with executable permissions. Sign nested executables before the outer bundle. Ad-hoc signing is intended for local builds. Distribution requires the appropriate Apple signing and notarization process.

## Cross-build

Python 3 and [Zig 0.14.1](https://ziglang.org/download/#release-0.14.1) can produce both Mach-O binaries on another host without installing an Apple SDK.

```sh
python3 native/audio/macos/cross.py --zig /path/to/zig
```

Use `--arch arm64` or `--arch x64` to build one target. The script generates temporary linker declarations for the public frameworks called in the source. It checks each binary's architecture, macOS minimum, linked libraries, and application filter selector. The packager must sign these binaries. Cross-compilation cannot verify macOS runtime behavior. Run the native build and the checks below on a Mac before distributing a release.

## CLI protocol

- `framecue-audio list` writes a UTF-8 JSON array of regular running apps with decimal PID `id`, friendly `name`, and bundle identifier `key`. Listing apps does not request capture permission or inspect window titles. A listed app may be silent or unavailable to ScreenCaptureKit.
- `framecue-audio capture <id> [key]` verifies the PID and bundle identifier before creating the stream. Pass both values from the same list entry to detect a stale choice. Keep stdin open for the duration of capture. The helper sends `READY\n` on stderr after startup and writes headerless stereo interleaved signed 16-bit little-endian PCM at 48 kHz to stdout. Drain stdout continuously and close stdin to stop.
- Failure to isolate the chosen app, permission denial, unsupported formats, and app termination return a nonzero exit status with a diagnostic on stderr. Protected playback or audio from separate helper processes can remain silent.

## Check isolation on a Mac

Use a test session with two apps playing different synthetic tones and no personal media. Select only the first app and grant Framecue the requested screen and system audio recording permission in System Settings under Privacy & Security. Verify that only its tone reaches the recording, including when switching focus. Close the selected app and verify capture stops. Repeat with the other app, then check permission denial and stale PID handling. When the parent closes the pipe, the helper should exit within about a second.
