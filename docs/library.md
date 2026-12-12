# Local recordings

Framecue saves recordings in the **Framecue** subfolder of your system video folder. On macOS that is usually **Movies**. Choose **Settings → Advanced → Recordings folder** to switch libraries. On disk, old recordings remain where they are. Switch back to their original folder to list them again. If you leave this setting blank, `FRAMECUE_RECORDINGS` can supply an absolute directory path when you launch the app. Use a private folder with enough free space for the recording and a working copy.

**Recording name prefix** changes the beginning of new filenames and new walkthrough titles. Use up to 48 letters A–Z, digits, spaces, underscores or hyphens. Each recording keeps a unique suffix and a permanent filename. Renaming a recording in Framecue changes its title while keeping links to the video intact. Keep the files in place until the agent has finished using them. The agent may upload a video for analysis. See [Sending a recording to T3 Code](t3.md) for what the prompt includes.

| What the folder contains  | Purpose                                                                 |
| ------------------------- | ----------------------------------------------------------------------- |
| `Framecue-<id>.webm`      | Complete recording for playback and sharing                             |
| `.framecue/<id>.json`     | Title, source name, capture settings, date, duration and recovery notes |
| `.framecue/<id>.partial`  | Incoming WebM bytes, written in order as you record                     |
| `.framecue/<id>.indexing` | Temporary file while FFmpeg adds duration and seeking information       |
| `.framecue/<id>.parts/`   | Smaller videos prepared for a large recording                           |
| `.framecue/<id>.uploads/` | Smaller attachments prepared for a linked environment                   |
| `live/<id>/`              | Clips produced when you opt into live delivery                          |

## Large recordings

[OpenAI documents a 512 MB per-video limit for Video Understanding](https://help.openai.com/en/articles/20001708-analyze-uploaded-videos-with-video-understanding). When you send or copy a prompt for a recording over 500,000,000 bytes, Framecue uses FFmpeg to split it at video keyframes. This copies the compressed streams and preserves the full recording. The prompt lists the parts in playback order. Each part starts its own timeline.

For [linked environments](t3.md#linked-environments), Framecue prepares attachments up to 50,000,000 bytes each in a separate folder. Previously shared local paths stay valid.

Framecue checks the size of every part and reuses completed parts on subsequent sends. Splitting needs extra disk space. If it fails, you can still review the full video in the library. Deleting a recording in the app removes its local video, metadata and associated parts. It cannot revoke messages or files already sent to a provider.

## After an interruption

Restart Framecue to recover any unfinished capture that reached disk. Check the end of the video before sharing. An interruption can lose the last frames, and a recording that stopped before its first usable chunk may be empty. Recovery never sends a prompt.

If FFmpeg cannot rebuild the index, Framecue keeps the original WebM and warns that playback or seeking may be limited. If there was a disk or permissions error, free space or restore write access and reopen the app. Keep the `.framecue` folder when backing up the library, including any unfinished files.
