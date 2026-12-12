"""Exercise the native helper against an isolated PulseAudio server and two generated signals."""

import contextlib
import json
import math
import os
from pathlib import Path
import secrets
import select
import signal
import struct
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor


ROOT = Path(__file__).resolve().parent
ARCH = {"x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(os.uname().machine)
MIXER = sys.argv[1:] == ["--mixer"]
HELPER = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not MIXER else ROOT.parent / f"out/linux-{ARCH}/framecue-audio"
RATE = 48000


@contextlib.contextmanager
def process(args, **args_for_popen):
    child = subprocess.Popen(args, **args_for_popen)
    try:
        yield child
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        for pipe in (child.stdin, child.stdout, child.stderr):
            if pipe:
                pipe.close()


@contextlib.contextmanager
def server():
    with tempfile.TemporaryDirectory(prefix="framecue-pulse-") as root:
        path = Path(root)
        env = os.environ.copy()
        for key in ("DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"):
            env.pop(key, None)
        env.update(HOME=root, XDG_RUNTIME_DIR=root, XDG_CONFIG_HOME=root,
                   PULSE_SERVER="unix:" + str(path / "native"), PULSE_RUNTIME_PATH=root,
                   PULSE_STATE_PATH=root, PULSE_CLIENTCONFIG=str(path / "client.conf"),
                   PULSE_COOKIE=str(path / "cookie"))
        (path / "client.conf").write_text(f"autospawn = no\ndefault-server = {env['PULSE_SERVER']}\n")
        # -n skips the host startup script. There is no hardware discovery or device module.
        cmd = ["pulseaudio", "-n", "--daemonize=no", "--use-pid-file=no", "--realtime=no",
               "--high-priority=no", "--exit-idle-time=-1", "--log-target=stderr",
               "-L", f"module-native-protocol-unix socket={path / 'native'}",
               "-L", "module-null-sink sink_name=fixture rate=48000 channels=2"]
        if env.get("PULSE_MODULE_PATH"):
            cmd.extend(["--dl-search-path", env["PULSE_MODULE_PATH"]])
        with process(cmd, env=env, stderr=subprocess.PIPE) as daemon:
            for attempt in range(100):
                if daemon.poll() is not None:
                    raise RuntimeError(daemon.stderr.read().decode())
                if (path / "native").is_socket():
                    try:
                        if [s["name"] for s in pulse_list(env, "sinks")] == ["fixture"]:
                            break
                    except subprocess.CalledProcessError:
                        pass
                time.sleep(0.05)
            else:
                raise TimeoutError("Private PulseAudio fixture did not start")
            yield env


def listing(env):
    return json.loads(subprocess.check_output([HELPER, "list"], env=env, timeout=4))


def pulse_list(env, what):
    return json.loads(subprocess.check_output(["pactl", "--format=json", "list", what], env=env, timeout=4))


def sample(hz, t, peak):
    return round(peak * math.sin(2 * math.pi * t * hz / RATE))


@contextlib.contextmanager
def player(env, key, low, high, *, peak=7500, seconds=20, name=None):
    period = b"".join(struct.pack("<hh", sample(low, i, peak), sample(high, i, peak))
                      for i in range(RATE // 10))
    with tempfile.TemporaryFile() as pcm:
        for _ in range(seconds):
            pcm.write(period * 10)
        pcm.seek(0)
        name = name or f'Fixture "{key}"'
        cmd = ["pacat", "--playback", f"--client-name={name}", "--stream-name=generated",
               "--raw", "--format=s16le", "--rate=48000", "--channels=2", "--latency-msec=40",
               "--device=fixture", f"--property=application.id={key}"]
        with process(cmd, env=env, stdin=pcm) as child:
            yield child


@contextlib.contextmanager
def capture(env, *args):
    with process([HELPER, "capture", *args], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                 stderr=subprocess.PIPE, bufsize=0) as child:
        yield child


def ready(child):
    assert select.select([child.stderr], [], [], 5)[0], "READY timed out"
    message = child.stderr.readline()
    assert message == b"READY\n", message


def read_pcm(child, frames):
    deadline = time.monotonic() + 6
    buf = bytearray()
    while len(buf) < frames * 4:
        remaining = max(0, deadline - time.monotonic())
        assert select.select([child.stdout], [], [], remaining)[0], "PCM timed out"
        data = child.stdout.read(frames * 4 - len(buf))
        assert data, child.stderr.read()
        buf.extend(data)
    return list(struct.iter_unpack("<hh", buf))


def amplitude(signal, hz):
    step = math.tau * hz / RATE
    x = sum(v * math.cos(step * t) for t, v in enumerate(signal))
    y = sum(v * math.sin(step * t) for t, v in enumerate(signal))
    return 2 * math.hypot(x, y) / len(signal)


def exercise(env):
    with player(env, "fixture.left", 440, 660), player(env, "fixture.right", 880, 1320) as second:
        for _ in range(50):
            apps = listing(env)
            if len(apps) == 2:
                break
            time.sleep(0.05)
        assert len(apps) == 2, apps
        ids = {app["key"]: app["id"] for app in apps}
        assert all(app["name"] == f'Fixture "{app["key"]}"' for app in apps), apps
        assert "0" in ids.values(), apps
        print("Found both playback streams", ids, flush=True)
        for args in [("4294967295",), ("-1",), ("0x1",), ("937103",),
                     (ids["fixture.left"], "fixture.right")]:
            with capture(env, *args) as child:
                assert child.wait(timeout=3) != 0
                assert child.stdout.read() == b"" and b"READY" not in child.stderr.read()
        with capture(env, ids["fixture.left"], "fixture.left") as a, \
                capture(env, ids["fixture.right"], "fixture.right") as b:
            ready(a)
            ready(b)
            with ThreadPoolExecutor(2) as pool:
                recordings = list(pool.map(lambda p: read_pcm(p, RATE), [a, b]))
            a.stdin.close()
            assert a.wait(timeout=1) == 0
            assert a.stderr.read() == b""
            second.terminate()
            second.wait(timeout=2)
            assert b.wait(timeout=2) != 0
            assert b"READY" not in b.stderr.read()
        tones = [("fixture.left", (440, 660), (880, 1320)),
                 ("fixture.right", (880, 1320), (440, 660))]
        for frames, (key, target, rejected) in zip(recordings, tones):
            for channel, samples in enumerate(zip(*frames[-RATE // 2:])):
                wanted = amplitude(samples, target[channel])
                blocked = amplitude(samples, rejected[channel])
                assert wanted > 3000 and blocked < wanted * 0.01, (key, channel, wanted, blocked)
                print(key, channel, "selected", round(wanted), "other", round(blocked), flush=True)
        with capture(env, ids["fixture.left"]) as child:
            ready(child)
            # Stop reading to fill the pipe. Closing stdin must still stop the helper.
            time.sleep(0.42)
            child.stdin.close()
            assert child.wait(timeout=1) == 0
    print("Audio isolation, invalid targets, stream closure and stdin EOF passed")


def mixer_fixture(env):
    """Keep the private server and tones alive until Playwright closes stdin."""
    token = secrets.token_hex(8)
    programs = [{"name": f"Framecue-{letter}-{token}", "key": f"fixture.{letter.lower()}.{token}",
                 "frequency": hz} for letter, hz in [("A", 710), ("B", 1790)]]
    with contextlib.ExitStack() as processes:
        for app in programs:
            processes.enter_context(player(env, app["key"], app["frequency"], app["frequency"],
                                           peak=16, seconds=180, name=app["name"]))
        for _ in range(60):
            active = {i["properties"].get("application.id") for i in pulse_list(env, "sink-inputs")}
            if active == {app["key"] for app in programs}:
                break
            time.sleep(0.05)
        else:
            raise RuntimeError("The private PulseAudio test tones did not start")
        # Forward just the private connection settings. Chromium keeps its own X11 profile.
        config = {k: env[k] for k in ("PULSE_SERVER", "PULSE_RUNTIME_PATH", "PULSE_STATE_PATH",
                                      "PULSE_CLIENTCONFIG", "PULSE_COOKIE")}
        print(json.dumps({"programs": programs, "env": config}), flush=True)
        select.select([sys.stdin], [], [], 175)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("The tests require Python assertions")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    with server() as private:
        if MIXER:
            mixer_fixture(private)
        else:
            exercise(private)
