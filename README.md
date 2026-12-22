# Framecue

Framecue is a desktop screen and voice recorder for T3 Code. Leave it running while you work. Press **Ctrl + Shift + F8** once to record and again to choose a destination. Framecue saves the video before it asks where to send it.

[Download Framecue 0.1.7](https://github.com/DapperMickie/framecue/releases/tag/v0.1.7) · [T3 CLI setup](docs/t3.md) · [Build from source](#build-and-test)

![Framecue Studio with source, resolution, microphone and delivery controls](docs/screenshots/studio.png)

## Start on your computer

| Platform | Launch |
| --- | --- |
| Windows x64 | Extract the **entire** [Windows ZIP](https://github.com/DapperMickie/framecue/releases/download/v0.1.7/Framecue-0.1.7-win-x64.zip) and run `Framecue.exe`. This preview is unsigned. |
| macOS 13+ | Download the [Apple Silicon](https://github.com/DapperMickie/framecue/releases/download/v0.1.7/Framecue-0.1.7-mac-arm64.zip) or [Intel](https://github.com/DapperMickie/framecue/releases/download/v0.1.7/Framecue-0.1.7-mac-x64.zip) ZIP. These builds are ad-hoc signed, unnotarized and untested on a Mac. See [Mac setup](docs/macos.md). |
| Linux x64 | Make the [AppImage](https://github.com/DapperMickie/framecue/releases/download/v0.1.7/Framecue-0.1.7-linux-x86_64.AppImage) executable and launch it. If FUSE is unavailable, use `--appimage-extract-and-run`. |
| Android 10+ | Use the [companion test APK](https://github.com/DapperMickie/framecue/releases/download/v0.1.1/Framecue-0.1.0-android-debug.apk) or the built-in screen recorder. [Transfer the resulting MP4](mobile/android/README.md) to the desktop for T3. |
| iPhone and iPad | Use Screen Recording in Control Center, then choose the video in Photos through [phone transfer](docs/phone.md). |

The desktop apps are local test builds. This repository contains the complete source and build instructions. No developer signing credentials are included.

## Try it without recording your screen

Download the [sample walkthrough](https://github.com/DapperMickie/framecue/releases/download/v0.1.1/Example-walkthrough.webm), open **Import → This computer** and choose the file. In this 13-second demo, a narrator asks what happens after a single click on a shopping bag’s plus button. Choose a test project, review the clip and send it, or copy the generated prompt into a local agent. A model that follows the screen and voice should catch the quantity jumping from 2 to 4 around 6.4 seconds. At $48 each, a single increment should have produced 3 items and $144. [Recreate the example](scripts/sample/README.md) with synthetic data.

## Record from your keyboard

1. **Open Framecue once.** The default input is the main display with the system microphone. Change the display or choose a window in **Video source**. Use **Preview source** to check the picture and audio meters. The landscape appears only on standby. Use **Expand preview** for a larger view, then **Esc** to bring back the settings. Grant the OS permissions when prompted. On Wayland, the system picker may ask you to choose the source for each capture.
2. **Work in your project.** With Framecue running, press **Ctrl + Shift + F8**. The recording indicator changes. Windows also shows a small floating timer by default. You can mute narration or pause during a take. The hotkey works with the studio minimized or hidden in the tray.
3. **Press the same keys to stop.** The send window appears. Choose **Last thread** to continue the last conversation you successfully sent a recording to from this T3 profile. Use **Existing thread** for a different conversation. **New thread** lets you select the project, model, effort and model-specific options such as Fast mode. The first send defaults to GPT-6.3 Astra with medium effort and standard speed.
4. **Send or keep the file.** On this computer, click **Send to T3 Code** or press **Ctrl + Enter** (**Cmd + Enter** also works on Mac). On a linked machine, check the hostname and click **Upload to T3 Code**. **Review** opens full playback. **Esc** keeps the recording. **Copy prompt** always uses the local file path.

| Continue a conversation | Start a new one |
| --- | --- |
| ![Quick send to the last thread](docs/screenshots/quick-last.png) | ![Quick send with project, model, effort and fast mode](docs/screenshots/quick-new.png) |

**Start recording** and **Stop recording** in the full studio open the larger review view. Use the timeline, playback speed, volume or full screen to check the moment you want to share. The **Recordings** tab lets you search, replay, rename, reveal or delete local videos.

In **Settings** you can change the shortcut, toggle mini controls and choose whether closing the window keeps the app running in the tray or menu bar. Use **Quit Framecue** there to release the shortcut. Close-to-tray defaults on for Windows and macOS when a tray is available. If you prefer launching directly into the tray, pass `--background` to a packaged executable. Framecue never starts recording on launch.

## Smart Select

During a voice note, press **Ctrl + Shift + F9**. Move over a control to preview its bounds. Click to crop, **Shift-click** to keep some surrounding context with the control outlined, or drag your own area. Scroll down for a larger containing element and up for a smaller one.

In the screenshot editor or video drawing toolbar, choose **Smart**. Choose Box, Arrow, Spotlight, Zoom, Blur, Number or Label, then click to pin. Type your label before clicking. Hold **S** in drawing mode for a temporary outline. Undo, redo and clear work with pinned marks.

During video recording, hold **Ctrl + Shift + F7** for quick highlighting when the shortcut is available. Move over the target and release to dismiss, or click while holding to pin. Press **Esc** if your desktop misses the key release. Display recordings use the recorded monitor. Window, region and scene recordings use the Studio preview.

Selection runs locally. Framecue tries the active window’s accessibility controls on Windows, macOS and Linux X11, then looks for visible edges. The OS may request accessibility permissions. Linux needs Python 3 and AT-SPI for accessible controls. Preview recordings use image detection. If a target is ambiguous, drag instead. Display controls and zoom samples come from when you enter drawing mode. Reopen Draw after the screen changes. Highlights stay at fixed positions. Blur is a visual effect and cannot reliably redact moving information.

The handoff includes timestamps, positions and available control names for up to 256 selections. Video selections describe moments in the recording even after you clear the marks. Screenshot notes reflect saved marks. Review sensitive material before sharing.

## Send a voice note

In the desktop app, press **Ctrl + Shift + F10** to record only your selected microphone. Press it again to save and choose a T3 thread. System and application audio stay off. Screen capture happens only when you request a screenshot. **Ctrl + Shift + F8** starts a screen recording. Use the same shortcut you started with to stop.

In Studio choose **Voice only → Test microphone** to check your input level. Use **Start recording** for the full review workflow. You can change or disable the voice shortcut in **Settings → General**. If the shortcut is unavailable, choose an unused combination.

During a voice note, press **Ctrl + Shift + F9** (or the displayed drawing shortcut) or click **Screenshot**. Drag across the frozen display under your pointer. Drawing tools open automatically. Add arrows, text or freehand marks, then choose **Save** or **Cancel**. The microphone keeps recording. Each saved crop is a separate PNG beside the audio, timed to the shortcut press. Click a marker in Review to jump to that screenshot. Sending the note includes its timestamped screenshots.

Voice notes are saved as **WebM with Opus audio** in the configured recordings folder. The local T3 CLI receives a prompt with the file path. Linked environments receive an audio attachment. Audio support depends on the selected model and its tools. Voice notes are sent only after recording stops and you confirm a destination. Switching to voice clears any live clip setup.

## Automatic preview and mini controls

Turn on **Settings → General → Preview on startup** to see the source when you open Studio. Preview uses the enabled audio inputs. It does not save a recording. Close the preview to release those inputs. On Wayland, select a source in the system picker first.

Enable **Mini controls when recording** to see the active Stop and Draw shortcuts below the timer. Scene recordings also show the registered scene keys. Voice notes show the stop and screenshot shortcuts.

## Record part of a display

Open **Video → Choose screen or window**. Choose **Window(s)** for one or more apps, **Full screen** for an entire display, or **Select frame** to record a rectangle. For a frame, choose the display and drag across the area you want. Release to select or press **Esc** to cancel. Use **Preview source** to check the crop before recording. On Wayland, choices depend on the system picker.

## Compare windows in one recording

The 0.1.7 desktop code starts in **Basic** mode. To show a phone emulator next to a browser, choose **Advanced → Set up scenes** in Studio.

1. Select the emulator first and the browser second. Framecue suggests a scene for each window and a third **Side by side** scene. On systems with a portal picker, add window slots and choose the matching windows in order when capture starts.
2. Select the scene to start on, choose **Cut**, **Fade** or **Slide**, then **Apply scenes**. Preview the layout before recording. You can also customize scenes with **Stacked**, **Inset** or **Grid** layouts. Every selected window must appear in at least one scene.
3. During recording, use the scene buttons or **Ctrl + Shift + 1** through **9** for the first nine scenes. **Ctrl + Shift + Page Up** and **Page Down** with the same modifiers step through the full list. Use the buttons if another app has claimed a shortcut. Changing scenes clears drawings for subsequent frames.

Framecue records a single 16:9 video. Side by side gives a portrait window less width than a landscape window while keeping both visible. All selected windows stay live, so keep them open and unminimized. There is no fixed window count limit. Performance depends on your machine, resolution and frame rate. Framecue remembers the layout after a restart and asks you to assign the windows again.

To let a local T3 agent record a silent walkthrough, switch scenes and mark the video, see [Agent control](docs/agent.md). Agent control is on by default. Installed Windows and macOS builds also start at login by default. Turn either off in **Settings → Agent**. Each recording gets a private session key so agents can work in parallel.

## Draw while recording

In the 0.1.2 desktop build, press **Ctrl + Shift + F9** during a take, or click the pencil in the mini controls or **Draw** in Studio. If F9 is already your recording combination, use **Ctrl + Shift + F10** to draw. The tray also has a drawing command during a take.

| Key | Action |
| --- | --- |
| **P** | Draw freehand with a mouse or pen. |
| **R** / **O** | Drag a rectangle or ellipse. Hold **Shift** for a square or circle. |
| **A** | Drag from the tail of an arrow to its tip. |
| **T** | Click to type a label. **Shift + Enter** adds a line, **Enter** places it, and **Esc** cancels the draft. |
| **Ctrl + Z** / **Ctrl + Shift + Z** | Undo or redo. Use **⌘** on macOS. |
| **C** | Clear all marks. Undo restores them. |
| **H** | Hide or show the tools. Right-click also brings them back. |
| **Esc** / **Done** | Keep the marks in place and return to your app. Reopen Draw to make changes. |

Pick a color and size before drawing or typing. Drag the handle to move the toolbar. On a directly selected display you draw on the desktop itself, so visible tools can appear in the video. Press **H** for an unobstructed view. For windows, scenes and portal captures you draw on the live preview. If recording an entire desktop through a portal, keep the preview on a separate display to avoid capturing it.

The marks become part of the recorded video and live clips as you work. Clearing affects future frames only. Marks stay in the same part of the frame as you scroll and reset for each new recording.

![Drawing tools over a recorded shopping bag with a quantity and total marked for review](docs/screenshots/drawing.png)

## Choose an environment

When your T3 profile has [linked environments](https://t3.codes/docs/remote-access), the send window shows **Environment**. Leave it on **This computer** to use your configured T3 CLI. For a linked machine, select its name and click **Sign in with T3** the first time. Choose that machine’s project and thread, then click **Upload to T3 Code**. This sends the video and its recorded audio as attachments. The shortcut for local sends stays disabled for remote uploads.

Framecue remembers the last successful destination and keeps thread history separate for each machine. Live clips can use the same picker. See [linked environment setup](docs/t3.md#linked-environments) for access and file limits.

<img src="docs/screenshots/quick-environment.png" alt="The Environment picker with a linked Studio Mac selected, its hostname and the upload button" width="460">

## Set the recording mix

Choose **Audio mixer → Advanced**. Turn on the microphone for narration. For desktop sound, choose **All desktop audio** and enable system audio, or choose **Selected apps** and add the programs you want. If one is missing, play sound in it and refresh. Use **Preview source** to check the meters. Adjust each channel from 0% to 200% and click a percentage to restore 100%. The speaker buttons mute individual apps. These changes affect the recording and leave your listening volume alone.

Choose the inputs before starting a take. To change the balance mid-recording, expand the mini controls, open **Advanced** and adjust levels or mutes. The mix is saved for next time. Apps that close or replace their audio stream can drop out of a take. Framecue warns you if a source exits. It never switches to all desktop sound on its own.

![Advanced audio mixing three apps with separate volume controls](docs/screenshots/mixer.png)

App capture uses Windows process loopback on Windows build 20348 or later, PulseAudio or PipeWire-Pulse on Linux, and ScreenCaptureKit on macOS 13+. The Mac helper has been cross-built and needs verification on a Mac. See [audio setup and limitations](docs/capture.md).

## Use your own commands

**Settings → T3 CLI** accepts a command name on PATH or the full path of a trusted launcher. You can edit the arguments for listing, starting and messaging threads, change the T3 profile, and supply a project-list command for a wrapper. **Test CLI** runs the lookup commands. **Save changes** makes them active. In the send window, **View command** shows the launcher and arguments for your current selection before sending.

![T3 CLI settings with editable command templates and command preview](docs/screenshots/cli-settings.png)

**Settings → Advanced** changes the recording folder, recording name prefix, FFmpeg or the app audio helper. Previous recordings stay in their original folder. Select that folder again to see them in the library.

## What T3 receives

For local delivery, open T3 Code on the same computer, sign in to a provider and open the project. Framecue uses the host CLI to send a prompt with the **local video path** and your instructions. For linked environments, the prompt refers to the **attached files** by name. Both prompts ask the agent to inspect the frames and match the narration to the screen. The AI needs file access and video analysis tools. A successful send confirms the T3 message. Look in the thread for the agent’s analysis.

- The project and thread pickers use metadata from the selected environment. An existing thread keeps its own model settings. Threads waiting for an answer are blocked to avoid answering a pending question with a video.
- The model presets reflect the T3 catalog checked during development. The CLI has no live model-list command. Availability depends on your installation and plan. Choose **Project default** to inherit configuration or **Custom provider and model** to enter IDs. The last confirmed new-thread settings are remembered per T3 profile.
- The clipboard fallback works without T3. An agent on another machine will need the actual file. Use **Show in folder** to attach it manually.
- Keep recordings in place while the AI works. The model or its tools may upload files for analysis. Check the screen and audio for private information before sending.

See [T3 setup and troubleshooting](docs/t3.md) for launcher paths, account requirements and the CLI contract.

## Live clips

Select **Set up live clips** in Studio, choose a thread and a 30-second, 1-minute or 2-minute interval, then enable it for the next take. The first finished clip starts or continues that conversation. Following clips go to the same thread while recording. **Stop** finalizes the last clip and keeps a complete local recording. **Stop live sharing** leaves local recording running.

Each clip is a separate T3 turn and can consume provider usage. Keyframes, encoding, upload speed and the agent queue affect latency. There is no continuous low-latency connection to the model. The regular record-and-review flow sends no media until you choose **Send** or **Upload**.

## Inputs and files

- Capture one display or a window at up to native resolution, with 15, 24, 30 or 60 fps requested. Hardware, source activity and platform support determine actual output.
- Microphone and available desktop sound are mixed into a single track. System audio can include **every** app. It is off by default. Linux users can select an available monitor input in the microphone menu. macOS may require separate screen, system audio and microphone permissions. See [capture details](docs/capture.md).
- Files live under **Videos/Framecue**, or **Movies/Framecue** on most Macs. Framecue splits large videos at keyframes and keeps the original. The target is 500 MB per file for local paths and 50 MB for uploads. See [storage and recovery](docs/library.md).
- **Import** opens local MP4, MOV or WebM files up to 2 GB. **Import → Phone** opens a one-use QR transfer on a selected private network. Both lead to review before any T3 message. See [phone transfer](docs/phone.md) and [video conversion](docs/import-video.md).

## Build and test

Use Node.js 24 and npm on the target operating system. Start in the repository root.

```sh
npm ci
npm run build:audio
npm start
```

| Command | What it does |
| --- | --- |
| `npm run build:audio` | Compile the native per-app capture helper for the host |
| `npm run typecheck` | TypeScript checks for the app and tests |
| `npm test` | Unit and integration tests using synthetic media, temporary directories and a fake T3 host |
| `npm run test:e2e` | Build and exercise Electron with an isolated user profile, animated test window and generated audio |
| `npm run check` | All three checks above |
| `npm run pack` | Build an unpacked app for the current host |
| `npm run dist` | Build a Windows ZIP, macOS DMG or Linux AppImage for the current host |

For per-app audio and packaging, see the build requirements for [Windows](native/audio/windows/README.md), [Linux](native/audio/linux/README.md) or [Mac](native/audio/macos/README.md). Without native build tools, skip `npm run build:audio` to run the studio with its ordinary audio inputs.

The desktop tests need a graphical session, or Xvfb on Linux. No browser server, API key, real microphone, or live T3 conversation is required. Set `FRAMECUE_NATIVE=1` on Windows to exercise native capture of only the test pattern. Set `FRAMECUE_EXECUTABLE` to the packaged executable to test a built desktop app. `FRAMECUE_SCREENSHOTS=1` saves test screenshots in `artifacts/`. For a separate two-program test, build the test sources as described in the platform notes, set `FRAMECUE_NATIVE_AUDIO=1` and run `npx playwright test tests/native-mix.e2e.ts` on Windows or Linux. The Windows test plays very quiet test tones on your default device. Linux uses a private virtual sink. The [Android app](mobile/android/README.md) has its own Gradle build.

FFmpeg is a separate executable bundled for the target platform. Install dependencies fresh on each architecture. Its build-specific license and source information are included in the packaged `resources/media` folder. For Mac cross-builds see [the verified build procedure](docs/macos.md).
