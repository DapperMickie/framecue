# Framecue for macOS

Choose **arm64** for Apple Silicon or **x64** for an Intel Mac. Both packages contain a matching Electron runtime, FFmpeg and [application audio helper](../native/audio/macos/README.md). This Electron release requires macOS 13 or later. System audio support depends on the macOS version and permissions.

The cross-built ZIPs use **ad-hoc signatures** for local testing. They have no Apple Developer ID or notarization. macOS may block a downloaded copy. In that case, run from a source checkout you trust or use a Developer ID signed and notarized build. Leave Gatekeeper enabled. See [Electron’s signing guide](https://www.electronjs.org/docs/latest/tutorial/code-signing).

## Run from source on a Mac

Use Node.js 24 for the Mac’s native architecture and Xcode or Command Line Tools with a macOS 13 or newer SDK. In a fresh checkout, confirm that `node -p process.arch` reports the expected architecture. Then run the following commands in the project root.

```sh
npm ci
npm run build:audio
npm start
```

In System Settings, allow the requested screen recording, system audio and microphone permissions for the running app. If macOS asks you to reopen it, do so. Try recording a test window and playing the saved clip before enabling live delivery. To check **Advanced audio → Selected apps**, play sound from two apps and confirm you can isolate one. Protected audio or playback from a separate helper process can remain silent.

## Build on a Mac

Run `npm run dist -- --mac zip --publish never` in the same checkout for a ZIP. Run `npm run dist -- --mac dmg --publish never` for a disk image. The output goes to `release/`. Build on a matching architecture for each release because the FFmpeg dependency installs a binary for the Node.js architecture at `npm ci` time. A ZIP built on a Mac still needs [signing and notarization](https://www.electron.build/v26/docs/mac/) for trusted public distribution.

## Cross-build test ZIPs on Linux

Use a Linux x86-64 checkout on a filesystem with Unix symlinks, executable permissions and hard links. The optional helper requires Node.js 24, Python 3.11 or later, curl and network access to the project’s public dependencies. In WSL, use the Linux filesystem for the checkout and staging directory.

Prepare the [macOS audio helpers](../native/audio/macos/README.md#cross-build) for the target architectures first. The packager reads `native/audio/out/darwin-arm64/framecue-audio` and `native/audio/out/darwin-x64/framecue-audio`. Use the outputs from a matching source revision built with the Apple SDK or cross-compile both with Zig 0.14.1 as shown below. Skip the Zig step if you already have both binaries.

```sh
npm ci
npm run build
python3 native/audio/macos/cross.py --zig /path/to/zig
python3 scripts/macos/build.py
```

The helper builds both architectures. Pass `--arch arm64` or `--arch x64` for one. Use `--output PATH` to choose another folder or `--cache PATH` to reuse verified downloads. It preserves any existing ZIP with the same name.

The helper checks Electron archives against the locked Electron package’s checksums. It replaces the host FFmpeg executable and license files with the matching [ffmpeg-static release](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1) before signing. It verifies pinned SHA-256 digests for these downloads and [rcodesign 0.29.0](https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign%2F0.29.0). Signing is local, with no certificates, Apple account, timestamps or uploads.

The packager installs the selected audio helper before signing and compares its executable sections with the original afterward. The Linux checks cover CPU architecture, Mach-O code hashes, bundle resource manifests, entitlements, app archive headers, relative links, Unix permissions and ZIP integrity. They cannot establish Apple trust or verify capture behavior. On a Mac, expand each archive with Archive Utility. In the folder containing the expanded app, check the bundle before testing on matching hardware.

```sh
codesign --verify --deep --strict --verbose=2 Framecue.app
codesign --display --verbose=2 Framecue.app
file Framecue.app/Contents/MacOS/Framecue Framecue.app/Contents/Resources/media/{ffmpeg,framecue-audio}
```
