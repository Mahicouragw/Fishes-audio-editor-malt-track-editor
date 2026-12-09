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
  /** Raag-based scale used by Telugu/South Indian film and church songs. */
  | 'mohanam'
  | 'sindhu-bhairavi'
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
    // Mohanam: the pentatonic that carries a large share of Telugu melody —
    // S R2 G3 P D2 (C D E G A). A Telugu song played on these five notes
    // sounds like a Telugu song; on the full major scale it does not.
    id: 'mohanam',
    name: 'Mohanam (Telugu 5-note)',
    intervals: [0, 2, 4, 7, 9],
    degreeChordTypes: {
      0: 'major',
      2: 'minor',
      4: 'minor',
      7: 'major',
      9: 'minor',
    },
  },
  {
    // Sindhu Bhairavi: the other workhorse of Telugu devotional melody, a
    // minor-flavoured scale with both the flat and the natural sixth.
    id: 'sindhu-bhairavi',
    name: 'Sindhu Bhairavi (Telugu minor)',
    intervals: [0, 2, 3, 5, 7, 8, 10],
    degreeChordTypes: {
      0: 'minor',
      2: 'dim',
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

/** A key as it appears on the keyboard when a scale is selected. */
export interface ScaleKey {
  /** The note this key plays. Always a tone of the selected scale. */
  midi: number;
  /** Display name, e.g. "C4". */
  noteName: string;
  /** Just the pitch class name, e.g. "F#". Never a note outside the scale. */
  shortName: string;
  /**
   * True when the key is drawn black. This is the note's own position on a
   * piano, so D major still shows its F# and C# as black keys — the sharps
   * that BELONG to the key stay, and every accidental that does not is gone.
   */
  isBlack: boolean;
  /** Scale degree 1..n, counted from the key root. */
  degree: number;
  isRoot: boolean;
}

const PITCH_CLASS_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

/**
 * Builds the keyboard for a selected scale.
 *
 * The old keyboard kept all twelve keys of every octave and only tinted the
 * in-scale ones, so a player in C major still saw five black keys per octave
 * labelled C#, D#, F#, G#, A# — notes that belong to no degree of the key. It
 * also meant the black keys were playable and sounded those out-of-scale notes.
 *
 * With a scale selected this returns ONLY the scale tones in the requested
 * range, in ascending order, so:
 *  - the next note always follows the previous one, with no gap and nothing
 *    foreign in between,
 *  - every key that exists is a real degree of the key,
 *  - a sharp or flat appears only when it genuinely belongs to the scale
 *    (D major keeps F# and C#; C major shows none),
 *  - the "black key" styling follows the note's real position, so the keyboard
 *    still looks and feels like a keyboard.
 *
 * Chromatic returns the full piano, unchanged.
 */
export function buildScaleKeyLayout(
  key: MusicalKey,
  scale: KeyboardScaleId,
  minMidi: number,
  maxMidi: number,
): ScaleKey[] {
  const root = keyToPitchClass(key);
  const def = getScaleDef(scale);
  const intervals = def.intervals;
  const inScale = getScalePitchClasses(key, scale);
  const chromatic = scale === 'chromatic' || intervals.length === 0;
  const keys: ScaleKey[] = [];
  const low = Math.max(0, Math.min(127, minMidi));
  const high = Math.max(low, Math.min(127, maxMidi));

  for (let midi = low; midi <= high; midi++) {
    const pc = ((midi % 12) + 12) % 12;
    if (!chromatic && !inScale.has(pc)) continue;
    const degreeOffset = ((pc - root) % 12 + 12) % 12;
    const degreeIndex = intervals.indexOf(degreeOffset);
    const octave = Math.floor(midi / 12) - 1;
    keys.push({
      midi,
      noteName: `${PITCH_CLASS_NAMES[pc]}${octave}`,
      shortName: PITCH_CLASS_NAMES[pc],
      isBlack: BLACK_PITCH_CLASSES.has(pc),
      degree: chromatic ? 0 : degreeIndex + 1,
      isRoot: chromatic ? pc === root : degreeOffset === 0,
    });
  }

  return keys;
}
