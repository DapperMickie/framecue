# Record a walkthrough from a local agent

Framecue 0.1.3 includes a standalone [Node CLI](../scripts/framecue.mjs). A local T3 Code agent can use it to record a window, mark the relevant detail and return a playable file. The agent needs its own tools to interact with the app being demonstrated.

## Enable for this session

1. Open Framecue on the same computer and user account as the agent. In **Settings → Agent**, turn on **Allow agent control**. It starts off each time Framecue launches. Copy the status command, then close Settings. Stop any preview and turn off live delivery before starting a take.
2. With Node.js 24, run the copied command and replace `status` with each action below. The examples use the script path from the repository root. For a custom Framecue user data directory, put `--profile "<directory>"` before the command.
3. Check `windows` for the intended title. If two titles match, use the current window ID. Window lists may contain private titles.

```sh
node scripts/framecue.mjs status
node scripts/framecue.mjs windows
node scripts/framecue.mjs start --window "Checkout demo"
node scripts/framecue.mjs box 0.60 0.30 0.85 0.45
node scripts/framecue.mjs point 0.72 0.37 "Quantity changed twice"
```

Replace `Checkout demo` with an exact title or ID. Leave the marks visible for a moment, then finish the recording.

```sh
node scripts/framecue.mjs clear
node scripts/framecue.mjs stop
```

Read `path` and `durationMs` from the JSON returned by `stop`. Open that path in a video player or use **Recordings** in Framecue. The recording stays local until you choose to share it. Commands return JSON on stdout. Errors return JSON on stderr with a nonzero exit code. Wait for each command to finish before issuing another.

## Example request for T3 Code

First [set up scenes](../README.md#compare-windows-in-one-recording) with the emulator as scene 1, the browser as scene 2 and the comparison as scene 3. Give your agent the path to the script and a request like this.

> Use the Framecue CLI to record my configured scenes. Start with `start` and no window override. Run `scene 1 cut`, demonstrate the cart on mobile, then `scene 2 fade` and repeat in the browser. Run `scene 3 slide`, point to the inconsistent total and hold the comparison for two seconds. Stop your recording even if the demo fails. Return the local playback path and duration. Do not send or upload the video.

## Controls

| Command | Effect |
| --- | --- |
| `status`, `windows` | Read recorder state or list available windows. |
| `start` | Use the selected window or the applied Advanced scenes. |
| `start --window "<title or ID>"` | Record one specific window for this take. |
| `scene <number> [cut\|fade\|slide]` | Switch by scene position, starting at 1. Omit the transition to use the current setting. |
| `point x y [label]`, `text x y "label"` | Mark a location or add text. Labels can contain up to 512 characters. |
| `box x y x2 y2`, `circle x y x2 y2` | Supply opposite corners of the rectangle or ellipse's bounding box. |
| `arrow x y x2 y2` | Draw from the first point to the second. |
| `clear`, `stop` | Remove marks from future frames or finish the agent's take. |

Coordinates refer to the **whole recorded frame**, including any padding around windows. Divide the pixel position by the output width and height from `start`. For example, pixel (480, 540) on a 1920 × 1080 recording becomes `0.25 0.5`. The top left is `0 0` and the bottom right is `1 1`. Reposition marks after each scene change.

## Privacy

Agent control is limited to local windows. Full displays and system portal pickers aren't available. On Linux, use an X11 session. Agent recordings have no microphone, system audio, live sharing or automatic T3 delivery. The CLI can only stop recordings started through agent control.

Any local process that can read the session file in your Framecue profile can use these commands while control is enabled. Keep `agent-endpoint.json` private. The CLI connects through a Windows named pipe or Unix socket. Turn off **Allow agent control** when finished.
