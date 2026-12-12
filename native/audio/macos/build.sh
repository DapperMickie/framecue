#!/bin/sh
# Native build using Apple's complete SDK and normal system linker.
set -eu
cd "$(dirname "$0")"
case "${1:-$(uname -m)}" in
  x86_64|x64) machine=x86_64; name=x64 ;;
  arm64) machine=arm64; name=arm64 ;;
  *) echo 'Usage: sh build.sh [arm64|x64]' >&2; exit 2 ;;
esac
out="../out/darwin-$name"
mkdir -p "$out"
tmp="$(mktemp -d)"
trap 'rm -f "$tmp/pcm-test" "$tmp/framecue-audio"; rmdir "$tmp"' EXIT

# Check conversion on the build host, including when targeting the other CPU.
xcrun --sdk macosx clang -std=c11 -O2 -Wall -Werror PCM.test.c -o "$tmp/pcm-test"
"$tmp/pcm-test"

# Check the narrow cross declarations and the actual Apple SDK against the
# same calls and layout assertions. Link only the real SDK version.
set -- -arch "$machine" -mmacosx-version-min=13.0 -fobjc-arc -fblocks -O2 -Wall -Werror
xcrun --sdk macosx clang "$@" -DFRAMECUE_CROSS=1 -fsyntax-only FramecueAudio.m
xcrun --sdk macosx clang "$@" FramecueAudio.m -o "$tmp/framecue-audio" \
  -framework Foundation -framework AppKit -framework ScreenCaptureKit -framework CoreMedia
codesign --force --sign - "$tmp/framecue-audio"
codesign --verify --strict "$tmp/framecue-audio"
install -m 755 "$tmp/framecue-audio" "$out/framecue-audio"
printf 'Built %s/framecue-audio\n' "$out"
