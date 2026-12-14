import { describe, it, expect } from 'vitest';
import {
  MAJOR_INTERVALS,
  MINOR_INTERVALS,
  PITCH_CLASSES,
  SCALES,
  getScale,
  scaleNotes,
  semitonesFrom,
  semitonesToScale,
  formatSemitones,
} from './scales';

describe('the 24 scales', () => {
  it('has exactly 12 major and 12 minor', () => {
    expect(SCALES).toHaveLength(24);
    expect(SCALES.filter((s) => s.quality === 'Major')).toHaveLength(12);
    expect(SCALES.filter((s) => s.quality === 'Minor')).toHaveLength(12);
  });

  it('covers every pitch class in both qualities exactly once', () => {
    for (const quality of ['Major', 'Minor'] as const) {
      const pcs = SCALES.filter((s) => s.quality === quality).map((s) => s.rootPc);
      expect(new Set(pcs).size).toBe(12);
      expect([...pcs].sort((a, b) => a - b)).toEqual([...Array(12).keys()]);
    }
  });

  it('names them the way the UI shows them', () => {
    expect(getScale('CMajor')?.label).toBe('C Major');
    expect(getScale('F#Minor')?.label).toBe('F# Minor');
    expect(getScale('A#Major')?.label).toBe('A# Major');
    expect(getScale('nonsense')).toBeUndefined();
  });

  it('uses the real major and minor interval patterns', () => {
    expect(MAJOR_INTERVALS).toEqual([0, 2, 4, 5, 7, 9, 11]);
    expect(MINOR_INTERVALS).toEqual([0, 2, 3, 5, 7, 8, 10]);
    // C major has no accidentals; C minor has the three flats.
    expect(scaleNotes(60, 'Major')).toEqual([60, 62, 64, 65, 67, 69, 71]);
    expect(scaleNotes(60, 'Minor')).toEqual([60, 62, 63, 65, 67, 68, 70]);
  });

  it('builds a scale from any starting octave without going backwards', () => {
    for (let midi = 36; midi < 84; midi += 7) {
      for (const quality of ['Major', 'Minor'] as const) {
        const notes = scaleNotes(midi, quality);
        expect(notes).toHaveLength(7);
        expect(notes[0] % 12).toBe(midi % 12);
        for (let i = 1; i < notes.length; i++) expect(notes[i]).toBeGreaterThan(notes[i - 1]);
      }
    }
  });
});

describe('semitone mapping', () => {
  it('always takes the shortest path, so it never drags the loop an octave', () => {
    for (let from = 0; from < 12; from++) {
      for (let to = 0; to < 12; to++) {
        const st = semitonesFrom(from, to);
        expect(st).toBeGreaterThanOrEqual(-6);
        expect(st).toBeLessThanOrEqual(6);
        // It must still land on the right pitch class.
        expect(((from + st) % 12 + 12) % 12).toBe(to);
      }
    }
  });

  it('maps a loop in F into all 12 majors and all 12 minors', () => {
    const F = 5;
    const majors = PITCH_CLASSES.map((pc) => semitonesToScale(F, `${pc}Major`));
    const minors = PITCH_CLASSES.map((pc) => semitonesToScale(F, `${pc}Minor`));
    // F to F is zero: staying put is a real option.
    expect(majors[5]).toBe(0);
    expect(minors[5]).toBe(0);
    // Every target is reachable, and the result is the shortest move.
    for (let i = 0; i < 12; i++) {
      expect(((F + majors[i]) % 12 + 12) % 12).toBe(i);
      expect(Math.abs(majors[i])).toBeLessThanOrEqual(6);
    }
    // Shifting the same letters up a semitone gives the same offsets.
    expect(semitonesToScale(6, 'F#Major')).toBe(0);
    expect(semitonesToScale(6, 'FMajor')).toBe(-1);
  });

  it('a scale and its parallel have the same offset, because they share a root', () => {
    // F major and F minor are both F. The mode does not move the loop.
    expect(semitonesToScale(5, 'FMajor')).toBe(semitonesToScale(5, 'FMinor'));
    expect(semitonesToScale(0, 'AMajor')).toBe(semitonesToScale(0, 'AMinor'));
  });

  it('returns 0 for an unknown scale instead of throwing', () => {
    expect(semitonesToScale(5, 'HMajor')).toBe(0);
  });

  it('formats offsets with an explicit sign', () => {
    expect(formatSemitones(0)).toBe('0');
    expect(formatSemitones(3)).toBe('+3');
    expect(formatSemitones(-1)).toBe('-1');
  });
});
