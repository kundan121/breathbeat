# Breathbeat

**A hands-free rhythm game you play with your breathing.**

A webcam and the [Presage SmartSpectra SDK](https://github.com/Presage-Security/SmartSpectra) follow the rise and fall of your chest. Long "breathe in" and "breathe out" bars scroll towards you, like notes in a rhythm game. Breathe the right way through each bar to score. Blinks and smiles can add bonus accents. After one button press to start the camera, you don't need your hands: songs, menus and the end of the session can all be chosen by breathing.

Breathbeat is a game. It is not a medical device, and it does not measure, diagnose or treat anything.

> Entry for the DEV.to Presage SmartSpectra SDK Challenge, Round Two.

---

## What you need

- **Windows 10 or 11, x64.** This is what Breathbeat was built and tested on. The SDK also supports macOS (Apple Silicon) and Linux x64, but Breathbeat hasn't been tested there.
- **A USB webcam that does 30 fps**, on a stand or monitor clip, with your face and shoulders in view. A Logitech C920 is the model Presage lists as tested. A budget 720p UVC webcam also worked.
- **Even light in front of you.** In a dim room, many webcams drop to about 17 fps, and the SDK stops below about 25 fps. Breathbeat checks the light before you play.
- **Node.js 20 or newer** and npm.
- **A Presage API key.** Register free at <https://physiology.presagetech.com>.
- **Internet access.** The SDK checks the key and loads its models online.

## Set up and run (Windows, PowerShell)

```powershell
git clone <this repo> breathbeat
cd breathbeat
npm install
npx install-electron      # downloads the Electron binary if npm skipped it (npm 11 skips install scripts)
```

Set your API key **as an environment variable in this window only**. Never put it in a file in this folder:

```powershell
$env:PRESAGE_API_KEY = Read-Host 'Presage API key'
npm start
```

`SMARTSPECTRA_API_KEY` works too. The key is read by the main process at run time and passed to the SDK. It is never written to disk, bundled or logged.

If you start it from a VS Code terminal and Electron opens as plain Node, clear that variable first: `Remove-Item Env:ELECTRON_RUN_AS_NODE`.

### Try the UI without a camera or key

```powershell
npm run simulate
```

This feeds the game a synthetic breathing signal. A large orange **SIMULATED SIGNAL** banner shows the whole time, and the camera stays off. Use it to look around the screens, not to judge the real tracking.

## How to play

1. **Consent screen.** Read what happens with the camera and the data, then press **Start the camera**. A red **Camera ON** badge shows from then on.
2. **Light check.** About 5 seconds. If it's too dark, add light in front of you. It checks again by itself.
3. **Getting ready.** Sit back so your face and shoulders are in view, and keep still.
4. **Warm-up.** Breathe in while the circle grows and out while it shrinks: two slow breaths. This calibrates the game to you. Depending on the session, the SDK's chest trace may go *up* or *down* when you breathe in, so the game learns that every time.
5. **Pick a song.** The highlight moves by itself. **Take one long, slow breath in** (about 2.5 s) to choose. Enter, Space, a click or any switch also works. If you do nothing, the next song starts after 30 s.
6. **Play.** Cyan bars mean breathe in, amber bars mean breathe out. The marker on the dashed line is your breath. It shows ✓ in green while you're going the right way. Each bar scores Perfect, Great, Good or Miss, with partial credit. ◉ BLINK and ☺ SMILE circles are optional bonus accents.
7. **Results.** Stars, score and combo. You go back to the song list after 20 s.

Press **Esc** or **End session** at any time to turn the camera off.

## How it uses the SmartSpectra SDK

| Signal (SDK) | How Breathbeat uses it |
|---|---|
| **Upper-chest breathing trace** (`breathing.upperTrace`, ~30 Hz) | The main input. A least-squares slope over the last 0.6 s, corrected for polarity and scaled to your warm-up, gives "breathing in", "breathing out" or "not sure". Each long note is scored on the share of readings going the right way. |
| **Blink** (`face.blinking`) | Bonus accents only, with a wide window. The in-game Accent check centres the window on your own timing. |
| **Expression, "happy" score** (`face.expression`) | Smile accents, **off by default**. Turned on only if the Accent check shows smiles register reliably for you. A held smile counts once (hysteresis). |
| **Talking** (`face.talking`) | Optional: pause the song while you talk. |
| **Face landmarks** (`face.landmarks`) | Drawn as dots instead of showing your camera image. |
| **Validation status and processing status** | Pause the song with a plain-English hint (for example, "Sit back a little so your shoulders are in view"). |

**Why long notes only.** Before building, we measured the SDK's breathing trace with this webcam, with one player on the beat:

- **Sharp, timed inhales:** the trace reached half its rise a median **~0.9 s** after the beat, and the direction wasn't reliable. That's too slow and too noisy for "tap" notes.
- **Slow 3.5 s in/out phases:** the trace went the right way in **19 of 21 phases (90%)**, starting a median **0.16–0.28 s** after the cue (90th percentile up to 0.8 s). That is enough for long notes judged on direction.
- **Blinks** registered a median **~0.65 s** after the beat, with a wide spread, so they are bonus accents with a wide window.
- **Frame to app:** a median 10–27 ms from frame time to the data arriving in the app.

So Breathbeat judges **direction over a long bar, with a 1 s lead-in grace and partial credit**, never split-second timing. If the signal drops, the note in progress isn't scored. Tracking problems never cost points.

**Robustness**
- **Light check** before play: camera fps of 27 or more is good, 24–27 is dim but OK, below that you're asked to add light.
- **Watchdog:** if SDK data stops for 2 s, the song pauses with a message. After 8 s the tracker restarts by itself. If the SDK stops because of low light, Breathbeat waits until the camera is back to full speed and restarts.
- The song resumes with a 3-2-1 count-in at the next bar.

## Accessibility

- **Hands-free after one press.** Breath-to-choose scanning menus, auto-advance, and "End session" in the menu.
- **Switch-friendly.** Every action is a large button, and any key or switch that presses a button works.
- **Large, high-contrast UI.** Black background, 4 text sizes, a thick yellow focus ring. Grades use words and symbols (★ ✓ ✗), not colour alone.
- **Seated / low-mobility mode.** Smaller breaths count, the minimum tempo is slower, lead-in grace is longer, and grading is the most forgiving.
- **Adjustable** tempo (3–6 s per breath), difficulty (Relaxed, Standard, Precise), reduce motion and flashes, volume, and optional spoken "in" and "out" cues using the system's own voices.
- **Screen-reader announcements** for screen changes, grades and pauses.
- **No fail state.** You can't "lose" a song.

## Privacy and data

- **Consent first.** The camera starts only after you press **Start the camera**, and a red **Camera ON** badge shows while it's on.
- **No video or photos are saved or uploaded by Breathbeat.** Frames go straight from the camera to the SDK on this computer. By default the screen shows face dots, not your image. You can turn on a live camera view in Settings; it is never saved.
- **Some data does leave the computer, through the Presage SDK.** According to [Presage's privacy policy](https://presagetech.com/legal/privacy-policy), the SDK automatically sends Presage the derived measurements it computes, along with session IDs, app credentials, an attestation token, hashed device IDs, the SDK version and your IP address. This can't currently be turned off. Breathbeat asks the SDK only for **breathing** (chest and abdomen traces, breathing rate) and **face** signals (landmarks, blink, talking, expression). It doesn't request pulse, blood-pressure or HRV metrics, and it doesn't use Presage's AI "Insights" feature.
- **SDK telemetry is turned off** (`enableTelemetry: false`).
- **Breathbeat has no server, no account and no analytics.** Only your settings are stored, in Electron's local storage on this computer. **Settings → Reset to defaults** clears them.
- The developer flags `--log` and `--save-checks` write status text and numbers (never images) to the app's profile folder. They are off unless you pass them.

## Tests

The game logic (calibration, direction tracking, note judging, scoring, accents, watchdog, settings and charts) is plain JavaScript with no DOM or SDK, so it's unit-tested with Node's built-in test runner:

```powershell
npm test
```

Or in Docker, so nothing is installed on your machine:

```powershell
docker compose run --rm dev
```

`npm run selftest` runs the whole UI unattended with the simulated signal and saves screenshots to the app's profile folder (`%APPDATA%\breathbeat\shots`).

## Project layout

| Path | What |
|---|---|
| `main.js` | Electron main process: window, SDK IPC bridge, camera-only permission, API key from the environment |
| `src/preload.js` | Loads the SDK's preload bridge and exposes a small, fixed API |
| `src/renderer/game.js` | Screens and game flow |
| `src/renderer/source.js` | Camera and SDK wiring (`LiveSource`) and the simulated player (`SimSource`) |
| `src/renderer/audio.js` | Music and sound, generated live with Web Audio |
| `src/renderer/draw.js` | Lane, live trace and face-dot drawing |
| `src/core/*.js` | Pure logic: breath tracking, scoring, face events, watchdog, settings, charts |
| `test/` | Unit tests |

## Credits and licence

- Breathbeat's own code is under the **MIT licence** (see `LICENSE`).
- **Presage SmartSpectra SDK** (`@smartspectra/node-sdk`) is proprietary software by Presage Technologies. It is **not included in this repository**. `npm install` downloads it, and its use is governed by [Presage's Terms of Service](https://physiology.presagetech.com/tos). The Electron wiring here follows the pattern in Presage's documentation and `electron-quickstart` sample (main-process IPC bridge, preload bridge, renderer SDK). No sample code was copied.
- [Electron](https://www.electronjs.org/) (MIT) and [esbuild](https://esbuild.github.io/) (MIT).
- All music and sounds are generated in code. There are no audio samples.

See `NOTICE.md` for details.
