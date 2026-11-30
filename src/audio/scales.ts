/**
 * Musical Key & Scale Theory Engine.
 * Supports all 12 keys and 7 scales (Major, Minor, Major Blues, Minor Blues,
 * Pentatonic, Minor Pentatonic, Chromatic) for keyboard highlighting, scale
 * guidance, and key-aware single-finger chord accompaniment.
 */
import type { MusicalKey } from '../types';
import type { ChordType } from './arranger';

export const KEYS: readonly MusicalKey[] = [
  'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B',
] as const;

export type KeyboardScaleId =
  | 'major'
  | 'minor'
  | 'major-blues'
  | 'minor-blues'
  | 'pentatonic'
  | 'minor-pentatonic'
  | 'chromatic';

export interface ScaleDef {
  id: KeyboardScaleId;
  name: string;
  intervals: readonly number[];
  /** Default diatonic triad quality indexed by semitone offset from key root (for key-aware single-finger chords). */
  degreeChordTypes: Partial<Record<number, ChordType>>;
}

export const KEYBOARD_SCALES: readonly ScaleDef[] = [
  {
    id: 'major',
    name: 'Major',
    intervals: [0, 2, 4, 5, 7, 9, 11],
    degreeChordTypes: {
      0: 'major', // I
      2: 'minor', // ii
      4: 'minor', // iii
      5: 'major', // IV
      7: 'major', // V
      9: 'minor', // vi
      11: 'dim',  // vii°
    },
  },
  {
    id: 'minor',
    name: 'Minor',
    intervals: [0, 2, 3, 5, 7, 8, 10],
    degreeChordTypes: {
      0: 'minor', // i
      2: 'dim',   // ii°
      3: 'major', // III
      5: 'minor', // iv
      7: 'minor', // v
      8: 'major', // VI
      10: 'major', // VII
    },
  },
  {
    id: 'major-blues',
    name: 'Major Blues',
    intervals: [0, 2, 3, 4, 7, 9],
    degreeChordTypes: {
      0: '7',
      2: 'minor',
      3: 'dim',
      4: 'minor',
      5: '7',
      7: '7',
      9: 'minor',
    },
  },
  {
    id: 'minor-blues',
    name: 'Minor Blues',
    intervals: [0, 3, 5, 6, 7, 10],
    degreeChordTypes: {
      0: 'm7',
      3: 'major',
      5: 'm7',
      6: 'dim',
      7: 'm7',
      10: '7',
    },
  },
  {
    id: 'pentatonic',
    name: 'Pentatonic',
    intervals: [0, 2, 4, 7, 9],
    degreeChordTypes: {
      0: 'major',
      2: 'minor',
      4: 'minor',
      5: 'major',
      7: 'major',
      9: 'minor',
    },
  },
  {
    id: 'minor-pentatonic',
    name: 'Minor Pentatonic',
    intervals: [0, 3, 5, 7, 10],
    degreeChordTypes: {
      0: 'minor',
      3: 'major',
      5: 'minor',
      7: 'minor',
      8: 'major',
      10: 'major',
    },
  },
  {
    id: 'chromatic',
    name: 'Chromatic',
    intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    degreeChordTypes: {},
  },
] as const;

const SCALE_MAP = new Map<KeyboardScaleId, ScaleDef>(KEYBOARD_SCALES.map((s) => [s.id, s]));

export function keyToPitchClass(key: MusicalKey): number {
  const idx = KEYS.indexOf(key);
  return idx >= 0 ? idx : 0;
}

export function getScaleDef(scale: KeyboardScaleId): ScaleDef {
  return SCALE_MAP.get(scale) ?? KEYBOARD_SCALES[0];
}

export function getScalePitchClasses(key: MusicalKey, scale: KeyboardScaleId): Set<number> {
  const root = keyToPitchClass(key);
  const def = getScaleDef(scale);
  return new Set(def.intervals.map((iv) => (root + iv) % 12));
}

export function isMidiInScale(midi: number, key: MusicalKey, scale: KeyboardScaleId): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return getScalePitchClasses(key, scale).has(pc);
}

export function isMidiScaleRoot(midi: number, key: MusicalKey): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === keyToPitchClass(key);
}

export function getScaleNoteNames(key: MusicalKey, scale: KeyboardScaleId): string[] {
  const root = keyToPitchClass(key);
  const def = getScaleDef(scale);
  return def.intervals.map((iv) => KEYS[(root + iv) % 12]);
}

/**
 * Returns the musically appropriate chord quality for a single-finger root pitch class
 * in the active `(key, scale)` — e.g. pressing C# in C# Minor yields `minor`,
 * pressing E in C# Minor yields `major`, pressing F# in C# Minor yields `minor`.
 */
export function chordTypeForKeyScale(rootPc: number, key: MusicalKey, scale: KeyboardScaleId): ChordType {
  const keyRoot = keyToPitchClass(key);
  const degree = (((rootPc - keyRoot) % 12) + 12) % 12;
  const def = getScaleDef(scale);
  const mapped = def.degreeChordTypes[degree];
  if (mapped) return mapped;
  return scale === 'minor' || scale === 'minor-blues' || scale === 'minor-pentatonic' ? 'minor' : 'major';
}
