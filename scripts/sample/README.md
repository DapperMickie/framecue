# Reproduce the narrated walkthrough

On Windows with Node 22.18 or newer, installed project dependencies and a local English Windows speech voice, run these commands from the project root.

```sh
npm run build
node scripts/sample/record.ts
```

The script launches Framecue through Playwright with a disposable profile. Its only video source is a hidden Electron window containing the sample shopping bag. Its microphone input comes from offline Windows speech synthesis. The T3 launcher and clipboard are isolated test doubles.

One click on the plus button incorrectly increases the quantity by two. The narration asks the viewer to explain the change and propose a fix. The script compares the original speech to the recorded audio and checks when the quantity changed. It saves the verified recording to **release/Example-walkthrough.webm**. The ready-to-copy prompt, a timing report and two review frames are in **artifacts/sample/**. The prompt contains the recording's absolute path, so regenerate it after moving the project.
