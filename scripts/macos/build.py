"""Build separate ad-hoc macOS ZIPs from a Linux x86-64 checkout. See docs/macos.md."""

import argparse
import gzip
import hashlib
import json
import os
import platform
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

sys.dont_write_bytecode = True
from verify import require, verify

ROOT = Path(__file__).resolve().parents[2]
MODULES = ROOT / "node_modules"
GITHUB = "https://github.com"
SIGNER = "apple-codesign-0.29.0-x86_64-unknown-linux-musl"
SIGNER_SHA = "dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002"
FFMPEG_TAG = "b6.1.1"
# GitHub release digests for ffmpeg-static 5.3.0, including the matching notices.
FFMPEG = {
    "arm64": {
        "ffmpeg.gz": "8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa",
        "ffmpeg": "a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584",
        "LICENSE": "cb48bf09a11f5fb576cddb0431c8f5ed0a60157a9ec942adffc13907cbe083f2",
        "README": "05ba4b92c96605434b1aaae3eedf5a2c280c9607bf78ffca9a5b536d9af2dc6a",
    },
    "x64": {
        "ffmpeg.gz": "929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106",
        "ffmpeg": "ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894",
        "LICENSE": "2e1d16c72fd74e12063776371da757322f8b77589386532f4fd8634bde7de1af",
        "README": "e88a0325f8e5b75210355e37341824f074d3cd82def2125be54c914b62848a36",
    },
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fetch(cache, url, expected):
    path = cache / url.rsplit("/", 1)[1]
    if not path.exists():
        with tempfile.NamedTemporaryFile(dir=cache, delete=False) as tmp:
            subprocess.run(["curl", "-q", "-fsSL", "--proto", "=https", "--retry", "2",
                            "--max-time", "300", url], stdout=tmp, check=True)
        require(digest(Path(tmp.name)) == expected, url)
        os.replace(tmp.name, path)
    require(digest(path) == expected, path)
    return path


def install_media(cache, arch, directory):
    base = f"{GITHUB}/eugeneware/ffmpeg-static/releases/download/{FFMPEG_TAG}"
    hashes = FFMPEG[arch]
    archive = fetch(cache, f"{base}/ffmpeg-darwin-{arch}.gz", hashes["ffmpeg.gz"])
    ffmpeg = directory / "ffmpeg"
    with gzip.open(archive, "rb") as src, ffmpeg.open("wb") as target:
        shutil.copyfileobj(src, target)
    require(digest(ffmpeg) == hashes["ffmpeg"], ffmpeg)
    ffmpeg.chmod(0o755)
    for suffix in ("LICENSE", "README"):
        notice = fetch(cache, f"{base}/darwin-{arch}.{suffix}", hashes[suffix])
        target = directory / f"ffmpeg.{suffix}"
        shutil.copyfile(notice, target)
        target.chmod(0o644)


def archive(app, destination):
    # ZIP must retain relative symlinks in every .framework and Unix execute bits.
    with tempfile.NamedTemporaryFile(dir=destination.parent) as tmp:
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=5) as out:
            for path in [app, *sorted(app.rglob("*"))]:
                name = path.relative_to(app.parent).as_posix()
                if path.is_symlink():
                    info = zipfile.ZipInfo(name)
                    info.create_system = 3
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                    out.writestr(info, os.fsencode(os.readlink(path)))
                else:
                    out.write(path, name)
        with zipfile.ZipFile(tmp) as check:
            require(check.testzip() is None, destination)
            for info in check.infolist():
                path = app.parent / info.filename
                mode = info.external_attr >> 16
                require(mode == path.lstat().st_mode, path)
                if stat.S_ISLNK(mode):
                    require(check.read(info) == os.fsencode(os.readlink(path)), path)
        # Publish only a fully verified archive and never overwrite an existing build.
        os.link(tmp.name, destination)
    destination.chmod(0o644)
    print(digest(destination), destination, flush=True)


def build(arch, cache, work, env, destination):
    audio_source = ROOT / "native/audio/out" / f"darwin-{arch}" / "framecue-audio"
    require(audio_source.is_file() and not audio_source.is_symlink(),
            f"build the {arch} macOS audio helper at {audio_source} first")
    electron = MODULES / "electron"
    version = json.loads((electron / "package.json").read_text())["version"]
    name = f"electron-v{version}-darwin-{arch}.zip"
    sha = json.loads((electron / "checksums.json").read_text())[name]
    distribution = fetch(cache, f"{GITHUB}/electron/electron/releases/download/v{version}/{name}", sha)
    output = work / arch
    subprocess.run([MODULES / ".bin/electron-builder", "--mac", "dir", f"--{arch}",
                    "--publish", "never", "--config.mac.identity=null",
                    f"--config.electronDist={distribution}", f"--config.directories.output={output}"],
                   cwd=ROOT, env=env, check=True)
    app, = output.glob("*/Framecue.app")
    media = app / "Contents/Resources/media"
    install_media(cache, arch, media)
    # electron-builder copied the Linux host's helper along with its FFmpeg.
    # Install this target's executable before the recursive ad-hoc signing pass.
    helper = media / "framecue-audio"
    with tempfile.NamedTemporaryFile(dir=media, delete=False) as staged:
        staged.write(audio_source.read_bytes())
    os.replace(staged.name, helper)
    helper.chmod(0o755)
    require(digest(helper) == digest(audio_source), helper)
    entitlements = ROOT / "build/entitlements.mac.plist"
    sign = [work / "rcodesign", "sign", "-C", work / "empty.toml", "--timestamp-url",
            "none", "-e", entitlements]
    for helper in (app / "Contents/Frameworks").glob("*.app"):
        sign.extend(["-e", f"{helper.relative_to(app)}:{entitlements}"])
    subprocess.run([*sign, app], cwd=work, env=env, check=True)
    verify(app, arch, entitlements, audio_source)
    archive(app, destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", choices=("arm64", "x64", "both"), default="both")
    parser.add_argument("--output", type=Path, default=ROOT / "release")
    parser.add_argument("--cache", type=Path, help="Reuse hash-checked downloads here")
    args = parser.parse_args()
    require(sys.platform == "linux" and platform.machine() == "x86_64", "Linux x86-64 host")
    package = json.loads((ROOT / "package.json").read_text())
    ffmpeg = json.loads((MODULES / "ffmpeg-static/package.json").read_text())
    require(ffmpeg["ffmpeg-static"]["binary-release-tag"] == FFMPEG_TAG, "FFmpeg release")
    require((ROOT / package["main"]).is_file(), "npm run build")
    args.output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="framecue-mac-") as directory:
        work = Path(directory)
        cache = args.cache.resolve() if args.cache else work
        cache.mkdir(parents=True, exist_ok=True)
        url = f"{GITHUB}/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0"
        signer = fetch(cache, f"{url}/{SIGNER}.tar.gz", SIGNER_SHA)
        with tarfile.open(signer, "r:gz") as binary:
            (work / "rcodesign").write_bytes(binary.extractfile(f"{SIGNER}/rcodesign").read())
        (work / "rcodesign").chmod(0o755)
        (work / "empty.toml").touch()
        env = {key: os.environ[key] for key in ("HOME", "PATH", "TMPDIR", "XDG_CACHE_HOME",
               "ELECTRON_BUILDER_CACHE", "npm_config_cache") if key in os.environ}
        env.update(CSC_IDENTITY_AUTO_DISCOVERY="false", RAYON_NUM_THREADS="2", GOMAXPROCS="2")
        for arch in (FFMPEG if args.arch == "both" else [args.arch]):
            destination = args.output.resolve() / f"Framecue-{package['version']}-mac-{arch}.zip"
            if destination.exists():
                raise FileExistsError(destination)
            build(arch, cache, work, env, destination)


if __name__ == "__main__":
    main()
