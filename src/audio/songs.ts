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

export type SongId = 'jingle-bells';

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

/** Note events for a song on the tempo grid, or `[]` for no/unknown song. */
export function buildSongEvents(id: SongId | null, tempo: number): SongNoteEvent[] {
  if (id === 'jingle-bells') return buildJingleBellsEvents(tempo);
  return [];
}

/** Human-readable summary, handy for tests and diagnostics. */
export function describeSongEvent(event: SongNoteEvent): string {
  return `${event.instrumentId} ${midiToNoteName(event.midi)} @ ${event.startTime.toFixed(3)}s`;
}
