"""Check Framecue's ad-hoc bundles on Linux. Native codesign is still required on macOS."""

import hashlib
import json
import mmap
import os
import plistlib
from struct import unpack_from


def require(condition, subject):
    if not condition:
        raise ValueError(f"Failed integrity check for {subject}")


def check_mach(path, arch, bundle, entitlements):
    """Recompute the page and special-slot hashes of a thin Mach-O CodeDirectory."""
    with path.open("rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        cpu = {"arm64": 0x0100000C, "x64": 0x01000007}[arch]
        require(unpack_from("<II", data) == (0xFEEDFACF, cpu), path)
        offset, signature = 32, None
        for _ in range(unpack_from("<I", data, 16)[0]):
            command, size = unpack_from("<II", data, offset)
            if command == 0x1D:  # LC_CODE_SIGNATURE
                signature = unpack_from("<I", data, offset + 8)[0]
            offset += size
        require(signature and unpack_from(">I", data, signature)[0] == 0xFADE0CC0, path)
        blobs = {}
        for i in range(unpack_from(">I", data, signature + 8)[0]):
            slot, start = unpack_from(">II", data, signature + 12 + i * 8)
            start += signature
            length = unpack_from(">I", data, start + 4)[0]
            blobs[slot] = data[start:start + length]
        directory = blobs[0]
        magic, _, _, flags, hashes, identifier, special, pages, limit = unpack_from(">9I", directory)
        width, kind, _, shift = unpack_from("4B", directory, 36)
        require(magic == 0xFADE0C02 and flags & 2 and kind == 2 and width == 32, path)
        require(0 < shift <= 16 and limit == signature, path)
        page = 1 << shift
        require(pages == (limit + page - 1) // page, path)
        for i in range(pages):
            start = hashes + i * width
            digest = hashlib.sha256(data[i * page:min((i + 1) * page, limit)]).digest()
            require(directory[start:start + width] == digest, f"{path} page {i}")
        if bundle:
            info, resources = bundle
            blobs[1], blobs[3] = info.read_bytes(), resources.read_bytes()
            expected = plistlib.loads(blobs[1])["CFBundleIdentifier"]
            require(directory[identifier:].split(b"\0", 1)[0].decode() == expected, path)
            if info.parent.name == "Contents":
                require(plistlib.loads(blobs[5][8:]) == entitlements, info)
            require(special >= 3, path)
        for i in range(1, special + 1):
            start = hashes - i * width
            digest = hashlib.sha256(blobs[i]).digest() if i in blobs else bytes(width)
            require(directory[start:start + width] == digest, f"{path} slot {i}")
        return hashlib.sha256(directory).digest()[:20]


def text_sections(path):
    """Signing changes the Mach-O header and signature. Compare the program sections."""
    data = path.read_bytes()
    require(unpack_from("<I", data)[0] == 0xFEEDFACF, path)
    parts = {}
    offset = 32
    for _ in range(unpack_from("<I", data, 16)[0]):
        command, size = unpack_from("<II", data, offset)
        if command == 0x19 and data[offset + 8:offset + 24].rstrip(b"\0") == b"__TEXT":
            for i in range(unpack_from("<I", data, offset + 64)[0]):
                section = offset + 72 + 80 * i
                name = data[section:section + 16].rstrip(b"\0")
                length, start = unpack_from("<QI", data, section + 40)
                require(start + length <= len(data), path)
                parts[name] = hashlib.sha256(data[start:start + length]).digest()
        offset += size
    require(b"__text" in parts, path)
    return parts


def verify(app, arch, entitlements_file, audio_source):
    """Validate code, nested resource seals, symlinks, app metadata and ASAR headers."""
    app = app.resolve()
    contents = app / "Contents"
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    require(info["CFBundleIdentifier"] == "studio.framecue.desktop", app)
    require(info["CFBundleExecutable"] == "Framecue", app)
    for key in ("NSMicrophoneUsageDescription", "NSAudioCaptureUsageDescription",
                "NSScreenCaptureUsageDescription"):
        require(info[key].strip(), key)
    for name, seal in info["ElectronAsarIntegrity"].items():
        with (contents / name).open("rb") as stream:
            length = unpack_from("<I", stream.read(16), 12)[0]
            header = stream.read(length)
        require(hashlib.sha256(header).hexdigest() == seal["hash"], name)
        if name == "Resources/app.asar":
            files = json.loads(header)["files"]["dist"]["files"]
            require("index.cjs" in files["main"]["files"], name)
            require("index.html" in files["renderer"]["files"], name)
    require("Resources/app.asar" in info["ElectronAsarIntegrity"], app)
    entitlements = plistlib.loads(entitlements_file.read_bytes())
    bundles, executables = {}, {}
    for root in [app, *contents.rglob("*.app"), *contents.rglob("*.framework")]:
        if root.suffix == ".app":
            base = root / "Contents"
            plist, directory = base / "Info.plist", base / "MacOS"
        else:
            base = (root / "Versions/Current").resolve(strict=True)
            plist, directory = base / "Resources/Info.plist", base
        binary = directory / plistlib.loads(plist.read_bytes())["CFBundleExecutable"]
        bundles[root] = binary
        executables[binary] = (plist, base / "_CodeSignature/CodeResources")
    signed = {}
    for path in contents.rglob("*"):
        if path.is_symlink():
            require(not os.path.isabs(os.readlink(path)), path)
            require(path.resolve(strict=True).is_relative_to(app), path)
        elif path.is_file() and path.stat().st_mode & 0o111:
            signed[path] = check_mach(path, arch, executables.get(path), entitlements)
    require(executables.keys() <= signed.keys(), app)
    require(contents / "Resources/media/ffmpeg" in signed, app)
    audio = contents / "Resources/media/framecue-audio"
    require(audio in signed and text_sections(audio) == text_sections(audio_source), audio)
    for _, manifest in executables.values():
        resources = plistlib.loads(manifest.read_bytes())["files2"]
        for name, seal in resources.items():
            path = manifest.parent.parent / name
            if "cdhash" in seal:
                require(signed[bundles.get(path, path)] == seal["cdhash"], path)
            elif "symlink" in seal:
                require(os.readlink(path) == seal["symlink"], path)
            else:
                with path.open("rb") as stream:
                    require(hashlib.file_digest(stream, "sha256").digest() == seal["hash2"], path)
    print(f"{arch} verified {len(signed)} Mach-O files and {len(bundles)} bundle manifests")
