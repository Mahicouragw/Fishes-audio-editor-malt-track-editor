# Styles and time signatures

What was added for the 2026-27 request, what was already there, and — the part
that matters — the two defects this fixed.

## The two defects

**The Time Signature control did nothing.** It was a three-option dropdown
(4/4, 3/4, 6/8) wired to `useState` and nowhere else. The engine hard-coded
sixteen steps per bar and a step of `60/tempo/4` seconds, so every style played
4/4 whatever the control said. It is now real:

- `src/audio/arranger/meter.ts` owns the arithmetic. A signature gives a step
  count (`stepsForMeter`), a bar length (`barSeconds`) and group positions
  (`groupStarts`).
- `AccompanimentEngine.setMeter()` applies it. The scheduler, the bar advance
  *and* the export path all read `stepsPerBar()` — export included, because live
  playback and export disagreeing is the bug class this codebase has fixed
  before.
- BPM counts **quarter notes**, so a 6/8 bar is six eighths = three quarters =
  1.5 s at 120bpm. Getting the note-value direction wrong halves or doubles the
  tempo of every x/8 style; a test measures the bar length and would catch it.

**Every style was sixteen steps long.** A 5/8 style therefore could not exist.
The four odd-metre styles now write a bar exactly as long as their signature
(`odd-5-8` is ten steps, `odd-7-8` fourteen, `odd-9-8` eighteen, `odd-3-4`
twelve), and `patternFor()` re-lays any pattern whose length does not match the
active bar in **either direction** — squeezed from 16 into 10, or stretched from
10 into 16 — so switching signature never silently drops steps.

### Signatures offered

Simple: 2/4, 3/4, 4/4, 5/4, 6/4, 7/4, 3/8, 4/8, 5/8, 6/8, 7/8, 9/8, 12/8.

Additive, written as a grouping because that is how they are felt:

| Written | Groups | Steps in the bar |
|---|---|---|
| 5/8 (3+2) | accent on 1 and 4 | 10 |
| 5/8 (2+3) | accent on 1 and 3 | 10 |
| 7/8 (2+2+3) | accents on 1, 3, 5 | 14 |
| 7/8 (3+2+2) | accents on 1, 4, 6 | 14 |
| 8/8 (3+3+2) | accents on 1, 4, 7 | 16 |
| 8/8 (3+2+3) | accents on 1, 4, 6 | 16 |
| 8/8 (2+3+3) | accents on 1, 3, 6 | 16 |
| 9/8 (2+2+2+3) | accents on 1, 3, 5, 7 | 18 |
| 10/8 (3+3+2+2) | — | 20 |
| 11/8 (3+3+3+2) | — | 22 |
| 5/4 (3+2) | — | 20 |
| 7/4 (4+3) | — | 28 |

3+2 and 2+3 are the same duration and a completely different groove. Both are
stored, because throwing the grouping away is exactly what makes an odd metre
sound like a mistake.

## Chord progressions

`src/audio/arranger/progressions.ts` holds twelve named progressions written as
**scale degrees**, not chord names — `[1, 6, 4, 5]`, never `C Am F G`. Degrees
mean a progression cannot ask for a chord the scale does not contain, in any
key, with no transposition pass. Naming chords would be correct in C only.

| Id | Progression | What it is |
|---|---|---|
| `I-V-vi-IV` | I–V–vi–IV | the four-chord turn |
| `vi-IV-I-V` | vi–IV–I–V | same chords, minor start |
| `I-vi-IV-V` | I–vi–IV–V | the 1950s / doo-wop cadence |
| `ii-V-I` | ii–V–I | the jazz cadence |
| `I-IV-V` | I–IV–V | folk, country, early rock |
| `I-V-vi-iii-IV` | I–V–vi–iii–IV | the canon progression |
| `I-bVII-IV` | I–♭VII–IV | mixolydian rock |
| `i-VI-III-VII` | i–VI–III–VII | epic minor (film / EDM) |
| `i-iv-VII-III` | i–iv–VII–III | descending minor pathos |
| `i-VII-VI-VII` | i–VII–VI–VII | Andalusian cadence |
| `i-VI-iv-V` | i–VI–iv–V | minor verse lift |
| `I-iii-IV-iv` | I–iii–IV–iv | the borrowed minor four |

`chordsForProgression()` resolves them against any key *and scale*. The trap it
guards: a degree indexes the **scale**, not the diatonic seven, so in a
five-note rag a "vi" wraps round to the tonic. Wrapping is allowed and
predictable; producing `undefined` is not, and a test asserts every resolved
chord is a real pitch class in 0–11.

Inversions are written with `slash: true`, which holds the previous bar's root
under the new chord. That matters here more than in a keyboard app: this
engine's root detection reads a **single melodic line**, and a slash chord is
how you imply that line over a held bass.

## New styles

Thirteen, grouped in the picker where a player would look for them.

| Style | Group | What makes it what it is |
|---|---|---|
| Cinema Trailer | Cinematic & strings | timpani-weight kick, brass punches, choir-swell strings |
| Cinema Romance | Cinematic & strings | piano over sustained strings, no kit at all |
| Cinema Chase | Cinematic & strings | string ostinato on every sixteenth, timpani pulse, brass stabs |
| Ostinato Strings | Cinematic & strings | one repeated figure over a drone — the score under a monologue |
| Guitar Anthem | Band & pop | stadium chords, hard backbeat, driving bass |
| Big Room | Club & electronic | festival kick, sixteenth hi-hat gallop, clap |
| Tech House | Club & electronic | rolling offbeat bass, tight hats, clipped stab |
| Drill | Club & electronic | sliding 808, sparse triplet-feel hats, snare on the three |
| Dappu Dance | Club & electronic | offbeat folk drum answers the kick — a dance number |
| 5/8 (3+2) | Odd metres | tabla + plucked strings on the group boundary |
| 7/8 (2+2+3) | Odd metres | the Balkan/filmi odd groove |
| 9/8 (2+2+2+3) | Odd metres | flowing, slightly limping |
| 3/4 Waltz | Odd metres | real oom-pah-pah: bass on one, chord on two and three |

**These are grooves, not tunes.** The anti-copy rule is standing: only feel and
harmony may be borrowed, never a melody, hook or riff. Every new style is an
accompaniment bed — a drum or tabla figure plus a chord shape — and a test
enumerates each step's parts against a whitelist of harmony/rhythm roles, so a
lead line cannot be smuggled in later as data.

Two existing styles were already a cinema and a DJ family (`cinematic`,
`cinematic-epic`, `dj-house`, `dj-techno`, `dj-trap`, `dj-lofi`), and the Telugu
cinema set was already there. Those were **not** rewritten; the new styles are
additions, and the distinctness test proves no new groove collides with an old
one.

## Where you use it

The **Progression** picker sits beside the Mode picker in the instrument
studio's arranger row (turn the arranger keyboard on). **"Mode's own chords"**
is the default, so choosing a mode behaves exactly as before; pick a named
progression and it drives the accompaniment, one chord per bar, resolved in
whatever key and scale you are in — and it re-resolves when you change either,
because a progression is written in degrees and would otherwise keep playing
the old key's chords.

Choosing a built-in style also adopts the signature that style was written in,
so a 5/8 style plays 5/8 the moment it is picked rather than needing the
signature set by hand.

## The lead part

There is a **lead** (`lead` steps in a pattern, `lead` volume in the mixer).
It is written as **chord-tone indices** — 0 is the root of the current chord, 2
its fifth — never absolute pitches. Every note therefore comes from the harmony
underneath and moves when the key does, and the same pattern over C and over F
gives different notes (asserted in a test).

That restriction is deliberate and is the anti-copy rule in practice: a melody
is a fixed sequence of pitches, and a pattern that can only express chord-tone
indices cannot carry one. Four styles write a lead shape — romance violin,
anthem guitar, dappu sax, big-room synth. The part also gets its own volume
slider without extra UI work, because the mixer builds its sliders from the
volume map.

## What was verified

- **661 tests / 84 files** pass; `tsc -b` and `vite build` clean.
- The engine tests assert the **schedule**, not the setter: that the step
  counter wraps at 10 for 5/8 and at 14 for 7/8, that a bar of 5/8 at 80bpm is
  1875 ms, and that rendering the same chord in 5/8 produces measurably
  different audio from 4/4 — a stored-but-unused metre would pass a getter test
  and fail these.
- Two grooves that collided with existing styles (`dj-bigroom` vs `dj-house`,
  `dance-dappu` vs `telugu-cinema-item`) were caught by
  `styleDistinctness.test.ts` and rewritten, not exempted.
- All 13 style ids and every metre label are present in the production bundle.

## What was not verified

**I could not hear any of it.** There is no browser or `AudioContext` in this
environment, so the patterns are proven playable (each renders a non-silent
signal through a real `InstrumentEngine`) but never auditioned. Whether the tech
house bass rolls the way it should and whether the 7/8 accent lands where a
player feels it are judgements only an ear can make — please play them.

The chord provenance is only as good as the root: the loop studio's own analysis
found the sample's root at **15% confidence** (one monophonic line cannot
separate F major from D minor). A progression is correct relative to whatever
key you tell the app; it cannot correct a wrong key.
