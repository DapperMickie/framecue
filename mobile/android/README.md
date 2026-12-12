# Framecue for Android

The Android companion records a screen or app and optional microphone narration on Android 10 or later. It has no network permission. It saves H.264 MP4 video in **Movies / Framecue** and adds a mono AAC track when the microphone is enabled.

## Capture and send

1. Enable **Microphone** if you want to narrate. Tap **Start recording**, allow the requested permissions and choose what Android may capture. Keep the phone in the same orientation during the clip.
2. Switch to the app you want to show. Use **Stop & save** in the recording notification or return to Framecue and tap it there. If notifications are disabled, the in-app button still works. Android's system stop control also ends the recording.
3. Play the clip and optionally enter a question. **Share video & prompt** opens the Android share sheet. Receiving apps may ignore the text. **Copy prompt** lets you paste it separately.
4. To choose a T3 Code thread on your computer, open the desktop phone import, scan its one-use QR code with the phone camera and use the mobile browser to select the saved MP4. You can also move the MP4 over USB and import it on the desktop.

Only the latest clip is listed in the app. Older clips remain in Movies / Framecue until you delete them. The Android app doesn't connect to T3 Code or stream live chunks. When you share, the receiving app or AI provider may transfer the file off your device.

## Build

Open this directory in Android Studio or use JDK 17 or 21 with Android SDK Platform 35 and Build Tools 35.0.0. Point `ANDROID_HOME` at that SDK, or set `sdk.dir` in your own `local.properties`. SDK installation is disabled during the build.

```sh
sh ./gradlew :app:assembleDebug :app:testDebugUnitTest :app:lintDebug
```

In PowerShell use `.\gradlew.bat` for the same tasks. The debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`. It's signed with a local debug key for testing. A release needs your own signing and device checks.

## Capture limits

- Each session needs a new [Android screen sharing grant](https://developer.android.com/media/grow/media-projection). On Android 14 and later the system may offer a single app or the entire screen. Locking the phone, system controls, interruptions or a revoked grant can end the recording. Secure content may appear black.
- The output uses a fixed canvas with a long edge of up to 1920 pixels and a 30 fps target. Rotation or app sharing can add black bars. App playback audio is excluded.
- The recorder stops as the MP4 approaches 470 MB to leave room below the video tool's file limit. Very short or interrupted recordings may have no playable frames. In that case the incomplete video is discarded.

## Device checks before distribution

Record a quiet screen-only clip, then a clip with narration. Test cancelling the system prompt, declining microphone access, the notification action, the in-app stop button and the Android system stop control. Check playback, orientation, the saved path, a video share and the desktop QR import. Repeat with single-app capture on Android 14 or newer.
