import { describe, expect, it } from 'vitest';
import {
  KEYS,
  KEYBOARD_SCALES,
  chordTypeForKeyScale,
  getScaleNoteNames,
  getScalePitchClasses,
  isMidiInScale,
  isMidiScaleRoot,
} from './scales';

describe('Key & Scale theory engine (12 keys × 9 scales)', () => {
  it('exposes all 12 chromatic keys and all 9 required musical scales', () => {
    expect(KEYS).toEqual(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']);
    expect(KEYBOARD_SCALES.map((s) => s.name)).toEqual([
      'Major',
      'Minor',
      'Major Blues',
      'Minor Blues',
      'Pentatonic',
      'Minor Pentatonic',
      'Mohanam (Telugu 5-note)',
      'Sindhu Bhairavi (Telugu minor)',
      'Chromatic',
    ]);
  });

  it('builds the Telugu scales from the right notes', () => {
    // Mohanam on C is the five-note S R2 G3 P D2 — no fourth, no seventh.
    expect(getScaleNoteNames('C', 'mohanam')).toEqual(['C', 'D', 'E', 'G', 'A']);
    // The same rag on G: G A B D E.
    expect(getScaleNoteNames('G', 'mohanam')).toEqual(['G', 'A', 'B', 'D', 'E']);
    // Sindhu Bhairavi is a minor scale with a natural sixth.
    expect(getScaleNoteNames('C', 'sindhu-bhairavi')).toEqual(['C', 'D', 'D#', 'F', 'G', 'G#', 'A#']);
    // And the chord each degree gets stays inside the key, so one-finger
    // accompaniment in Mohanam never produces an out-of-scale triad.
    expect(chordTypeForKeyScale(0, 'C', 'mohanam')).toBe('major');
    expect(chordTypeForKeyScale(2, 'C', 'mohanam')).toBe('minor');
    expect(chordTypeForKeyScale(7, 'C', 'mohanam')).toBe('major');
  });

  it('computes C# Minor notes, root highlighting, and diatonic chord qualities accurately', () => {
    expect(getScaleNoteNames('C#', 'minor')).toEqual(['C#', 'D#', 'E', 'F#', 'G#', 'A', 'B']);
    expect(isMidiScaleRoot(49, 'C#')).toBe(true); // C#3
    expect(isMidiScaleRoot(61, 'C#')).toBe(true); // C#4
    expect(isMidiScaleRoot(60, 'C#')).toBe(false); // C4

    // Scale membership for C# Minor
    expect(isMidiInScale(61, 'C#', 'minor')).toBe(true); // C#4
    expect(isMidiInScale(63, 'C#', 'minor')).toBe(true); // D#4
    expect(isMidiInScale(64, 'C#', 'minor')).toBe(true); // E4
    expect(isMidiInScale(66, 'C#', 'minor')).toBe(true); // F#4
    expect(isMidiInScale(60, 'C#', 'minor')).toBe(false); // C4 (not in C# minor)
    expect(isMidiInScale(65, 'C#', 'minor')).toBe(false); // F4 (not in C# minor)

    // Diatonic chords in C# Minor: i=C#m, ii°=D#dim, III=E, iv=F#m, v=G#m, VI=A, VII=B
    expect(chordTypeForKeyScale(1, 'C#', 'minor')).toBe('minor');
    expect(chordTypeForKeyScale(3, 'C#', 'minor')).toBe('dim');
    expect(chordTypeForKeyScale(4, 'C#', 'minor')).toBe('major');
    expect(chordTypeForKeyScale(6, 'C#', 'minor')).toBe('minor');
    expect(chordTypeForKeyScale(8, 'C#', 'minor')).toBe('minor');
    expect(chordTypeForKeyScale(9, 'C#', 'minor')).toBe('major');
    expect(chordTypeForKeyScale(11, 'C#', 'minor')).toBe('major');
  });

  it('computes Major Blues, Minor Blues, Pentatonic, Minor Pentatonic, and Chromatic scales accurately', () => {
    expect(getScaleNoteNames('C', 'major-blues')).toEqual(['C', 'D', 'D#', 'E', 'G', 'A']);
    expect(getScaleNoteNames('A', 'minor-blues')).toEqual(['A', 'C', 'D', 'D#', 'E', 'G']);
    expect(getScaleNoteNames('G', 'pentatonic')).toEqual(['G', 'A', 'B', 'D', 'E']);
    expect(getScaleNoteNames('E', 'minor-pentatonic')).toEqual(['E', 'G', 'A', 'B', 'D']);
    expect(getScalePitchClasses('F#', 'chromatic').size).toBe(12);
  });
});
