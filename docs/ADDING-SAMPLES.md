# Adding your own instrument samples

This is the exact structure to drop real recordings into. Follow it and every
existing preset, style and project keeps working; the instrument simply starts
using your recording instead of the built-in one.

Nothing here changes the app's audio engine. You are replacing the **URLs** it
already fetches.

---

## 1. Where samples live today

There is no local `public/samples/` folder yet. Every sample is fetched from a
public collection at runtime, and the URL is built in one place:

```ts
// src/audio/instruments.ts
const ORAMICS_SAMPLED_BASE = 'https://oramics.github.io/sampled';
const DIRT_TABLA_BASE     = 'https://raw.githubusercontent.com/tidalcycles/Dirt-Samples/master/tabla2';
const TANPURA_BASE        = 'https://aditvishnu.github.io/tambura/samples';

function toAbsoluteSampleUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;   // full URL wins
  return `${ORAMICS_SAMPLED_BASE}/${pathOrUrl}`;           // otherwise relative
}
```

**The important rule:** a value that starts with `https://` is used as-is. A
value without a scheme is treated as relative to the OraMICS collection. That
is how you point at your own files.

---

## 2. Adding a local folder

Put files in `public/samples/<instrument>/`. Anything under `public/` is
copied into the web bundle and into the APK, so it works **offline** — which
matters on the tablet, where a network fetch can fail.

```
public/
  samples/
    dhol/
      dhol-bass-open.wav
      dhol-bass-muted.wav
      dhol-stick-hit.wav
      dhol-rim.wav
    manjira/
      manjira-closed.wav
      manjira-open.wav
```

Then reference them by absolute path in the map for that instrument:

```ts
const DHOL_MAP: Record<number, string> = {
  36: '/samples/dhol/dhol-bass-open.wav',
  37: '/samples/dhol/dhol-bass-muted.wav',
  40: '/samples/dhol/dhol-stick-hit.wav',
  45: '/samples/dhol/dhol-rim.wav',
  // …
};
```

---

## 3. Format

| Property | Requirement | Why |
|---|---|---|
| Container | `.wav` or `.mp3` | Both decode in the WebView. MP3 is smaller for the APK. |
| Bit depth (WAV) | 16-bit PCM | What the existing collections use. 24-bit is not guaranteed to decode. |
| Sample rate | 44.1 kHz | Resampled automatically if not, but 44.1 kHz avoids any drift. |
| Channels | Mono preferred | A stereo file is fine; mono keeps the file smaller and pans cleanly. |
| Length | 0.15 – 4 s for one-shots | Long files are held in memory per key. |
| Level | Peak around −6 dBFS | No normalisation is applied; a hot sample will clip the mix. |
| Start | Trimmed to the transient | Silence at the head makes the key feel late. |

**Pitched instruments** (ektara, banjo, mandolin) need a stated note. Use the
`baseMidi` scheme and let playback-rate handle the rest:

```ts
const EKTARA_SAMPLES: PitchedSampleEntry[] = [
  { baseMidi: 49, url: '/samples/ektara/ektara-Cs3.wav' },  // C#3
  { baseMidi: 56, url: '/samples/ektara/ektara-Gs3.wav' },  // G#3
];
```

`baseMidi` is the MIDI note the recording actually sounds at. 60 = C4.
Every other key is that file played faster or slower, so keep neighbouring
samples within an octave to limit stretching artefacts.

---

## 4. How a key finds its sample

```
key pressed
  → resolveInstrumentSample(id, midi)         src/audio/instruments.ts
      → drum map hit?          → that file
      → drumCycle?             → cycle by note
      → pitchedSamples?        → nearest baseMidi + playbackRate
      → otherwise              → soundfont note {name}-mp3.js
  → decode / cache              src/audio/decode.ts
  → voice with articulation     src/audio/instrumentEngine.ts
```

Two behaviours worth knowing:

- **Every key must resolve.** If a map has a hole, the key is silent. Notes
  above the mapped range are folded back into it, so the top of the keyboard
  still plays.
- **Articulation decides the tail.** A `percussive` instrument is never faded
  when you release the key — the recording rings out as recorded. A
  `sustained` one loops a window of the recording while held. Override per
  instrument in `ARTICULATIONS` in `src/audio/instruments.ts`.

---

## 5. Checking your work

Two tests guard the things that fail silently:

```bash
npx vitest run src/audio/newInstruments.test.ts
npx vitest run src/audio/instrumentEngine.test.ts
```

- `newInstruments.test.ts` checks every mapped path is one of a verified set,
  and that every key in a range produces a URL. **Update its allow-list when
  you add real recordings** — that list is what caught four invented
  `djembe__0N` paths during development.
- `instrumentEngine.test.ts` checks the engine renders audio for each
  instrument.

A file that 404s produces no sound and no error, so the allow-list is the only
thing standing between you and a silent key.

---

## 6. Honesty rule

The repo does not ship a recording it does not have. Where a named instrument
has no recording, the definition says what it is actually built from:

```ts
description: 'Punjabi festival double-headed drum — recorded djembe bass head under struck tom stick-head',
licensedSource: 'Philharmonia Orchestra djembe (CC BY-SA 3.0) + AVL Drumkits 1.1 … No dhol recording exists in the collection, so this is a hybrid voicing, not a field recording',
```

If you add a real dhol recording, **change both strings**. The description
should no longer call it a hybrid, and the licence should name the recording
and its licence. Keep the credit: Freesound, Pixabay, Chosic, SampleFocus and
Looperman all require attribution for most licences, and the repository credits
every source it ships.

---

## 7. Where to get recordings

| Site | Good for | Check before using |
|---|---|---|
| Freesound | Field recordings, one-shots | Licence is per-file: CC0 is safest, CC-BY needs credit |
| Pixabay | Clean one-shots | Pixabay licence allows commercial use, no attribution |
| Chosic | Free/CC music beds | Licence varies per track |
| SampleFocus | Short designed hits | Free tier requires attribution |
| Looperman | Loops and phrases | Per-loop licence; many are non-commercial |

Prefer **CC0 or Pixabay** if you plan to distribute the APK. A CC-BY file is
fine but the credit must travel with it — put the source and licence in
`licensedSource` and in the table in this file.
