# Karaoke Sync, Silent Record Button & Christmas Style — Verification Guide

This document describes how to verify the fixes in this branch. Automated
coverage is listed first; the manual Android procedure is a **procedure**, not a
claim: none of the Android/TalkBack steps below have been executed on physical
hardware by the automated test suite.

## Automated coverage

| Requirement | Test |
| --- | --- |
| Mic graph opens before capture; nothing captured until armed | `src/audio/recordingStartArchitecture.test.ts` |
| Capture and backing playback armed at one AudioContext timestamp | `src/audio/recordingStartArchitecture.test.ts` |
| Long microphone warm-up cannot shift the take | `src/audio/recordingStartArchitecture.test.ts` |
| Count-in never lands inside the take | `src/audio/recordingStartArchitecture.test.ts` |
| No duplicated / missing PCM frames (contiguous + pause/resume) | `src/audio/recordingStartArchitecture.test.ts`, `pcmAssembler.test.ts` |
| Scenario A: karaoke on Voice 1 → Voice 2 take | `RecordingFocusSync.test.tsx` |
| Scenario B: karaoke on Voice 2 → Voice 3 take | `RecordingFocusSync.test.tsx` |
| Scenario C: Voice 1 and Voice 3 takes time identically | `RecordingFocusSync.test.tsx` |
| Scenario D: multiple imports, different lengths/positions | `RecordingFocusSync.test.tsx`, `KaraokeSyncIntegration.test.tsx` |
| Take is placed by measured timestamps, no latency guess | `RecordingFocusSync.test.tsx`, `recordingSync.test.ts` |
| Pre-roll trimming never eats the performance | `RecordingFocusSync.test.tsx`, `recordingSync.test.ts` |
| Recording target frozen at start; selection changes ignored | `RecordingFocusSync.test.tsx` |
| Replace-take never deletes imported karaoke | `RecordingFocusSync.test.tsx`, `recordingTargetSafety.test.tsx` |
| One Record button, stable name, no focus moves | `RecordingFocusSync.test.tsx` |
| Zero announcements during start / take / stop | `RecordingFocusSync.test.tsx`, `TalkBackRecordingA11y.test.tsx` |
| Imports keep file names, never consume Voice numbers | `recordingTargetSafety.test.tsx`, `trackNaming.test.tsx` |
| Harmony delay never moves the dry vocal | `recordingTargetSafety.test.tsx`, `vocalAutomation.test.ts` |
| Christmas style, bells/shaker parts, samples | `christmasStyle.test.ts` |
| Jingle Bells melody, grid, tempo scaling | `christmasStyle.test.ts` |
| Christmas UI selection and carol rendering | `ChristmasStudio.test.tsx` |

Run everything with:

```bash
npm ci
npm run typecheck
npm test
npm run lint
npm run build
```

- The recording target is an explicit choice ("Record onto track"). It defaults
  to the selected track and is frozen when a take starts, so an import finishing
  or another track being selected mid-take can never move the saved voice.

## Manual verification: karaoke sync

Use a device with a stopwatch-verifiable backing track (a spoken count "one,
two, three, four" at the start of the karaoke file makes drift obvious).

1. **Import** `karaoke.mp3` on the Home page. Confirm a new track named
   `karaoke` appears and that the *Voice* tracks stay named `Voice 1`,
   `Voice 2` (the import must not be called `Voice 3`).
2. Open the Studio → **Record** tab. Confirm the "Record onto track" selector
   shows `Voice 1`, `Voice 2`, `karaoke`, and that the current selection is a
   Voice track, not the import.
3. Press **Record** (the same button later stops the take). Sing exactly on the
   backing track's first downbeat.
4. Press **Record** again. The saved clip's start should be at the same musical
   moment you sang — check the ruler and the clip's Start field.
5. Repeat with the karaoke file on **Voice 2** and record onto **Voice 3**. The
   take must be at the same position as step 4 for the same start position.
6. Repeat with a *second* import at a different position and of a different
   length. Timing must not change.

What to listen for: the words you sang must sit on the beat, never early, never
late, and must not be cut at the front.

## Manual verification: single Record button with TalkBack

Requires a real device running **Android Chrome + TalkBack**. This has NOT been
executed by the automated suite.

1. Enable TalkBack (Settings → Accessibility → TalkBack → On).
2. Open the deployed app in Chrome, open a project, go to **Studio → Record**.
3. Navigate to the Record button with TalkBack. It must read exactly
   **"Record"** and be the only recording control.
4. Double-tap to activate. Expected:
   - The button still reads **"Record"**.
   - TalkBack focus remains on the button.
   - **Nothing** is spoken — no "recording started", no timer, no level, no
     background-track status.
5. Sing continuously for at least 30 seconds. TalkBack must not interrupt with
   any announcement.
6. Double-tap the same button again. Expected:
   - The take is saved (a new clip appears on the chosen Voice track).
   - Still nothing spoken; focus never moved; button still reads **"Record"**.
7. Optional: drag the "Background monitor volume" slider. It reports its value
   only when you navigate to it; it must not announce on its own.

Record a screen-reader capture of steps 3–6 as evidence. Report failures with
the device model, Android version, Chrome version and a timestamp of the
affected passage.

## Manual verification: Christmas style and Jingle Bells

1. Open **Create Instrument Track** → turn the arranger on → open the style
   drawer.
2. Choose the **Christmas** style. Confirm it is described as bells, sleigh
   bells, shaker, warm strings and gentle festive percussion, and that it stays
   in time with the tempo control.
3. Press **Add Jingle Bells backing**. A new track named
   `Jingle Bells carol` is created; the Voice tracks keep their names.
4. Play the project from the beginning. The carol should start with a bell and
   string intro, state the recognisable "Jingle bells, jingle bells, jingle all
   the way" melody, and end on a held final chime.
5. Adjust the **bells** part volume slider; the bell and sleigh-bell layer must
   follow it while strings and piano keep their own levels.

## Fix for "I sing on the beat but the recorded voice is late"

This was a real bug, separate from clip placement, and it is now handled:

- The backing song is scheduled on the AudioContext clock, but actually reaches
  the speaker `outputLatency` later (40-200 ms on Android). A microphone frame
  stamped at the same clock value already holds the room sound at that instant.
  Without accounting for it, every take is saved exactly that much late.
- The recorder now reports that value, plus an optional real acoustic
  round-trip measurement (speaker -> air -> microphone -> browser) taken before
  the take, and the alignment removes it from the saved take's position.
- The calibration field is now a correction in the same direction (it moves the
  take earlier), so it can genuinely fix a device without the bug.
- The panel prints the applied alignment ("aligned for N ms device latency")
  after each save, so you can see what was corrected.

If your browser does not expose `outputLatency` and the round-trip measurement
did not complete, the panel says so after the take and asks you to use Chrome on
Android or to enter a value you measured in the calibration field (positive =
move the voice earlier). The notice is visual only, so it never interrupts a
screen reader.

## Known limitations (honest statement)

- Microphone capture latency differs per device. Takes are placed from measured
  AudioContext timestamps plus the browser-reported output latency, with an
  optional real round-trip measurement. If a device still records slightly
  early or late, set the "Input latency calibration" field to the difference you
  measured (positive = move the voice earlier). Default 0 ms.
- Android Chrome may suspend AudioContexts in the background; a take that is
  interrupted by switching apps is stopped rather than silently shifted.
