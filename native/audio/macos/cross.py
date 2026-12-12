"""Build the macOS 13+ audio helper without a local Apple SDK. Requires Zig 0.14.1."""

import argparse
import os
from pathlib import Path
import struct
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
TARGETS = {"arm64": ("aarch64", 0x0100000C), "x64": ("x86_64", 0x01000007)}
FRAMEWORKS = {
    # Install name, export names. Only the public APIs called by this program
    # are declared. All implementations come from macOS at launch.
    "/usr/lib/libobjc.A.dylib": [
        "_OBJC_CLASS_$_NSObject", "_OBJC_METACLASS_$_NSObject", "__objc_empty_cache",
        "_objc_alloc", "_objc_autoreleasePoolPop", "_objc_autoreleasePoolPush",
        "_objc_msgSend", "_objc_release", "_objc_retain", "_objc_retainAutoreleasedReturnValue",
    ],
    "CoreFoundation/A": ["___CFConstantStringClassReference"],
    "Foundation/C": [
        "_OBJC_CLASS_$_" + name
        for name in ("NSArray", "NSDictionary", "NSJSONSerialization", "NSMutableArray", "NSString")
    ],
    "AppKit/C": ["_OBJC_CLASS_$_NSRunningApplication", "_OBJC_CLASS_$_NSWorkspace"],
    "CoreMedia/A": [
        "_CMAudioFormatDescriptionGetStreamBasicDescription",
        "_CMSampleBufferCopyPCMDataIntoAudioBufferList",
        "_CMSampleBufferGetFormatDescription", "_CMSampleBufferGetNumSamples",
    ],
    "ScreenCaptureKit/A": [
        "_OBJC_CLASS_$_" + name
        for name in ("SCContentFilter", "SCShareableContent", "SCStream", "SCStreamConfiguration")
    ],
}


def install_name(key):
    if key.startswith("/"):
        return key
    name, version = key.split("/")
    return f"/System/Library/Frameworks/{name}.framework/Versions/{version}/{name}"


def make_stubs(folder):
    stubs = []
    for key, names in FRAMEWORKS.items():
        path = folder / (key.rsplit("/", 1)[-1] if key.startswith("/") else key.split("/")[0])
        path = path.with_suffix(".tbd")
        target = "[ arm64-macos, x86_64-macos ]"
        path.write_text(
            "--- !tapi-tbd\n"
            "tbd-version: 4\n"
            f"targets: {target}\n"
            f"install-name: '{install_name(key)}'\n"
            "exports:\n"
            f"  - targets: {target}\n"
            f"    symbols: [ {', '.join(names)} ]\n"
            "...\n",
            encoding="ascii",
        )
        stubs.append(path)
    return stubs


def validate(executable, cpu):
    """Check thin Mach-O executable headers, install names and minimum OS."""
    data = executable.read_bytes()
    magic, machine, _, kind, count = struct.unpack_from("<5I", data)
    if (magic, machine, kind) != (0xFEEDFACF, cpu, 2):
        raise ValueError(f"{executable} has an unexpected Mach-O header")
    libraries = set()
    minimum = None
    pos = 32
    for _ in range(count):
        command, size = struct.unpack_from("<II", data, pos)
        if command == 0xC:  # LC_LOAD_DYLIB
            offset = struct.unpack_from("<I", data, pos + 8)[0]
            libraries.add(data[pos + offset:pos + size].split(b"\0", 1)[0].decode("ascii"))
        if command == 0x32:  # LC_BUILD_VERSION
            platform, minimum = struct.unpack_from("<II", data, pos + 8)
            if platform != 1:
                raise ValueError("Expected macOS")
        pos += size
    expected = {install_name(key) for key in FRAMEWORKS} | {"/usr/lib/libSystem.B.dylib"}
    if libraries != expected or minimum != (13 << 16):
        raise ValueError(f"Unexpected dependencies or deployment target: {libraries}, {minimum}")
    if b"initWithDisplay:includingApplications:exceptingWindows:" not in data:
        raise ValueError("Missing application allow-list selector")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zig", default=os.environ.get("ZIG", "zig"))
    parser.add_argument("--arch", choices=TARGETS)
    args = parser.parse_args()
    version = subprocess.check_output([args.zig, "version"], text=True).strip()
    if version != "0.14.1":
        raise RuntimeError(f"Expected Zig 0.14.1, got {version}")
    with tempfile.TemporaryDirectory() as temp:
        directory = Path(temp)
        stubs = make_stubs(directory)
        for arch, (target, cpu) in TARGETS.items():
            if args.arch and arch != args.arch:
                continue
            command = [args.zig, "cc", "-target", target + "-macos.13.0"]
            obj = directory / "FramecueAudio.o"
            binary = directory / "framecue-audio"
            # Disable Zig's default debug info so Mach-O STABS omit local source and object paths.
            subprocess.run(command + [
                "-DFRAMECUE_CROSS=1", "-fobjc-arc", "-fblocks", "-O2", "-g0", "-Wall", "-Werror",
                "-c", ROOT / "FramecueAudio.m", "-o", obj,
            ], check=True)
            # Leave room for the package signer's LC_CODE_SIGNATURE on Intel.
            padding = ["-Wl,-headerpad,0x1000"] if arch == "x64" else []
            subprocess.run(command + [obj, *stubs, *padding, "-o", binary], check=True)
            validate(binary, cpu)
            dest = ROOT.parent / "out" / ("darwin-" + arch) / "framecue-audio"
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(binary.read_bytes())
            dest.chmod(0o755)
            print(f"Verified {arch}: {dest}")


if __name__ == "__main__":
    main()
