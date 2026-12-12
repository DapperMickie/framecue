# Bring a phone recording into Framecue

The phone records locally. The desktop receives one finished video and opens it for review. Choose the T3 thread on the desktop after transfer.

## Make the video

- **iPhone or iPad.** Open Control Center, press and hold Screen Recording, turn on Microphone and start. Tap the recording indicator to stop. The video appears in Photos. If the control is missing, add it to Control Center. [Apple’s recording guide](https://support.apple.com/en-euro/guide/iphone/iph52f6e1987/27/ios/27) covers microphone access and protected content.
- **Android.** Open Framecue for Android, turn on narration if needed, press **Start recording**, and select what the OS should share. Stop in the app or notification. The MP4 goes to **Movies/Framecue**. Alternatively use [Android’s built-in screen recorder](https://support.google.com/android/answer/9075928?hl=en) in Quick Settings. [Android app details](../mobile/android/README.md).

## Transfer over private Wi-Fi

1. Connect the phone and computer to the same **trusted private network**. On desktop choose **Import → Phone**.
2. Choose the computer’s Wi-Fi or Ethernet address. If there are several, avoid virtual adapters. Click **Show transfer code**. The OS may ask whether to allow local connections.
3. Scan the QR code using the phone camera. Choose a video, tap **Send to desktop**, and leave the browser open until it confirms transfer.
4. The desktop converts the video to a local WebM and opens playback. Check the result, add your instructions, then send it to T3 or copy the prompt. Your original stays on the phone.

![Framecue mobile transfer with a test video selected](screenshots/phone.png)

If your router isolates devices, the browser requires HTTPS, or the firewall prevents the connection, transfer the file using a cable or AirDrop instead. Choose **Import → This computer** to open the result. There is no need to change firewall or browser security settings. A phone browser cannot start a background recording of the whole phone through this page.

## Privacy and limits

- No network receiver runs until you click **Show transfer code**. It listens on the chosen private IPv4 address and a temporary port, accepts one video, and closes on success, cancellation, or five minutes without progress. It does not expose your recordings folder or T3 commands.
- The one-use key lives in the QR URL fragment. Keep the code private. The phone page uses [XChaCha20-Poly1305](https://github.com/paulmillr/noble-ciphers) with a fresh file ID and authenticated block number, length and format. The desktop receives encrypted 1 MiB blocks. The original filename is not sent.
- The page and JavaScript are served using **local HTTP**. An active attacker on that network could replace the page. Only use networks you trust. Use file import for sensitive material or shared networks.
- Select an MP4, MOV or WebM of up to 2 GB. The desktop removes the temporary upload after import or cancellation. If a transfer is interrupted, cancel it on the computer and generate a fresh code.
- A phone recording can include notifications, keyboard suggestions or sensitive app content. Review the saved file before sharing. Sending a prompt to an AI can cause its provider to receive the video.
