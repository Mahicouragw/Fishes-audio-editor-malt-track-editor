# How accompaniment styles work, and how to build your own

This document answers two questions:

1. **how do the styles actually play?** (the real pipeline, no magic)
2. **how do I make my own style?** (the steps, and how to add your own samples)

Everything described here runs on genuine recorded samples. There is no
oscillator synthesis, no AI-generated audio and no browser speech API anywhere
in the accompaniment path.

---

## 1. The pipeline, step by step

```
your left hand            accompaniment engine            real samples
──────────────            ─────────────────────           ────────────
hold a chord     ──►  detectChord()           ──┐
                          │                     │
                          ▼                     │
                     PatternStep[]              │  16 steps per 4/4 bar
                     (16 sixteenth notes)       │
                          │                     │
                          ▼                     ▼
                     buildStepEvents()  ──►  InstrumentEngine.playNote()
                          │                     │
                          ▼                     ▼
                     NoteEvent[]          decoded AudioBuffer
                     (midi, velocity,      (FluidR3 / MusyngKite /
                      startTime, duration)  FatBoy / Dirt tabla / …)
```

**Step 1 — you hold a chord.**
`detectChord()` in `src/audio/arranger.ts` reads the MIDI notes in your left
hand and names the chord (`C Major`, `A Minor`, `C# 7`…). With single-finger
mode on, one key is enough; the chord quality follows the active Key & Scale.

**Step 2 — the chord becomes voicings.**
`chordTones()` turns that chord into the exact MIDI notes each part will play,
already voiced for its register:

| part | register | example (C major) |
|---|---|---|
| `bass` | low | C2 |
| `guitar` | mid | C3 E3 G3 |
| `piano` | mid-high | C4 E4 G4 C5 |
| `strings` | mid-high | C4 E4 G4 |
| `tanpura` | drone | Sa, Pa, upper Sa |

A pattern never stores pitches — it stores *which chord tone* to use
(`piano: [0, 1, 2]` means "the 1st, 2nd and 3rd chord tones"). That is why a
style transposes correctly to every key without any extra work.

**Step 3 — the style says *when*.**
A style is exactly 16 steps — one 4/4 bar in sixteenth notes:

```
step:  0  1  2  3   4  5  6  7   8  9 10 11  12 13 14 15
beat:  1  ·  ·  ·   2  ·  ·  ·   3  ·  ·  ·   4  ·  ·  ·
       ^kick       ^snare                          ^snare
```

Each step may contain:

```ts
{
  drums?:   ('kick'|'snare'|'hihat'|'crash'|'ride')[]
  tabla?:   ('dha'|'dhin'|'ge'|'na'|'tin'|'tun'|'te'|'ke')[]
  bass?:    number        // chord-tone index
  bassHoldSteps?: number  // how long it is held, in steps
  guitar?:  number[]
  guitarHoldSteps?: number
  piano?:   number[]
  pianoHoldSteps?: number
  strings?: number[]
  stringsHoldSteps?: number
  brass?:   number[]
  brassHoldSteps?: number
  bells?:   number[]      // tubular bells, voicing is an octave up
  sleighBells?: boolean
  shaker?:  boolean
  tanpura?: number[]
}
```

`*HoldSteps` is what makes a style sound like an instrument rather than a
metronome: a piano chord with `pianoHoldSteps: 8` is held for half the bar and
then released with a real ~0.24 s damper fade, not cut short.

**Step 4 — the engine plays real audio.**
`buildStepEvents()` (in `src/audio/accompanimentEngine.ts`) converts each step
into `NoteEvent`s. The *same* function is used for live playback and for
`renderEventsToAudioData()` (export), so what you hear is what gets exported.
`InstrumentEngine.playNote()` then fetches, decodes and plays the genuine
recorded sample for that instrument and pitch.

**Step 5 — the clock.**
`AccompanimentEngine` schedules on a drift-corrected step clock (16th notes at
`60 / tempo / 4` seconds). It preloads the chord's samples when you change
chord, so beat 1 plays the full sustained chord instead of dropping the first
note while a sample downloads.

---

## 2. The styles that ship

Every style has its own pattern. `src/audio/styleDistinctness.test.ts` fails the
build if any two styles share a groove.

| style | what makes it different |
|---|---|
| Worship | sustained piano chords + warm string pad, gentle kick |
| Slow Worship | one very wide chord per bar, no backbeat at all |
| Piano Ballad | flowing broken-chord piano arpeggio |
| Classical | Alberti bass figuration, legato strings |
| Cinematic | no groove; timpani-like hits and two-bar string swells with brass |
| Ambient | almost no rhythm — a pad bed and one bell-like colour per half bar |
| Christmas | tubular bells, sleigh bells, shaker, warm strings, gentle ride |
| Gospel | swung 16th piano comping, heavy kick/snare pocket |
| Pop | bright kick/snare with guitar strums |
| Contemporary Worship | synth-pad bed, eighth-note guitar delay figures, four-on-the-floor |
| Rock | driving eighth kick, backbeat snare, chugging guitars |
| Soft Rock | clean guitars, ghost-note kick, airy pad |
| Ballad | slow 3-feel, wide strings, sparse piano |
| Country | boom-chick bass/strum, steel-guitar answers |
| Jazz | swung ride "spang-a-lang", walking bass, off-beat piano stabs |
| Acoustic | fingerpicked eighth-note arpeggio, brushes |
| Indian Classical | 16-matra Teental (Dha Dhin Dhin Dha…) + Tanpura |
| Indian Keherwa | 8-matra Keherwa (Dha Ge Na Ti / Na Ka Dhi Na) — bhajan & film taal |
| Indian Jhaptal | 10-matra Jhaptal (2+3+2+3) |
| Indian Rupak | 7-matra Rupak, opening on the khali Tin |

---

## 3. Build your own style (in the app)

1. Open **Instrument Studio**.
2. Turn on **Professional arranger keyboard** (the split-keyboard switch).
3. Open the **Style** drawer (*Style: …▾*).
4. Press **✎ My Styles**.
5. Tap cells in the 16-step grid:
   - **Kick / Snare / Hi-hat / Ride / Crash** — drums
   - **Tabla Dha / Dhin / Ge / Na / Tin / Ke** — tabla strokes
   - **Bass / Piano / Strings / Guitar / Brass** — taps cycle through chord
     tone 1 → 2 → 3 → 4 → off. You write *rhythm*; the harmony follows the
     chord you hold.
6. Give it a **name** and a **tempo**.
7. Press **Save & Use Style**. It appears under **My styles** in the Style
   list, plays immediately, and is saved with your settings (so it survives a
   reload and an app update).

Useful buttons:

- **Clear** empties the bar.
- **Copy → Main B** makes the current bar the A/B variation.
- **New Style** starts a fresh slot.

A saved style also gets a generated **intro**, **fill** and **ending** from your
main bar: the intro keeps only beats 1 and 3, the fill turns the last beat
around with a snare + crash, the ending is a single sustained downbeat. That way
a custom style starts and stops cleanly instead of just looping forever.

### Accessibility

Every cell is a real `<button>` with `aria-pressed` and a spoken label such as
*"Kick, step 5, off"*, so it works with TalkBack swipe navigation and with a
keyboard. The grid is a proper table with row and column headers.

---

## 4. Add your own samples

The engine plays whatever `resolveInstrumentSample()` returns, so adding a real
recording is a data change, not an engine change.

**Option A — a pitched instrument (one recorded note per pitch).**

1. Host the files anywhere with permissive CORS.
2. Add an entry to `src/audio/instruments.ts`:

```ts
{
  id: 'my-violin',
  name: 'My Violin',
  category: 'strings',
  sampleSet: 'my_violin',
  gainTrim: 2.2,
  pitchedSamples: [
    { baseMidi: 60, url: 'https://example.com/violin_C4.wav' },
    { baseMidi: 67, url: 'https://example.com/violin_G4.wav' },
  ],
  description: 'Recorded violin I made',
  licensedSource: 'My own recording, used with permission',
}
```

Pitches between the recorded notes are produced by resampling
(`playbackRate = 2 ** ((midi - baseMidi) / 12)`), so two well-chosen notes cover
an octave.

**Option B — a drum / one-shot instrument (one recording per key).**

```ts
{
  id: 'my-tabla',
  name: 'My Tabla',
  category: 'indian',
  sampleSet: 'my_tabla',
  isPercussive: true,
  drumMap: { 60: 'https://example.com/dha.wav', 65: 'https://example.com/na.wav' },
  description: '…',
  licensedSource: '…',
}
```

**Then set how it behaves.** Add it to `ARTICULATIONS` (or let the category
default apply):

```ts
'my-violin': { mode: 'sustained', releaseSec: 0.55, loop: { start: 0.38, end: 0.92 } },
'my-tabla':  { mode: 'percussive', releaseSec: 0.05 },
```

- `natural` — struck/plucked: the recording rings and decays by itself (piano,
  guitar, bass, bells).
- `sustained` — bowed/blown: the steady middle of the recording is looped while
  the key is held, so a long note never runs out of sample (violin, strings,
  flute, organ, choir, pad).
- `percussive` — one-shot: a key release never fades it; the hit rings exactly
  as recorded (drums, tabla, shaker).

`loop` is given as fractions of the recording's duration, which keeps it
correct if you re-record a longer take.

---

## 5. Finger-drag playing (glissando)

You do not have to lift your finger between notes. Keys capture the pointer and
map `pointermove` back to the key under your finger, so:

- **dragging across the keys plays each key you pass over** as one continuous
  run (a glissando) instead of staying silent on the first key;
- **holding produces a sustained note** — it stays sounding until you release;
- **releasing fades the instrument exactly as it should**: a piano damper
  (~0.5 s), a bowed string's release (~0.55 s), or no fade at all for a drum;
- **lifting inside the same key does not retrigger** — no machine-gun repeats;
- **two fingers can hold two keys** (a chord) and each releases independently.

---

## 6. Honest limitations

- Samples are streamed from the public soundfont / sample repositories listed in
  `instruments.ts`. The first time you play a pitch it has to download; the app
  preloads the visible octave and the current chord's notes to hide that.
- A looped string note is a loop of a real recording, not an infinite-performance
  model: at the loop point there can be a very slight timbral seam on a long
  hold.
- `duration` on a percussion voice ends that specific hit; it does not model
  choking (stopping the physical drum head).
- A custom style is stored in the project settings, so it follows the browser
  profile — it is not yet exportable as a shareable file.
