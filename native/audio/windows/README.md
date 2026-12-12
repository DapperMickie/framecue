# Windows application audio

This local helper captures a selected application's rendered sound using [Microsoft's process loopback API](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/). It runs on x64 Windows build 20348 or later, including Windows 11. Keep app capture disabled on earlier versions. A failed activation never switches to full desktop audio.

## Build

Use Visual Studio 2019 or newer with the MSVC x64 tools and Windows SDK 10.0.19041.0 or newer. From the project root run the following command.

~~~powershell
powershell.exe -NoProfile -File native/audio/windows/build.ps1
~~~

The script uses the installed Visual Studio toolchain, statically links the C++ runtime, and writes **native/audio/out/win32-x64/framecue-audio.exe**. Deploy the executable outside the Electron ASAR archive.

## Process interface

- **list** writes a single UTF-8 JSON array to standard output. Each row has an **id** containing the process ID as a positive decimal string, a **name** from its executable's version resource or filename, and a **key** containing its lowercase executable filename including the extension. The key is stable across launches of that program. Enumeration checks [render sessions](https://learn.microsoft.com/en-us/windows/win32/api/audiopolicy/nf-audiopolicy-iaudiosessionmanager2-getsessionenumerator) on active Windows playback endpoints. It never opens a capture stream.
- **capture PID [key]** takes the selected PID and optionally the executable key as separate arguments. Always pass the key from the most recent list when available. It is checked against the live process before activation. A mismatched key fails without audio. Keep standard input connected to an open pipe.
- Once the capture stream starts, stderr emits the six bytes **READY** followed by LF. Stdout carries only 48,000 Hz signed 16-bit little-endian PCM. Each frame consists of a left sample and a right sample, four bytes total. Pipe reads can split frames. Drain stdout continuously and retain any incomplete frame between reads.
- End stdin or close the stdout reader to stop. If the selected root process exits, capture stops with a nonzero exit status. Errors use stderr. Refresh the program list and match the executable key to a live PID before reconnecting.

## Selection and limits

A program generally appears after it has started audio playback. Inactive sessions can remain available while paused. A silent program produces no useful audio. Recording never adjusts Windows per-app levels or the output route. Apply gains to the PCM in the recorder.

A browser's same-executable audio helpers are grouped under their live parent. Windows captures the chosen root and its descendants, which can include several tabs or documents. Separate roots sharing one executable can appear with distinct IDs and equal keys. A mixer can combine them into one channel. An application that renders through an unrelated host may appear under that host's name. Identical filenames can belong to different installations.

The list excludes other Windows login sessions, inaccessible processes, system notification sessions and broad shell or audio service hosts. Protected content, unsupported drivers and sessions that bypass the Windows audio engine may yield silence or an activation error.

## Explicit verification

With Node 22.18+ and project dependencies installed, run the following commands. These tests are separate from regular unit tests and use the current default playback device at its existing volume. Two very quiet synthetic tones, approximately −66 dBFS peak, may be faintly audible.

~~~powershell
powershell.exe -NoProfile -File native/audio/windows/build.ps1 -Verify
node native/audio/windows/tests/verify-pair.mjs
~~~

The first test captures only its own child processes and checks channel isolation, identity validation, clean pipe disconnects, a blocked writer, program exit and a WebM/Opus round trip. The second matches the randomized executable keys provided by **tests/fixtures/native-audio.ts** against the helper's listing and verifies cleanup. The fixture closes on request or after roughly three minutes. The test-tone executable stays in **native/audio/windows/.tools** and is excluded from distribution.
