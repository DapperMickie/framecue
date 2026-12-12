#!/bin/sh
set -eu
cd "$(dirname "$0")"
case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) printf '%s\n' 'Unsupported Linux CPU architecture.' >&2; exit 1 ;;
esac
target="${1:-../out/linux-$arch/framecue-audio}"
mkdir -p "$(dirname "$target")"
if ! pkg-config --exists libpulse; then
    printf '%s\n' 'Install the PulseAudio development headers and pkg-config to build framecue-audio.' >&2
    exit 1
fi
# shellcheck disable=SC2046
"${CC:-cc}" -std=c11 -O2 -Wall -Wextra -Wpedantic -Werror \
    -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -pie -Wl,-z,relro,-z,now -s \
    framecue-audio.c -o "$target" $(pkg-config --cflags --libs libpulse)
chmod 755 "$target"
