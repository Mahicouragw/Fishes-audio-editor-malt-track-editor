import { describe, expect, it } from 'vitest';
import {
  chordsForProgression,
  PROGRESSIONS,
  progressionById,
  progressionDegrees,
  type ProgressionQuality,
} from './progressions';

/** Major-scale interval table, the commonest case. */
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
/** Mohanam — the five-note rag the Telugu mode uses. */
const MOHANAM = [0, 2, 4, 7, 9];
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** The diatonic quality a major scale gives each degree. */
const MAJOR_QUALITIES: ProgressionQuality[] = [
  'major', 'minor', 'minor', 'major', 'major', 'minor', 'dim',
];

describe('the progression catalogue', () => {
  it('offers more than one progression, which is the point of the request', () => {
    expect(PROGRESSIONS.length).toBeGreaterThanOrEqual(10);
  });

  it('has a unique id for every progression', () => {
    const ids = PROGRESSIONS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('never contains a degree below 1, which would index off the front of the scale', () => {
    for (const p of PROGRESSIONS) {
      for (const d of progressionDegrees(p)) {
        expect(Number.isInteger(d)).toBe(true);
        expect(d).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('gives every progression a name and a description that says what it is for', () => {
    for (const p of PROGRESSIONS) {
      expect(p.name.length).toBeGreaterThan(0);
      // A description that is just the name repeated is not a description.
      expect(p.description.length).toBeGreaterThan(20);
    }
  });

  it('finds a progression by id and returns null for anything else', () => {
    expect(progressionById('I-V-vi-IV')?.name).toContain('I – V – vi – IV');
    expect(progressionById('made-up')).toBeNull();
    expect(progressionById(null)).toBeNull();
  });
});

describe('turning a progression into chords', () => {
  const qualityOf = (i: number) => MAJOR_QUALITIES[i % 7];

  it('builds I–V–vi–IV correctly in C major', () => {
    const p = progressionById('I-V-vi-IV')!;
    const chords = chordsForProgression(p, MAJOR, 0, qualityOf, (pc) => NOTE[pc]);
    expect(chords.map((c) => c.root)).toEqual([0, 7, 9, 5]); // C G A F
    // The qualities come from the scale, so vi is minor without being told.
    expect(chords.map((c) => c.type)).toEqual(['major', 'major', 'minor', 'major']);
  });

  it('transposes with the key without changing the progression', () => {
    const p = progressionById('I-V-vi-IV')!;
    const inD = chordsForProgression(p, MAJOR, 2, qualityOf, (pc) => NOTE[pc]);
    // D major: D A B G — same shape, different key.
    expect(inD.map((c) => c.root)).toEqual([2, 9, 11, 7]);
  });

  it('respects an explicitly named quality over the scale default', () => {
    // i–VI–III–VII names its qualities because the scale would give different
    // ones: a minor key is not simply "the major qualities shifted".
    const p = progressionById('i-VI-III-VII')!;
    const chords = chordsForProgression(p, MAJOR, 9, qualityOf, (pc) => NOTE[pc]); // A
    expect(chords[0].type).toBe('minor');
    expect(chords[1].type).toBe('major');
  });

  it('puts a slash chord over the previous root, and leaves the first bar alone', () => {
    const p = {
      id: 'test-slash',
      name: 'test',
      description: 'a test progression with one slash chord',
      steps: [
        { degree: 1 },
        { degree: 4, slash: true },
      ],
    };
    const chords = chordsForProgression(p, MAJOR, 0, qualityOf, (pc) => NOTE[pc]);
    // Bar 2 is IV (F) over bar 1's root (C).
    expect(chords[1].root).toBe(5);
    expect(chords[1].bassRoot).toBe(0);
    // Bar 1 has nothing under it yet, so its bass is its own root.
    expect(chords[0].bassRoot).toBe(chords[0].root);
  });

  it('does not walk off a five-note scale', () => {
    /*
     * The trap this guards: a degree indexes the SCALE, not the seven-note
     * diatonic set. In Mohanam (5 notes) a 'vi' would wrap back to the tonic.
     * Wrapping is predictable and is what the engine's buildModeProgression
     * already does, so it is allowed — but it must never produce `undefined`,
     * which would become a NaN note and silence the whole bar.
     */
    const p = progressionById('I-V-vi-IV')!;
    const chords = chordsForProgression(
      p,
      MOHANAM,
      2, // D
      () => 'major',
      (pc) => NOTE[pc],
    );
    for (const c of chords) {
      expect(Number.isInteger(c.root)).toBe(true);
      expect(c.root).toBeGreaterThanOrEqual(0);
      expect(c.root).toBeLessThan(12);
      expect(c.name).not.toContain('undefined');
    }
  });

  it('refuses a degree that is not a whole scale position', () => {
    const bad = {
      id: 'bad',
      name: 'bad',
      description: 'a progression with a nonsense degree',
      steps: [{ degree: 0 }],
    };
    expect(() => chordsForProgression(bad, MAJOR, 0, qualityOf, (pc) => NOTE[pc])).toThrow(
      /not a scale position/,
    );
  });
});
