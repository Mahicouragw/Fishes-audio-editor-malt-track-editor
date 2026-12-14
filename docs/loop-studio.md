# Loop Studio — one sample, 24 scales, no gaps

A self-contained loop player for the BandLab sample
`Mahender - Untitled - 1796900607778 2026-12-10 16_33.m4a`, with real-time
transposition into all 12 major and 12 minor scales.

| | |
|---|---|
| Standalone page | `/loop-studio/index.html` (also `<base>/loop-studio/`) |
| Audio asset | `public/audio/loop-sample.m4a` (987 488 B, byte-identical to the Drive file) |
| Reusable engine (app) | `src/audio/loopPlayer.ts` |
| Testable DSP | `src/audio/loop/{trimLoop,phaseVocoder,scales,loopAnalysis}.ts` |
| Tests | 47 (39 DSP + 8 page-integrity, in `src/audio/loop/*.test.ts`) |

Open the page and press play. No build step, no CDN, no framework: one HTML file
with a classic `<script>` tag, so it runs from `file://`, a phone browser, an
Android WebView or a Capacitor asset loader.

---

## What the sample actually is

Everything below was measured from the file, not assumed. The measurements drove
the design, and two of them overturned the plan.

| Property | Measured |
|---|---|
| Container / codec | MP4 / AAC, 48 000 Hz, stereo |
| Duration | 55.87 s decoded (55.90 s container) |
| **Music ends** | **45.86 s** — 10 s of decay into silence follow |
| Music starts | 1.1 s (a quiet bed, then a blip at 0.62 s, then the note) |
| Tempo | **84 BPM** — 45.86 s is 16.05 bars of 4/4 |
| Energy below 80 Hz | **0.1%** — there is no bass line or kick to detect |
| Spectral flatness | 0.0098 — very tonal, one note at a time |
| Strongest pitch | **F3** (228 of 933 tracked frames), then E3 (161) |
| LUFS-ish RMS of body | −12.7 dBFS peak frame RMS |

**Two consequences worth stating plainly.**

1. **There is no rhythm section to analyse.** With 0.1% of energy below 80 Hz and
   a single sustained line, chord detection and beat tracking return noise.
   Every tempo from 70 to 168 BPM was tried and every one produced an incoherent
   chord sequence; the usable evidence was phrase length, which is exact at
   84 BPM (16.05 bars) and wrong at every neighbouring tempo.
2. **There is no reliable key to detect.** One melodic line cannot say whether
   the piece is in F major, D minor or F minor. So the root is a **suggestion**
   the player can override, the UI shows its confidence, and the detected
   confidence is *displayed as weak* (15% clear on this file) instead of being
   dressed up as a detection. The strongest note is F, which is what the page
   starts on.

---

## 1. Loading and a seamless loop

The loop is trimmed and spliced **before** it reaches Web Audio, because
`loop = true` is already gapless — the gaps people hear are almost always silence
baked into the buffer, and this file has **10 seconds of it**.

- **Trim** — `findMusicBounds` works in dB relative to the file's own peak, so a
  quiet and a loud recording trim identically. It requires the level to be
  **sustained for 120 ms** before calling it the start. Without that rule the
  trim latched onto a 60 ms blip at 0.62 s and left 0.5 s of near-silence at the
  head of the loop — exactly the defect the trim exists to prevent.
- **Splice** — `spliceLoop` crossfades the 12 ms of decay *past* the end under an
  equal-power fade-in of the head, then drops the tail. Nothing is zero-padded,
  so no silence is reintroduced. The fade is **one cycle of the sample's own
  pitch**, not a fixed few milliseconds: matching value *and slope* is what stops
  the tick on a sustained note.
- **DC removal** before splicing, because a constant bias makes the loop point a
  step even with a crossfade.
- **Result on this file:** 45.13 s loop, 0.74 s trimmed from the front, 10.00 s
  from the back. The step across the join is **5.4e-3**, against a largest
  internal step of **1.14** — the seam is 200× smaller than an ordinary sample
  step, i.e. inaudible.

## 2. Transposition into 24 scales

`scales.ts` holds the 24 options, but the single source of truth is one number:
`semitonesFrom(originalRoot, targetRoot)`. It always takes the **shortest path**
(−6…+6), so shifting F to E is −1 semitone rather than +11 — the shorter move is
what a musician means, and it keeps the resampling ratio near 1.

F major and F minor produce the same offset, because F is F. The quality is
still shown, because it tells the player which scale their song is in; it is the
*root* that determines how far the audio moves.

**Pitch shifting: a phase vocoder, and why.**

The first implementation was a granular shifter, the usual browser advice. It
failed measurably: shifting a 220 Hz test tone up 4 semitones put strong energy
at **293 Hz and 256 Hz** with the wanted 277 Hz between them, and the level
wandered 0.53 → 0.20 → 0.74. That is amplitude modulation from phase
cancellation, and on a sustained line it is a wobble in the note, not a blemish.

The phase vocoder advances every partial's **own measured phase** per hop, so
overlapping windows reinforce instead of cancelling. Measured after the change:

| Shift | Wanted | Measured |
|---|---|---|
| +4 st | 277.18 Hz | **277.20 Hz** |
| +7 st | 329.63 Hz | 329.64 Hz |
| +12 st | 440.00 Hz | 440.00 Hz |
| −3 st | 185.00 Hz | 185.00 Hz |
| −12 st | 110.00 Hz | 110.00 Hz |

Within 5 cents across −12…+12, and the steady-state amplitude modulation is
**0.020** (2%), down from 0.78.

Duration is preserved **exactly**: `stretch = pitch/tempo`, `resample = pitch`,
so length comes out as `len/tempo` whatever the pitch. Every one of the 24
transpositions was verified to return the loop at **exactly** 722 080 samples —
one sample of drift per scale change would slide the loop off the beat.

## 3. Controls

- **Play / Stop** — a 120 ms gain ramp in, 180 ms out. Stop ramps *then* stops
  (`src.stop(now + 0.2)`); stopping at the same instant as starting the ramp is
  the classic "we faded it and it still clicked" bug.
- **Volume** — `setTargetAtTime`, so dragging the slider cannot crackle.
- **Tempo 60–120 BPM** — independent of pitch. Debounced 180 ms, because a
  stretch is real CPU work and doing it per pixel would stutter the audio it is
  meant to improve.
- **24 scale buttons**, major/minor tabs, and a root selector.
- **The sample is located from the script URL, not the page URL.** `'../audio/…'`
  resolves against the *document*, so visiting the slash-less `/loop-studio`
  made the browser treat `loop-studio` as a file and climb one directory too
  far — the sample 404ed, which a static host reports as 403 and a dead page.
  Anchoring to `document.currentScript.src` works for every URL form and for
  `file://`. A test pins the behaviour.

- **Scale changes never stop the beat.** The playing source is untouched; the
  new buffer starts at the *same loop phase* under a 60 ms crossfade and the old
  one fades out over the same span. Phase is computed from `currentTime` and the
  buffer length. The crossfade uses **linear ramps, not
  `setValueCurveAtTime`**: the spec throws `InvalidStateError` when one curve
  overlaps another on the same `AudioParam`, so auditioner's quick tap-tap-tap
  on the scale grid could break it. A regression test now forbids the curve call.

## 4. Mobile / WebView details

- `viewport-fit=cover` + safe-area padding; 44 px minimum touch targets.
- AudioContext created or resumed **inside the tap handler**, which mobile
  browsers require; also resumed on `visibilitychange` if the app was
  backgrounded mid-loop.
- `prefers-reduced-motion` respected.
- ARIA on the transport (`aria-pressed`), the tabs (`role="tab"`) and the scale
  grid; status text in an `aria-live` region.
- Audio is fetched relative (`../audio/loop-sample.m4a`), so it works under any
  base path, including the app's own `base: './'`.

---

## How this was verified — and what was not

**Verified by execution:**

- 47 unit tests (`src/audio/loop/*.test.ts`), including the frequency-accuracy
  table above, the exact-length guarantee, the seam-vs-internal-step comparison,
  the blip-rejection rule, and the 24-scale mapping.
- The **real sample file** through the real pipeline (16 kHz decimation of the
  actual `.m4a`): trim, splice, root suggestion, and four transpositions all
  exact.
- The page's **own embedded DSP**, extracted from the HTML and run against the
  real file — so the standalone page's copy is verified, not just the TypeScript:
  `−5/+4/+7 st` exact, tempo 1.5 keeps pitch at 220.0 Hz and the length at
  64 000 samples.
- The page and the 987 KB asset served over HTTP with correct MIME types, in dev
  (`/loop-studio/` → 200 text/html, audio → 200 audio/mp4) and from the
  production `dist/` build.
- Full app suite: **79 files / 608 tests**; `tsc -b` clean; production build
  clean.

**Not verified:**
- **No browser exists in this environment** (Chromium download is blocked), so I
  could not listen to it or drive the real `AudioContext`. The Web Audio graph —
  `loop = true`, the gain ramps, the phase-locked crossfade — is verified by
  reading, by structure tests, and by the DSP being tested in isolation; it is
  **not** verified by hearing it. Please confirm on a device.
- **84 BPM is inferred from phrase length**, not from a beat tracker. It is exact
  to 0.05 bars over the whole file, but if the DAW's grid was different, the
  tempo slider's *reference* is off — pitch shifting is unaffected, since pitch
  and tempo are independent.

**Two current limits worth knowing:**

- A transposition costs about 450 ms of CPU for this 45 s loop, on the desktop
  this was measured on. The first press of a new scale may show a brief pause
  before the 60 ms crossfade; results are cached, so revisiting a scale is
  instant.
- The loop is 45 s at 48 kHz stereo; that is the real memory cost, and the page
  caches up to 8 transpositions.
