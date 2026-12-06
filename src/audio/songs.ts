/**
 * Songs for the arranger — melody-first arrangements played on the genuine
 * instrument samples through the existing `InstrumentEngine` / `AccompanimentEngine`.
 *
 * Nothing here is a parallel audio engine: a song is just a list of
 * `NoteEvent`s laid out on the same 4/4 tempo grid the accompaniment patterns
 * use (16 sixteenth-note steps per bar), so it starts at timeline 0, plays
 * through the normal transport, and exports through the same render path.
 *
 * Jingle Bells is a traditional, public-domain melody. The harmony, string
 * pads, sleigh bells and shaker accompaniment here are this project's own
 * arrangement. No lyrics or copyrighted recordings are used.
 */
import type { NoteEvent } from './instrumentEngine';
import { midiToNoteName } from './instruments';

export type SongId = 'jingle-bells' | 'silent-night' | 'deck-the-halls' | 'we-wish-you' | 'joy-to-the-world';

export type SongNoteEvent = NoteEvent & { instrumentId: string };

export interface SongDefinition {
  id: SongId;
  name: string;
  description: string;
  /** Tempo the arrangement was written for. */
  tempo: number;
  /** Bars in 4/4, including the intro bar and the final cadence. */
  bars: number;
  /** True when the melody is traditional / public domain. */
  publicDomain: boolean;
}

export const SONGS: SongDefinition[] = [
  {
    id: 'jingle-bells',
    name: 'Jingle Bells',
    description: 'Traditional (public domain) — bells, sleigh bells, shaker & warm strings',
    tempo: 96,
    bars: 18,
    publicDomain: true,
  },
  {
    id: 'silent-night',
    name: 'Silent Night',
    description: 'Traditional carol (public domain) — solo violin, warm strings & soft piano',
    tempo: 72,
    bars: 13,
    publicDomain: true,
  },
  {
    id: 'deck-the-halls',
    name: 'Deck the Halls',
    description: 'Traditional Welsh carol (public domain) — bright piano, glockenspiel & sleigh bells',
    tempo: 112,
    bars: 19,
    publicDomain: true,
  },
  {
    id: 'we-wish-you',
    name: 'We Wish You a Merry Christmas',
    description: 'Traditional carol (public domain) — bells, strings & festive shaker',
    tempo: 104,
    bars: 14,
    publicDomain: true,
  },
  {
    id: 'joy-to-the-world',
    name: 'Joy to the World',
    description: 'Traditional carol, melody by Lowell Mason (public domain) — brass, strings & timpani',
    tempo: 88,
    bars: 13,
    publicDomain: true,
  },
];

export function getSong(id: string): SongDefinition | undefined {
  return SONGS.find((song) => song.id === id);
}

/** Seconds of one sixteenth-note step — identical to the arranger's step clock. */
export function stepSeconds(tempo: number): number {
  const safe = Math.max(40, Math.min(200, Number.isFinite(tempo) ? tempo : 96));
  return 60 / safe / 4;
}

/** Seconds per 4/4 bar (16 steps). */
export function barSeconds(tempo: number): number {
  return stepSeconds(tempo) * 16;
}

/** Seconds from timeline 0 to the end of the last bar. */
export function songDurationSeconds(id: SongId, tempo: number): number {
  const song = getSong(id);
  if (!song) return 0;
  return song.bars * barSeconds(tempo);
}

/** Tempo-independent melody: [midi, beats, startBeatInBar] per bar. */
interface MelodyBar {
  beats: Array<[number, number, number]>; // [midi, lengthInBeats, startBeat]
}

const E4 = 64;
const G4 = 67;
const C5 = 72;
const D5 = 74;
const E5 = 76;
const F5 = 77;
const G5 = 79;

/** "Jingle bells, jingle bells, jingle all the way" / "Oh what fun …" */
const PHRASE_A: MelodyBar[] = [
  { beats: [[E4, 1, 0], [E4, 1, 1], [E4, 2, 2]] },
  { beats: [[E4, 1, 0], [E4, 1, 1], [E4, 2, 2]] },
  { beats: [[E4, 1, 0], [G4, 1, 1], [C5, 1, 2], [D5, 1, 3]] },
  { beats: [[E5, 4, 0]] },
];

const PHRASE_B: MelodyBar[] = [
  { beats: [[F5, 1, 0], [F5, 1, 1], [F5, 1, 2], [F5, 1, 3]] },
  { beats: [[F5, 1, 0], [E5, 1, 1], [E5, 1, 2], [E5, 1, 3]] },
  { beats: [[E5, 1, 0], [D5, 1, 1], [D5, 1, 2], [E5, 1, 3]] },
  { beats: [[D5, 2, 0], [G4, 2, 2]] },
];

/** One chord per bar: intro bar, phrase A, phrase B, phrase A, phrase B, cadence. */
const CHORDS: Array<'C' | 'F' | 'G'> = [
  'C', // intro
  'C', 'C', 'C', 'C',
  'F', 'C', 'G', 'G',
  'C', 'C', 'C', 'C',
  'F', 'C', 'G', 'G',
  'C', // cadence
];

const CHORD_VOICINGS: Record<'C' | 'F' | 'G', { strings: number[]; piano: number[]; bells: number[] }> = {
  C: { strings: [55, 60, 64], piano: [60, 64, 67], bells: [72, 76, 79] },
  F: { strings: [57, 60, 65], piano: [60, 65, 69], bells: [72, 77, 81] },
  G: { strings: [55, 59, 62], piano: [59, 62, 67], bells: [71, 74, 79] },
};

/** [intro, A, B, A, B, cadence] — 1 + 4 + 4 + 4 + 4 + 1 = 18 bars. */
function melodyBars(): MelodyBar[] {
  const rest: MelodyBar = { beats: [] };
  return [rest, ...PHRASE_A, ...PHRASE_B, ...PHRASE_A, ...PHRASE_B, { beats: [[C5, 4, 0]] }];
}

/**
 * Builds the complete Jingle Bells arrangement as absolute-time note events.
 * Every time is `bar * barSeconds(tempo) + beat * beatSeconds(tempo)`, so the
 * song always starts at 0 and never drifts off the tempo grid.
 */
export function buildJingleBellsEvents(tempo: number): SongNoteEvent[] {
  const beat = stepSeconds(tempo) * 4;
  const bar = barSeconds(tempo);
  const melody = melodyBars();
  const totalBars = getSong('jingle-bells')!.bars;
  const events: SongNoteEvent[] = [];

  // ── Intro bar: string swell, one bell peal, first jingle ──────────────────
  for (const midi of CHORD_VOICINGS.C.strings) {
    events.push({
      instrumentId: 'warm-strings', midi, velocity: 0.42,
      startTime: 0, duration: bar, releaseSec: 0.45,
    });
  }
  events.push({ instrumentId: 'tubular-bells', midi: 72, velocity: 0.5, startTime: 0, duration: bar * 0.9, releaseSec: 0.4 });
  events.push({ instrumentId: 'sleigh-bells', midi: 60, velocity: 0.55, startTime: 0 });
  events.push({ instrumentId: 'sleigh-bells', midi: 61, velocity: 0.4, startTime: bar * 0.5 });

  // ── Melody, bell counter-melody, strings, piano and festive percussion ───
  for (let barIndex = 1; barIndex < totalBars; barIndex++) {
    const barStart = barIndex * bar;
    const chord = CHORDS[Math.min(barIndex, CHORDS.length - 1)];
    const voicing = CHORD_VOICINGS[chord];
    const isCadence = barIndex === totalBars - 1;
    const melodyBar = melody[barIndex] ?? { beats: [] };

    for (const [midi, lengthBeats, startBeat] of melodyBar.beats) {
      const startTime = barStart + startBeat * beat;
      const duration = lengthBeats * beat;
      // Bell melody, with a soft piano doubling an octave below for body.
      events.push({
        instrumentId: 'glockenspiel', midi, velocity: 0.8,
        startTime, duration: Math.max(0.12, duration * 0.92), releaseSec: 0.25,
      });
      events.push({
        instrumentId: 'grand-piano', midi: midi - 12, velocity: 0.3,
        startTime, duration: Math.max(0.12, duration * 0.9), releaseSec: 0.3,
      });
    }

    // Warm string pad: one sustained chord per bar.
    for (const midi of voicing.strings) {
      events.push({
        instrumentId: 'warm-strings', midi, velocity: 0.34,
        startTime: barStart, duration: bar, releaseSec: 0.4,
      });
    }

    // A bell peal on every chord change, and the closing peal on the cadence.
    if (barIndex === 1 || isCadence || barIndex % 4 === 1) {
      for (const midi of voicing.bells) {
        events.push({
          instrumentId: 'tubular-bells', midi, velocity: 0.45,
          startTime: barStart, duration: bar * (isCadence ? 1 : 0.5), releaseSec: 0.45,
        });
      }
    }

    // Sleigh bells on beats 2 and 4 — the classic jingle pulse.
    for (const beatIndex of [1, 3]) {
      events.push({
        instrumentId: 'sleigh-bells', midi: beatIndex === 1 ? 60 : 61,
        velocity: 0.6, startTime: barStart + beatIndex * beat,
      });
    }

    // Soft shaker on every eighth note, alternating two real shaker samples.
    const eighth = beat / 2;
    for (let i = 0; i < 8; i++) {
      events.push({
        instrumentId: 'shaker', midi: i % 2 === 0 ? 60 : 61,
        velocity: i % 2 === 0 ? 0.42 : 0.32,
        startTime: barStart + i * eighth,
      });
    }
  }

  return events.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
}


// ---------------------------------------------------------------------------
// Carols
//
// All four melodies are traditional / public domain. Each is written as
// [midi, lengthInBeats, startBeat] on the same 4/4 grid as Jingle Bells, with
// one chord per bar, so they play through the identical transport and export.
// ---------------------------------------------------------------------------

const F4 = 65;
const A4 = 69;
const B4 = 71;
const C4 = 60;
const D4 = 62;
const G3 = 55;
const A3 = 57;
const B3 = 59;
const D3 = 50;
const E3 = 52;
const F3 = 53;
const G2 = 43;
const C3 = 48;
const F2 = 41;
const A5 = 81;
const C6 = 84;
const D6 = 86;

/**
 * Melodies and one-chord-per-bar harmony for each carol.
 *
 * `beats: [[midi, lengthInBeats, startBeat], …]` per bar; an empty bar is a
 * rest (used for the intro, which the arrangement fills with a pad swell).
 */
interface CarolStock {
  melody: Array<Array<[number, number, number]>>;
  chords: Array<'C' | 'F' | 'G' | 'Am' | 'Dm' | 'Em' | 'G7' | 'Am7'>;
}

const CAROL_VOICINGS: Record<
  'C' | 'F' | 'G' | 'Am' | 'Dm' | 'Em' | 'G7' | 'Am7',
  { strings: number[]; piano: number[]; bells: number[] }
> = {
  C: { strings: [48, 55, 60], piano: [60, 64, 67], bells: [72, 76, 79] },
  F: { strings: [53, 57, 60], piano: [60, 65, 69], bells: [72, 77, 81] },
  G: { strings: [50, 55, 59], piano: [59, 62, 67], bells: [71, 74, 79] },
  G7: { strings: [50, 55, 59], piano: [59, 62, 65], bells: [71, 74, 77] },
  Am: { strings: [45, 52, 57], piano: [57, 60, 64], bells: [69, 72, 76] },
  Am7: { strings: [45, 52, 55], piano: [57, 60, 64], bells: [69, 72, 76] },
  Dm: { strings: [50, 53, 57], piano: [62, 65, 69], bells: [74, 77, 81] },
  Em: { strings: [52, 55, 59], piano: [64, 67, 71], bells: [76, 79, 83] },
};

const SILENT_NIGHT: CarolStock = {
  melody: [
    [],
    [[G4, 1.5, 0], [A4, 0.5, 1.5], [G4, 1, 2], [E4, 1, 3]],
    [[E4, 3, 0], [G4, 1, 3]],
    [[A4, 1.5, 0], [B4, 0.5, 1.5], [A4, 1, 2], [F4, 1, 3]],
    [[F4, 3, 0], [D4, 1, 3]],
    [[D5, 1.5, 0], [D5, 0.5, 1.5], [B4, 1, 2], [C5, 1, 3]],
    [[C5, 3, 0], [A4, 1, 3]],
    [[A4, 1.5, 0], [B4, 0.5, 1.5], [A4, 1, 2], [G4, 1, 3]],
    [[G4, 3, 0], [D5, 1, 3]],
    [[D5, 1.5, 0], [F5, 0.5, 1.5], [E5, 1, 2], [C5, 1, 3]],
    [[C5, 2, 0], [A4, 1, 2], [G4, 1, 3]],
    [[A4, 2, 0], [F4, 1, 2], [F4, 1, 3]],
    [[G4, 4, 0]],
  ],
  chords: ['C', 'C', 'C', 'F', 'C', 'Am', 'C', 'C', 'G', 'C', 'C', 'F', 'C'],
};

const DECK_THE_HALLS: CarolStock = {
  melody: [
    [],
    // A section: "Deck the halls with boughs of holly"
    [[G4, 1, 0], [F4, 1, 1], [G4, 1, 2], [A4, 1, 3]],
    [[B4, 2, 0], [A4, 1, 2], [G4, 1, 3]],
    [[F4, 2, 0], [E4, 2, 2]],
    [[D4, 1, 0], [E4, 1, 1], [F4, 1, 2], [D4, 1, 3]],
    [[C4, 2, 0], [E4, 2, 2]],
    [[D4, 2, 0], [F4, 2, 2]],
    // A section again: "Don we now our gay apparel"
    [[G4, 1, 0], [F4, 1, 1], [G4, 1, 2], [A4, 1, 3]],
    [[B4, 2, 0], [A4, 1, 2], [G4, 1, 3]],
    [[F4, 2, 0], [E4, 2, 2]],
    [[D4, 1, 0], [E4, 1, 1], [F4, 1, 2], [D4, 1, 3]],
    [[C4, 2, 0], [E4, 2, 2]],
    // A section once more, then the "Fa la la" tail.
    [[G4, 1, 0], [F4, 1, 1], [G4, 1, 2], [A4, 1, 3]],
    [[B4, 2, 0], [A4, 1, 2], [G4, 1, 3]],
    [[F4, 2, 0], [E4, 2, 2]],
    [[D4, 1, 0], [E4, 1, 1], [F4, 1, 2], [D4, 1, 3]],
    [[C4, 2, 0], [G4, 2, 2]],
    [[F4, 4, 0]],
  ],
  chords: [
    'C',
    'C', 'G', 'C', 'C', 'G', 'C',
    'C', 'G', 'C', 'C', 'G', 'C',
    'C', 'G', 'C', 'C', 'G', 'C',
  ],
};

const WE_WISH_YOU: CarolStock = {
  melody: [
    [],
    // Intro bar is silent, then the two-bar verse "We wish you a merry Christmas".
    [[C5, 1, 0], [C5, 1, 1], [C5, 1, 2], [C5, 1, 3]],
    [[C5, 1, 0], [D5, 1, 1], [C5, 1, 2], [C5, 1, 3]],
    // Chorus "Good tidings we bring…"
    [[C5, 1, 0], [F5, 1, 1], [D5, 1.5, 2], [C5, 1, 3.5]],
    [[C5, 1, 0], [F5, 1, 1], [D5, 1, 2], [C5, 1, 3]],
    [[G5, 1, 0], [F5, 1, 1], [D5, 1, 2], [C5, 1, 3]],
    [[C5, 1, 0], [C5, 1, 1], [D5, 1, 2], [F5, 1, 3]],
    [[F5, 1.5, 0], [C5, 1, 2], [C5, 1, 3]],
    [[F5, 1, 0], [D5, 1.5, 2], [C5, 1.5, 3.5]],
    [[F5, 1, 0], [D5, 1, 1], [C5, 1, 2], [F5, 1, 4]],
    [[G5, 1, 0], [F5, 1, 1], [C5, 1, 2], [C5, 1, 3]],
    [[G5, 2, 0], [F5, 2, 2]],
    [[F5, 4, 0]],
  ],
  chords: ['C', 'C', 'C', 'C', 'C', 'C', 'C', 'C', 'C', 'C', 'G7', 'C', 'C'],
};

const JOY_TO_THE_WORLD: CarolStock = {
  melody: [
    [],
    [[C5, 2, 0], [B4, 1, 2], [A4, 1, 3]],
    [[G4, 2, 0], [F4, 1, 2], [E4, 1, 3]],
    [[D4, 2, 0], [E4, 1, 2], [F4, 1, 3]],
    [[G4, 2, 0], [F4, 1, 2], [E4, 1, 3]],
    [[D4, 2, 0], [E4, 1, 2], [D4, 1, 3]],
    [[C4, 2, 0], [D4, 1, 2], [E4, 1, 3]],
    [[F4, 2, 0], [E4, 1, 2], [D4, 1, 3]],
    [[B4, 2, 0], [A4, 1, 2], [G4, 1, 3]],
    [[C5, 2, 0], [B4, 1, 2], [A4, 1, 3]],
    [[G4, 2, 0], [F4, 1, 2], [E4, 1, 3]],
    [[D4, 4, 0]],
    [[C4, 4, 0]],
  ],
  chords: ['C', 'C', 'F', 'G', 'C', 'F', 'C', 'G', 'C', 'F', 'G', 'C', 'C'],
};

const CAROL_STOCK: Partial<Record<SongId, CarolStock>> = {
  'silent-night': SILENT_NIGHT,
  'deck-the-halls': DECK_THE_HALLS,
  'we-wish-you': WE_WISH_YOU,
  'joy-to-the-world': JOY_TO_THE_WORLD,
};

/** Which instruments carry each carol, so the arrangements sound different. */
interface CarolArrangement {
  melody: string;
  /** Doubles the melody for body (an octave below). */
  doubling?: string;
  pad: string;
  /** Bell/chime part on chord changes. */
  chimes?: string;
  /** Adds a drum-kit backbeat and a bass line. */
  rhythm?: boolean;
}

const CAROL_ARRANGEMENTS: Partial<Record<SongId, CarolArrangement>> = {
  'silent-night': { melody: 'solo-violin', doubling: 'warm-strings', pad: 'warm-strings', chimes: 'tubular-bells' },
  'deck-the-halls': { melody: 'glockenspiel', doubling: 'grand-piano', pad: 'warm-strings', chimes: 'sleigh-bells', rhythm: true },
  'we-wish-you': { melody: 'glockenspiel', doubling: 'grand-piano', pad: 'warm-strings', chimes: 'tubular-bells', rhythm: true },
  'joy-to-the-world': { melody: 'trumpet', doubling: 'brass-section', pad: 'orchestral-strings', chimes: 'timpani', rhythm: true },
};

function buildCarolEvents(id: SongId, tempo: number): SongNoteEvent[] {
  const stock = CAROL_STOCK[id];
  const arrangement = CAROL_ARRANGEMENTS[id];
  const song = getSong(id);
  if (!stock || !arrangement || !song) return [];

  const beat = stepSeconds(tempo) * 4;
  const bar = barSeconds(tempo);
  const events: SongNoteEvent[] = [];
  const totalBars = song.bars;

  // Intro bar: the pad alone, so every song starts without a hole.
  for (const midi of CAROL_VOICINGS[stock.chords[0]].strings) {
    events.push({ instrumentId: arrangement.pad, midi, velocity: 0.38, startTime: 0, duration: bar, releaseSec: 0.45 });
  }
  if (arrangement.chimes === 'tubular-bells') {
    events.push({ instrumentId: 'tubular-bells', midi: 72, velocity: 0.45, startTime: 0, duration: bar * 0.9, releaseSec: 0.4 });
  }

  for (let barIndex = 1; barIndex < totalBars; barIndex++) {
    const barStart = barIndex * bar;
    const chord = stock.chords[Math.min(barIndex, stock.chords.length - 1)];
    const voicing = CAROL_VOICINGS[chord];
    const melodyBar = stock.melody[barIndex] ?? [];
    const isLast = barIndex === totalBars - 1;

    // Melody, plus its doubling an octave below.
    for (const [midi, lengthBeats, startBeat] of melodyBar) {
      const startTime = barStart + startBeat * beat;
      const duration = Math.max(0.12, lengthBeats * beat * 0.94);
      events.push({ instrumentId: arrangement.melody, midi, velocity: 0.78, startTime, duration, releaseSec: 0.22 });
      if (arrangement.doubling) {
        events.push({
          instrumentId: arrangement.doubling,
          midi: midi - 12,
          velocity: 0.3,
          startTime,
          duration: duration * 0.95,
          releaseSec: 0.3,
        });
      }
    }

    // One sustained pad chord per bar.
    for (const midi of voicing.strings) {
      events.push({ instrumentId: arrangement.pad, midi, velocity: 0.32, startTime: barStart, duration: bar, releaseSec: 0.4 });
    }

    // Chimes on the bar line, and a full peal on the final cadence.
    if (arrangement.chimes && (barIndex === 1 || barIndex % 4 === 1 || isLast)) {
      if (arrangement.chimes === 'sleigh-bells') {
        for (const beatIndex of [1, 3]) {
          events.push({ instrumentId: 'sleigh-bells', midi: beatIndex === 1 ? 60 : 61, velocity: 0.55, startTime: barStart + beatIndex * beat });
        }
      } else if (arrangement.chimes === 'timpani') {
        events.push({ instrumentId: 'timpani', midi: 41, velocity: 0.5, startTime: barStart });
      } else {
        for (const midi of voicing.bells) {
          events.push({
            instrumentId: arrangement.chimes,
            midi,
            velocity: 0.42,
            startTime: barStart,
            duration: bar * (isLast ? 1 : 0.5),
            releaseSec: 0.45,
          });
        }
      }
    }

    // Optional kit: a soft backbeat and a bass note on each half bar.
    if (arrangement.rhythm) {
      events.push({ instrumentId: 'kick', midi: 36, velocity: 0.55, startTime: barStart });
      events.push({ instrumentId: 'snare', midi: 38, velocity: 0.4, startTime: barStart + 2 * beat });
      events.push({ instrumentId: 'fingerstyle-bass', midi: voicing.strings[0] - 12, velocity: 0.42, startTime: barStart, duration: 2 * beat, releaseSec: 0.15 });
      events.push({ instrumentId: 'fingerstyle-bass', midi: voicing.strings[0] - 12, velocity: 0.36, startTime: barStart + 2 * beat, duration: 2 * beat, releaseSec: 0.15 });
    }
  }

  return events.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
}

/** Note events for a song on the tempo grid, or `[]` for no/unknown song. */
export function buildSongEvents(id: SongId | null, tempo: number): SongNoteEvent[] {
  if (id === 'jingle-bells') return buildJingleBellsEvents(tempo);
  if (id && CAROL_STOCK[id]) return buildCarolEvents(id, tempo);
  return [];
}

/** Human-readable summary, handy for tests and diagnostics. */
export function describeSongEvent(event: SongNoteEvent): string {
  return `${event.instrumentId} ${midiToNoteName(event.midi)} @ ${event.startTime.toFixed(3)}s`;
}
