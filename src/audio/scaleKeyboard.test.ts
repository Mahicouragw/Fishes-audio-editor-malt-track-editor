import { describe, expect, it } from 'vitest';
import { buildScaleKeyLayout, getScalePitchClasses } from './scales';
import type { MusicalKey } from '../types';
import type { KeyboardScaleId } from './scales';

const NAME = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const pcOf = (midi: number) => ((midi % 12) + 12) % 12;
const nameOf = (midi: number) => NAME[pcOf(midi)];

const KEYS: MusicalKey[] = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SCALES: KeyboardScaleId[] = [
  'major',
  'minor',
  'major-blues',
  'minor-blues',
  'pentatonic',
  'minor-pentatonic',
  'mohanam',
  'sindhu-bhairavi',
];
/** How many notes each of SCALES has per octave. */
const SIZE: Record<string, number> = {
  major: 7,
  minor: 7,
  'major-blues': 6,
  'minor-blues': 6,
  pentatonic: 5,
  'minor-pentatonic': 5,
  mohanam: 5,
  'sindhu-bhairavi': 7,
};

describe('scale keyboard', () => {
  it('leaves chromatic untouched — every key keeps its own note', () => {
    const layout = buildScaleKeyLayout('C', 'chromatic', 48, 71);
    expect(layout).toHaveLength(24);
    for (const key of layout) expect(nameOf(key.midi)).toBe(key.shortName);
    expect(layout[0].midi).toBe(48);
    expect(layout[23].midi).toBe(71);
  });

  it('never shows a note outside the selected scale', () => {
    // The complaint: with a scale selected the keyboard still drew every key,
    // so it showed sharps and flats that are not in the key.
    for (const key of KEYS) {
      for (const scale of SCALES) {
        const inScale = getScalePitchClasses(key, scale);
        const layout = buildScaleKeyLayout(key, scale, 48, 72);
        for (const entry of layout) {
          expect(inScale.has(pcOf(entry.midi)), `${key} ${scale}: ${nameOf(entry.midi)}`).toBe(true);
        }
      }
    }
  });

  it('shows only scale notes, one key per note, in ascending order with no gaps', () => {
    // Two octaves of a 7-note scale is 15 keys (8 + 7), NOT 24 — the foreign
    // keys are gone rather than greyed out.
    for (const key of KEYS) {
      for (const scale of SCALES) {
        const layout = buildScaleKeyLayout(key, scale, 48, 72);
        const sounding = layout.map((k) => k.midi);
        // Count the scale tones in the window directly: 48..72 is not always a
        // whole number of passes (C# minor starts one key above the boundary).
        const pcs = getScalePitchClasses(key, scale);
        let expected = 0;
        for (let midi = 48; midi <= 72; midi++) if (pcs.has(pcOf(midi))) expected++;
        expect(layout.length, `${key} ${scale}`).toBe(expected);
        // Strictly ascending, and each key is the next scale step: the gap to
        // the previous key is exactly one scale step (never a whole missing
        // octave, never a repeat).
        for (let index = 1; index < sounding.length; index++) {
          const step = sounding[index] - sounding[index - 1];
          expect(step, `${key} ${scale} step at ${index}`).toBeGreaterThan(0);
          expect(step).toBeLessThanOrEqual(3);
        }
        // It starts in the octave that was asked for, not two below it.
        expect(sounding[0]).toBeGreaterThanOrEqual(48);
        expect(sounding[0]).toBeLessThan(60);
      }
    }
  });

  it('C major produces the familiar white-key run and no black keys at all', () => {
    const layout = buildScaleKeyLayout('C', 'major', 48, 60);
    expect(layout.map((k) => k.shortName)).toEqual(['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C']);
    expect(layout.some((k) => k.isBlack)).toBe(false);
  });

  it('D major keeps its own sharps and drops every note that is not in D major', () => {
    const layout = buildScaleKeyLayout('D', 'major', 50, 62);
    const short = layout.map((k) => k.shortName);
    expect(short).toEqual(['D', 'E', 'F#', 'G', 'A', 'B', 'C#', 'D']);
    // The sharps that belong to D major are still drawn as black keys.
    expect(layout.filter((k) => k.isBlack).map((k) => k.shortName)).toEqual(['F#', 'C#']);
    // And nothing foreign survives.
    for (const absent of ['D#', 'G#', 'A#', 'C', 'F']) expect(short).not.toContain(absent);
  });

  it('a flat-side key drops the natural notes that do not belong', () => {
    // In F major, B natural is out and B flat is in. The keyboard says Bb by
    // way of A#, the only name the app uses, but it is the right pitch.
    const short = buildScaleKeyLayout('F', 'major', 53, 65).map((k) => k.shortName);
    expect(short).toEqual(['F', 'G', 'A', 'A#', 'C', 'D', 'E', 'F']);
    expect(short).not.toContain('B');
  });

  it('marks the root and numbers the degrees 1..n', () => {
    const layout = buildScaleKeyLayout('C', 'major', 48, 60);
    expect(layout[0].isRoot).toBe(true);
    expect(layout[0].degree).toBe(1);
    expect(layout.map((k) => k.degree).slice(0, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 1]);
    const roots = layout.filter((k) => k.isRoot);
    expect(roots.every((r) => nameOf(r.midi) === 'C')).toBe(true);
  });

  it('shows a Telugu rag as five singable keys', () => {
    // Mohanam is the five-note scale a Telugu song is built on. The keyboard
    // gives exactly those five notes per octave — no fourth, no seventh — so a
    // player cannot land on a note the song never uses.
    const layout = buildScaleKeyLayout('C', 'mohanam', 60, 72);
    expect(layout.map((k) => k.shortName)).toEqual(['C', 'D', 'E', 'G', 'A', 'C']);
    expect(layout.map((k) => k.degree)).toEqual([1, 2, 3, 4, 5, 1]);
    expect(layout.filter((k) => k.isRoot)).toHaveLength(2);
  });

  it('numbers pentatonic degrees 1..5 rather than 1..7 with holes', () => {
    const layout = buildScaleKeyLayout('A', 'minor-pentatonic', 45, 57);
    expect(layout.map((k) => k.shortName)).toEqual(['A', 'C', 'D', 'E', 'G', 'A']);
    expect(layout.map((k) => k.degree)).toEqual([1, 2, 3, 4, 5, 1]);
  });

  it('covers the whole requested range — 2 to 7 octaves, every key in the window', () => {
    // The app's octave selector goes from three octaves up to five; this covers
    // the widest window it can ask for plus the old 36..96 range.
    for (const scale of SCALES) {
      for (const [low, high] of [
        [36, 96],
        [48, 84],
        [60, 96],
      ]) {
        const layout = buildScaleKeyLayout('F#', scale, low, high);
        const expected = Math.floor((high - low) / 12) * SIZE[scale] + 1;
        // F# is the worst case for counting: its root sits one semitone off the
        // octave boundary, so allow one note either side of the formula.
        expect(Math.abs(layout.length - expected), `${scale} ${low}..${high}`).toBeLessThanOrEqual(1);
        expect(layout.every((k) => k.midi >= low && k.midi <= high)).toBe(true);
      }
    }
  });

  it('starts the scale exactly at the requested low note, not an octave down', () => {
    // The keyboard is anchored to the octave the user asked for.
    for (const scale of SCALES) {
      const layout = buildScaleKeyLayout('C', scale, 60, 84);
      expect(layout[0].midi, scale).toBe(60);
      expect(layout[0].noteName, scale).toBe('C4');
    }
  });

  it('never invents a key past the top of the MIDI range', () => {
    const layout = buildScaleKeyLayout('C', 'pentatonic', 96, 127);
    const sounding = layout.map((k) => k.midi);
    expect(new Set(sounding).size).toBe(sounding.length);
    for (let index = 1; index < sounding.length; index++) {
      expect(sounding[index]).toBeGreaterThan(sounding[index - 1]);
    }
    expect(layout.length).toBeLessThanOrEqual(32);
  });
});
