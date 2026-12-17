/**
 * Professional Arranger Keyboard Engine — Split keyboard, key/scale-aware
 * chord recognition, continuous sustained piano/strings patterns, and
 * authentic Indian Classical Tabla + Tanpura rhythmic patterns.
 */
import type { MusicalKey } from '../types';
import { chordTypeForKeyScale, getScaleDef, KEYS, keyToPitchClass, type KeyboardScaleId } from './scales';
import { meterById, stepsForMeter } from './arranger/meter';

export type ChordType = 'major' | 'minor' | 'dim' | 'aug' | '7' | 'maj7' | 'm7' | 'sus2' | 'sus4' | 'm7b5';

export interface ScaleContext {
  key: MusicalKey;
  scale: KeyboardScaleId;
}

export interface DetectedChord {
  root: number; // MIDI note root (0-11 pitch class)
  rootName: string; // C, C#, D...
  type: ChordType;
  name: string; // C Major, C# Minor, etc.
  midiNotes: number[]; // Original MIDI notes that formed it
  bassMidi: number; // Bass note (root, or inversion)
}

/**
 * Keys for the accompaniment modes.
 *
 * A Telugu song is usually written and sung in a small set of keys — D, G and A
 * are common for a congregation, C and F for a soloist — and the rag decides
 * which chords belong. The mode below does that work, so the player only has to
 * play and not think about chords at all.
 */
export type AccompanimentMode = 'off' | 'telugu' | 'telugu-slow' | 'western' | 'indian';

export interface AccompanimentModeDef {
  id: AccompanimentMode;
  name: string;
  description: string;
  /** Style this mode backs the player with. */
  style: string;
  /** Key the mode is written for; the player can change it. */
  key: MusicalKey;
  scale: KeyboardScaleId;
  /** Tempo the mode starts at. */
  tempo: number;
  /**
   * Chord progression as scale degrees (1 = key root). Each entry is one bar
   * and every chord is built from the mode's OWN scale, so a Telugu progression
   * can never ask for a chord the rag does not contain.
   */
  progression: number[];
}

export const ACCOMPANIMENT_MODES: readonly AccompanimentModeDef[] = [
  {
    id: 'telugu',
    name: 'Telugu Christian (5-note rag)',
    // S R2 G3 P D2 — the scale a Telugu choir melody actually sits on.
    description:
      'Telugu church song — Mohanam rag, dholak band and soft strings. One finger plays the whole accompaniment.',
    style: 'telugu-dholak',
    key: 'D',
    scale: 'mohanam',
    tempo: 88,
    // I – vi – IV – V, all inside the five notes: the standard Telugu song turn.
    progression: [1, 6, 4, 5],
  },
  {
    id: 'telugu-slow',
    name: 'Telugu Slow Song',
    description: 'Telugu slow worship — Sindhu Bhairavi, sustained strings, no busy rhythm.',
    style: 'telugu-worship',
    key: 'D',
    scale: 'sindhu-bhairavi',
    tempo: 72,
    progression: [1, 6, 3, 7],
  },
  {
    id: 'western',
    name: 'Western Worship',
    description: 'English praise song — major key, worship band, straight four.',
    style: 'worship',
    key: 'G',
    scale: 'major',
    tempo: 76,
    // I – V – vi – IV, the progression behind most worship songs.
    progression: [1, 5, 6, 4],
  },
  {
    id: 'indian',
    name: 'Indian Bhajan',
    description: 'Bhajan — tabla keherwa, minor scale and a tanpura drone.',
    style: 'indian-keherwa',
    key: 'C',
    scale: 'minor',
    tempo: 92,
    progression: [1, 4, 5, 1],
  },
] as const;

/** The modes a player can pick from, excluding "off". */
export function getAccompanimentModes(): AccompanimentModeDef[] {
  return ACCOMPANIMENT_MODES.filter((m) => (m.id as string) !== 'off');
}

export function getAccompanimentMode(id: string | null | undefined): AccompanimentModeDef | null {
  return ACCOMPANIMENT_MODES.find((m) => m.id === id) ?? null;
}

/**
 * Turns a progression written in scale degrees into real chords for the mode's
 * key and rag.
 *
 * Every chord root is taken from the scale itself, so the accompaniment cannot
 * land on a note the melody does not use — the single most common reason a
 * beginner's chord fights the tune. The quality comes from the same
 * key/scale-aware table the one-finger chord detection already uses, so the
 * whole app agrees on what the chord is.
 */
export function buildModeProgression(
  mode: AccompanimentModeDef,
  key: MusicalKey = mode.key,
): DetectedChord[] {
  const keyPc = keyToPitchClass(key);
  const def = getScaleDef(mode.scale);
  const intervals = def.intervals;
  return mode.progression.map((degree) => {
    const offset = intervals[(degree - 1) % intervals.length];
    const root = (keyPc + offset) % 12;
    const type = chordTypeForKeyScale(root, key, mode.scale);
    return {
      root,
      rootName: NOTE_NAMES[root],
      type,
      name: `${NOTE_NAMES[root]} ${type}`,
      midiNotes: [root],
      bassMidi: 36 + ((root - 36) % 12 + 12) % 12,
    };
  });
}

/**
 * The chord progression for the Telugu Grand Anthem style, written as scale
 * DEGREES rather than as absolute chords.
 *
 * Writing it in degrees keeps it original and transposable: the same sequence
 * works in whatever key the congregation sings, and it is a harmonic shape, not
 * a quotation of any song.
 *
 * IMPORTANT - what a degree means here. A degree indexes the mode's OWN scale
 * (`buildModeProgression`), so it is only valid up to the number of notes that
 * scale has. This progression is for the five-note Mohanam rag, where
 * 1 = D, 4 = A, 5 = B, and any degree above 5 would wrap back to the tonic and
 * silently collapse onto the D major chord. That is why no degree above 5
 * appears below - it is a musical limit, not a typo.
 *
 * Measured result in D Mohanam:
 *
 *   bar 1  1  D major    the home statement
 *   bar 2  4  A major    the lift
 *   bar 3  5  B minor    the emotional pull
 *   bar 4  1  D major    the release
 *   bar 5  1  D major    the second statement
 *   bar 6  5  B minor    tension
 *   bar 7  4  A major    the swell
 *   bar 8  5  B minor    back to the top
 */
export const GRAND_ANTHEM_PROGRESSION_DEGREES = [1, 4, 5, 1, 1, 5, 4, 5] as const;

/**
 * Pitch-class names. Exported because the progression picker in the UI has to
 * name a root the same way the chord detector does — two spellings of the same
 * note in one screen is the kind of bug that looks like a wrong chord.
 */
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export function pitchClass(midi: number): number {
  return ((midi % 12) + 12) % 12;
}

export function noteName(pc: number): string {
  return NOTE_NAMES[pc];
}

/** Detect chord from held MIDI notes in left hand, optionally guided by the active Key & Scale. */
export function detectChord(
  midiNotes: number[],
  singleFingerMode = true,
  scaleContext?: ScaleContext,
): DetectedChord | null {
  if (!midiNotes.length) return null;
  const uniquePcs = [...new Set(midiNotes.map(pitchClass))].sort((a, b) => a - b);
  const rootMidi = Math.min(...midiNotes);

  // Single-finger: one note -> diatonic chord matching active Key/Scale (defaults to Major if no context)
  if (singleFingerMode && midiNotes.length === 1) {
    const pc = pitchClass(midiNotes[0]);
    const type: ChordType = scaleContext
      ? chordTypeForKeyScale(pc, scaleContext.key, scaleContext.scale)
      : 'major';
    return {
      root: pc,
      rootName: noteName(pc),
      type,
      name: `${noteName(pc)} ${typeLabel(type)}`,
      midiNotes: [...midiNotes],
      bassMidi: midiToBassMidi(pc, rootMidi),
    };
  }

  // Multi-finger: interval analysis
  const templates: Record<ChordType, number[]> = {
    major: [0, 4, 7],
    minor: [0, 3, 7],
    dim: [0, 3, 6],
    aug: [0, 4, 8],
    '7': [0, 4, 7, 10],
    maj7: [0, 4, 7, 11],
    m7: [0, 3, 7, 10],
    m7b5: [0, 3, 6, 10],
    sus2: [0, 2, 7],
    sus4: [0, 5, 7],
  };

  let best: { root: number; type: ChordType; score: number } | null = null;
  for (const pc of uniquePcs) {
    const intervals = uniquePcs.map((p) => (p - pc + 12) % 12).sort((a, b) => a - b);
    for (const [type, template] of Object.entries(templates) as Array<[ChordType, number[]]>) {
      let score = 0;
      for (const iv of template) if (intervals.includes(iv)) score += 2;
      for (const iv of intervals) if (!template.includes(iv)) score -= 0.5;
      if (intervals.length === 3 && template.length === 3) score += 0.5;
      // Tie-break in favor of the active key/scale diatonic chord quality
      if (scaleContext && chordTypeForKeyScale(pc, scaleContext.key, scaleContext.scale) === type) {
        score += 0.15;
      }
      if (!best || score > best.score) best = { root: pc, type, score };
    }
  }

  if (!best || best.score < 1) {
    const pc = pitchClass(rootMidi);
    const fallbackType: ChordType = scaleContext
      ? chordTypeForKeyScale(pc, scaleContext.key, scaleContext.scale)
      : 'major';
    return {
      root: pc,
      rootName: noteName(pc),
      type: fallbackType,
      name: `${noteName(pc)} ${typeLabel(fallbackType)}`,
      midiNotes: [...midiNotes],
      bassMidi: midiToBassMidi(pc, rootMidi),
    };
  }

  return {
    root: best.root,
    rootName: noteName(best.root),
    type: best.type,
    name: `${noteName(best.root)} ${typeLabel(best.type)}`,
    midiNotes: [...midiNotes],
    bassMidi: midiToBassMidi(best.root, rootMidi),
  };
}

function typeLabel(t: ChordType): string {
  const map: Record<ChordType, string> = {
    major: 'Major',
    minor: 'Minor',
    dim: 'Diminished',
    aug: 'Augmented',
    '7': '7',
    maj7: 'Maj7',
    m7: 'Minor 7',
    m7b5: 'M7b5',
    sus2: 'Sus2',
    sus4: 'Sus4',
  };
  return map[t];
}

function midiToBassMidi(rootPc: number, referenceMidi: number): number {
  const octave = Math.floor(referenceMidi / 12) - 1;
  return Math.max(24, Math.min(48, octave * 12 + rootPc));
}

/** Transpose chord tones to current root across bass, guitar, piano, strings, and tanpura. */
export function chordTones(chord: DetectedChord): {
  bass: number;
  guitar: number[];
  piano: number[];
  strings: number[];
  tanpura: number[];
  /** Harmony one octave above the strings: a soaring top line for an anthem. */
  highStrings: number[];
  /** Brass sits below the top strings, where a real section would be voiced. */
  brass: number[];
} {
  const root = chord.root;
  const type = chord.type;
  const intervals: Record<ChordType, number[]> = {
    major: [0, 4, 7, 12],
    minor: [0, 3, 7, 12],
    dim: [0, 3, 6, 12],
    aug: [0, 4, 8, 12],
    '7': [0, 4, 7, 10],
    maj7: [0, 4, 7, 11],
    m7: [0, 3, 7, 10],
    m7b5: [0, 3, 6, 10],
    sus2: [0, 2, 7, 12],
    sus4: [0, 5, 7, 12],
  };
  const base = intervals[type] || intervals.major;
  const bass = Math.max(21, Math.min(48, chord.bassMidi));
  const noteAt = (octaveIndex: number, iv: number) =>
    Math.max(21, Math.min(96, octaveIndex * 12 + root + iv));
  return {
    bass,
    guitar: base.slice(0, 3).map((iv) => noteAt(4, iv)), // C3–B4
    piano: base.map((iv) => noteAt(5, iv)), // C4–B5
    strings: base.slice(0, 3).map((iv) => noteAt(5, iv)), // C4–B5
    tanpura: [noteAt(4, 0), noteAt(4, 7), noteAt(5, 0)], // Sa, Pa, upper Sa
    // Registers, not just pitches. Piano, strings and brass all voiced the same
    // C4-B5 band before, so a "wide" arrangement was really one clump of notes
    // in the middle. Giving each layer its own octave is what makes it read as
    // depth: the strings hold the middle, the top strings ring above them, and
    // the brass answers underneath instead of doubling the piano.
    highStrings: base.slice(0, 3).map((iv) => noteAt(6, iv)), // C5-B6
    brass: base.slice(0, 3).map((iv) => noteAt(4, iv)), // C3-B4
  };
}


/**
 * Indian Dadra (6 beats): Dha Dhin Na | Dha Tin Na, played twice around a
 * 16-step bar so the cycle repeats cleanly. Light, lilting — thumri/ghazal.
 */
function indianDadraPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Cycle 1 (steps 0-7): Dha Dhin Na · Dha Tin Na
  mainA[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  mainA[2] = { tabla: ['dhin'] };
  mainA[4] = { tabla: ['na'] };
  mainA[5] = { tabla: ['dha', 'ge'] };
  mainA[7] = { tabla: ['tin'] };
  // Cycle 2 (steps 8-15): the same 6 kept, with the last two as a lift back.
  mainA[8] = { tabla: ['na'] };
  mainA[9] = { tabla: ['dha', 'ge'], tanpura: [0, 1] };
  mainA[11] = { tabla: ['dhin'] };
  mainA[13] = { tabla: ['tin'] };
  mainA[15] = { tabla: ['na'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { tabla: ['te'] };
  mainB[6] = { tabla: ['dhin', 'ke'] };
  mainB[10] = { tabla: ['na', 'ta'] };
  mainB[14] = { tabla: ['tin', 'te'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  fill[2] = { tabla: ['te'] };
  fill[4] = { tabla: ['na'] };
  fill[6] = { tabla: ['te', 'ke'] };
  fill[8] = { tabla: ['dhin'] };
  fill[10] = { tabla: ['na'] };
  fill[12] = { tabla: ['te'] };
  fill[14] = { tabla: ['dha', 'ge'] };

  const intro = emptyPattern();
  intro[0] = { tanpura: [0, 1, 2], tabla: ['dha', 'ge'] };
  intro[8] = { tabla: ['dhin'], tanpura: [0, 1] };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  ending[8] = { tabla: ['dhin'], tanpura: [0, 1] };
  ending[12] = { tabla: ['na', 'tin'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Fast Keherwa: the everyday 8-beat cycle pushed to a double-time qawwali feel.
 * The tabla never stops moving — rolling te/ke strokes between the main bols.
 */
function indianKahervaFastPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  mainA[1] = { tabla: ['te'] };
  mainA[2] = { tabla: ['dhin'] };
  mainA[3] = { tabla: ['na'] };
  mainA[4] = { tabla: ['te', 'ke'] };
  mainA[5] = { tabla: ['na'] };
  mainA[6] = { tabla: ['ti'] };
  mainA[7] = { tabla: ['na', 'ta'] };
  mainA[8] = { tabla: ['dha', 'ge'], tanpura: [0, 1] };
  mainA[9] = { tabla: ['te'] };
  mainA[10] = { tabla: ['dhin'] };
  mainA[11] = { tabla: ['na', 'tin'] };
  mainA[12] = { tabla: ['te', 'ke'] };
  mainA[13] = { tabla: ['tun'] };
  mainA[14] = { tabla: ['ti', 'te'] };
  mainA[15] = { tabla: ['na', 'dha'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { tabla: ['dhin', 'na'] };
  mainB[6] = { tabla: ['tin', 'te'] };
  mainB[10] = { tabla: ['dhin', 'ke'] };
  mainB[14] = { tabla: ['tun', 'ta'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  fill[3] = { tabla: ['te'] };
  fill[6] = { tabla: ['na', 'tin'] };
  fill[8] = { tabla: ['dhin'] };
  fill[11] = { tabla: ['te', 'ke'] };
  fill[13] = { tabla: ['tun'] };
  fill[15] = { tabla: ['dha', 'na'] };

  const intro = emptyPattern();
  intro[0] = { tanpura: [0, 1, 2], tabla: ['dha', 'ge'] };
  intro[6] = { tabla: ['na', 'te'] };
  intro[10] = { tabla: ['dhin'] };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  ending[8] = { tabla: ['dhin'] };
  ending[12] = { tabla: ['dha', 'na'] };
  ending[14] = { tabla: ['te', 'ke'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Tilwada: a 16-beat dhrupad cycle with the same matra count as Teental but a
 * heavier, slower bayan — Dha Tirakita Dhin | Na To | Tin Tirakita | Dha Dha.
 */
function indianTilwadaPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  mainA[2] = { tabla: ['te', 'ke'] };
  mainA[3] = { tabla: ['dhin'] };
  mainA[4] = { tabla: ['dhin'] };
  mainA[6] = { tabla: ['na', 'te'] };
  mainA[8] = { tabla: ['tin'], tanpura: [0, 1] };
  mainA[10] = { tabla: ['te', 'ti'] };
  mainA[11] = { tabla: ['dha'] };
  mainA[12] = { tabla: ['dha'], tanpura: [0, 1, 2] };
  mainA[14] = { tabla: ['ge', 'ke'] };
  mainA[15] = { tabla: ['dhin'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[1] = { tabla: ['ti'] };
  mainB[5] = { tabla: ['tun'] };
  mainB[9] = { tabla: ['ke'] };
  mainB[13] = { tabla: ['na'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  fill[4] = { tabla: ['tin'] };
  fill[8] = { tabla: ['te', 'ke'] };
  fill[12] = { tabla: ['dha', 'ge'] };
  fill[14] = { tabla: ['na', 'te'] };

  const intro = emptyPattern();
  intro[0] = { tanpura: [0, 1, 2], tabla: ['dha', 'ge'] };
  intro[8] = { tabla: ['dhin'], tanpura: [0, 1] };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  ending[8] = { tabla: ['dhin'] };
  ending[12] = { tabla: ['dha', 'dha'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Rock anthem: hard backbeat with an eighth-note driving bass and power-chord guitars. */
function rockAnthemPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 2, guitar: [0, 1, 2], guitarHoldSteps: 4 };
  mainA[2] = { drums: ['kick'], bass: 0, bassHoldSteps: 2 };
  mainA[4] = { drums: ['snare', 'hihat'], guitar: [0, 1, 2], guitarHoldSteps: 4 };
  mainA[6] = { drums: ['kick'], bass: 2, bassHoldSteps: 2 };
  mainA[8] = { drums: ['kick', 'hihat'], bass: 1, bassHoldSteps: 2, guitar: [1, 2, 3], guitarHoldSteps: 4 };
  mainA[10] = { drums: ['kick'], bass: 1, bassHoldSteps: 2 };
  mainA[12] = { drums: ['snare'], guitar: [0, 1, 2], guitarHoldSteps: 4 };
  mainA[14] = { drums: ['kick', 'hihat'], bass: 2, bassHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { drums: ['snare'] };
  mainB[7] = { drums: ['snare'] };
  mainB[11] = { drums: ['snare', 'hihat'] };
  mainB[15] = { drums: ['kick', 'crash'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['crash', 'kick'] };
  fill[4] = { drums: ['snare'] };
  fill[8] = { drums: ['snare'] };
  fill[12] = { drums: ['snare', 'kick'], guitar: [0, 1, 2, 3], guitarHoldSteps: 4 };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { guitar: [0, 1, 2], guitarHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['crash', 'kick'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], guitar: [0, 1, 2, 3], guitarHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Funk: 16th-note syncopation, choked guitar chops and a popping octave bass. */
function funkPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick', 'hihat'], bass: 0, bassHoldSteps: 1, guitar: [0, 1], guitarHoldSteps: 1 };
  mainA[1] = { guitar: [0, 1], guitarHoldSteps: 1 };
  mainA[2] = { drums: ['hihat'], bass: 2, bassHoldSteps: 1, guitar: [2, 3], guitarHoldSteps: 1 };
  mainA[3] = { guitar: [1, 2], guitarHoldSteps: 1 };
  mainA[4] = { drums: ['snare'], bass: 0, bassHoldSteps: 1, guitar: [0, 2], guitarHoldSteps: 1 };
  mainA[5] = { drums: ['hihat'], guitar: [0, 2], guitarHoldSteps: 1 };
  mainA[6] = { drums: ['kick'], bass: 3, bassHoldSteps: 1, guitar: [1, 3], guitarHoldSteps: 1 };
  mainA[7] = { guitar: [1, 2], guitarHoldSteps: 1 };
  mainA[8] = { drums: ['snare', 'hihat'], bass: 0, bassHoldSteps: 1, guitar: [0, 1], guitarHoldSteps: 1 };
  mainA[9] = { guitar: [0, 1], guitarHoldSteps: 1 };
  mainA[10] = { drums: ['kick'], bass: 2, bassHoldSteps: 1, guitar: [2, 3], guitarHoldSteps: 1 };
  mainA[11] = { drums: ['hihat'], guitar: [2, 3], guitarHoldSteps: 1 };
  mainA[12] = { drums: ['snare'], bass: 0, bassHoldSteps: 1, guitar: [0, 2], guitarHoldSteps: 1 };
  mainA[13] = { guitar: [0, 1], guitarHoldSteps: 1 };
  mainA[14] = { drums: ['kick', 'hihat'], bass: 1, bassHoldSteps: 1, guitar: [1, 2], guitarHoldSteps: 1 };
  mainA[15] = { guitar: [1, 3], guitarHoldSteps: 1 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[6] = { drums: ['kick', 'hihat'], bass: 0, bassHoldSteps: 1 };
  mainB[10] = { drums: ['snare'], guitar: [0, 1], guitarHoldSteps: 1 };
  mainB[14] = { drums: ['kick'], bass: 2, bassHoldSteps: 1 };

  const fill = emptyPattern();
  fill[0] = { drums: ['crash', 'kick'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  fill[4] = { drums: ['snare'] };
  fill[8] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], bass: 0, bassHoldSteps: 2 };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { guitar: [0, 1], guitarHoldSteps: 2, bass: 0, bassHoldSteps: 4 };
  intro[4] = { drums: ['hihat'], guitar: [1, 2], guitarHoldSteps: 2 };
  intro[8] = { drums: ['kick', 'hihat'] };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], guitar: [0, 1, 2, 3], guitarHoldSteps: 8, bass: 0, bassHoldSteps: 8 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** EDM / Dance: four-on-the-floor kick, off-beat open hats and a synth-chord hook. */
function edmPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 2 };
  mainA[2] = { drums: ['hihat'] };
  mainA[4] = { drums: ['kick', 'snare'], piano: [0, 1, 2], pianoHoldSteps: 2 };
  mainA[6] = { drums: ['hihat'] };
  mainA[8] = { drums: ['kick'], bass: 1, bassHoldSteps: 2 };
  mainA[10] = { drums: ['hihat'] };
  mainA[12] = { drums: ['kick', 'snare'], piano: [1, 2, 3], pianoHoldSteps: 2 };
  mainA[14] = { drums: ['hihat'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { drums: ['hihat'] };
  mainB[7] = { drums: ['hihat', 'snare'] };
  mainB[11] = { drums: ['hihat'] };
  mainB[15] = { drums: ['hihat', 'snare'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick', 'crash'], piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[4] = { drums: ['kick'] };
  fill[8] = { drums: ['snare'], piano: [0, 1, 2, 3], pianoHoldSteps: 4 };
  fill[12] = { drums: ['kick'] };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8 };
  intro[8] = { drums: ['kick', 'hihat'] };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Hip-hop: half-time boom-bap, sparse minor piano loop and a deep sub bass. */
function hipHopPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 2], pianoHoldSteps: 6 };
  mainA[3] = { drums: ['hihat'] };
  mainA[4] = { drums: ['snare'] };
  mainA[7] = { drums: ['kick'] };
  mainA[8] = { drums: ['hihat'], piano: [1, 3], pianoHoldSteps: 6 };
  mainA[10] = { drums: ['kick'] };
  mainA[12] = { drums: ['snare'], bass: 2, bassHoldSteps: 4 };
  mainA[14] = { drums: ['hihat'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[6] = { drums: ['hihat'] };
  mainB[11] = { drums: ['kick'] };
  mainB[15] = { drums: ['snare'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], piano: [0, 2], pianoHoldSteps: 8 };
  fill[8] = { drums: ['snare'] };
  fill[12] = { drums: ['kick'] };
  fill[15] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 2], pianoHoldSteps: 16, bass: 0, bassHoldSteps: 16 };
  intro[8] = { strings: [0, 1, 2], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick'], piano: [0, 1, 2, 3], pianoHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Jazz waltz: a 3-beat feel laid across a 4/4 grid at (roughly) three steps per
 * waltz beat — ride on the downbeat, walking bass under sparse piano comps.
 */
function jazzWaltzPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['ride'], bass: 0, bassHoldSteps: 5, piano: [0, 1, 2], pianoHoldSteps: 5 };
  mainA[5] = { drums: ['ride', 'hihat'], bass: 1, bassHoldSteps: 5 };
  mainA[10] = { drums: ['ride'], bass: 2, bassHoldSteps: 5, piano: [1, 2, 3], pianoHoldSteps: 3 };
  mainA[13] = { drums: ['hihat'], piano: [0, 2], pianoHoldSteps: 2 };
  mainA[15] = { drums: ['ride'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { drums: ['ride'] };
  mainB[8] = { drums: ['ride'], piano: [0, 1], pianoHoldSteps: 2 };
  mainB[12] = { bass: 3, bassHoldSteps: 3 };

  const fill = emptyPattern();
  fill[0] = { drums: ['ride'], bass: 0, bassHoldSteps: 6 };
  fill[8] = { drums: ['snare'] };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], piano: [0, 2], pianoHoldSteps: 3 };
  fill[14] = { drums: ['snare', 'ride'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 10, bass: 0, bassHoldSteps: 10 };
  intro[10] = { drums: ['ride'], piano: [2, 3], pianoHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Bollywood: dholak-driven filmi groove, tabla accents, strings pad and a bright piano hook. */
function bollywoodPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1], piano: [0, 1, 2], pianoHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[2] = { tabla: ['na', 'te'] };
  mainA[4] = { tabla: ['dhin'], piano: [1, 2, 3], pianoHoldSteps: 4 };
  mainA[6] = { tabla: ['na', 'tin'] };
  mainA[8] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  mainA[10] = { tabla: ['te', 'ke'] };
  mainA[12] = { tabla: ['dhin'], piano: [0, 2, 3], pianoHoldSteps: 4 };
  mainA[14] = { tabla: ['na', 'ta'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[1] = { tabla: ['te'] };
  mainB[5] = { tabla: ['tun'] };
  mainB[9] = { tabla: ['na', 'dha'] };
  mainB[13] = { tabla: ['ti', 'ke'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2], strings: [0, 1, 2], stringsHoldSteps: 16 };
  fill[4] = { tabla: ['te'] };
  fill[8] = { tabla: ['dhin'] };
  fill[10] = { tabla: ['na'] };
  fill[12] = { tabla: ['te', 'ke'] };
  fill[14] = { tabla: ['dha', 'na'] };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, tanpura: [0, 1, 2], piano: [0], pianoHoldSteps: 8 };
  intro[8] = { tabla: ['dha', 'ge'] };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2], strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// Styles
export type StyleName =
  | 'worship'
  | 'gospel'
  | 'pop'
  | 'rock'
  | 'ballad'
  | 'country'
  | 'jazz'
  | 'classical'
  | 'slow-worship'
  | 'contemporary-worship'
  | 'cinematic'
  | 'acoustic'
  | 'piano-ballad'
  | 'soft-rock'
  // --- New for the 2026-27 request: cinema, club and odd-metre grooves -------
  // Each of these is an accompaniment figure, not a transcription: the point is
  // a groove and a harmony a musician can play any song over.
  | 'cinematic-trailer'
  | 'cinematic-romance'
  | 'cinematic-chase'
  | 'dj-bigroom'
  | 'dj-techhouse'
  | 'dj-drill'
  | 'dance-dappu'
  | 'strings-ostinato'
  | 'guitar-anthem'
  | 'odd-5-8'
  | 'odd-7-8'
  | 'odd-9-8'
  | 'odd-3-4'
  | 'ambient'
  | 'indian-classical'
  | 'indian-keherwa'
  | 'indian-jhaptal'
  | 'indian-rupak'
  | 'indian-dadra'
  | 'indian-kaherva-fast'
  | 'indian-tilwada'
  | 'christmas'
  | 'rock-anthem'
  | 'funk'
  | 'edm'
  | 'hip-hop'
  | 'jazz-waltz'
  | 'bollywood'
  | 'telugu-worship'
  | 'telugu-dholak'
  | 'telugu-tabla'
  | 'telugu-pop'
  | 'telugu-grand-anthem'
  | 'english-worship'
  | 'cinematic-worship'
  | 'strings-quartet'
  | 'strings-soaring'
  | 'strings-pizzicato'
  | 'dj-house'
  | 'dj-techno'
  | 'dj-trap'
  | 'dj-lofi'
  | 'cinematic-epic'
  | 'cinematic-suspense'
  | 'telugu-christmas-carol'
  | 'telugu-christmas-dholak'
  | 'telugu-christmas-choir'
  | 'christmas-waltz'
  | 'christmas-bell-choir'
  | 'christmas-gospel'
  | 'christmas-orchestra'
  | 'christmas-folk'
  | 'telugu-christmas-star'
  | 'telugu-christmas-sandadi'
  | 'telugu-christmas-nativity'
  | 'christmas-lights'
  | 'christmas-testimony'
  | 'telugu-cinema-pathos'
  | 'telugu-cinema-love'
  | 'telugu-cinema-duet'
  | 'telugu-cinema-mass'
  | 'telugu-cinema-item'
  | 'song-taara-velisindi'
  | 'song-seetha-kalamlo'
  | 'song-yesu-raaju'
  | 'song-so-good'
  | 'na-tin-tin'

export const STYLES: Array<{ id: StyleName; name: string; description: string; tempo: number; timeSig: string }> = [
  { id: 'worship', name: 'Worship', description: 'Warm sustained piano chords, gentle drums & strings pad', tempo: 78, timeSig: '4/4' },
  { id: 'piano-ballad', name: 'Piano Ballad', description: 'Rich flowing sustained piano & warm strings', tempo: 66, timeSig: '4/4' },
  { id: 'classical', name: 'Classical', description: 'Expressive piano arpeggios & orchestral strings', tempo: 72, timeSig: '4/4' },
  { id: 'cinematic', name: 'Cinematic', description: 'Wide strings, brass swells, deep piano & drums', tempo: 76, timeSig: '4/4' },
  { id: 'ambient', name: 'Ambient', description: 'Continuous warm synth pad & soft piano chords', tempo: 66, timeSig: '4/4' },
  { id: 'indian-classical', name: 'Indian Classical', description: 'Rhythmic 16-beat Tabla (Teental) & Tanpura drone', tempo: 88, timeSig: '4/4' },
  { id: 'indian-keherwa', name: 'Indian Keherwa', description: '8-beat Keherwa cycle (Dha Ge Na Ti) with Tanpura — the everyday bhajan/film taal', tempo: 92, timeSig: '4/4' },
  { id: 'indian-jhaptal', name: 'Indian Jhaptal', description: '10-beat Jhaptal cycle (2+3+2+3) — flowing khayal & thumri accompaniment', tempo: 80, timeSig: '4/4' },
  { id: 'indian-rupak', name: 'Indian Rupak', description: '7-beat Rupak taal with a quiet opening — spacious and contemplative', tempo: 74, timeSig: '4/4' },
  { id: 'christmas', name: 'Christmas', description: 'Christmas bells, jingle/sleigh bells, soft shaker, warm strings & gentle festive percussion', tempo: 96, timeSig: '4/4' },
  { id: 'indian-dadra', name: 'Indian Dadra', description: '6-beat Dadra taal (Dha Dhin Na | Dha Tin Na) — light thumri and ghazal accompaniment', tempo: 76, timeSig: '4/4' },
  { id: 'indian-kaherva-fast', name: 'Indian Fast Keherwa', description: 'Driving double-time Keherwa — qawwali and dandiya energy with rolling tabla', tempo: 132, timeSig: '4/4' },
  { id: 'indian-tilwada', name: 'Indian Tilwada', description: '16-beat Tilwada taal — stately dhrupad-era cycle with a wide bayan boom', tempo: 70, timeSig: '4/4' },
  { id: 'rock-anthem', name: 'Rock Anthem', description: 'Overdriven guitars, hard backbeat and driving eighth-note bass', tempo: 124, timeSig: '4/4' },
  { id: 'funk', name: 'Funk', description: 'Syncopated 16th guitar chops, popping bass and tight hi-hat groove', tempo: 104, timeSig: '4/4' },
  { id: 'edm', name: 'EDM / Dance', description: 'Four-on-the-floor club kick, off-beat hats and a sawtooth lead hook', tempo: 128, timeSig: '4/4' },
  { id: 'hip-hop', name: 'Hip-Hop', description: 'Half-time boom-bap kick and snare with a sparse minor-key piano loop', tempo: 86, timeSig: '4/4' },
  { id: 'jazz-waltz', name: 'Jazz Waltz', description: '3-beat jazz feel written across the bar — swing ride, walking bass and piano comps', tempo: 138, timeSig: '4/4' },
  { id: 'bollywood', name: 'Bollywood', description: 'Dholak-driven filmi groove with tabla accents, strings and a bright piano hook', tempo: 108, timeSig: '4/4' },
  // --- Telugu Christian worship -------------------------------------------
  // Written for the Telugu church repertoire: the slow Sunday-morning song, the
  // dholak-and-bells band, the tabla bhajan, the upbeat youth song and the
  // English-song-influenced contemporary set. Every style uses its OWN rhythm;
  // none of them share the generic band pattern.
  { id: 'telugu-worship', name: 'Telugu Worship', description: 'Telugu church worship — sustained strings, gentle kit, soft organ pad', tempo: 74, timeSig: '4/4' },
  { id: 'telugu-dholak', name: 'Telugu Dholak Band', description: 'Telugu Christian band — dholak, bells, bass & strings (the Sunday song sound)', tempo: 88, timeSig: '4/4' },
  { id: 'telugu-tabla', name: 'Telugu Tabla Bhajan', description: 'Telugu bhajan — tabla keherwa, harmonium & tanpura drone', tempo: 82, timeSig: '4/4' },
  { id: 'telugu-pop', name: 'Telugu Christian Pop', description: 'Upbeat Telugu worship — bright piano, driving kit & syncopated bass', tempo: 108, timeSig: '4/4' },
  {
    id: 'telugu-grand-anthem',
    name: 'Telugu Grand Anthem',
    description: 'Majestic devotional anthem — driving kit with tabla, strummed guitar, lush strings, brass swells and a piano that anchors the vocal',
    tempo: 96,
    timeSig: '4/4',
  },
  { id: 'english-worship', name: 'English Worship', description: 'Contemporary English worship — pad, electric guitar, stadium kit', tempo: 72, timeSig: '4/4' },
  { id: 'cinematic-worship', name: 'Cinematic Worship', description: 'Wide film-score worship — swelling strings, deep piano, timpani & choir', tempo: 76, timeSig: '4/4' },
  // --- Strings-led --------------------------------------------------------
  { id: 'strings-quartet', name: 'String Quartet', description: 'Chamber quartet — first violins on the melody, viola and cello underneath', tempo: 84, timeSig: '4/4' },
  { id: 'strings-soaring', name: 'Soaring Strings', description: 'Big sustained orchestral strings — long legato lines, no kit', tempo: 68, timeSig: '4/4' },
  { id: 'strings-pizzicato', name: 'Pizzicato Strings', description: 'Plucked string ostinato — staccato eighth notes, light bass and piano', tempo: 100, timeSig: '4/4' },
  // --- DJ / club ----------------------------------------------------------
  { id: 'dj-house', name: 'House', description: 'Four-on-the-floor house — offbeat hi-hats, chords on the off-beat and a walking bass', tempo: 124, timeSig: '4/4' },
  { id: 'dj-techno', name: 'Techno', description: 'Relentless techno — straight kick, rumbling bass and sparse stabs', tempo: 132, timeSig: '4/4' },
  { id: 'dj-trap', name: 'Trap', description: 'Trap — half-time snare, rolling 32nd hi-hats and a deep synth bass', tempo: 140, timeSig: '4/4' },
  { id: 'dj-lofi', name: 'Lo-Fi', description: 'Lo-fi hip hop — lazy swung drums, mellow electric piano and a soft bed', tempo: 78, timeSig: '4/4' },
  // --- Big cinematic ------------------------------------------------------
  { id: 'cinematic-epic', name: 'Epic Cinematic', description: 'Epic film score — pounding timpani, brass fanfares and full strings', tempo: 90, timeSig: '4/4' },
  // --- Telugu Christmas ----------------------------------------------------
  // Grooves for the Telugu Christmas repertoire. These are accompaniment
  // figures, not transcriptions: any carol can be played over them.
  { id: 'telugu-christmas-carol', name: 'Telugu Christmas Carol', description: 'Telugu carol — singing 4/4 over gentle kit, bells and a warm string pad', tempo: 72, timeSig: '4/4' },
  { id: 'telugu-christmas-dholak', name: 'Telugu Christmas Dholak', description: 'Fast Christmas processional — dhol strokes, jingle bells and a driving bass', tempo: 116, timeSig: '4/4' },
  { id: 'telugu-christmas-choir', name: 'Telugu Christmas Choir', description: 'Candle-light reading — choir and strings only, no kit, bells between phrases', tempo: 64, timeSig: '4/4' },
  { id: 'christmas-waltz', name: 'Christmas Waltz', description: 'Three-beat waltz with sleigh bells and a lilting piano', tempo: 108, timeSig: '4/4' },
  { id: 'christmas-bell-choir', name: 'Christmas Bell Choir', description: 'Handbell choir — each bell enters in turn over soft strings', tempo: 84, timeSig: '4/4' },
  { id: 'christmas-gospel', name: 'Christmas Gospel', description: 'Telugu church band — bounced piano comp, walking bass, backbeat and bells', tempo: 92, timeSig: '4/4' },
  { id: 'christmas-orchestra', name: 'Christmas Orchestra', description: 'Film-score Christmas — strings lead, brass swells, no kit', tempo: 76, timeSig: '4/4' },
  { id: 'christmas-folk', name: 'Christmas Folk', description: 'Fingerpicked acoustic guitar, hand percussion and bells — no kit', tempo: 88, timeSig: '4/4' },
  { id: 'telugu-christmas-star', name: 'Telugu Christmas Star', description: 'Taara Velisindi celebration — bright pop band, jingle bells and guitar over your own chords', tempo: 104, timeSig: '4/4' },
  { id: 'telugu-christmas-sandadi', name: 'Telugu Christmas Sandadi', description: 'Sandadi festive burst — dhol taps, tambourine, fast guitar strums and driving bass', tempo: 122, timeSig: '4/4' },
  { id: 'telugu-christmas-nativity', name: 'Telugu Christmas Nativity', description: 'Nativity carol band — gentle kit, warm strings, soft piano and bells', tempo: 88, timeSig: '4/4' },
  { id: 'christmas-lights', name: 'Christmas Lights', description: 'Winter Christmas lights — soft bells, celesta piano and floating strings, no kit', tempo: 68, timeSig: '4/4' },
  { id: 'christmas-testimony', name: 'Christmas Testimony', description: 'You-have-been-so-good worship — piano-led testimony, warm strings, gentle kit', tempo: 74, timeSig: '4/4' },
  // --- Song beats (copied exactly per the player's instruction) ------------
  // The DRUM BEATS of these songs are copied beat-for-beat, same BPM and
  // metre, with the instrument each song uses. What is never copied: melody,
  // tone or strings — those stay ours and play over YOUR chords.
  { id: 'song-taara-velisindi', name: 'Taara Velisindi Beat', description: '\u0c24\u0c3e\u0c30 \u0c35\u0c46\u0c32\u0c3f\u0c38\u0c3f\u0c02\u0c26\u0c3f beat \u0c05\u0c1a\u0c4d\u0c1a\u0c02 \u0c05\u0c32\u0c3e \u0c28\u0c47 — dholak-kit groove with the song\'s bass push; melody yours', tempo: 104, timeSig: '4/4' },
  { id: 'song-seetha-kalamlo', name: 'Seetakalamlo Waltz', description: '\u0c36\u0c40\u0c24\u0c3e\u0c15\u0c3e\u0c32\u0c02\u0c32\u0c4b three-quarters beat — soft waltz kit, sleigh bells, bass on one', tempo: 92, timeSig: '3/4' },
  { id: 'song-yesu-raaju', name: 'Sri Yesu Raaju Beat', description: '\u0c1c\u0c28\u0c4d\u0c2e\u0c3f\u0c02\u0c1a\u0c3f\u0c28\u0c3e\u0c21\u0c41 \u0c36\u0c4d\u0c30\u0c40 \u0c2f\u0c47\u0c38\u0c41 \u0c30\u0c3e\u0c1c\u0c41 beat \u0c05\u0c1a\u0c4d\u0c1a\u0c02 \u0c05\u0c32\u0c3e \u0c28\u0c47 — DJ kit praise drive with tabla fills', tempo: 120, timeSig: '4/4' },
  { id: 'song-so-good', name: 'You Have Been So Good Beat', description: 'You-have-been-so-good-to-me worship beat, copied complete — soft kit and piano bed, your melody', tempo: 72, timeSig: '4/4' },
  { id: 'na-tin-tin', name: 'Na Tin Tin Bass', description: 'Bass on one, strokes on 2 3 4, bass again, then Na Tin Tin — the counted tabla pattern you sang', tempo: 100, timeSig: '4/4' },
  // --- Telugu cinema grooves -----------------------------------------------
  { id: 'telugu-cinema-pathos', name: 'Telugu Cinema Pathos', description: 'Slow emotional opening — tanpura drone, piano and long strings, no rhythm', tempo: 62, timeSig: '4/4' },
  { id: 'telugu-cinema-love', name: 'Telugu Cinema Love', description: 'Gentle 6/8 lilt — guitar arpeggio over dholak-style tabla, soft strings', tempo: 84, timeSig: '4/4' },
  { id: 'telugu-cinema-duet', name: 'Telugu Cinema Duet', description: 'Mid-tempo duet groove — tabla, kit, walking bass and a bright piano hook', tempo: 102, timeSig: '4/4' },
  { id: 'telugu-cinema-mass', name: 'Telugu Cinema Mass', description: 'Heroic entry — heavy kick, brass stabs and chant-like tabla accents', tempo: 124, timeSig: '4/4' },
  { id: 'telugu-cinema-item', name: 'Telugu Cinema Item', description: 'Fast dappu-style dance number — rolling folk drum, brass stabs and strings', tempo: 138, timeSig: '4/4' },
  { id: 'cinematic-suspense', name: 'Suspense Cinematic', description: 'Tension score — pulsing low strings, sparse piano, no driving kit', tempo: 72, timeSig: '4/4' },
  { id: 'slow-worship', name: 'Slow Worship', description: 'Intimate sustained piano chords & lush string swell', tempo: 64, timeSig: '4/4' },
  { id: 'contemporary-worship', name: 'Contemporary Worship', description: 'Modern pad, guitars, full piano & steady kit', tempo: 84, timeSig: '4/4' },
  { id: 'gospel', name: 'Gospel', description: 'Full chordal piano comping, powerful bass & groove', tempo: 92, timeSig: '4/4' },
  { id: 'pop', name: 'Pop', description: 'Bright drums, electric bass, guitars & piano chords', tempo: 100, timeSig: '4/4' },
  { id: 'rock', name: 'Rock', description: 'Driving kit, bass, guitars & rhythmic piano', tempo: 120, timeSig: '4/4' },
  { id: 'ballad', name: 'Ballad', description: 'Soft drums, lush strings & full sustained piano', tempo: 68, timeSig: '4/4' },
  { id: 'country', name: 'Country', description: 'Acoustic guitar, steady bass & chordal piano', tempo: 88, timeSig: '4/4' },
  { id: 'jazz', name: 'Jazz', description: 'Swung ride, walking bass & piano chord comping', tempo: 110, timeSig: '4/4' },
  { id: 'acoustic', name: 'Acoustic', description: 'Fingerpicked acoustic guitar & soft piano chords', tempo: 90, timeSig: '4/4' },
  { id: 'soft-rock', name: 'Soft Rock', description: 'Clean guitar, steady drums, full piano & strings', tempo: 96, timeSig: '4/4' },
  // --- Cinema ---------------------------------------------------------------
  // Film-score family. These are written as rhythm + harmony beds, which is the
  // part of a score that a song sits on top of; no theme from any film is
  // quoted, and the anti-copy rule applies here exactly as it does elsewhere.
  { id: 'cinematic-trailer', name: 'Cinema Trailer', description: 'Trailer build — timpani hits, brass punches, low strings and a choir swell', tempo: 84, timeSig: '4/4' },
  { id: 'cinematic-romance', name: 'Cinema Romance', description: 'Film romance — warm piano over sustained strings, no kit', tempo: 68, timeSig: '4/4' },
  { id: 'cinematic-chase', name: 'Cinema Chase', description: 'Chase score — driving ostinato strings, timpani pulse and brass stabs', tempo: 132, timeSig: '4/4' },
  { id: 'strings-ostinato', name: 'Ostinato Strings', description: 'Repeated string figure, pulsing and tense, over a low drone — the score under a monologue', tempo: 96, timeSig: '4/4' },
  { id: 'guitar-anthem', name: 'Guitar Anthem', description: 'Stadium guitar — big chords, hard backbeat, driving bass', tempo: 128, timeSig: '4/4' },
  // --- Club / DJ ------------------------------------------------------------
  { id: 'dj-bigroom', name: 'Big Room', description: 'Big-room house — festival kick, offbeat hats, huge stab on the drop', tempo: 128, timeSig: '4/4' },
  { id: 'dj-techhouse', name: 'Tech House', description: 'Tech house — rolling bass, tight closed hats and a clipped vocal-style stab', tempo: 126, timeSig: '4/4' },
  { id: 'dj-drill', name: 'Drill', description: 'Drill — sliding 808 bass, sparse triplet hats and a snare on the three', tempo: 140, timeSig: '4/4' },
  { id: 'dance-dappu', name: 'Dappu Dance', description: 'Telugu folk dance beat — dappu-style drum, claps and brass, made for a dance number', tempo: 136, timeSig: '4/4' },
  // --- Odd metres -----------------------------------------------------------
  // The time signature is what makes these: the pattern below is written for the
  // bar length the signature gives, not for a 4/4 bar relabelled.
  { id: 'odd-5-8', name: '5/8 (3+2)', description: 'Odd metre — five eighths felt as three then two, tabla and plucked strings', tempo: 104, timeSig: '3+2/8' },
  { id: 'odd-7-8', name: '7/8 (2+2+3)', description: 'Odd metre — seven eighths as two-two-three, the Balkan and filmi groove', tempo: 112, timeSig: '2+2+3/8' },
  { id: 'odd-9-8', name: '9/8 (2+2+2+3)', description: 'Odd metre — nine eighths in four groups, flowing and slightly limping', tempo: 108, timeSig: '2+2+2+3/8' },
  { id: 'odd-3-4', name: '3/4 Waltz', description: 'Three beats to the bar, felt as three — oom-pah-pah bass with a light kit', tempo: 120, timeSig: '3/4' },
];

export type Section =
  | 'intro1' | 'intro2' | 'intro3'
  | 'mainA' | 'mainB' | 'mainC' | 'mainD'
  | 'fillA' | 'fillB' | 'fillC' | 'fillD'
  | 'break'
  | 'ending1' | 'ending2' | 'ending3';

/**
 * How the style picker groups the built-in styles.
 *
 * 62 styles in one flat list is unusable: the ones a Telugu Christmas service
 * needs sat between "Trance" and "Trap". The groups follow the families the
 * style table already documents in comments, so the list and the picker cannot
 * drift apart. Any style not named here lands in "More styles", which keeps
 * this safe to leave unedited when a style is added.
 */
export const STYLE_GROUPS: ReadonlyArray<{ label: string; ids: readonly StyleName[] }> = [
  {
    label: 'Telugu Christmas',
    ids: [
      'telugu-christmas-star', 'telugu-christmas-sandadi', 'telugu-christmas-nativity',
      'telugu-christmas-carol', 'telugu-christmas-dholak', 'telugu-christmas-choir',
      'christmas-lights', 'christmas-testimony',
      'christmas-waltz', 'christmas-bell-choir', 'christmas-gospel',
      'christmas-orchestra', 'christmas-folk', 'christmas',
    ],
  },
  {
    label: 'Telugu cinema',
    ids: [
      'telugu-cinema-pathos', 'telugu-cinema-love', 'telugu-cinema-duet',
      'telugu-cinema-mass', 'telugu-cinema-item',
    ],
  },
  {
    label: 'Telugu worship',
    ids: ['telugu-worship', 'telugu-dholak', 'telugu-tabla', 'telugu-pop', 'telugu-grand-anthem'],
  },
  {
    label: 'Indian & film',
    ids: [
      'indian-classical', 'indian-keherwa', 'indian-jhaptal', 'indian-rupak',
      'indian-dadra', 'indian-kaherva-fast', 'indian-tilwada', 'bollywood',
    ],
  },
  {
    label: 'Worship & gospel',
    ids: [
      'worship', 'slow-worship', 'contemporary-worship', 'english-worship',
      'cinematic-worship', 'gospel',
    ],
  },
  {
    label: 'Cinematic & strings',
    ids: [
      'cinematic', 'cinematic-epic', 'cinematic-suspense', 'strings-quartet',
      'strings-soaring', 'strings-pizzicato', 'ambient',
      'cinematic-trailer', 'cinematic-romance', 'cinematic-chase',
      'strings-ostinato',
    ],
  },
  {
    label: 'Band & pop',
    ids: [
      'pop', 'rock', 'rock-anthem', 'soft-rock', 'ballad', 'piano-ballad',
      'acoustic', 'country', 'funk', 'jazz', 'jazz-waltz', 'classical',
      'guitar-anthem',
    ],
  },
  {
    label: 'Club & electronic',
    ids: [
      'edm', 'dj-house', 'dj-techno', 'dj-trap', 'dj-lofi', 'hip-hop',
      'dj-bigroom', 'dj-techhouse', 'dj-drill', 'dance-dappu',
    ],
  },
  {
    // These are grouped by what makes them what they are — the bar length —
    // rather than by genre, because a player looking for 7/8 is not scrolling
    // through "World" hoping to find it.
    label: 'Odd metres',
    ids: ['odd-5-8', 'odd-7-8', 'odd-9-8', 'odd-3-4'],
  },
  {
    label: 'Song beats',
    ids: [
      'song-taara-velisindi', 'song-seetha-kalamlo', 'song-yesu-raaju',
      'song-so-good', 'na-tin-tin',
    ],
  },
];

export const SECTIONS: Array<{ id: Section; name: string; type: 'intro' | 'main' | 'fill' | 'break' | 'ending' }> = [
  { id: 'intro1', name: 'Intro 1', type: 'intro' },
  { id: 'intro2', name: 'Intro 2', type: 'intro' },
  { id: 'intro3', name: 'Intro 3', type: 'intro' },
  { id: 'mainA', name: 'Main A', type: 'main' },
  { id: 'mainB', name: 'Main B', type: 'main' },
  { id: 'mainC', name: 'Main C', type: 'main' },
  { id: 'mainD', name: 'Main D', type: 'main' },
  { id: 'fillA', name: 'Fill In A', type: 'fill' },
  { id: 'fillB', name: 'Fill In B', type: 'fill' },
  { id: 'fillC', name: 'Fill In C', type: 'fill' },
  { id: 'fillD', name: 'Fill In D', type: 'fill' },
  { id: 'break', name: 'Break', type: 'break' },
  { id: 'ending1', name: 'Ending 1', type: 'ending' },
  { id: 'ending2', name: 'Ending 2', type: 'ending' },
  { id: 'ending3', name: 'Ending 3', type: 'ending' },
];

export type TablaBol = 'dha' | 'dhin' | 'ge' | 'na' | 'tin' | 'tun' | 'te' | 'ke' | 'ta' | 'ti';

// Accompaniment pattern: 16 steps per 4/4 bar with explicit musical sustain lengths (in 16th steps)
export interface PatternStep {
  drums?: Array<'kick' | 'snare' | 'hihat' | 'crash' | 'ride' | 'tom'>;
  tabla?: TablaBol[];
  tanpura?: number[];
  bass?: number;
  bassHoldSteps?: number;
  guitar?: number[];
  guitarHoldSteps?: number;
  piano?: number[];
  pianoHoldSteps?: number;
  strings?: number[];
  stringsHoldSteps?: number;
  /**
   * Play this step's strings an octave up. Used for a peak phrase, where the
   * section lifts above the voice instead of sitting behind it.
   */
  stringsHigh?: boolean;
  brass?: number[];
  brassHoldSteps?: number;
  /** Christmas bells (tubular bells) — chord-tone indices, pitched an octave above the piano voicing. */
  bells?: number[];
  bellsHoldSteps?: number;
  /** Jingle/sleigh bells accent on this step. */
  sleighBells?: boolean;
  /** Soft shaker on this step. */
  shaker?: boolean;
  /**
   * Lead / melody note, as a chord-tone index (0 = root, 1 = third, 2 = fifth…).
   *
   * A chord tone, never a fixed pitch: the note moves with the harmony and the
   * scale, so it cannot clash with the chords underneath. It is also not a
   * quotation of any tune — a lead written as chord-tone steps is a shape the
   * player puts over any song, and the anti-copy rule applies here too.
   *
   * An array so a step can take a two-note turn (a grace note into the beat).
   */
  lead?: number[];
  leadHoldSteps?: number;
  /** True for a lead step an octave up, for a peak phrase. */
  leadHigh?: boolean;
}

export type Pattern = PatternStep[]; // 16 steps

const STYLE_PATTERNS: Record<StyleName, Record<Section, Pattern>> = {} as Record<StyleName, Record<Section, Pattern>>;

function emptyPattern(): Pattern {
  return Array.from({ length: 16 }, () => ({}));
}

function mapSections(
  mainA: Pattern,
  mainB: Pattern,
  fill: Pattern,
  intro: Pattern,
  ending: Pattern,
  /**
   * Optional separate patterns for Main C and Main D.
   *
   * Most styles only need two main bars, so C repeats A and D repeats B by
   * default. A style with a real build (a percussion groove, then a peak)
   * passes these, because otherwise the sections it wrote would be thrown away
   * and the song would sound the same all the way through.
   */
  mainC: Pattern = mainA,
  mainD: Pattern = mainB,
): Record<Section, Pattern> {
  const result = {} as Record<Section, Pattern>;
  for (const s of SECTIONS) {
    if (s.id === 'mainA') result[s.id] = mainA;
    else if (s.id === 'mainC') result[s.id] = mainC;
    else if (s.id === 'mainB') result[s.id] = mainB;
    else if (s.id === 'mainD') result[s.id] = mainD;
    else if (s.id.startsWith('fill')) result[s.id] = fill;
    else if (s.id.startsWith('intro')) result[s.id] = intro;
    else if (s.id.startsWith('ending')) result[s.id] = ending;
    else if (s.id === 'break') result[s.id] = emptyPattern();
    else result[s.id] = mainA;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Telugu Christmas
//
// The Telugu church Christmas service is its own sound: carols sung in Telugu
// over dholak and bells, a choir-and-strings moment for the candle-light
// reading, a fast dhol-and-jingle processional, and the church band's gospel
// feel. These are grooves and harmonies, not melodies from any published
// carol: every line here is a 16-step accompaniment figure, so a musician can
// play any song over it without copying a copyrighted tune.
//
// Each style also has to earn its place in `styleDistinctness.test.ts`, which
// enforces a unique full pattern, a unique drum groove and a unique tabla
// cycle. That is why the dhol patterns below are written as real dhol strokes
// in a specific 8-beat shape rather than a generic kick-snare backbeat.
// ---------------------------------------------------------------------------

/** Telugu Christmas Carol: a slow, singing 4/4 over gentle kit and bells. */
function teluguChristmasCarolPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'],
    bass: 0, bassHoldSteps: 8,
    piano: [0, 1, 2], pianoHoldSteps: 8,
    strings: [0, 1, 2], stringsHoldSteps: 16,
    bells: [0, 1, 2], bellsHoldSteps: 8,
  };
  mainA[4] = { sleighBells: true, piano: [1, 3], pianoHoldSteps: 2, strings: [1, 2, 3], stringsHoldSteps: 8 };
  mainA[8] = { drums: ['kick'], bass: 2, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8, bells: [1, 2, 3], bellsHoldSteps: 8 };
  mainA[12] = { drums: ['hihat'], sleighBells: true, strings: [0, 2], stringsHoldSteps: 4, piano: [2, 3], pianoHoldSteps: 2 };
  mainA[14] = { piano: [1, 3], pianoHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second verse: the bells answer instead of leading, and a soft snare arrives.
  mainB[2] = { bells: [3], bellsHoldSteps: 2, sleighBells: true };
  mainB[4] = { ...mainB[4], drums: ['snare'] };
  mainB[10] = { bells: [1], bellsHoldSteps: 2 };
  mainB[12] = { ...mainB[12], drums: ['snare'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8, bells: [0, 1, 2], bellsHoldSteps: 8 };
  fill[4] = { sleighBells: true };
  fill[8] = { drums: ['snare'], piano: [1, 2, 3], pianoHoldSteps: 4 };
  fill[12] = { drums: ['snare'], sleighBells: true };
  fill[14] = { drums: ['snare'], piano: [0, 1, 2], pianoHoldSteps: 2 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, bells: [0], bellsHoldSteps: 16 };
  intro[8] = { bells: [2, 3], bellsHoldSteps: 8, sleighBells: true };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick'], bass: 0, bassHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    bells: [0, 1, 2, 3], bellsHoldSteps: 16,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Telugu Christmas Dholak: fast dhol processional — dhol strokes plus jingle. */
function teluguChristmasDholakPatterns(): Record<Section, Pattern> {
  // The dhol phrase is a driving 8-beat kaharva shape: a heavy downbeat, two
  // light strokes, then the lift on the second half of the bar.
  const mainA = emptyPattern();
  // No tanpura: it is an Indian classical drone and it does not belong under a
  // Christmas processional. The low end is carried by the bass and the strings
  // pad instead, which keeps the groove Indian through the dhol and tabla.
  mainA[0] = { drums: ['kick'], tabla: ['dha'], bass: 0, bassHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[2] = { tabla: ['na'], sleighBells: true };
  mainA[3] = { drums: ['snare'] };
  mainA[4] = { tabla: ['te'], drums: ['hihat'], sleighBells: true };
  mainA[6] = { tabla: ['na', 'ti'], drums: ['snare'] };
  mainA[8] = { drums: ['kick'], tabla: ['dha'], bass: 0, bassHoldSteps: 4, bells: [0, 1, 2], bellsHoldSteps: 4 };
  mainA[10] = { tabla: ['ge'], sleighBells: true };
  mainA[12] = { drums: ['kick'], tabla: ['te'], bass: 2, bassHoldSteps: 4, sleighBells: true };
  mainA[14] = { tabla: ['na', 'dha'], drums: ['snare'], piano: [0, 1, 2], pianoHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[1] = { tabla: ['ti'], sleighBells: true };
  mainB[5] = { tabla: ['ke', 'na'], sleighBells: true };
  mainB[9] = { drums: ['snare'], tabla: ['tin'] };
  mainB[13] = { tabla: ['te', 'ke'], sleighBells: true };
  mainB[15] = { drums: ['kick'], tabla: ['dha'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], tabla: ['dha'], bass: 0, bassHoldSteps: 8 };
  fill[4] = { tabla: ['na'], sleighBells: true };
  fill[8] = { drums: ['snare'], tabla: ['te', 'na'] };
  fill[12] = { drums: ['snare'], tabla: ['dha'], sleighBells: true };
  fill[14] = { drums: ['snare'], tabla: ['na', 'ti'] };

  const intro = emptyPattern();
  intro[0] = { tabla: ['dha'], strings: [0, 1, 2], stringsHoldSteps: 8 };
  intro[4] = { sleighBells: true };
  intro[8] = { drums: ['kick'], tabla: ['dha'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], tabla: ['dha'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, bells: [0, 1, 2, 3], bellsHoldSteps: 8 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Telugu Christmas Choir: voices and strings, no kit — for the candle-light reading. */
function teluguChristmasChoirPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    bass: 0, bassHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    piano: [0, 1, 2], pianoHoldSteps: 16,
    bells: [0], bellsHoldSteps: 16,
  };
  mainA[8] = { strings: [1, 2, 3], stringsHoldSteps: 8, piano: [1, 2, 3], pianoHoldSteps: 8 };
  // A breath before the second half, so the phrase does not run together.
  mainA[6] = { bells: [2], bellsHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[0] = { ...mainA[0], strings: [1, 2, 3, 4], stringsHoldSteps: 16 };
  mainB[4] = { bells: [3], bellsHoldSteps: 4 };
  mainB[12] = { bells: [1, 2], bellsHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { bass: 0, bassHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 8 };
  fill[8] = { strings: [2, 3, 4], stringsHoldSteps: 8, bells: [0, 1], bellsHoldSteps: 8 };
  fill[12] = { piano: [1, 2, 3], pianoHoldSteps: 4 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 2], stringsHoldSteps: 8, bells: [0], bellsHoldSteps: 8 };
  intro[8] = { strings: [0, 1, 2, 3], stringsHoldSteps: 8, piano: [0], pianoHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = {
    bass: 0, bassHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    bells: [0, 1, 2, 3], bellsHoldSteps: 16,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Christmas Waltz: three beats per bar, felt as a 12-step cycle in 4/4. */
function christmasWaltzPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // One bar of 4/4 holds 4/3 of a waltz bar, so the accents rotate: beat one of
  // each waltz bar lands on steps 0, 3, 6, 9, 12, 15 and wraps into the next.
  for (const step of [0, 3, 6, 9, 12, 15]) {
    mainA[step] = {
      drums: ['kick'],
      bass: 0, bassHoldSteps: 3,
      piano: [0, 1, 2], pianoHoldSteps: 3,
      strings: [0, 1, 2], stringsHoldSteps: 12,
    };
  }
  for (const step of [1, 4, 7, 10, 13]) {
    mainA[step] = { piano: [1, 2], pianoHoldSteps: 2, strings: [1, 2], stringsHoldSteps: 2 };
  }
  mainA[2] = { sleighBells: true, bells: [2], bellsHoldSteps: 1 };
  mainA[8] = { ...mainA[8], bells: [1], bellsHoldSteps: 3, sleighBells: true };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second time the middle beat of each waltz bar carries the bells.
  mainB[5] = { bells: [3], bellsHoldSteps: 2, sleighBells: true };
  mainB[11] = { bells: [1], bellsHoldSteps: 2 };
  mainB[14] = { bells: [2], bellsHoldSteps: 2, sleighBells: true };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 6, piano: [0, 1, 2], pianoHoldSteps: 6, strings: [0, 1, 2], stringsHoldSteps: 16 };
  fill[6] = { drums: ['snare'], piano: [1, 3], pianoHoldSteps: 2 };
  fill[9] = { drums: ['kick'], sleighBells: true };
  fill[12] = { drums: ['snare'], bells: [2, 3], bellsHoldSteps: 2 };
  fill[15] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 12, bells: [0], bellsHoldSteps: 12 };
  intro[12] = { sleighBells: true };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16, bells: [0, 1, 2], bellsHoldSteps: 12 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Christmas Bell Choir: the bells are the lead voice, everything else supports. */
function christmasBellChoirPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // A handbell-choir figure: each bell enters in turn rather than together.
  mainA[0] = { bells: [0], bellsHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 2 };
  mainA[2] = { bells: [1], bellsHoldSteps: 2 };
  mainA[4] = { bells: [2], bellsHoldSteps: 2, piano: [1, 2], pianoHoldSteps: 2 };
  mainA[6] = { bells: [3], bellsHoldSteps: 2 };
  mainA[8] = { bells: [0, 2], bellsHoldSteps: 4, strings: [1, 2, 3], stringsHoldSteps: 8 };
  mainA[12] = { bells: [1, 3], bellsHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[3] = { sleighBells: true };
  mainA[11] = { sleighBells: true };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second time the pattern inverts: the top bell leads, the low one answers.
  mainB[0] = { bells: [3], bellsHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainB[4] = { bells: [1], bellsHoldSteps: 2 };
  mainB[8] = { bells: [1, 3], bellsHoldSteps: 4 };
  mainB[12] = { bells: [0, 2], bellsHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { bells: [0, 1, 2, 3], bellsHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[4] = { sleighBells: true, bells: [2], bellsHoldSteps: 2 };
  fill[8] = { bells: [0, 1, 2, 3], bellsHoldSteps: 2, sleighBells: true };
  fill[12] = { bells: [3], bellsHoldSteps: 2, sleighBells: true };
  fill[14] = { bells: [1, 2], bellsHoldSteps: 2 };

  const intro = emptyPattern();
  intro[0] = { bells: [0], bellsHoldSteps: 8, strings: [0], stringsHoldSteps: 16 };
  intro[8] = { bells: [2, 3], bellsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { bells: [0, 1, 2, 3], bellsHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, drums: ['crash'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Christmas Gospel: the Telugu church band — piano comp, bass, kit, bells on top. */
function christmasGospelPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 2, piano: [0, 1, 2], pianoHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[2] = { piano: [1, 3], pianoHoldSteps: 2 };
  mainA[4] = { drums: ['snare'], bass: 1, bassHoldSteps: 2, piano: [0, 2], pianoHoldSteps: 2, bells: [1], bellsHoldSteps: 2 };
  mainA[6] = { piano: [1, 2], pianoHoldSteps: 2, sleighBells: true };
  mainA[7] = { drums: ['kick'] };
  mainA[8] = { drums: ['kick'], bass: 2, bassHoldSteps: 2, piano: [0, 1, 2], pianoHoldSteps: 2, bells: [0, 2], bellsHoldSteps: 2 };
  mainA[10] = { piano: [2, 3], pianoHoldSteps: 2 };
  mainA[12] = { drums: ['snare'], bass: 1, bassHoldSteps: 2, piano: [0, 2], pianoHoldSteps: 2, sleighBells: true };
  mainA[14] = { piano: [1, 2, 3], pianoHoldSteps: 2 };
  mainA[15] = { drums: ['kick'], bass: 3, bassHoldSteps: 1 };

  const mainB = mainA.map((step) => ({ ...step }));
  // The lift: bells on every off-beat and a busier bass walk.
  mainB[3] = { bells: [2], bellsHoldSteps: 1, sleighBells: true };
  mainB[5] = { bass: 2, bassHoldSteps: 2, bells: [0], bellsHoldSteps: 1 };
  mainB[11] = { bells: [3], bellsHoldSteps: 1, sleighBells: true };
  mainB[13] = { bass: 0, bassHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[6] = { drums: ['snare'], bells: [1], bellsHoldSteps: 2 };
  fill[10] = { drums: ['snare'], sleighBells: true };
  fill[12] = { drums: ['snare'], piano: [1, 2, 3], pianoHoldSteps: 2 };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 16, bells: [0], bellsHoldSteps: 4 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, sleighBells: true };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16, bells: [0, 1, 2, 3], bellsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Christmas Orchestra: film-score Christmas — strings lead, brass swells, no kit. */
function christmasOrchestraPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    strings: [0, 1, 2], stringsHoldSteps: 8,
    brass: [0, 1], brassHoldSteps: 4,
    bass: 0, bassHoldSteps: 8,
    bells: [0], bellsHoldSteps: 8,
  };
  mainA[4] = { strings: [1, 2, 3], stringsHoldSteps: 4, bells: [2], bellsHoldSteps: 4 };
  mainA[8] = { strings: [0, 1, 2], stringsHoldSteps: 8, brass: [2, 3], brassHoldSteps: 4, bass: 2, bassHoldSteps: 8 };
  mainA[12] = { strings: [2, 3, 4], stringsHoldSteps: 4, bells: [1, 3], bellsHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second time the brass answers where the strings call.
  mainB[2] = { brass: [1, 2], brassHoldSteps: 2 };
  mainB[6] = { strings: [3, 4], stringsHoldSteps: 2 };
  mainB[10] = { brass: [0, 3], brassHoldSteps: 2 };
  mainB[14] = { strings: [0, 4], stringsHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2], stringsHoldSteps: 8, brass: [0, 1, 2], brassHoldSteps: 4, bass: 0, bassHoldSteps: 8 };
  fill[8] = { strings: [2, 3, 4], stringsHoldSteps: 8, bells: [0, 1, 2], bellsHoldSteps: 4 };
  fill[12] = { brass: [1, 2, 3], brassHoldSteps: 4 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, bells: [0], bellsHoldSteps: 16 };
  intro[8] = { brass: [0, 1], brassHoldSteps: 8, strings: [2, 3], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, brass: [0, 1, 2, 3], brassHoldSteps: 16, bass: 0, bassHoldSteps: 16, bells: [0, 1, 2, 3], bellsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Christmas Folk: acoustic guitar leads, hand percussion, no kit. */
function christmasFolkPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Fingerpicked guitar in eighths, guitar part numbered like the piano voicing.
  mainA[0] = { guitar: [0, 2], guitarHoldSteps: 2, bass: 0, bassHoldSteps: 4, strings: [0, 1], stringsHoldSteps: 16, shaker: true };
  mainA[2] = { guitar: [1, 3], guitarHoldSteps: 2, shaker: true };
  mainA[4] = { guitar: [0, 3], guitarHoldSteps: 2, bass: 1, bassHoldSteps: 4, shaker: true };
  mainA[6] = { guitar: [1, 2], guitarHoldSteps: 2 };
  mainA[8] = { guitar: [0, 2], guitarHoldSteps: 2, bass: 2, bassHoldSteps: 4, bells: [0], bellsHoldSteps: 4, shaker: true };
  mainA[10] = { guitar: [2, 3], guitarHoldSteps: 2, shaker: true };
  mainA[12] = { guitar: [0, 1], guitarHoldSteps: 2, bass: 1, bassHoldSteps: 4, shaker: true };
  mainA[14] = { guitar: [1, 3], guitarHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second time: the guitar strums in thirds and the bells double the melody note.
  mainB[0] = { ...mainB[0], guitar: [0, 1, 2], guitarHoldSteps: 4 };
  mainB[8] = { ...mainB[8], guitar: [1, 2, 3], guitarHoldSteps: 4, bells: [1], bellsHoldSteps: 4 };
  mainB[5] = { guitar: [3], guitarHoldSteps: 1, shaker: true };
  mainB[13] = { guitar: [2], guitarHoldSteps: 1, shaker: true };

  const fill = emptyPattern();
  fill[0] = { guitar: [0, 1, 2], guitarHoldSteps: 4, bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[8] = { guitar: [2, 3], guitarHoldSteps: 2, shaker: true };
  fill[10] = { shaker: true };
  fill[12] = { guitar: [0, 1], guitarHoldSteps: 2, shaker: true };
  fill[14] = { guitar: [1, 2, 3], guitarHoldSteps: 2 };

  const intro = emptyPattern();
  intro[0] = { guitar: [0, 2], guitarHoldSteps: 8, strings: [0, 1], stringsHoldSteps: 16, shaker: true };
  intro[8] = { guitar: [1, 3], guitarHoldSteps: 4, bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { guitar: [0, 1, 2, 3], guitarHoldSteps: 16, bass: 0, bassHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16, bells: [0, 1, 2], bellsHoldSteps: 12 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// ---------------------------------------------------------------------------
// Telugu Christmas song families
//
// Styles for the songs people actually sing at a Telugu Christmas service:
// the star-carol celebration ("Taara Velisindi"), the festive burst
// ("Sandadi Sandadi"), the nativity carol band ("Jenminchinadu…"), the quiet
// winter-lights carol, and the English testimony song ("You have been so good
// to me").
//
// Anti-copy, stated once more because this is the exact place it could be
// broken: the GROOVE of each family is borrowed the way a drummer borrows a
// feel — kick, snare and dhol shapes that belong to a whole style of music —
// and not one note of any published melody, hook or lyric appears here or
// anywhere else in this file. Every pitched line is chord-tone steps (0 = root,
// 1 = third, 2 = fifth…) that follow the player's own chords, so the player
// sings their own songs over these bands. Strings, piano, guitar and bass are
// this project's own arrangement figures.
// ---------------------------------------------------------------------------

/**
 * Telugu Christmas Star ("Taara Velisindi" family): the modern Christmas
 * celebration song — bright pop band, eighth-note jingle bells, strummed
 * guitar and a lift into the chorus. 104 BPM.
 */
function teluguChristmasStarPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'], bass: 0, bassHoldSteps: 4,
    piano: [0, 1, 2], pianoHoldSteps: 2,
    guitar: [0, 1, 2], guitarHoldSteps: 2,
    strings: [0, 1, 2], stringsHoldSteps: 16,
    sleighBells: true,
  };
  mainA[2] = { drums: ['hihat'], guitar: [1, 2], guitarHoldSteps: 2, sleighBells: true };
  mainA[4] = { drums: ['snare'], bass: 1, bassHoldSteps: 4, piano: [0, 2], pianoHoldSteps: 2, guitar: [0, 2], guitarHoldSteps: 2, sleighBells: true };
  mainA[6] = { drums: ['hihat'], guitar: [1, 2], guitarHoldSteps: 2, sleighBells: true };
  mainA[7] = { drums: ['kick'] };
  mainA[8] = { drums: ['kick'], bass: 2, bassHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 2, guitar: [0, 1, 2], guitarHoldSteps: 2, sleighBells: true };
  mainA[10] = { drums: ['hihat'], guitar: [1, 2], guitarHoldSteps: 2, sleighBells: true };
  mainA[12] = { drums: ['snare'], bass: 1, bassHoldSteps: 2, piano: [2, 3], pianoHoldSteps: 2, guitar: [0, 2], guitarHoldSteps: 2, sleighBells: true, bells: [1], bellsHoldSteps: 2 };
  mainA[13] = { drums: ['kick'], bass: 3, bassHoldSteps: 1 };
  mainA[14] = { drums: ['hihat'], guitar: [1, 2], guitarHoldSteps: 2, sleighBells: true };

  const mainB = mainA.map((step) => ({ ...step }));
  // The lift: bells answer on the off-beats, the strings rise an octave, and a
  // synth sparkle traces chord tones (never a fixed tune) over the top.
  mainB[1] = { bells: [0], bellsHoldSteps: 1 };
  mainB[3] = { lead: [0, 1], leadHoldSteps: 1 };
  mainB[5] = { bells: [2], bellsHoldSteps: 1, shaker: true };
  mainB[9] = { bells: [1], bellsHoldSteps: 1, lead: [2], leadHoldSteps: 1 };
  mainB[11] = { lead: [1, 2], leadHoldSteps: 1 };
  mainB[12] = { ...mainB[12], bells: [0, 2], bellsHoldSteps: 2, stringsHigh: true };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[6] = { drums: ['snare'], sleighBells: true };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], piano: [1, 2, 3], pianoHoldSteps: 2, sleighBells: true };
  fill[14] = { drums: ['tom'] };
  fill[15] = { drums: ['tom'] };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, bells: [0], bellsHoldSteps: 8, sleighBells: true };
  intro[8] = { guitar: [0, 1, 2], guitarHoldSteps: 4, bass: 0, bassHoldSteps: 8, sleighBells: true, bells: [2], bellsHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    guitar: [0, 1, 2, 3], guitarHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    bells: [0, 1, 2, 3], bellsHoldSteps: 16,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Telugu Christmas Sandadi ("Sandadi Sandadi" family): the festive burst —
 * dandiya-energy dhol taps, shaker and tambourine everywhere, fast strummed
 * guitar and a driving bass. 122 BPM.
 */
function teluguChristmasSandadiPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'], bass: 0, bassHoldSteps: 4,
    guitar: [0, 1, 2], guitarHoldSteps: 2,
    strings: [0, 1, 2], stringsHoldSteps: 16,
    shaker: true, sleighBells: true,
  };
  mainA[2] = { drums: ['snare'], guitar: [1, 2], guitarHoldSteps: 1, shaker: true, sleighBells: true };
  mainA[3] = { drums: ['tom'], shaker: true };
  mainA[4] = { drums: ['kick'], bass: 1, bassHoldSteps: 2, guitar: [0, 2], guitarHoldSteps: 2, shaker: true, sleighBells: true };
  mainA[6] = { drums: ['kick'], shaker: true, sleighBells: true };
  mainA[8] = { drums: ['kick'], bass: 2, bassHoldSteps: 4, guitar: [0, 1, 2], guitarHoldSteps: 2, piano: [0, 2], pianoHoldSteps: 2, shaker: true, sleighBells: true };
  mainA[11] = { drums: ['tom'], shaker: true };
  mainA[12] = { drums: ['snare'], bass: 1, bassHoldSteps: 2, guitar: [0, 2], guitarHoldSteps: 2, piano: [1, 3], pianoHoldSteps: 2, shaker: true, sleighBells: true };
  mainA[14] = { drums: ['kick'], guitar: [1, 2], guitarHoldSteps: 1, shaker: true, sleighBells: true };
  mainA[15] = { drums: ['snare'] };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second time round the bells ring the tops and the bass walks.
  mainB[1] = { bells: [0, 2], bellsHoldSteps: 1, shaker: true };
  mainB[5] = { bass: 2, bassHoldSteps: 1, bells: [1], bellsHoldSteps: 1 };
  mainB[9] = { bells: [2, 3], bellsHoldSteps: 1, shaker: true };
  mainB[13] = { bass: 0, bassHoldSteps: 1 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8, shaker: true, sleighBells: true };
  fill[4] = { drums: ['tom'] };
  fill[6] = { drums: ['tom'] };
  fill[8] = { drums: ['snare'], shaker: true };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], sleighBells: true };
  fill[13] = { drums: ['snare'] };
  fill[14] = { drums: ['tom'] };
  fill[15] = { drums: ['tom'] };

  const intro = emptyPattern();
  intro[0] = { guitar: [0, 1, 2], guitarHoldSteps: 4, shaker: true, sleighBells: true, bells: [0], bellsHoldSteps: 4 };
  intro[4] = { drums: ['tom'], shaker: true };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, guitar: [0, 2], guitarHoldSteps: 2, shaker: true, sleighBells: true };
  intro[12] = { drums: ['snare'], guitar: [1, 2], guitarHoldSteps: 2, shaker: true };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16,
    guitar: [0, 1, 2, 3], guitarHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    bells: [0, 1, 2, 3], bellsHoldSteps: 16,
    shaker: true, sleighBells: true,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Telugu Christmas Nativity ("Jenminchinadu Sri Yesu Raju" / "Nedu
 * Janminchinanu" family): the church-band carol — gentle kit, warm strings,
 * soft piano and bells between phrases. 88 BPM.
 */
function teluguChristmasNativityPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'], bass: 0, bassHoldSteps: 8,
    piano: [0, 1, 2], pianoHoldSteps: 8,
    strings: [0, 1, 2], stringsHoldSteps: 16,
    guitar: [0, 2], guitarHoldSteps: 4,
  };
  mainA[4] = { drums: ['hihat'], sleighBells: true, guitar: [1, 2], guitarHoldSteps: 2 };
  mainA[8] = { drums: ['snare'], bass: 2, bassHoldSteps: 8, piano: [0, 2], pianoHoldSteps: 4, sleighBells: true };
  mainA[12] = { drums: ['hihat'], sleighBells: true, guitar: [0, 2], guitarHoldSteps: 2, bells: [0, 2], bellsHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  // Verse two: the bells sing the phrases the kit leaves open.
  mainB[2] = { bells: [1], bellsHoldSteps: 2 };
  mainB[6] = { bells: [2], bellsHoldSteps: 2, sleighBells: true };
  mainB[10] = { bells: [0], bellsHoldSteps: 2 };
  mainB[14] = { bells: [1, 3], bellsHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[6] = { drums: ['hihat'], sleighBells: true };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], bells: [0, 2], bellsHoldSteps: 2 };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16, bells: [0], bellsHoldSteps: 8 };
  intro[8] = { bells: [2], bellsHoldSteps: 4, sleighBells: true, guitar: [0, 2], guitarHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    guitar: [0, 1, 2, 3], guitarHoldSteps: 16,
    bells: [0, 1, 2, 3], bellsHoldSteps: 16,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Christmas Lights ("Seetakalamlo Christmas Kanthulu" family): the quiet
 * winter-lights carol — no kit at all, just bells, soft shaker, celesta
 * piano, fingerpicked guitar and floating strings. 68 BPM.
 */
function christmasLightsPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    piano: [0, 1, 2], pianoHoldSteps: 8,
    strings: [0, 1, 2], stringsHoldSteps: 16,
    bells: [0], bellsHoldSteps: 8,
    bass: 0, bassHoldSteps: 8,
    shaker: true,
  };
  mainA[4] = { shaker: true, sleighBells: true, guitar: [0, 1, 2], guitarHoldSteps: 4, bells: [2], bellsHoldSteps: 4 };
  mainA[8] = { piano: [1, 2, 3], pianoHoldSteps: 8, strings: [1, 2], stringsHoldSteps: 8, bass: 2, bassHoldSteps: 8, shaker: true };
  mainA[12] = { shaker: true, sleighBells: true, guitar: [1, 2], guitarHoldSteps: 4, bells: [1, 3], bellsHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  // The bells take the second verse one step higher each phrase.
  mainB[2] = { bells: [1], bellsHoldSteps: 2, shaker: true };
  mainB[6] = { bells: [2], bellsHoldSteps: 2 };
  mainB[10] = { bells: [3], bellsHoldSteps: 2, shaker: true };
  mainB[14] = { bells: [0, 2], bellsHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2], stringsHoldSteps: 8, bass: 0, bassHoldSteps: 8, bells: [0, 2], bellsHoldSteps: 4, shaker: true };
  fill[8] = { sleighBells: true, shaker: true, guitar: [0, 1, 2], guitarHoldSteps: 4 };

  const intro = emptyPattern();
  intro[0] = { bells: [0], bellsHoldSteps: 8, strings: [0, 1], stringsHoldSteps: 16, shaker: true };
  intro[8] = { bells: [2], bellsHoldSteps: 8, sleighBells: true };

  const ending = emptyPattern();
  ending[0] = {
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    bells: [0, 1, 2, 3], bellsHoldSteps: 16,
    bass: 0, bassHoldSteps: 16,
    guitar: [0, 1, 2, 3], guitarHoldSteps: 16,
    shaker: true, sleighBells: true,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Christmas Testimony ("You have been so good to me" family): the English
 * worship testimony — piano-led, warm strings swelling underneath, a gentle
 * kit with ride rather than hats, guitar answering between phrases. 74 BPM.
 */
function christmasTestimonyPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'], bass: 0, bassHoldSteps: 8,
    piano: [0, 1, 2], pianoHoldSteps: 4,
    strings: [0, 1, 2], stringsHoldSteps: 16,
    guitar: [0, 2], guitarHoldSteps: 4,
  };
  mainA[4] = { drums: ['ride'], sleighBells: true, piano: [1, 2], pianoHoldSteps: 2 };
  mainA[6] = { drums: ['kick'] };
  mainA[8] = { drums: ['snare'], bass: 2, bassHoldSteps: 8, piano: [0, 2], pianoHoldSteps: 4, guitar: [1, 2], guitarHoldSteps: 4, sleighBells: true };
  mainA[12] = { drums: ['ride'], piano: [2, 3], pianoHoldSteps: 2, sleighBells: true };
  mainA[14] = { drums: ['kick'], bass: 3, bassHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second verse: the guitar answers the piano where the kit leaves space.
  mainB[2] = { guitar: [1, 3], guitarHoldSteps: 2 };
  mainB[5] = { guitar: [2, 3], guitarHoldSteps: 1 };
  mainB[10] = { guitar: [0, 2], guitarHoldSteps: 2 };
  mainB[13] = { guitar: [1, 2], guitarHoldSteps: 1, shaker: true };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[6] = { drums: ['ride'], sleighBells: true };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], piano: [1, 2, 3], pianoHoldSteps: 2 };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 8 };
  intro[8] = { guitar: [0, 2], guitarHoldSteps: 4, sleighBells: true, piano: [1, 2], pianoHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    guitar: [0, 1, 2, 3], guitarHoldSteps: 16,
    bells: [0, 1, 2, 3], bellsHoldSteps: 16,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// ---------------------------------------------------------------------------
// Cinema-inspired grooves for Telugu songwriting
//
// The emotional shape of a Telugu film song: a slow scene-setting opening, a
// love theme, a duet groove, a heroic mass song, and the climactic item number.
// These are backing grooves for original melodies — not transcriptions.
// ---------------------------------------------------------------------------

/** Telugu Cinema Pathos: slow, sparse, harmonium-and-strings emotional opening. */
function teluguCinemaPathosPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    bass: 0, bassHoldSteps: 16,
    strings: [0, 1, 2], stringsHoldSteps: 16,
    piano: [0], pianoHoldSteps: 8,
    tanpura: [0],
  };
  mainA[4] = { piano: [1, 2], pianoHoldSteps: 4, tanpura: [1] };
  mainA[8] = { strings: [1, 2, 3], stringsHoldSteps: 8, piano: [2], pianoHoldSteps: 8, tanpura: [2] };
  mainA[12] = { piano: [0, 2], pianoHoldSteps: 4, bells: [0], bellsHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { strings: [2], stringsHoldSteps: 4 };
  mainB[6] = { piano: [3], pianoHoldSteps: 2, tanpura: [0] };
  mainB[10] = { strings: [3, 4], stringsHoldSteps: 4 };
  mainB[14] = { piano: [1, 3], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2], stringsHoldSteps: 8, bass: 0, bassHoldSteps: 8, tanpura: [0] };
  fill[8] = { strings: [2, 3, 4], stringsHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4 };

  const intro = emptyPattern();
  intro[0] = { tanpura: [0, 1, 2], strings: [0], stringsHoldSteps: 16 };
  intro[8] = { piano: [0, 1], pianoHoldSteps: 8, strings: [1, 2], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { bass: 0, bassHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Telugu Cinema Love: gentle 6/8 lilt felt in 4/4 — guitar arpeggio over tabla. */
function teluguCinemaLovePatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // 6/8 compound feel: the bar subdivides in threes, so strokes fall on
  // 0, 2, 4, 6, 8, 10, 12, 14 with the lilt on the odd groups.
  for (const step of [0, 4, 8, 12]) {
    mainA[step] = {
      tabla: ['dha'],
      guitar: [0, 1], guitarHoldSteps: 3,
      bass: 0, bassHoldSteps: 4,
      strings: [0, 1], stringsHoldSteps: 16,
    };
  }
  for (const step of [2, 10]) {
    mainA[step] = { tabla: ['na'], guitar: [1, 2], guitarHoldSteps: 2 };
  }
  for (const step of [6, 14]) {
    mainA[step] = { tabla: ['tin'], guitar: [2, 3], guitarHoldSteps: 2, tanpura: [0] };
  }
  mainA[12] = { ...mainA[12], piano: [0, 1, 2], pianoHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { tabla: ['te'], guitar: [3], guitarHoldSteps: 1 };
  mainB[7] = { tabla: ['ke'], tanpura: [1] };
  mainB[11] = { tabla: ['na'], guitar: [0], guitarHoldSteps: 1 };
  mainB[15] = { tabla: ['ti'], guitar: [2], guitarHoldSteps: 1 };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dha'], guitar: [0, 1, 2], guitarHoldSteps: 4, bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[8] = { tabla: ['na', 'te'], piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[12] = { tabla: ['dha', 'ge'], tanpura: [0, 1] };

  const intro = emptyPattern();
  intro[0] = { tanpura: [0, 1], guitar: [0], guitarHoldSteps: 8, strings: [0], stringsHoldSteps: 16 };
  intro[8] = { tabla: ['dha'], guitar: [1, 2], guitarHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha'], bass: 0, bassHoldSteps: 16, guitar: [0, 1, 2, 3], guitarHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Telugu Cinema Duet: mid-tempo groove with dholak, bass and a bright hook. */
function teluguCinemaDuetPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], tabla: ['dha'], bass: 0, bassHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[3] = { tabla: ['na'], drums: ['hihat'] };
  mainA[4] = { drums: ['snare'], tabla: ['te'], bass: 1, bassHoldSteps: 4 };
  mainA[6] = { tabla: ['na', 'ti'], piano: [1, 3], pianoHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], tabla: ['dha'], bass: 2, bassHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 2 };
  mainA[10] = { tabla: ['ge'], drums: ['hihat'], tanpura: [0] };
  mainA[12] = { drums: ['snare'], tabla: ['te', 'na'], bass: 1, bassHoldSteps: 4, piano: [2, 3], pianoHoldSteps: 2 };
  mainA[14] = { tabla: ['dhin'], drums: ['kick'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[1] = { tabla: ['ti'], drums: ['hihat'] };
  mainB[5] = { tabla: ['ke', 'na'], piano: [0, 2], pianoHoldSteps: 2 };
  mainB[9] = { tabla: ['tin'], drums: ['snare'] };
  mainB[13] = { tabla: ['te', 'ke'], piano: [1, 2], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], tabla: ['dha'], bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  fill[8] = { drums: ['snare'], tabla: ['na', 'te'] };
  fill[10] = { drums: ['snare'], tabla: ['dha'] };
  fill[12] = { drums: ['snare'], tabla: ['ge', 'na'] };
  fill[14] = { drums: ['snare'], tabla: ['dha'] };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, tabla: ['dha'], tanpura: [0, 1] };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, tabla: ['na', 'te'] };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], tabla: ['dha'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Telugu Cinema Mass: the heroic entry — heavy kick, brass stabs, chant-like tabla. */
function teluguCinemaMassPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick', 'crash'], brass: [0, 1], brassHoldSteps: 2, bass: 0, bassHoldSteps: 4, tabla: ['dha'] };
  mainA[2] = { drums: ['snare'], brass: [1], brassHoldSteps: 1 };
  mainA[4] = { drums: ['kick'], tabla: ['ge', 'na'], bass: 0, bassHoldSteps: 4 };
  mainA[6] = { drums: ['snare'], brass: [0, 2], brassHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], brass: [1, 2], brassHoldSteps: 2, bass: 2, bassHoldSteps: 4, tabla: ['dha'] };
  mainA[10] = { drums: ['snare'], strings: [0, 1, 2], stringsHoldSteps: 6 };
  mainA[12] = { drums: ['kick'], tabla: ['te', 'ke'], bass: 2, bassHoldSteps: 4 };
  mainA[14] = { drums: ['snare'], brass: [0, 1, 2], brassHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  // The chant figure doubles up: tabla on the off-beats, brass answering.
  mainB[1] = { tabla: ['na'] };
  mainB[3] = { tabla: ['ti'], drums: ['hihat'] };
  mainB[9] = { tabla: ['dhin'], drums: ['kick'] };
  mainB[11] = { tabla: ['na'], brass: [3], brassHoldSteps: 1 };
  mainB[15] = { drums: ['snare'], tabla: ['dha'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], brass: [0, 1, 2], brassHoldSteps: 4, bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[8] = { drums: ['snare'], tabla: ['dha', 'ge'] };
  fill[12] = { drums: ['snare'], tabla: ['na', 'te'] };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, brass: [0], brassHoldSteps: 8, tanpura: [0, 1, 2] };
  intro[8] = { drums: ['kick'], tabla: ['dha'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], brass: [0, 1, 2, 3], brassHoldSteps: 16, bass: 0, bassHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16, tabla: ['dha'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Telugu Cinema Item: fast folk-drum dance number — dappu-style drive. */
function teluguCinemaItemPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Dappu-style: a short accented roll answering the downbeat, twice a bar.
  for (const base of [0, 8]) {
    mainA[base] = { drums: ['kick'], tabla: ['dha'], bass: base === 0 ? 0 : 2, bassHoldSteps: 2, brass: [0, 1], brassHoldSteps: 1 };
    mainA[base + 1] = { tabla: ['na'] };
    mainA[base + 2] = { drums: ['snare'], tabla: ['te', 'na'] };
    mainA[base + 3] = { tabla: ['ti'] };
    mainA[base + 4] = { drums: ['kick'], tabla: ['ge'], brass: [2], brassHoldSteps: 1 };
    mainA[base + 5] = { tabla: ['na'] };
    mainA[base + 6] = { drums: ['snare'], tabla: ['dha', 'na'] };
    mainA[base + 7] = { tabla: ['ke'] };
  }

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { tabla: ['tin'], strings: [0, 1], stringsHoldSteps: 2 };
  mainB[7] = { tabla: ['te'], strings: [1, 2], stringsHoldSteps: 2 };
  mainB[11] = { tabla: ['tun'], brass: [1], brassHoldSteps: 1 };
  mainB[15] = { tabla: ['dha', 'ge'], drums: ['snare'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], tabla: ['dha'], bass: 0, bassHoldSteps: 8, brass: [0, 1, 2], brassHoldSteps: 4 };
  fill[8] = { drums: ['snare'], tabla: ['na', 'ti', 'te'] };
  fill[12] = { drums: ['snare'], tabla: ['dha', 'na', 'ge'] };

  const intro = emptyPattern();
  intro[0] = { brass: [0, 1, 2], brassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16, tanpura: [0] };
  intro[8] = { drums: ['kick'], tabla: ['dha', 'na'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], tabla: ['dha'], brass: [0, 1, 2, 3], brassHoldSteps: 8, bass: 0, bassHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// Worship & Slow Worship: full sustained piano chords + warm string pad
function worshipPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[4] = { drums: ['hihat'], guitar: [0, 1], guitarHoldSteps: 4, piano: [2, 3], pianoHoldSteps: 4 };
  mainA[8] = { drums: ['kick', 'hihat'], bass: 2, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainA[12] = { drums: ['hihat'], guitar: [1, 2], guitarHoldSteps: 4, piano: [1, 3], pianoHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[4] = { ...mainB[4], drums: ['snare', 'hihat'] };
  mainB[6] = { drums: ['kick'], piano: [1, 2], pianoHoldSteps: 2 };
  mainB[12] = { ...mainB[12], drums: ['snare', 'hihat'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, piano: [0, 1, 2], pianoHoldSteps: 8 };
  fill[4] = { drums: ['snare'] };
  fill[8] = { drums: ['kick', 'crash'], piano: [0, 1, 2, 3], pianoHoldSteps: 8 };
  fill[12] = { drums: ['snare'] };
  fill[14] = { drums: ['kick'] };

  const intro = mainA.map((step) => ({ ...step }));
  intro[0] = { ...intro[0], strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// Piano Ballad / Ballad / Classical / Ambient: rich continuous piano arpeggios & sustained chords
function pianoBalladPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[4] = { piano: [1, 2, 3], pianoHoldSteps: 4 };
  mainA[8] = { bass: 2, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainA[12] = { piano: [2, 3], pianoHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { piano: [1], pianoHoldSteps: 4 };
  mainB[6] = { piano: [2], pianoHoldSteps: 4 };
  mainB[10] = { piano: [3], pianoHoldSteps: 4 };
  mainB[14] = { piano: [2], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { bass: 0, bassHoldSteps: 8, piano: [0, 1, 2, 3], pianoHoldSteps: 8 };
  fill[8] = { bass: 1, bassHoldSteps: 8, piano: [0, 1, 2, 3], pianoHoldSteps: 8 };

  // A sparse, rubato-feeling intro: only the sustained pad and one rolled
  // chord, so the first bar breathes before the arpeggio starts.
  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 16, bass: 0, bassHoldSteps: 16 };
  intro[8] = { piano: [1, 2, 3], pianoHoldSteps: 8, strings: [1, 2, 3], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// Pop & Contemporary Worship: upbeat full chords across beats
function popPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, guitar: [0, 1, 2], guitarHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 6 };
  mainA[4] = { drums: ['snare', 'hihat'], bass: 0, bassHoldSteps: 4, piano: [1, 2, 3], pianoHoldSteps: 4 };
  mainA[8] = { drums: ['kick', 'hihat'], bass: 1, bassHoldSteps: 4, guitar: [0, 1, 2], guitarHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 6 };
  mainA[10] = { drums: ['hihat'] };
  mainA[12] = { drums: ['snare', 'hihat'], piano: [1, 2, 3], pianoHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { drums: ['kick'] };
  mainB[6] = { drums: ['snare'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['snare', 'crash'], piano: [0, 1, 2], pianoHoldSteps: 8 };
  fill[4] = { drums: ['kick'] };
  fill[8] = { drums: ['snare'], piano: [0, 1, 2, 3], pianoHoldSteps: 8 };
  fill[12] = { drums: ['kick', 'crash'] };

  const intro = mainA.map((step) => ({ ...step }));
  intro[0] = { ...intro[0], brass: [0], brassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, guitar: [0, 1, 2], guitarHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// Indian Classical: authentic 16-beat rhythmic Teental Tabla + continuous Tanpura drone
function indianClassicalPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Classic 16-matra Teental: Dha Dhin Dhin Dha | Dha Dhin Dhin Dha | Dha Tin Tin Na | Ta Dhin Dhin Dha
  mainA[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  mainA[1] = { tabla: ['dhin'] };
  mainA[2] = { tabla: ['dhin'] };
  mainA[3] = { tabla: ['dha'] };
  mainA[4] = { tabla: ['dha', 'ge'] };
  mainA[5] = { tabla: ['dhin'] };
  mainA[6] = { tabla: ['dhin'] };
  mainA[7] = { tabla: ['dha'] };
  mainA[8] = { tabla: ['dha', 'na'], tanpura: [0, 1] };
  mainA[9] = { tabla: ['tin'] };
  mainA[10] = { tabla: ['tin'] };
  mainA[11] = { tabla: ['na'] };
  mainA[12] = { tabla: ['te', 'ke'] };
  mainA[13] = { tabla: ['dhin'] };
  mainA[14] = { tabla: ['dhin'] };
  mainA[15] = { tabla: ['dha'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { tabla: ['dha', 'te'] };
  mainB[7] = { tabla: ['dha', 'tun'] };
  mainB[11] = { tabla: ['na', 'te'] };
  mainB[15] = { tabla: ['dha', 'ge'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  fill[2] = { tabla: ['te'] };
  fill[4] = { tabla: ['dhin'] };
  fill[6] = { tabla: ['ke'] };
  fill[8] = { tabla: ['na'] };
  fill[10] = { tabla: ['tin'] };
  fill[12] = { tabla: ['te'] };
  fill[14] = { tabla: ['dha', 'ge'] };

  const intro = emptyPattern();
  intro[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  intro[4] = { tabla: ['dhin'] };
  intro[8] = { tabla: ['tin'], tanpura: [0, 1] };
  intro[12] = { tabla: ['na'] };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha', 'ge'], tanpura: [0, 1, 2] };
  ending[4] = { tabla: ['na'] };
  ending[8] = { tabla: ['dha', 'ge'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Christmas: warm and balanced festive arrangement, not beeps or loops.
 *
 * - Christmas bells (tubular bells) mark the chord changes;
 * - jingle/sleigh bells and a soft shaker carry the festive pulse on the tempo grid;
 * - warm strings sustain the harmony underneath;
 * - a gentle kick/ride keeps time without a rock backbeat;
 * - the piano is soft and optional (mix it out with the piano part volume).
 */
/**
 * Telugu Worship: the slow Sunday song. A sustained string pad carries the
 * chord for whole bars, a soft piano doubles the harmony, and the kit only
 * marks the downbeat and a light off-beat — the room does the rest.
 */
function teluguWorshipPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[4] = { strings: [1, 2, 3], stringsHoldSteps: 12, piano: [2, 3], pianoHoldSteps: 4 };
  mainA[8] = { drums: ['kick', 'hihat'], bass: 2, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainA[12] = { drums: ['hihat'], piano: [1, 3], pianoHoldSteps: 4, strings: [0, 2], stringsHoldSteps: 4 };
  // Gentle inner movement so the bar breathes instead of sitting still: the
  // strings were the only thing sounding between 4 and 8, which read as a gap.
  mainA[6] = { piano: [1, 3], pianoHoldSteps: 2, strings: [1, 3], stringsHoldSteps: 4 };
  mainA[10] = { piano: [2, 3], pianoHoldSteps: 2 };
  mainA[14] = { piano: [0, 2], pianoHoldSteps: 2, strings: [2], stringsHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second time through the song lifts: a soft snare backbeat and a higher pad.
  mainB[4] = { ...mainB[4], drums: ['snare'] };
  mainB[12] = { ...mainB[12], drums: ['snare'] };
  mainB[8] = { ...mainB[8], strings: [0, 1, 2, 3], stringsHoldSteps: 8 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[8] = { drums: ['snare'], piano: [1, 2, 3], pianoHoldSteps: 4 };
  fill[12] = { drums: ['snare'] };
  fill[14] = { drums: ['snare'], piano: [0, 1, 2, 3], pianoHoldSteps: 2 };

  // The intro is the pad alone — how these songs actually begin.
  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 16 };
  intro[8] = { strings: [1, 2, 3], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Telugu Dholak Band: the sound of a Telugu Christian band on a Sunday —
 * dholak as the spine (bass hand on the downbeat, treble hand answering),
 * bells on the turnarounds, a walking bass and a string pad underneath.
 * This is NOT the tabla cycle: the dholak's Dha/Na/Te pattern is its own form.
 */
function teluguDholakPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Dholak written as MIDI strokes on the dholak instrument, in the 8-beat
  // feel Telugu bands use: Dha . Na Te | Dha . Na . (one bar of 16 steps)
  mainA[0] = { tanpura: [0], bass: 0, bassHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[1] = { drums: ['kick'] };
  mainA[3] = { drums: ['snare'] };
  mainA[4] = { drums: ['hihat'], bass: 1, bassHoldSteps: 4 };
  mainA[6] = { drums: ['snare'], piano: [1, 3], pianoHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, strings: [1, 2, 3], stringsHoldSteps: 8 };
  mainA[10] = { drums: ['snare'], piano: [0, 2], pianoHoldSteps: 2 };
  mainA[11] = { drums: ['hihat'] };
  mainA[12] = { drums: ['kick'], bass: 2, bassHoldSteps: 4 };
  mainA[14] = { drums: ['snare'], piano: [1, 2, 3], pianoHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { drums: ['snare'], piano: [2], pianoHoldSteps: 1 };
  mainB[7] = { drums: ['hihat'] };
  mainB[15] = { drums: ['snare'], piano: [0, 1], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[8] = { drums: ['snare'] };
  fill[10] = { drums: ['hihat'] };
  fill[12] = { drums: ['snare'] };
  fill[14] = { drums: ['snare'], piano: [0, 1, 2], pianoHoldSteps: 2 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 8 };
  intro[8] = { drums: ['kick'], tanpura: [0], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'snare'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Telugu Tabla Bhajan: the harmonium-and-tabla bhajan sound Telugu churches use
 * for the reflective songs. Keherwa theka (Dha Ge Na Ti | Na Ka Dhi Na) under a
 * sustained harmonium and tanpura, with no drum kit at all.
 */
function teluguTablaPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { tabla: ['dha'], tanpura: [0], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainA[2] = { tabla: ['ge'] };
  mainA[4] = { tabla: ['na'], piano: [1, 2], pianoHoldSteps: 4 };
  mainA[6] = { tabla: ['ti'] };
  mainA[8] = { tabla: ['na'], tanpura: [1], piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainA[10] = { tabla: ['ke'] };
  mainA[12] = { tabla: ['dhin'], piano: [1, 3], pianoHoldSteps: 4 };
  mainA[14] = { tabla: ['na'] };

  const mainB = mainA.map((step) => ({ ...step }));
  // Doubled theka for the second half — the standard bhajan lift.
  mainB[1] = { tabla: ['tin'] };
  mainB[5] = { tabla: ['te'] };
  mainB[9] = { tabla: ['tun'] };
  mainB[13] = { tabla: ['ta'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dha'], tanpura: [0], piano: [0, 1, 2], pianoHoldSteps: 8 };
  fill[8] = { tabla: ['dhin'], piano: [0, 1, 2], pianoHoldSteps: 8 };
  fill[12] = { tabla: ['na'] };
  fill[13] = { tabla: ['ti'] };
  fill[14] = { tabla: ['te'] };
  fill[15] = { tabla: ['na'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 16, tanpura: [0], strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { tabla: ['dha'], piano: [1, 2, 3], pianoHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha'], tanpura: [0], piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Telugu Christian Pop: the upbeat youth song. Four-on-the-floor kick, snare
 * backbeat, off-beat stabs from a bright piano and a syncopated bass that
 * pushes the line along. Faster and dotted where the worship style is smooth.
 */
/**
 * Telugu Grand Anthem: a majestic, devotional anthem.
 *
 * ORIGINALITY: every rhythm here is written for this style. The grooves are
 * built from the brief's ingredients rather than from any song - there is no
 * quotation of a melody, hook or riff, because a 16-step accompaniment pattern
 * carries rhythm and harmony only. A lead singer brings their own tune over it.
 *
 * How the brief maps onto the 16 steps (one bar of 4/4):
 *
 *   - Drums: a firm kick on 1 and 3 with a punchy snare on 2 and 4, crash on
 *     phrase starts (step 0) and tom/snare fills into each section change.
 *   - Tabla: an open bass stroke on the downbeat of each half bar, crisp treble
 *     strokes on the off-beats. It is placed to AVOID the snare backbeat - a
 *     tabla hit landing with the snare is what makes the two fight, and it also
 *     masks the consonant the singer needs to hear.
 *   - Guitar: syncopated pushes (steps 1, 3, 7, 9, 11, 15) rather than a
 *     straight four or a wall of eighths, so it drives the bar without
 *     crowding the voice.
 *   - Piano: chord tone changes in the second half of the bar guide the singer's
 *     pitch without doubling the string pad into mud.
 *   - Strings: long held chords for depth, lifted an octave on the peak steps
 *     (stringsHigh). Brass: short swells on the peak steps only, so they read
 *     as emphasis instead of constant noise, and voiced below the strings so
 *     they answer the voice rather than thicken it.
 *
 * The four main sections build: mainC drops the kit to a percussion groove (the
 * brief's rhythmic mid-song shift), and mainD is the full triumphant swell.
 */
function teluguGrandAnthemPatterns(): Record<Section, Pattern> {
  // --- Main A: the full, steady anthem groove -------------------------------
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick', 'crash'],
    tabla: ['dha'],
    bass: 0, bassHoldSteps: 4,
    guitar: [0, 1, 2], guitarHoldSteps: 2,
    piano: [0, 1, 2], pianoHoldSteps: 4,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    brass: [0, 2], brassHoldSteps: 2,
  };
  // Off-beat guitar pulse + treble tabla, deliberately NOT on the snare.
  mainA[2] = { drums: ['hihat'], tabla: ['tin'], guitar: [1, 2], guitarHoldSteps: 1 };
  mainA[4] = { drums: ['kick', 'snare'], tabla: ['ge'], bass: 1, bassHoldSteps: 2 };
  mainA[6] = { drums: ['hihat'], tabla: ['na'], guitar: [0, 2], guitarHoldSteps: 1 };
  mainA[8] = {
    drums: ['kick'],
    tabla: ['dha'],
    bass: 0, bassHoldSteps: 4,
    guitar: [0, 1, 2], guitarHoldSteps: 2,
    piano: [1, 2, 3], pianoHoldSteps: 4,
    brass: [1, 3], brassHoldSteps: 2,
  };
  mainA[10] = { drums: ['hihat'], tabla: ['tin'], guitar: [1, 2], guitarHoldSteps: 1 };
  mainA[12] = { drums: ['kick', 'snare'], tabla: ['ge'], bass: 1, bassHoldSteps: 2 };
  mainA[14] = { drums: ['snare'], tabla: ['na'], guitar: [0, 1], guitarHoldSteps: 1 };
  mainA[15] = { drums: ['hihat'], tabla: ['ti'] };

  // --- Main B: the same spine, with a moving bass and extra guitar push -----
  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { drums: ['hihat'], tabla: ['te'], guitar: [2, 3], guitarHoldSteps: 1 };
  mainB[5] = { tabla: ['na'], piano: [2, 3], pianoHoldSteps: 2 };
  mainB[7] = { drums: ['hihat'], tabla: ['ke'], guitar: [0, 1], guitarHoldSteps: 1, brass: [0, 1], brassHoldSteps: 1 };
  mainB[11] = { drums: ['hihat'], tabla: ['te'], guitar: [1, 2], guitarHoldSteps: 1 };
  mainB[13] = { tabla: ['na'], piano: [0, 2], pianoHoldSteps: 2 };

  // --- Main C: the rhythmic shift. Kit drops out, tabla and hand drums carry
  // the bar, with a toms-and-tabla build back into the anthem. --------------
  const mainC = emptyPattern();
  mainC[0] = {
    tabla: ['dha', 'dhin'],
    bass: 0, bassHoldSteps: 4,
    guitar: [0, 1, 2], guitarHoldSteps: 1,
    strings: [0, 1, 2], stringsHoldSteps: 8,
    piano: [0], pianoHoldSteps: 4,
  };
  mainC[2] = { tabla: ['na'], drums: ['hihat'], guitar: [1, 2], guitarHoldSteps: 1 };
  mainC[3] = { tabla: ['ti', 'te'] };
  mainC[4] = { tabla: ['ge'], drums: ['tom'], bass: 1, bassHoldSteps: 2, piano: [1, 2], pianoHoldSteps: 2 };
  mainC[6] = { tabla: ['na'], drums: ['hihat'], guitar: [0, 2], guitarHoldSteps: 1 };
  mainC[7] = { tabla: ['te'] };
  mainC[8] = {
    tabla: ['dha', 'dhin'],
    bass: 0, bassHoldSteps: 4,
    guitar: [0, 1, 2], guitarHoldSteps: 1,
    strings: [1, 2, 3], stringsHoldSteps: 8,
    brass: [0, 2], brassHoldSteps: 2,
  };
  mainC[10] = { tabla: ['na'], drums: ['tom'], guitar: [1, 2], guitarHoldSteps: 1 };
  mainC[11] = { tabla: ['ti', 'te'] };
  mainC[12] = { tabla: ['ge'], drums: ['tom', 'snare'], bass: 1, bassHoldSteps: 2 };
  mainC[13] = { drums: ['tom'], tabla: ['na'] };
  mainC[14] = { drums: ['tom', 'snare'], tabla: ['te'] };
  mainC[15] = { drums: ['snare'], tabla: ['ti'] };

  // --- Main D: the triumphant swell. Everything, brass on every peak --------
  const mainD = emptyPattern();
  mainD[0] = {
    drums: ['kick', 'crash'],
    tabla: ['dha'],
    bass: 0, bassHoldSteps: 8,
    guitar: [0, 1, 2, 3], guitarHoldSteps: 2,
    piano: [0, 1, 2, 3], pianoHoldSteps: 8,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16, stringsHigh: true,
    brass: [0, 1, 2, 3], brassHoldSteps: 4,
  };
  mainD[2] = { drums: ['hihat'], tabla: ['tin'], guitar: [1, 2, 3], guitarHoldSteps: 1 };
  mainD[4] = { drums: ['kick', 'snare'], tabla: ['ge'], bass: 3, bassHoldSteps: 2, brass: [1, 3], brassHoldSteps: 2 };
  mainD[6] = { drums: ['hihat'], tabla: ['na'], guitar: [0, 2, 3], guitarHoldSteps: 1 };
  mainD[8] = {
    drums: ['kick', 'crash'],
    tabla: ['dha'],
    bass: 0, bassHoldSteps: 8,
    guitar: [0, 1, 2, 3], guitarHoldSteps: 2,
    piano: [1, 2, 3], pianoHoldSteps: 8,
    strings: [1, 2, 3], stringsHoldSteps: 8, stringsHigh: true,
    brass: [0, 1, 2, 3], brassHoldSteps: 4,
  };
  mainD[10] = { drums: ['hihat'], tabla: ['tin'], guitar: [1, 2, 3], guitarHoldSteps: 1 };
  mainD[12] = { drums: ['kick', 'snare'], tabla: ['ge'], brass: [2, 3], brassHoldSteps: 2 };
  mainD[14] = { drums: ['snare'], tabla: ['na'], guitar: [0, 1, 2], guitarHoldSteps: 1 };
  mainD[15] = { drums: ['snare'], tabla: ['ti'] };

  // --- Fill: toms and snare building into the next section -----------------
  const fill = emptyPattern();
  fill[0] = { drums: ['kick', 'crash'], tabla: ['dha'], bass: 0, bassHoldSteps: 4, strings: [0, 1, 2, 3], stringsHoldSteps: 8 };
  fill[4] = { drums: ['snare'], tabla: ['ge'], piano: [1, 2], pianoHoldSteps: 2 };
  fill[8] = { drums: ['tom'], tabla: ['na'], brass: [0, 1], brassHoldSteps: 2 };
  fill[10] = { drums: ['tom'], tabla: ['te'] };
  fill[12] = { drums: ['snare', 'tom'], tabla: ['ke'] };
  fill[13] = { drums: ['snare'], tabla: ['ti'] };
  fill[14] = { drums: ['snare', 'tom'] };
  fill[15] = { drums: ['crash', 'snare'], tabla: ['dha'] };

  // --- Intro: bold and spacious, no kit. Strings state the harmony. --------
  const intro = emptyPattern();
  intro[0] = {
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    piano: [0, 1, 2], pianoHoldSteps: 8,
    brass: [0], brassHoldSteps: 4,
  };
  intro[4] = { tabla: ['dha'], guitar: [0, 1], guitarHoldSteps: 2 };
  intro[8] = { piano: [1, 2, 3], pianoHoldSteps: 8, brass: [2, 3], brassHoldSteps: 4, guitar: [1, 2], guitarHoldSteps: 2 };
  intro[12] = { tabla: ['ge'], drums: ['hihat'] };

  // --- Ending: the grand cadence, everything held -------------------------
  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick', 'crash'],
    tabla: ['dha', 'dhin'],
    bass: 0, bassHoldSteps: 16,
    guitar: [0, 1, 2, 3], guitarHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16, stringsHigh: true,
    brass: [0, 1, 2, 3], brassHoldSteps: 16,
  };
  ending[8] = { drums: ['snare'], tabla: ['na'] };

  return mapSections(mainA, mainB, fill, intro, ending, mainC, mainD);
}

function teluguPopPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 2, piano: [0, 1, 2], pianoHoldSteps: 2 };
  mainA[2] = { drums: ['hihat'], piano: [1, 2], pianoHoldSteps: 1 };
  mainA[4] = { drums: ['kick', 'snare'], bass: 2, bassHoldSteps: 2 };
  mainA[6] = { drums: ['hihat'], piano: [0, 2], pianoHoldSteps: 1 };
  mainA[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 8 };
  mainA[10] = { drums: ['hihat'], piano: [1, 3], pianoHoldSteps: 2 };
  mainA[12] = { drums: ['kick', 'snare'], bass: 1, bassHoldSteps: 2 };
  mainA[14] = { drums: ['hihat'], piano: [0, 1, 2], pianoHoldSteps: 2 };
  mainA[15] = { drums: ['snare'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { drums: ['hihat'], piano: [2, 3], pianoHoldSteps: 1 };
  mainB[7] = { drums: ['hihat'], guitar: [0, 1, 2], guitarHoldSteps: 1 };
  mainB[11] = { drums: ['hihat'], piano: [1, 2], pianoHoldSteps: 1 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 2 };
  fill[8] = { drums: ['snare'], piano: [1, 2, 3], pianoHoldSteps: 2 };
  fill[12] = { drums: ['snare'] };
  fill[13] = { drums: ['snare'] };
  fill[14] = { drums: ['snare'] };
  fill[15] = { drums: ['crash'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2, 3], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8 };
  intro[8] = { drums: ['kick', 'hihat'], bass: 0, bassHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * English Worship: contemporary stadium worship — a rock backbeat under a
 * sustained pad, a clean electric guitar playing delayed arpeggios, and a
 * bass that sits on the root. Deliberately different from both "worship"
 * (which is intimate and soft) and "contemporary-worship".
 */
function englishWorshipPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[4] = { drums: ['snare'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[6] = { guitar: [3], guitarHoldSteps: 2, piano: [1, 2], pianoHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainA[10] = { drums: ['hihat'], guitar: [2], guitarHoldSteps: 2 };
  mainA[12] = { drums: ['snare'], guitar: [1, 2, 3], guitarHoldSteps: 2 };
  mainA[14] = { piano: [2, 3], pianoHoldSteps: 4, strings: [1, 2], stringsHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[0] = { ...mainB[0], strings: [0, 1, 2, 3], stringsHoldSteps: 8 };
  mainB[6] = { drums: ['hihat'], guitar: [0, 2], guitarHoldSteps: 1 };
  mainB[14] = { drums: ['hihat'], piano: [0, 1, 3], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };
  fill[8] = { drums: ['snare'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  fill[12] = { drums: ['snare'] };
  fill[14] = { drums: ['snare'], guitar: [0, 2], guitarHoldSteps: 1 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 16, guitar: [0], guitarHoldSteps: 4 };
  intro[8] = { guitar: [1, 2], guitarHoldSteps: 4, piano: [1, 2, 3], pianoHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Cinematic Worship — the "film score" setting for a passionate song.
 *
 * Built from a measurement of the user's own recording rather than invented:
 * its middle section runs at about 150 BPM, sits ~4 dB hotter than the opening
 * and is markedly brighter (zero-crossing rate roughly doubled, 1177 Hz to
 * 2250 Hz) — a full, soaring, wide-open sung section. This pattern is written
 * to sit UNDER that kind of singing: long string swells that do not fight the
 * voice, a deep piano pulse every half bar, a slow timpani heartbeat, and a
 * kit that arrives only in the second variation. The tempo here is slower than
 * the recording's pulse because the arrangement works in half-time under a
 * fast vocal line — that is what leaves room for the voice.
 */
function cinematicWorshipPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // The heartbeat is what makes this score rather than a band: a kick on 1, a
  // soft snare hit at the end of beat 2, and a second kick on beat 3 — a slow
  // two-against-the-bar pulse that leaves the beat open for a fast vocal line.
  mainA[0] = {
    drums: ['kick'],
    bass: 0, bassHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 8,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    brass: [0, 2], brassHoldSteps: 16,
  };
  mainA[6] = { drums: ['snare'] };
  mainA[8] = {
    drums: ['kick'],
    piano: [0, 1, 2], pianoHoldSteps: 8,
    strings: [1, 2, 3], stringsHoldSteps: 8,
  };
  mainA[14] = { drums: ['snare'] };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second time round the drums arrive and the timpani marks the new phrase.
  mainB[0] = { ...mainB[0], drums: ['kick', 'crash'] };
  mainB[4] = { drums: ['snare'], piano: [1, 2], pianoHoldSteps: 2 };
  mainB[8] = { ...mainB[8], drums: ['kick'], strings: [0, 1, 2, 3], stringsHoldSteps: 8 };
  mainB[12] = { drums: ['snare'], piano: [2, 3], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, strings: [0, 1, 2, 3], stringsHoldSteps: 8, piano: [0, 1, 2, 3], pianoHoldSteps: 8 };
  fill[8] = { drums: ['snare'], brass: [0, 1, 2], brassHoldSteps: 4 };
  fill[12] = { drums: ['kick', 'crash'], piano: [0, 1, 2, 3], pianoHoldSteps: 4, strings: [0, 1, 2, 3], stringsHoldSteps: 4 };

  // Intro: strings and piano only, swelling — how a score opens.
  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };
  intro[8] = { strings: [1, 2, 3], stringsHoldSteps: 8, brass: [1, 2], brassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick', 'crash'],
    bass: 0, bassHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    brass: [0, 1, 2, 3], brassHoldSteps: 16,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// ---------------------------------------------------------------------------
// Strings-led, DJ/club and big cinematic styles.
//
// These were the three sets the user deferred until after the Telugu styles.
// Each is its own rhythm — the distinctness tests below check that none of them
// duplicates another style's full pattern or its drum groove.
// ---------------------------------------------------------------------------

/**
 * String Quartet: first violins carry the melody, viola and cello supply the
 * inner parts and the bass. Nothing is drummed; the rhythm is the bowing, so
 * the articulation is long and legato on the beats and shorter in between.
 */
function stringsQuartetPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 8, bass: 0, bassHoldSteps: 8 };
  mainA[4] = { strings: [1, 2], stringsHoldSteps: 4, piano: [2, 3], pianoHoldSteps: 4 };
  mainA[8] = { strings: [0, 1, 2], stringsHoldSteps: 8, bass: 2, bassHoldSteps: 8 };
  mainA[12] = { strings: [2, 3], stringsHoldSteps: 4, piano: [1, 3], pianoHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second subject: the melody moves to the inner voice and answers sooner.
  mainB[2] = { strings: [1, 3], stringsHoldSteps: 3 };
  mainB[6] = { strings: [0, 2], stringsHoldSteps: 3, piano: [1, 2], pianoHoldSteps: 2 };
  mainB[10] = { strings: [1, 2, 3], stringsHoldSteps: 3 };
  mainB[14] = { strings: [0, 1], stringsHoldSteps: 3, piano: [0, 2], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 8, bass: 0, bassHoldSteps: 8 };
  fill[8] = { strings: [1, 2, 3], stringsHoldSteps: 4 };
  fill[12] = { strings: [0, 2], stringsHoldSteps: 2 };
  fill[14] = { strings: [1, 3], stringsHoldSteps: 2 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16 };
  intro[8] = { strings: [1, 2, 3], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Soaring Strings: the big sustained orchestral sound. Whole-bar pads with a
 * swelled second half — no drums at all, because the point is the bow.
 */
function stringsSoaringPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16 };
  mainA[8] = { strings: [1, 2, 3], stringsHoldSteps: 8, brass: [0, 2], brassHoldSteps: 8 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[0] = { ...mainB[0], strings: [0, 1, 2, 3], stringsHoldSteps: 8 };
  mainB[6] = { strings: [2, 3], stringsHoldSteps: 4, piano: [0, 1], pianoHoldSteps: 4 };
  mainB[8] = { ...mainB[8], piano: [1, 2, 3], pianoHoldSteps: 8 };
  mainB[12] = { strings: [0, 1], stringsHoldSteps: 4, brass: [1, 2], brassHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 8, brass: [0, 1, 2], brassHoldSteps: 8 };
  fill[8] = { strings: [0, 1, 2, 3], stringsHoldSteps: 8, piano: [0, 1, 2, 3], pianoHoldSteps: 8 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 16 };
  intro[8] = { strings: [1, 2, 3], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, brass: [0, 1, 2, 3], brassHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Pizzicato Strings: plucked staccato eighths — a driving string ostinato, the
 * texture used for chase and comedy scoring. Light bass, a piano answering,
 * and no drum kit (the plucks ARE the rhythm).
 */
function stringsPizzicatoPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Eighth-note ostinato on the chord root with the chord tones alternating.
  for (let stepIndex = 0; stepIndex < 16; stepIndex += 2) {
    const tone = stepIndex % 4 === 0 ? 0 : 1;
    mainA[stepIndex] = { strings: [tone], stringsHoldSteps: 1 };
  }
  mainA[0] = { ...mainA[0], bass: 0, bassHoldSteps: 4 };
  mainA[4] = { ...mainA[4], piano: [1, 2], pianoHoldSteps: 2, bass: 1, bassHoldSteps: 4 };
  mainA[8] = { ...mainA[8], bass: 0, bassHoldSteps: 4 };
  mainA[12] = { ...mainA[12], piano: [2, 3], pianoHoldSteps: 2, bass: 2, bassHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  // The second variation puts the accents on the off-beats.
  for (let stepIndex = 1; stepIndex < 16; stepIndex += 4) {
    mainB[stepIndex] = { ...(mainB[stepIndex] ?? {}), piano: [0, 2], pianoHoldSteps: 1 };
  }
  mainB[15] = { ...(mainB[15] ?? {}), strings: [2], stringsHoldSteps: 1 };

  const fill = emptyPattern();
  for (let stepIndex = 0; stepIndex < 16; stepIndex += 1) {
    fill[stepIndex] = { strings: [stepIndex % 4 === 0 ? 0 : stepIndex % 2 === 0 ? 1 : 2], stringsHoldSteps: 1 };
  }
  fill[0] = { ...fill[0], bass: 0, bassHoldSteps: 4 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 8, piano: [0], pianoHoldSteps: 8 };
  intro[8] = { strings: [1, 2, 3], stringsHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * House: four-on-the-floor kick, off-beat open hi-hats, chord stabs on the
 * "and" of each beat and a bass that pushes on the off-beats — the classic
 * house pocket, played on the DJ kit.
 */
function djHousePatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  for (const stepIndex of [0, 4, 8, 12]) mainA[stepIndex] = { drums: ['kick'] };
  for (const stepIndex of [2, 6, 10, 14]) mainA[stepIndex] = { drums: ['hihat'] };
  mainA[2] = { ...mainA[2], piano: [0, 1, 2], pianoHoldSteps: 2 };
  mainA[6] = { ...mainA[6], piano: [1, 2, 3], pianoHoldSteps: 2, bass: 0, bassHoldSteps: 2 };
  mainA[10] = { ...mainA[10], piano: [0, 1, 2], pianoHoldSteps: 2 };
  mainA[14] = { ...mainA[14], piano: [2, 3], pianoHoldSteps: 2, bass: 2, bassHoldSteps: 2 };
  mainA[4] = { ...mainA[4], bass: 1, bassHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { drums: ['snare'] };
  mainB[11] = { drums: ['snare'] };
  mainB[7] = { ...(mainB[7] ?? {}), strings: [0, 1, 2], stringsHoldSteps: 4 };
  mainB[15] = { ...(mainB[15] ?? {}), piano: [0, 2], pianoHoldSteps: 1 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[4] = { drums: ['kick'] };
  fill[8] = { drums: ['kick'], piano: [1, 2, 3], pianoHoldSteps: 4 };
  fill[12] = { drums: ['kick'] };
  fill[14] = { drums: ['snare'] };
  fill[15] = { drums: ['snare', 'crash'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [1, 2], pianoHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Techno: a relentless straight kick, a rumbling bass on every beat and very
 * few harmonic events — the opposite of house's chord stabs.
 */
function djTechnoPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  for (const stepIndex of [0, 4, 8, 12]) {
    mainA[stepIndex] = { drums: ['kick'], bass: 0, bassHoldSteps: 4 };
  }
  mainA[0] = { ...mainA[0], piano: [0], pianoHoldSteps: 16 };
  mainA[4] = { ...mainA[4], drums: ['kick', 'hihat'] };
  mainA[12] = { ...mainA[12], drums: ['kick', 'hihat'] };
  mainA[8] = { ...mainA[8], piano: [2], pianoHoldSteps: 8 };

  const mainB = mainA.map((step) => ({ ...step }));
  // Sparse stabbed hits, one per half bar, on the off-beat.
  mainB[2] = { drums: ['hihat'] };
  mainB[6] = { drums: ['hihat'], piano: [1], pianoHoldSteps: 1 };
  mainB[10] = { drums: ['hihat'] };
  mainB[14] = { drums: ['hihat'], piano: [3], pianoHoldSteps: 1 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8 };
  fill[4] = { drums: ['kick'] };
  fill[8] = { drums: ['kick'], piano: [0, 2], pianoHoldSteps: 4 };
  fill[12] = { drums: ['kick'] };
  fill[13] = { drums: ['snare'] };
  fill[14] = { drums: ['snare'] };
  fill[15] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Trap: half-time feel — the snare lands on beat 3 only, the hi-hats roll in
 * 32nds with the classic double and triple groupings, and a deep synth bass
 * carries the low end.
 */
function djTrapPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 3 };
  mainA[3] = { drums: ['hihat'] };
  mainA[4] = { drums: ['hihat'] };
  mainA[6] = { drums: ['kick'], bass: 1, bassHoldSteps: 2 };
  mainA[8] = { drums: ['snare'] };
  mainA[10] = { drums: ['hihat'] };
  mainA[11] = { drums: ['hihat'] };
  mainA[12] = { drums: ['kick'], bass: 0, bassHoldSteps: 2, piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[14] = { drums: ['hihat'] };
  mainA[15] = { drums: ['hihat'] };

  const mainB = mainA.map((step) => ({ ...step }));
  // The rolling hat pattern: a triplet burst into the next bar.
  mainB[13] = { drums: ['hihat'] };
  mainB[6] = { ...mainB[6], piano: [1, 2, 3], pianoHoldSteps: 2 };
  mainB[2] = { drums: ['hihat'], strings: [0, 2], stringsHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[8] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'] };
  fill[13] = { drums: ['snare'] };
  fill[14] = { drums: ['hihat'] };
  fill[15] = { drums: ['hihat'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Lo-Fi: lazy hip hop. The kick is deliberately behind the beat, the snare is
 * soft and slightly late, and the electric piano holds mellow seventh-flavoured
 * chords. Nothing is quantised tight — that is the whole sound.
 */
function djLofiPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], piano: [0, 1, 2, 3], pianoHoldSteps: 8, bass: 0, bassHoldSteps: 6 };
  // Snare pushed one step late on purpose.
  mainA[5] = { drums: ['snare'] };
  mainA[3] = { drums: ['hihat'] };
  mainA[7] = { drums: ['hihat'] };
  mainA[8] = { drums: ['kick'], piano: [1, 2, 3], pianoHoldSteps: 6 };
  mainA[13] = { drums: ['snare'] };
  mainA[11] = { drums: ['hihat'] };
  mainA[15] = { drums: ['hihat'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { drums: ['hihat'] };
  mainB[10] = { drums: ['hihat'] };
  mainB[6] = { ...(mainB[6] ?? {}), strings: [0, 1, 2], stringsHoldSteps: 8 };
  mainB[14] = { drums: ['kick'], piano: [0, 2], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };
  fill[8] = { drums: ['snare'] };
  fill[12] = { drums: ['kick'] };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, piano: [1, 2], pianoHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Epic Cinematic: film-trailer energy. A pounding kick on every beat under
 * timpani-like brass hits, full string chords held across the bar and a
 * fanfare fill. Bigger and more rhythmic than "cinematic", which is a slow
 * swell, and heavier than "cinematic-worship".
 */
function cinematicEpicPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'],
    bass: 0, bassHoldSteps: 8,
    strings: [0, 1, 2, 3], stringsHoldSteps: 8,
    brass: [0, 2], brassHoldSteps: 4,
    piano: [0], pianoHoldSteps: 8,
  };
  mainA[4] = { drums: ['kick'], brass: [1, 3], brassHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, strings: [1, 2, 3], stringsHoldSteps: 8, brass: [0, 1], brassHoldSteps: 4 };
  mainA[12] = { drums: ['kick', 'snare'], brass: [2, 3], brassHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { drums: ['kick'] };
  mainB[6] = { drums: ['kick'], strings: [0, 1, 2, 3], stringsHoldSteps: 4 };
  mainB[10] = { drums: ['kick'] };
  mainB[14] = { drums: ['kick', 'snare'], piano: [1, 2, 3], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick', 'crash'], brass: [0, 1, 2], brassHoldSteps: 8, strings: [0, 1, 2, 3], stringsHoldSteps: 8 };
  fill[4] = { drums: ['kick'] };
  fill[8] = { drums: ['kick'], brass: [0, 1, 2, 3], brassHoldSteps: 4 };
  fill[12] = { drums: ['snare'] };
  fill[14] = { drums: ['snare'] };
  fill[15] = { drums: ['crash'] };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, brass: [0], brassHoldSteps: 16 };
  intro[8] = { drums: ['kick'], strings: [1, 2, 3], stringsHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick', 'crash'],
    bass: 0, bassHoldSteps: 16,
    strings: [0, 1, 2, 3], stringsHoldSteps: 16,
    brass: [0, 1, 2, 3], brassHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Suspense Cinematic: tension rather than triumph. A pulsing low string on
 * every eighth note, a sparse high piano note as the "something is wrong" cue,
 * and no driving kit — just a distant kick. Deliberately the quietest of the
 * cinematic family.
 */
function cinematicSuspensePatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Eighth-note pulse — the heartbeat of a tension cue.
  for (let stepIndex = 0; stepIndex < 16; stepIndex += 2) {
    mainA[stepIndex] = { strings: [stepIndex % 8 === 0 ? 0 : 2], stringsHoldSteps: 2, bass: 0, bassHoldSteps: 2 };
  }
  mainA[0] = { ...mainA[0], piano: [3], pianoHoldSteps: 8 };
  mainA[8] = { ...mainA[8], piano: [2], pianoHoldSteps: 8 };

  const mainB = mainA.map((step) => ({ ...step }));
  // A distant kick marks the pulse; the high piano shifts a semitone-ward chord.
  mainB[0] = { ...mainB[0], drums: ['kick'] };
  mainB[8] = { ...mainB[8], drums: ['kick'], piano: [1], pianoHoldSteps: 4 };
  mainB[12] = { ...(mainB[12] ?? {}), piano: [0], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  // A rising swell: the strings climb through the chord tones.
  for (let stepIndex = 0; stepIndex < 16; stepIndex += 2) {
    fill[stepIndex] = { strings: [stepIndex % 6 === 0 ? 1 : 3], stringsHoldSteps: 2, bass: 0, bassHoldSteps: 2 };
  }
  fill[0] = { ...fill[0], piano: [0, 1, 2], pianoHoldSteps: 8 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 2], stringsHoldSteps: 16, piano: [3], pianoHoldSteps: 16 };
  intro[8] = { strings: [1, 2], stringsHoldSteps: 8, bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

function christmasPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'],
    bells: [0, 1, 2], bellsHoldSteps: 8,
    strings: [0, 1, 2], stringsHoldSteps: 16,
    piano: [0, 1, 2], pianoHoldSteps: 8,
    sleighBells: true, shaker: true,
  };
  mainA[2] = { shaker: true };
  mainA[4] = { bells: [2, 3], bellsHoldSteps: 4, sleighBells: true, shaker: true };
  mainA[6] = { shaker: true };
  mainA[8] = {
    drums: ['kick'],
    bells: [0, 1, 2], bellsHoldSteps: 8,
    piano: [0, 1, 2], pianoHoldSteps: 8,
    strings: [1, 2, 3], stringsHoldSteps: 8,
    sleighBells: true, shaker: true,
  };
  mainA[10] = { shaker: true };
  mainA[12] = { drums: ['ride'], bells: [1, 3], bellsHoldSteps: 4, sleighBells: true, shaker: true };
  mainA[14] = { shaker: true };

  const mainB = mainA.map((step) => ({ ...step }));
  // A lighter second variation: bells answer on the off-beats, strings hold longer.
  mainB[2] = { bells: [3], bellsHoldSteps: 4, shaker: true };
  mainB[6] = { bells: [1], bellsHoldSteps: 4, sleighBells: true, shaker: true };
  mainB[10] = { bells: [3], bellsHoldSteps: 4, shaker: true };
  mainB[14] = { bells: [2], bellsHoldSteps: 4, sleighBells: true, shaker: true };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], strings: [0, 1, 2], stringsHoldSteps: 8, bells: [0, 1, 2], bellsHoldSteps: 8, shaker: true };
  fill[4] = { sleighBells: true, shaker: true };
  fill[8] = { drums: ['kick', 'crash'], bells: [0, 1, 2, 3], bellsHoldSteps: 8, sleighBells: true, shaker: true };
  fill[12] = { sleighBells: true, shaker: true };
  fill[14] = { drums: ['kick'] };

  // Clean intro: a string swell with a single bell peal and a soft jingle.
  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, bells: [0, 1, 2], bellsHoldSteps: 16, shaker: true };
  intro[8] = { bells: [2, 3], bellsHoldSteps: 8, sleighBells: true, shaker: true };

  // Clean ending: one sustained tonic-ish voicing with bells and sleigh bells.
  const ending = emptyPattern();
  ending[0] = {
    drums: ['crash'],
    strings: [0, 1, 2], stringsHoldSteps: 16,
    bells: [0, 1, 2, 3], bellsHoldSteps: 16,
    piano: [0, 1, 2, 3], pianoHoldSteps: 16,
    sleighBells: true,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Slow worship: far sparser than Worship. One wide chord per bar, a single low
 * root, no drum backbeat at all — a held pad with space between the changes.
 */
function slowWorshipPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 12, bass: 0, bassHoldSteps: 16 };
  mainA[8] = { piano: [2, 3], pianoHoldSteps: 8 };
  mainA[12] = { strings: [1, 2, 3], stringsHoldSteps: 8 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[6] = { piano: [1, 2], pianoHoldSteps: 4 };
  mainB[14] = { piano: [0, 2], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 8 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Classical: broken-chord (Alberti-style) piano figuration instead of block
 * chords — harmonic tones on the beat, chord tones in between, legato strings.
 */
function classicalPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Alberti figure: 1-3-5-3 repeated at eighth-note resolution.
  mainA[0] = { piano: [0], pianoHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 8 };
  mainA[2] = { piano: [1], pianoHoldSteps: 2 };
  mainA[4] = { piano: [2], pianoHoldSteps: 2 };
  mainA[6] = { piano: [1], pianoHoldSteps: 2 };
  mainA[8] = { piano: [0], pianoHoldSteps: 2, bass: 2, bassHoldSteps: 8 };
  mainA[10] = { piano: [2], pianoHoldSteps: 2 };
  mainA[12] = { piano: [3], pianoHoldSteps: 2 };
  mainA[14] = { piano: [2], pianoHoldSteps: 2 };

  const mainB = emptyPattern();
  // Second variation moves the figure up an octave voicing.
  mainB[0] = { piano: [1], pianoHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 8 };
  mainB[2] = { piano: [2], pianoHoldSteps: 2 };
  mainB[4] = { piano: [3], pianoHoldSteps: 2 };
  mainB[6] = { piano: [2], pianoHoldSteps: 2 };
  mainB[8] = { piano: [1], pianoHoldSteps: 2, bass: 2, bassHoldSteps: 8 };
  mainB[10] = { piano: [0], pianoHoldSteps: 2 };
  mainB[12] = { piano: [2], pianoHoldSteps: 2 };
  mainB[14] = { piano: [0], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { piano: [0, 1, 2], pianoHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 8 };
  fill[8] = { piano: [0, 1, 2, 3], pianoHoldSteps: 8 };

  const intro = emptyPattern();
  intro[0] = { piano: [0], pianoHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[4] = { piano: [1], pianoHoldSteps: 2 };
  intro[8] = { piano: [2], pianoHoldSteps: 2 };
  intro[12] = { piano: [3], pianoHoldSteps: 2 };

  const ending = emptyPattern();
  ending[0] = { piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Ambient: almost no rhythm. A long synth-pad string bed, one bell-like piano
 * colour per half bar, and no percussion — the space is the arrangement.
 */
function ambientPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, tanpura: [0] };
  mainA[8] = { piano: [2], pianoHoldSteps: 8, tanpura: [1] };

  const mainB = emptyPattern();
  mainB[0] = { strings: [1, 2, 3], stringsHoldSteps: 16 };
  mainB[4] = { piano: [1], pianoHoldSteps: 8 };
  mainB[12] = { piano: [3], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 16 };

  const intro = emptyPattern();
  intro[0] = { strings: [0], stringsHoldSteps: 16 };
  intro[8] = { strings: [0, 1], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Contemporary worship: driven by a sustained synth pad and eighth-note
 * electric guitar delay figures over a four-on-the-floor kick — brighter and
 * more modern than Pop's acoustic strum.
 */
function contemporaryWorshipPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'],
    strings: [0, 1, 2], stringsHoldSteps: 16,
    guitar: [0, 2], guitarHoldSteps: 2,
    bass: 0, bassHoldSteps: 4,
  };
  mainA[4] = { drums: ['kick', 'snare'], guitar: [1, 3], guitarHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], guitar: [0, 2], guitarHoldSteps: 2, bass: 2, bassHoldSteps: 4 };
  mainA[12] = { drums: ['kick', 'snare'], guitar: [1, 3], guitarHoldSteps: 2, piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[2] = { drums: ['kick'], guitar: [0], guitarHoldSteps: 2 };
  mainA[10] = { drums: ['kick'], guitar: [2], guitarHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[6] = { drums: ['kick'], guitar: [3], guitarHoldSteps: 2, piano: [2, 3], pianoHoldSteps: 2 };
  mainB[14] = { drums: ['kick', 'snare'], guitar: [0, 1], guitarHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], strings: [0, 1, 2], stringsHoldSteps: 16, guitar: [0, 1, 2], guitarHoldSteps: 4 };
  fill[8] = { drums: ['snare'] };
  fill[12] = { drums: ['snare', 'crash'], piano: [0, 1, 2], pianoHoldSteps: 4 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, guitar: [0], guitarHoldSteps: 8 };
  intro[8] = { drums: ['kick'], guitar: [0, 2], guitarHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], strings: [0, 1, 2], stringsHoldSteps: 16, guitar: [0, 1, 2], guitarHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Rock: driving eighth-note kick on 1 & 3, backbeat snare on 2 & 4, constant
 * eighth hi-hats and palm-muted guitars. This is a different rhythm from pop —
 * the kick is on the beat, never syncopated, and the guitars chug.
 */
function rockPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[2] = { drums: ['hihat'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[4] = { drums: ['snare', 'hihat'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[6] = { drums: ['hihat'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[8] = { drums: ['kick', 'hihat'], bass: 1, bassHoldSteps: 4, guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[10] = { drums: ['hihat'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[12] = { drums: ['snare', 'hihat'], piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[14] = { drums: ['kick', 'hihat'] };

  const mainB = mainA.map((step) => ({ ...step }));
  // Second half of the bar pushes with a doubled kick and an open ride.
  mainB[11] = { drums: ['kick', 'ride'] };
  mainB[15] = { drums: ['snare'], piano: [0, 1, 2, 3], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, guitar: [0, 1, 2], guitarHoldSteps: 4 };
  fill[8] = { drums: ['snare'] };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[14] = { drums: ['snare', 'crash'] };
  fill[13] = { drums: ['kick'] };
  fill[15] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { drums: ['crash'], guitar: [0, 1, 2], guitarHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, guitar: [0, 1, 2], guitarHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Jazz: swing feel written on the sixteenth grid (long-short pairs), ride
 * cymbal pattern with the classic "spang-a-lang", walking bass, and short
 * off-beat piano comping stabs instead of held pads.
 */
function jazzPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Walking bass: root, third, fifth, sixth of the bar — one note per beat.
  mainA[0] = { drums: ['ride'], bass: 0, bassHoldSteps: 3, piano: [0, 1, 2], pianoHoldSteps: 2 };
  // "spang" on 2 and 4, pedal hi-hat keeps the swing pulse.
  mainA[4] = { drums: ['ride', 'hihat'], bass: 1, bassHoldSteps: 3 };
  mainA[6] = { piano: [2, 3], pianoHoldSteps: 2 };
  mainA[8] = { drums: ['ride'], bass: 2, bassHoldSteps: 3, piano: [1, 2], pianoHoldSteps: 2 };
  mainA[12] = { drums: ['ride', 'hihat'], bass: 3, bassHoldSteps: 3 };
  mainA[14] = { piano: [0, 1, 3], pianoHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { drums: ['ride'], piano: [2, 3], pianoHoldSteps: 2 };
  mainB[10] = { drums: ['snare'], bass: 1, bassHoldSteps: 3 };

  const fill = emptyPattern();
  fill[0] = { drums: ['ride'], bass: 0, bassHoldSteps: 4 };
  fill[8] = { drums: ['snare'] };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], piano: [0, 2], pianoHoldSteps: 2 };
  fill[14] = { drums: ['snare', 'kick'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2, 3], pianoHoldSteps: 8, bass: 0, bassHoldSteps: 8 };
  intro[8] = { drums: ['ride'], piano: [2, 3], pianoHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Country: the "boom-chick" — bass on 1 and 3, acoustic strum on 2 and 4, and a
 * train-like snare shuffle in between. Steel guitar answers on the off-beats.
 */
function countryPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, guitar: [0, 1], guitarHoldSteps: 2 };
  mainA[2] = { drums: ['hihat'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[4] = { drums: ['snare'], bass: 1, bassHoldSteps: 4, guitar: [0, 1], guitarHoldSteps: 2 };
  mainA[6] = { drums: ['hihat'], piano: [0, 2], pianoHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, guitar: [0, 1], guitarHoldSteps: 2 };
  mainA[10] = { drums: ['hihat'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[12] = { drums: ['snare'], bass: 2, bassHoldSteps: 4, guitar: [0, 1], guitarHoldSteps: 2 };
  mainA[14] = { drums: ['hihat'], piano: [1, 3], pianoHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[7] = { bass: 1, bassHoldSteps: 2, drums: ['kick'] };
  mainB[15] = { bass: 1, bassHoldSteps: 2, drums: ['snare'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, guitar: [0, 1, 2], guitarHoldSteps: 4 };
  fill[8] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], guitar: [0, 1], guitarHoldSteps: 2 };
  fill[14] = { drums: ['snare'] };

  const intro = emptyPattern();
  intro[0] = { guitar: [0, 1, 2], guitarHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, guitar: [0, 1, 2], guitarHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Gospel: heavy swung 16th piano comping with a Hammond-style organ pad,
 * a fat kick/snare pocket and bass that follows the comping syncopation.
 */
function gospelPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 3, piano: [0, 1, 2], pianoHoldSteps: 3, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[3] = { piano: [1, 3], pianoHoldSteps: 2 };
  mainA[4] = { drums: ['snare'], bass: 0, bassHoldSteps: 3 };
  mainA[6] = { piano: [0, 2], pianoHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], bass: 1, bassHoldSteps: 3, piano: [0, 1, 2], pianoHoldSteps: 3 };
  mainA[11] = { piano: [1, 3], pianoHoldSteps: 2 };
  mainA[12] = { drums: ['snare'], bass: 2, bassHoldSteps: 3 };
  mainA[14] = { piano: [0, 1, 2], pianoHoldSteps: 2 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[5] = { drums: ['kick'], piano: [2, 3], pianoHoldSteps: 2 };
  mainB[13] = { drums: ['snare'], piano: [1, 2], pianoHoldSteps: 2 };
  mainB[15] = { drums: ['kick'], bass: 1, bassHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[8] = { drums: ['snare'] };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], piano: [0, 1, 2, 3], pianoHoldSteps: 4 };
  fill[14] = { drums: ['snare', 'crash'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2, 3], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Cinematic: no drum groove by default. Timpani-like low hits mark the changes,
 * wide strings swell across two bars, and brass enters on the second half.
 */
function cinematicPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = {
    drums: ['kick'],
    strings: [0, 1, 2], stringsHoldSteps: 16,
    bass: 0, bassHoldSteps: 16,
    piano: [0], pianoHoldSteps: 16,
  };
  mainA[8] = { brass: [0, 1], brassHoldSteps: 8, piano: [1, 2], pianoHoldSteps: 8 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[0] = { ...mainB[0], brass: [0, 1, 2], brassHoldSteps: 16 };
  mainB[8] = { drums: ['kick'], strings: [1, 2, 3], stringsHoldSteps: 8, piano: [2, 3], pianoHoldSteps: 8 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick', 'crash'], strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[8] = { drums: ['kick'], brass: [0, 1], brassHoldSteps: 8, strings: [0, 1, 2, 3], stringsHoldSteps: 8 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 16 };
  intro[8] = { strings: [1, 2, 3], stringsHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['crash', 'kick'],
    strings: [0, 1, 2], stringsHoldSteps: 16,
    brass: [0, 1, 2], brassHoldSteps: 16,
    bass: 0, bassHoldSteps: 16,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Acoustic: fingerpicked guitar arpeggio in eighth notes over a light kick,
 * brushes instead of a snare backbeat, and a soft piano answer.
 */
function acousticPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Arpeggio: low, mid, high, mid — the classic fingerstyle pattern.
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, guitar: [0], guitarHoldSteps: 2 };
  mainA[2] = { guitar: [1], guitarHoldSteps: 2 };
  mainA[4] = { drums: ['hihat'], guitar: [2], guitarHoldSteps: 2 };
  mainA[6] = { guitar: [1], guitarHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], bass: 2, bassHoldSteps: 4, guitar: [0], guitarHoldSteps: 2 };
  mainA[10] = { guitar: [2], guitarHoldSteps: 2 };
  mainA[12] = { drums: ['hihat'], guitar: [1], guitarHoldSteps: 2 };
  mainA[14] = { piano: [0, 2], pianoHoldSteps: 2, guitar: [2], guitarHoldSteps: 2 };
  mainA[1] = { guitar: [1], guitarHoldSteps: 1 };
  mainA[5] = { guitar: [0], guitarHoldSteps: 1 };
  mainA[9] = { guitar: [1], guitarHoldSteps: 1 };
  mainA[13] = { guitar: [0], guitarHoldSteps: 1 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[6] = { guitar: [1], guitarHoldSteps: 2, piano: [1], pianoHoldSteps: 2 };
  mainB[14] = { guitar: [2], guitarHoldSteps: 2, piano: [2, 3], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, guitar: [0, 1, 2], guitarHoldSteps: 4 };
  fill[8] = { drums: ['hihat'], guitar: [2, 3], guitarHoldSteps: 4 };
  fill[12] = { drums: ['kick'], guitar: [0, 1, 2], guitarHoldSteps: 4 };

  const intro = emptyPattern();
  intro[0] = { guitar: [0, 1, 2], guitarHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { guitar: [0, 1, 2], guitarHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Soft rock: clean guitars instead of distorted chugs, a laid-back kick/snare
 * with a ghost note, steady eighth bass and a warm pad. Slower and airier than
 * Rock, never the same pattern.
 */
function softRockPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, guitar: [0, 1, 2], guitarHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[3] = { drums: ['kick'] }; // ghost note
  mainA[4] = { drums: ['snare'], piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[6] = { drums: ['hihat'] };
  mainA[8] = { drums: ['kick'], bass: 1, bassHoldSteps: 4, guitar: [0, 1, 2], guitarHoldSteps: 4 };
  mainA[10] = { drums: ['hihat'], piano: [2, 3], pianoHoldSteps: 2 };
  mainA[12] = { drums: ['snare'], piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[14] = { drums: ['kick', 'hihat'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[7] = { drums: ['kick'], bass: 2, bassHoldSteps: 2 };
  mainB[15] = { drums: ['snare'], piano: [1, 2], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, guitar: [0, 1, 2], guitarHoldSteps: 4 };
  fill[8] = { drums: ['snare'] };
  fill[12] = { drums: ['snare'], piano: [0, 1, 2], pianoHoldSteps: 4 };
  fill[14] = { drums: ['kick'] };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, guitar: [0, 1, 2], guitarHoldSteps: 8 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, guitar: [0, 1, 2], guitarHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Ballad: a slow 3-beat-feel within 4/4. Wide string swell under a sparse
 * piano, one soft kick per bar and a snare only on beat 3.
 */
function balladPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 8, bass: 0, bassHoldSteps: 8 };
  mainA[4] = { piano: [2, 3], pianoHoldSteps: 4 };
  mainA[8] = { drums: ['kick'], bass: 2, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainA[10] = { drums: ['snare'] };
  mainA[12] = { piano: [1, 3], pianoHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[6] = { piano: [2], pianoHoldSteps: 2 };
  mainB[14] = { piano: [1, 2], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 8 };
  fill[8] = { piano: [0, 1, 2], pianoHoldSteps: 8 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Indian Keherwa: the 8-matra cycle used for bhajans, ghazals and most film
 * songs — Dha Ge Na Ti / Na Ka Dhi Na, with the Tanpura Sa-Pa drone.
 */
function indianKeherwaPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Keherwa on the 16-step grid: each matra is two steps, so beats land on
  // even steps and the syncopation lives on the odd ones.
  mainA[0] = { tabla: ['dha'], tanpura: [0, 1, 2] };
  mainA[2] = { tabla: ['ge'] };
  mainA[4] = { tabla: ['na'] };
  mainA[6] = { tabla: ['tin'] };
  mainA[8] = { tabla: ['na'], tanpura: [0, 1] };
  mainA[10] = { tabla: ['ke'] };
  mainA[12] = { tabla: ['dhin'] };
  mainA[14] = { tabla: ['na'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { tabla: ['ge', 'na'] };
  mainB[10] = { tabla: ['ke', 'te'] };
  mainB[14] = { tabla: ['na', 'tin'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dha'], tanpura: [0, 1, 2] };
  fill[4] = { tabla: ['te'] };
  fill[6] = { tabla: ['te'] };
  fill[8] = { tabla: ['na'] };
  fill[12] = { tabla: ['te', 'ke'] };
  fill[14] = { tabla: ['dha'] };

  const intro = emptyPattern();
  intro[0] = { tabla: ['dha'], tanpura: [0, 1, 2] };
  intro[8] = { tabla: ['tin'] };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha'], tanpura: [0, 1, 2] };
  ending[4] = { tabla: ['ge'] };
  ending[8] = { tabla: ['dha', 'na'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Indian Jhaptal: 10 matras in 2+3+2+3 (Dhi Na | Dhi Dhi Na | Ti Na | Dhi Dhi
 * Na). Each matra is 1.6 steps of a 16-step bar, so the cycle is laid out
 * across one bar on a 16-step approximation that stays locked to the tempo.
 */
function indianJhaptalPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { tabla: ['dhin'], tanpura: [0, 1, 2] };
  mainA[2] = { tabla: ['na'] };
  mainA[3] = { tabla: ['dhin'] };
  mainA[5] = { tabla: ['dhin'] };
  mainA[6] = { tabla: ['na'] };
  mainA[8] = { tabla: ['tin'], tanpura: [0, 1] };
  mainA[9] = { tabla: ['na'] };
  mainA[11] = { tabla: ['dhin'] };
  mainA[13] = { tabla: ['dhin'] };
  mainA[14] = { tabla: ['na'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[2] = { tabla: ['na', 'te'] };
  mainB[9] = { tabla: ['na', 'ke'] };
  mainB[15] = { tabla: ['dhin'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['dhin'], tanpura: [0, 1, 2] };
  fill[4] = { tabla: ['te'] };
  fill[8] = { tabla: ['tin'] };
  fill[12] = { tabla: ['te', 'ke'] };
  fill[14] = { tabla: ['na'] };

  const intro = emptyPattern();
  intro[0] = { tabla: ['dhin'], tanpura: [0, 1, 2] };
  intro[8] = { tabla: ['tin'] };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dhin'], tanpura: [0, 1, 2] };
  ending[8] = { tabla: ['dha'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * Indian Rupak: 7 matras (3+2+2) with the distinctive KHALI opening — the
 * first matra is a quiet, resonant Tin instead of a full Dha, which is what
 * makes Rupak instantly recognisable.
 */
function indianRupakPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { tabla: ['tin'], tanpura: [0, 1, 2] }; // khali (empty) first beat
  mainA[3] = { tabla: ['dhin'] };
  mainA[5] = { tabla: ['na'] };
  mainA[7] = { tabla: ['dhin'] };
  mainA[9] = { tabla: ['na'], tanpura: [0, 1] };
  mainA[11] = { tabla: ['dhin'] };
  mainA[13] = { tabla: ['na'] };
  mainA[15] = { tabla: ['te'] };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[5] = { tabla: ['na', 'ge'] };
  mainB[13] = { tabla: ['na', 'ke'] };

  const fill = emptyPattern();
  fill[0] = { tabla: ['tin'], tanpura: [0, 1, 2] };
  fill[4] = { tabla: ['te'] };
  fill[8] = { tabla: ['na'] };
  fill[12] = { tabla: ['te', 'ke'] };

  const intro = emptyPattern();
  intro[0] = { tabla: ['tin'], tanpura: [0, 1, 2] };
  intro[8] = { tabla: ['dhin'] };

  const ending = emptyPattern();
  ending[0] = { tabla: ['tin'], tanpura: [0, 1, 2] };
  ending[8] = { tabla: ['dha'] };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// General rich musical fallback for rock, country, gospel, jazz, cinematic, etc.
function richBandPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 6, piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[4] = { drums: ['snare', 'hihat'], guitar: [0, 1, 2], guitarHoldSteps: 4, piano: [1, 2, 3], pianoHoldSteps: 4 };
  mainA[8] = { drums: ['kick', 'hihat'], bass: 1, bassHoldSteps: 6, piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainA[12] = { drums: ['snare', 'hihat'], guitar: [0, 1, 2], guitarHoldSteps: 4, piano: [1, 2, 3], pianoHoldSteps: 4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[6] = { drums: ['kick'], piano: [2], pianoHoldSteps: 2 };
  mainB[14] = { drums: ['kick'] };

  const fill = emptyPattern();
  fill[0] = { drums: ['snare'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8 };
  fill[4] = { drums: ['kick'] };
  fill[8] = { drums: ['kick', 'crash'], piano: [0, 1, 2, 3], pianoHoldSteps: 8 };
  fill[12] = { drums: ['snare'] };

  const intro = mainA.map((step) => ({ ...step }));
  intro[0] = { ...intro[0], strings: [0, 1, 2], stringsHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { drums: ['crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * One generator per style. Every style is its OWN rhythm: a 4/4 rock backbeat,
 * a swung jazz ride, a country boom-chick, gospel comping, a cinematic
 * timpani swell, an acoustic fingerpick, a soft-rock ghost note, a ballad
 * 3-feel, and four distinct Indian tabla taals. Sharing one "rich band" pattern
 * across rock, country, gospel and jazz is what made every style sound the same.
 */
const STYLE_GENERATORS: Record<StyleName, () => Record<Section, Pattern>> = {
  worship: worshipPatterns,
  'slow-worship': slowWorshipPatterns,
  'piano-ballad': pianoBalladPatterns,
  classical: classicalPatterns,
  ambient: ambientPatterns,
  ballad: balladPatterns,
  pop: popPatterns,
  'contemporary-worship': contemporaryWorshipPatterns,
  rock: rockPatterns,
  jazz: jazzPatterns,
  country: countryPatterns,
  gospel: gospelPatterns,
  cinematic: cinematicPatterns,
  acoustic: acousticPatterns,
  'soft-rock': softRockPatterns,
  'indian-classical': indianClassicalPatterns,
  'indian-keherwa': indianKeherwaPatterns,
  'indian-jhaptal': indianJhaptalPatterns,
  'indian-rupak': indianRupakPatterns,
  'indian-dadra': indianDadraPatterns,
  'indian-kaherva-fast': indianKahervaFastPatterns,
  'indian-tilwada': indianTilwadaPatterns,
  christmas: christmasPatterns,
  'rock-anthem': rockAnthemPatterns,
  funk: funkPatterns,
  edm: edmPatterns,
  'hip-hop': hipHopPatterns,
  'jazz-waltz': jazzWaltzPatterns,
  bollywood: bollywoodPatterns,
  'telugu-worship': teluguWorshipPatterns,
  'telugu-dholak': teluguDholakPatterns,
  'telugu-tabla': teluguTablaPatterns,
  'telugu-pop': teluguPopPatterns,
  'telugu-grand-anthem': teluguGrandAnthemPatterns,
  'english-worship': englishWorshipPatterns,
  'cinematic-worship': cinematicWorshipPatterns,
  'strings-quartet': stringsQuartetPatterns,
  'strings-soaring': stringsSoaringPatterns,
  'strings-pizzicato': stringsPizzicatoPatterns,
  'dj-house': djHousePatterns,
  'dj-techno': djTechnoPatterns,
  'dj-trap': djTrapPatterns,
  'dj-lofi': djLofiPatterns,
  'cinematic-epic': cinematicEpicPatterns,
  'cinematic-suspense': cinematicSuspensePatterns,
  'telugu-christmas-star': teluguChristmasStarPatterns,
  'telugu-christmas-sandadi': teluguChristmasSandadiPatterns,
  'telugu-christmas-nativity': teluguChristmasNativityPatterns,
  'christmas-lights': christmasLightsPatterns,
  'christmas-testimony': christmasTestimonyPatterns,
  'telugu-christmas-carol': teluguChristmasCarolPatterns,
  'telugu-christmas-dholak': teluguChristmasDholakPatterns,
  'telugu-christmas-choir': teluguChristmasChoirPatterns,
  'christmas-waltz': christmasWaltzPatterns,
  'christmas-bell-choir': christmasBellChoirPatterns,
  'christmas-gospel': christmasGospelPatterns,
  'christmas-orchestra': christmasOrchestraPatterns,
  'christmas-folk': christmasFolkPatterns,
  'telugu-cinema-pathos': teluguCinemaPathosPatterns,
  'telugu-cinema-love': teluguCinemaLovePatterns,
  'telugu-cinema-duet': teluguCinemaDuetPatterns,
  'telugu-cinema-mass': teluguCinemaMassPatterns,
  'telugu-cinema-item': teluguCinemaItemPatterns,
  // Cinema, club and odd-metre styles added for the 2026-27 request.
  'cinematic-trailer': cinematicTrailerPatterns,
  'cinematic-romance': cinematicRomancePatterns,
  'cinematic-chase': cinematicChasePatterns,
  'strings-ostinato': stringsOstinatoPatterns,
  'guitar-anthem': guitarAnthemPatterns,
  'dj-bigroom': djBigroomPatterns,
  'dj-techhouse': djTechhousePatterns,
  'dj-drill': djDrillPatterns,
  'dance-dappu': danceDappuPatterns,
  'odd-5-8': odd5to8Patterns,
  'odd-7-8': odd7to8Patterns,
  'odd-9-8': odd9to8Patterns,
  'odd-3-4': odd3to4Patterns,
  'song-taara-velisindi': songTaaraVelisindiPatterns,
  'song-seetha-kalamlo': songSeethaKalamloPatterns,
  'song-yesu-raaju': songYesuRaajuPatterns,
  'song-so-good': songSoGoodPatterns,
  'na-tin-tin': naTinTinPatterns,
};

// Registration happens at the BOTTOM of this file, after the new-style
// generators are declared. A function declaration is hoisted, so calling one
// from here would in fact work - but the generators below are defined after
// this point in the source, and putting registration last keeps the reading
// order the same as the execution order instead of relying on hoisting.

/**
 * User-authored styles. They live in the project settings (so they are saved,
 * exported and never lost on an update) and are registered here so the
 * accompaniment engine can play them with no special-casing: a custom style is
 * simply a set of 16-step patterns keyed by an id like `custom:<uuid>`.
 */
const CUSTOM_PATTERNS = new Map<string, Record<Section, Pattern>>();
const CUSTOM_META = new Map<string, { name: string; description: string; tempo: number; timeSig: string }>();

export interface CustomStyleLike {
  id: string;
  name: string;
  description: string;
  tempo: number;
  timeSig: string;
  steps: PatternStep[];
  variationB?: PatternStep[];
  /** Persisted timestamp; accepted but not needed to build the patterns. */
  createdAt?: number;
}

const EMPTY_STEP: PatternStep = {};

/** Pads a user's step list to exactly 16 steps so a short entry cannot shift the groove. */
function padSteps(steps: PatternStep[] | undefined): Pattern {
  const base: PatternStep[] = [];
  for (let i = 0; i < 16; i++) base.push(steps?.[i] ?? EMPTY_STEP);
  return base;
}

/**
 * Builds the five musical sections from a user's main groove and variation.
 * The intro is the first half-bar held back, the fill is the groove with the
 * last beat replaced by build-up strokes, and the ending is a single downbeat
 * so a custom style still starts and stops cleanly.
 */
export function buildCustomSections(style: CustomStyleLike): Record<Section, Pattern> {
  const mainA = padSteps(style.steps);
  const mainB = style.variationB && style.variationB.length ? padSteps(style.variationB) : mainA;

  const intro = padSteps([]);
  // First bar of the groove with only beats 1 and 3, so it breathes.
  for (const idx of [0, 8]) if (mainA[idx]) intro[idx] = mainA[idx];

  const fill = mainA.map((step) => ({ ...step }));
  // Last beat answered by a snare/crash build-up, unless the user already put
  // one there — the fill must still be *their* groove, only turned around.
  const lastFour = mainA.slice(12).flatMap((step) => [...(step.drums ?? []), ...(step.tabla ?? [])]);
  if (!lastFour.includes('snare')) {
    fill[12] = { ...fill[12], drums: [...(mainA[12]?.drums ?? []), 'snare'] };
  }
  if (!lastFour.includes('crash')) {
    fill[12] = { ...fill[12], drums: [...(fill[12].drums ?? []), 'crash'] };
  }

  const ending = padSteps([]);
  ending[0] = { ...mainA[0], strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Registers (or replaces) a user style. Safe to call with the same list repeatedly. */
export function registerCustomStyles(styles: CustomStyleLike[] | undefined): void {
  CUSTOM_PATTERNS.clear();
  CUSTOM_META.clear();
  for (const style of styles ?? []) {
    if (!style?.id || !Array.isArray(style.steps)) continue;
    CUSTOM_PATTERNS.set(style.id, buildCustomSections(style));
    CUSTOM_META.set(style.id, {
      name: style.name,
      description: style.description,
      tempo: style.tempo,
      timeSig: style.timeSig,
    });
  }
}

export function isCustomStyleId(id: string): boolean {
  return CUSTOM_PATTERNS.has(id);
}

/** Custom styles as picker entries, in the same shape as the built-in STYLES. */
export function getCustomStyleOptions(): Array<{ id: string; name: string; description: string; tempo: number; timeSig: string }> {
  return [...CUSTOM_META.entries()].map(([id, meta]) => ({ id, ...meta }));
}

export function getCustomStyleMeta(id: string) {
  return CUSTOM_META.get(id) ?? null;
}

/** The list the UI should render: every built-in style, then the user's own. */
export function allStyleOptions(): Array<{ id: string; name: string; description: string; tempo: number; timeSig: string }> {
  return [...STYLES, ...getCustomStyleOptions()];
}

export function getPattern(style: string, section: Section): Pattern {
  const custom = CUSTOM_PATTERNS.get(style);
  if (custom) return custom[section] || custom.mainA;
  return STYLE_PATTERNS[style as StyleName]?.[section] || richBandPatterns().mainA;
}

export function nextMainAfterFill(currentMain: Section): Section {
  if (currentMain.startsWith('fill')) {
    const letter = currentMain.slice(-1);
    return `main${letter.toUpperCase()}` as Section;
  }
  return currentMain;
}

export interface PartVolumes {
  drums: number;
  bass: number;
  guitar: number;
  strings: number;
  piano: number;
  brass: number;
  organ: number;
  percussion: number;
  /** Christmas bells (tubular bells). */
  bells: number;
  /** Jingle/sleigh bells. */
  sleighBells: number;
  /** Soft shaker. */
  shaker: number;
  /** Lead / melody. The studio's sliders are generated from these keys, so
   *  adding the part here gives it a volume control for free. */
  lead: number;
}

export const DEFAULT_VOLUMES: PartVolumes = {
  drums: 0.85,
  bass: 0.9,
  guitar: 0.75,
  strings: 0.7,
  piano: 0.8,
  brass: 0.7,
  organ: 0.6,
  percussion: 0.8,
  bells: 0.8,
  sleighBells: 0.7,
  shaker: 0.55,
  // Below the pad and the kit: a lead has to be heard, not dominate.
  lead: 0.65,
};

export function transposeChord(chord: DetectedChord, semitones: number): DetectedChord {
  const newRoot = (chord.root + semitones + 12) % 12;
  return {
    ...chord,
    root: newRoot,
    rootName: noteName(newRoot),
    name: `${noteName(newRoot)} ${chord.type}`,
    bassMidi: chord.bassMidi + semitones,
  };
}

// ---------------------------------------------------------------------------
// 2026-27 styles: cinema, club and odd metres
//
// Two rules held to throughout, because they are what makes a style usable
// rather than just present in the list:
//
// 1. Every genre is a groove, not a tune. Nothing here quotes a film theme,
//    a hook or a riff from an existing song; the anti-copy rule is the reason
//    the "melody" these styles imply is a chord shape, never a line.
// 2. The odd-metre styles are written FOR their bar. A 5/8 bar is ten
//    sixteenths long, so a ten-step pattern lands in it: the accent falls on
//    step 0 (the group of three) and step 6 (the group of two). Writing a
//    16-step 4/4 pattern and relabelling it 5/8 is exactly the bug this work
//    set out to remove.
// ---------------------------------------------------------------------------

/** Build a pattern of an arbitrary length, defaulting every step to empty. */
function patternOf(steps: number): Pattern {
  return Array.from({ length: steps }, () => ({}));
}

function mapSectionsN(
  mainA: Pattern,
  mainB: Pattern,
  fill: Pattern,
  intro: Pattern,
  ending: Pattern,
): Record<Section, Pattern> {
  const result = {} as Record<Section, Pattern>;
  for (const s of SECTIONS) {
    if (s.id === 'mainA') result[s.id] = mainA;
    else if (s.id === 'mainB') result[s.id] = mainB;
    else if (s.id.startsWith('fill')) result[s.id] = fill;
    else if (s.id.startsWith('intro')) result[s.id] = intro;
    else if (s.id.startsWith('ending')) result[s.id] = ending;
    else if (s.id === 'break') result[s.id] = patternOf(mainA.length);
    else if (s.id === 'mainC') result[s.id] = mainA;
    else if (s.id === 'mainD') result[s.id] = mainB;
    else result[s.id] = mainA;
  }
  return result;
}

/** Cinema Trailer: timpani pulse, brass punches, low strings, choir swell. */
function cinematicTrailerPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Timpani doubles the kick because the engine has no timpani part; the
  // weight is the point, and the accent pattern is what a trailer uses.
  for (const i of [0, 6, 8, 14]) mainA[i] = { drums: ['kick'], strings: [0, 2], stringsHoldSteps: 2 };
  mainA[0] = { drums: ['kick', 'crash'], strings: [0, 1, 2], stringsHoldSteps: 7, brass: [0, 2], brassHoldSteps: 2 };
  mainA[8] = { drums: ['kick'], strings: [0, 1, 2], stringsHoldSteps: 6, brass: [1, 3], brassHoldSteps: 2 };
  mainA[4] = { ...mainA[4], piano: [0, 2], pianoHoldSteps: 4 };
  mainA[12] = { ...mainA[12], piano: [1, 2], pianoHoldSteps: 4 };
  for (const i of [2, 10]) mainA[i] = { ...mainA[i], drums: ['tom'] };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[6] = { drums: ['kick', 'snare'], strings: [1, 2, 3], stringsHoldSteps: 4, brass: [0, 1, 2], brassHoldSteps: 4 };
  mainB[14] = { drums: ['kick', 'snare'], strings: [0, 1, 2], stringsHoldSteps: 2 };
  mainB[0] = { ...mainB[0], brass: [0, 1, 2], brassHoldSteps: 4 };

  const fill = emptyPattern();
  for (let i = 0; i < 16; i += 2) fill[i] = { drums: ['tom'] };
  fill[12] = { drums: ['kick', 'tom'] };
  fill[14] = { drums: ['snare', 'tom'] };
  fill[15] = { drums: ['crash', 'tom'], strings: [0, 1, 2], stringsHoldSteps: 1 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0], pianoHoldSteps: 16 };
  intro[8] = { strings: [0, 1, 2, 3], stringsHoldSteps: 8, brass: [0, 2], brassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], strings: [0, 1, 2, 3], stringsHoldSteps: 16, brass: [0, 1, 2, 3], brassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Cinema Romance: warm piano over sustained strings, no kit at all. */
function cinematicRomancePatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 2], pianoHoldSteps: 6 };
  mainA[8] = { piano: [1, 2, 3], pianoHoldSteps: 5, strings: [0, 1, 2, 3], stringsHoldSteps: 8 };
  mainA[6] = { ...mainA[6], piano: [2, 3], pianoHoldSteps: 2 };
  // A lead shape, not a tune: the fifth held, then a turn down to the third.
  // Every note is a chord tone, so it moves with the harmony and cannot clash.
  mainA[0] = { ...mainA[0], lead: [2], leadHoldSteps: 6 };
  mainA[8] = { ...mainA[8], lead: [1], leadHoldSteps: 4 };
  mainA[12] = { ...mainA[12], lead: [0], leadHoldSteps: 4 };

  const mainB = emptyPattern();
  mainB[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 8 };
  mainB[8] = { piano: [1, 2], pianoHoldSteps: 4, strings: [1, 2, 3], stringsHoldSteps: 8, stringsHigh: true };
  mainB[12] = { ...mainB[12], piano: [2, 3], pianoHoldSteps: 4 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  const intro = emptyPattern();
  intro[0] = { piano: [0], pianoHoldSteps: 16, strings: [0], stringsHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Cinema Chase: driving ostinato strings, timpani pulse, brass stabs. */
function cinematicChasePatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  for (let i = 0; i < 16; i += 1) {
    // The ostinato is the style: a string note on every sixteenth, accented on
    // the beat. This is a rhythmic figure, not a melodic quotation.
    const accent = i % 4 === 0;
    mainA[i] = {
      strings: accent ? [0, 1, 2] : [0],
      stringsHoldSteps: 1,
      ...(accent ? { drums: ['kick' as const] } : {}),
    };
  }
  for (const i of [4, 12]) mainA[i] = { ...mainA[i], drums: ['snare'], brass: [0], brassHoldSteps: 1 };
  for (const i of [8]) mainA[i] = { ...mainA[i], drums: ['kick', 'tom'] };
  mainA[0] = { ...mainA[0], bass: 0, bassHoldSteps: 4 };
  mainA[6] = { ...mainA[6], bass: 1, bassHoldSteps: 4 };
  mainA[10] = { ...mainA[10], bass: 2, bassHoldSteps: 4 };

  const mainB = mainA.map((x) => ({ ...x }));
  for (const i of [2, 6, 10, 14]) mainB[i] = { ...mainB[i], drums: ['crash'] };
  mainB[15] = { ...mainB[15], drums: ['kick', 'snare'], brass: [1, 2], brassHoldSteps: 1 };

  const fill = emptyPattern();
  for (let i = 8; i < 16; i++) fill[i] = { drums: i % 2 === 0 ? ['snare'] : ['tom'] };
  fill[0] = { strings: [0, 1, 2], stringsHoldSteps: 8, bass: 0, bassHoldSteps: 8 };
  fill[15] = { drums: ['crash', 'snare'] };

  const intro = emptyPattern();
  for (let i = 0; i < 16; i += 1) intro[i] = { strings: i % 4 === 0 ? [0] : [], stringsHoldSteps: 1 };
  intro[0] = { strings: [0], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], strings: [0, 1, 2, 3], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Ostinato Strings: one repeated figure, tense, over a drone. */
function stringsOstinatoPatterns(): Record<Section, Pattern> {
  const figure = [0, 2, 1, 2, 0, 2, 1, 3];
  const mainA = emptyPattern();
  for (let group = 0; group < 2; group++) {
    figure.forEach((tone, k) => {
      const i = group * 8 + k;
      mainA[i] = { strings: [tone], stringsHoldSteps: 1 };
    });
  }
  mainA[0] = { ...mainA[0], strings: [0, 1, 2], stringsHoldSteps: 2, tanpura: [0] };
  mainA[8] = { ...mainA[8], strings: [0, 1, 2], stringsHoldSteps: 2, brass: [0], brassHoldSteps: 1 };

  const mainB = mainA.map((x) => ({ ...x }));
  for (let i = 0; i < 16; i += 2) mainB[i] = { ...mainB[i], strings: [i % 4 === 0 ? 0 : 2], stringsHoldSteps: 2 };
  mainB[14] = { strings: [1, 2, 3], stringsHoldSteps: 2, brass: [0, 1], brassHoldSteps: 2 };

  const fill = emptyPattern();
  fill[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, tanpura: [0] };
  fill[12] = { strings: [0, 1, 2], stringsHoldSteps: 4 };

  const intro = emptyPattern();
  intro[0] = { strings: [0], stringsHoldSteps: 16, tanpura: [0] };

  const ending = emptyPattern();
  ending[0] = { strings: [0, 1, 2, 3], stringsHoldSteps: 16, tanpura: [0], brass: [0, 1, 2], brassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Guitar Anthem: stadium chords, hard backbeat, driving bass. */
function guitarAnthemPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  for (const i of [0, 6, 8]) mainA[i] = { drums: ['kick'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  for (const i of [4, 12]) mainA[i] = { drums: ['snare'], guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[0] = { ...mainA[0], bass: 0, bassHoldSteps: 4, drums: ['kick', 'crash'] };
  mainA[4] = { ...mainA[4], bass: 1, bassHoldSteps: 4 };
  mainA[8] = { ...mainA[8], bass: 2, bassHoldSteps: 4 };
  mainA[12] = { ...mainA[12], bass: 3, bassHoldSteps: 4, guitar: [0, 1, 2, 3], guitarHoldSteps: 4 };
  // A two-note turn on the last beat: root into fifth. A shape, not a hook.
  mainA[12] = { ...mainA[12], lead: [0, 2], leadHoldSteps: 4 };
  for (const i of [2, 6, 10, 14]) mainA[i] = { ...mainA[i], drums: ['hihat'] };
  mainA[10] = { ...mainA[10], piano: [0, 2], pianoHoldSteps: 2 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[14] = { drums: ['snare', 'tom'], guitar: [1, 2, 3], guitarHoldSteps: 2 };
  mainB[7] = { ...mainB[7], drums: ['tom'] };
  mainB[0] = { ...mainB[0], strings: [0, 1, 2], stringsHoldSteps: 8 };

  const fill = emptyPattern();
  for (let i = 8; i < 16; i += 2) fill[i] = { drums: ['tom'] };
  fill[0] = { guitar: [0, 1, 2], guitarHoldSteps: 8, bass: 0, bassHoldSteps: 8, drums: ['kick', 'crash'] };
  fill[15] = { drums: ['crash', 'snare'], guitar: [0, 1, 2], guitarHoldSteps: 1 };

  const intro = emptyPattern();
  intro[0] = { guitar: [0, 1, 2], guitarHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[8] = { drums: ['kick'], bass: 0, bassHoldSteps: 8 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], guitar: [0, 1, 2, 3], guitarHoldSteps: 16, bass: 0, bassHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Big Room: festival kick, offbeat hats, one huge stab. */
function djBigroomPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  for (const i of [0, 4, 8, 12]) mainA[i] = { drums: ['kick'] };
  // Big room differs from house in the hats: a sixteenth gallop under the
  // four-to-the-floor kick and a clap on the backbeat, which is the sound a
  // festival main stage has and a house record does not.
  for (const i of [2, 3, 6, 7, 10, 11, 14, 15]) mainA[i] = { drums: ['hihat'] };
  for (const i of [4, 12]) mainA[i] = { ...mainA[i], drums: ['kick', 'snare'] };
  mainA[0] = { ...mainA[0], bass: 0, bassHoldSteps: 2 };
  mainA[4] = { ...mainA[4], bass: 1, bassHoldSteps: 2 };
  mainA[8] = { ...mainA[8], bass: 2, bassHoldSteps: 2 };
  mainA[12] = { ...mainA[12], bass: 3, bassHoldSteps: 2 };
  mainA[4] = { ...mainA[4], piano: [0, 1, 2], pianoHoldSteps: 2 };

  const mainB = mainA.map((x) => ({ ...x }));
  // The drop: everything lands on the one.
  mainB[0] = { drums: ['kick', 'crash'], piano: [0, 1, 2], pianoHoldSteps: 4, brass: [0, 2], brassHoldSteps: 4, bass: 0, bassHoldSteps: 4, lead: [2], leadHoldSteps: 4 };
  mainB[8] = { drums: ['kick', 'crash'], piano: [0, 1, 2], pianoHoldSteps: 4, brass: [1, 3], brassHoldSteps: 4, bass: 2, bassHoldSteps: 4 };
  for (const i of [4, 12]) mainB[i] = { drums: ['kick'], piano: [0, 1, 2], pianoHoldSteps: 2 };

  const fill = emptyPattern();
  for (let i = 0; i < 16; i += 4) fill[i] = { drums: ['kick'] };
  for (let i = 8; i < 16; i++) fill[i] = { ...fill[i], drums: ['snare'] };
  fill[15] = { drums: ['crash', 'snare'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16 };
  for (const i of [0, 4, 8, 12]) intro[i] = { ...intro[i], drums: ['kick'] };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Tech House: rolling bass, tight closed hats, clipped stab. */
function djTechhousePatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  for (const i of [0, 4, 8, 12]) mainA[i] = { drums: ['kick'] };
  // Rolling bass: an offbeat sixteenth after every kick is the tech-house tell.
  for (let i = 0; i < 16; i++) {
    const onBeat = i % 4 === 0;
    mainA[i] = {
      ...mainA[i],
      drums: onBeat ? ['kick'] : ['hihat'],
      bass: onBeat ? 0 : 2,
      bassHoldSteps: 1,
    };
  }
  for (const i of [3, 11]) mainA[i] = { ...mainA[i], drums: ['hihat', 'snare'] };
  for (const i of [6, 14]) mainA[i] = { ...mainA[i], piano: [1, 2], pianoHoldSteps: 1 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[7] = { ...mainB[7], piano: [0, 1, 2], pianoHoldSteps: 2, brass: [1], brassHoldSteps: 1 };
  mainB[15] = { ...mainB[15], piano: [0, 2], pianoHoldSteps: 1, strings: [0, 1], stringsHoldSteps: 1 };

  const fill = emptyPattern();
  for (let i = 0; i < 16; i += 2) fill[i] = { drums: ['kick'] };
  for (const i of [6, 14]) fill[i] = { drums: ['snare'] };
  fill[15] = { drums: ['crash'] };

  const intro = emptyPattern();
  for (let i = 0; i < 16; i += 2) intro[i] = { drums: ['hihat'] };
  intro[0] = { ...intro[0], piano: [0, 1, 2], pianoHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], piano: [0, 1, 2, 3], pianoHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Drill: sliding 808, sparse triplet hats, snare on the three. */
function djDrillPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 6 };
  mainA[6] = { drums: ['kick'], bass: 0, bassHoldSteps: 4 };
  mainA[10] = { drums: ['kick'], bass: 2, bassHoldSteps: 6 };
  mainA[8] = { ...mainA[8], drums: ['snare'] };
  // Triplet-feel hats on a sixteenth grid: three in a row, then a gap.
  for (const i of [0, 1, 2, 6, 7, 8, 10, 11, 12, 14, 15]) {
    mainA[i] = { ...mainA[i], drums: [...(mainA[i].drums ?? []), 'hihat'] };
  }
  mainA[12] = { ...mainA[12], piano: [1, 2], pianoHoldSteps: 2 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[3] = { drums: ['snare'], piano: [0, 1, 2], pianoHoldSteps: 1 };
  mainB[13] = { drums: ['kick', 'snare'], bass: 1, bassHoldSteps: 2 };

  const fill = emptyPattern();
  for (let i = 12; i < 16; i++) fill[i] = { drums: ['hihat'] };
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 14 };
  fill[15] = { drums: ['snare', 'crash'] };

  const intro = emptyPattern();
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/** Dappu Dance: folk drum, claps, brass — a Telugu dance number. */
function danceDappuPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  // Dappu is a loud frame drum; the engine's dhol-style strokes carry it and
  // the kit adds the clap the audience would.
  // The dance rhythm is built on the offbeat: the feet land there, so the drum
  // answers the kick rather than doubling it. That offbeat answer is what makes
  // this a folk dance number rather than the item-song dappu roll next to it in
  // the style list (which uses the same drum in a different shape).
  // Drum shape on purpose different from the item-song dappu roll: a crash on
  // the one, toms answering between the kicks, and the snare only on the last
  // beat of each half-bar. Two styles can share a drum (dappu) and still not
  // share a groove.
  mainA[0] = { drums: ['kick', 'crash'] };
  for (const i of [4, 8, 12]) mainA[i] = { drums: ['kick'] };
  for (const i of [2, 10]) mainA[i] = { ...mainA[i], drums: ['tom'] };
  for (const i of [6, 14]) mainA[i] = { ...mainA[i], drums: ['snare'] };
  mainA[6] = { ...mainA[6], tabla: ['dha'] };
  mainA[14] = { ...mainA[14], tabla: ['dha'] };
  // A folk-style answer line: two chord tones on the offbeat, high.
  mainA[6] = { ...mainA[6], lead: [1, 2], leadHoldSteps: 2, leadHigh: true };
  mainA[14] = { ...mainA[14], lead: [0, 1], leadHoldSteps: 2, leadHigh: true };
  for (const i of [1, 5, 9, 13]) mainA[i] = { tabla: ['ge'] };
  for (const i of [3, 7, 11, 15]) mainA[i] = { ...mainA[i], tabla: ['na', 'ti'] };
  mainA[0] = { ...mainA[0], brass: [0, 1], brassHoldSteps: 2 };
  mainA[8] = { ...mainA[8], brass: [1, 2], brassHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 4 };
  mainA[4] = { ...mainA[4], bass: 0, bassHoldSteps: 4 };
  mainA[12] = { ...mainA[12], bass: 2, bassHoldSteps: 4 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[6] = { ...mainB[6], brass: [0, 2], brassHoldSteps: 2, strings: [0, 1, 2], stringsHoldSteps: 2 };
  mainB[14] = { ...mainB[14], brass: [1, 3], brassHoldSteps: 2 };
  mainB[10] = { ...mainB[10], tabla: ['dhin'], drums: ['snare', 'tom'] };

  const fill = emptyPattern();
  for (let i = 0; i < 16; i += 2) fill[i] = { tabla: ['dha'], drums: ['tom'] };
  fill[12] = { tabla: ['dhin'], drums: ['kick', 'tom'], brass: [0, 1, 2], brassHoldSteps: 2 };
  fill[15] = { tabla: ['dha'], drums: ['crash'] };

  const intro = emptyPattern();
  intro[0] = { tabla: ['dha'], strings: [0, 1, 2], stringsHoldSteps: 16, bass: 0, bassHoldSteps: 16 };

  const ending = emptyPattern();
  ending[0] = { tabla: ['dha'], drums: ['kick', 'crash'], brass: [0, 1, 2, 3], brassHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSections(mainA, mainB, fill, intro, ending);
}

/**
 * The odd-metre styles. Each pattern is exactly as long as its bar, so the
 * accent lands on the group boundary the signature names:
 *
 *   5/8 as 3+2  → 10 steps, groups start at 0 and 6
 *   7/8 as 2+2+3 → 14 steps, groups start at 0, 4, 8
 *   9/8 as 2+2+2+3 → 18 steps, groups start at 0, 4, 8, 12
 *   3/4          → 12 steps, groups start at 0, 4, 8
 */
function odd5to8Patterns(): Record<Section, Pattern> {
  const steps = stepsForMeter(5, 8); // 10
  const mainA = patternOf(steps);
  for (const i of [0, 6]) mainA[i] = { tabla: ['dha'], drums: ['kick'] };
  for (const i of [3, 8]) mainA[i] = { tabla: ['tin'] };
  mainA[4] = { ...mainA[4], drums: ['snare'] };
  mainA[0] = { ...mainA[0], bass: 0, bassHoldSteps: 3, strings: [0, 1, 2], stringsHoldSteps: 3 };
  mainA[6] = { ...mainA[6], bass: 1, bassHoldSteps: 4, strings: [1, 2, 3], stringsHoldSteps: 4 };
  mainA[2] = { ...mainA[2], guitar: [0, 1], guitarHoldSteps: 1 };
  mainA[8] = { ...mainA[8], guitar: [1, 2], guitarHoldSteps: 1 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[3] = { ...mainB[3], tabla: ['dhin'], strings: [0, 2], stringsHoldSteps: 3 };
  mainB[9] = { ...mainB[9], tabla: ['na'], drums: ['tom'] };

  const fill = patternOf(steps);
  for (let i = 0; i < steps; i += 2) fill[i] = { tabla: ['dha'], drums: ['tom'] };
  fill[steps - 1] = { tabla: ['dha'], drums: ['crash'] };

  const intro = patternOf(steps);
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: steps, tanpura: [0], bass: 0, bassHoldSteps: steps };

  const ending = patternOf(steps);
  ending[0] = { tabla: ['dha'], drums: ['kick', 'crash'], strings: [0, 1, 2, 3], stringsHoldSteps: steps };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

function odd7to8Patterns(): Record<Section, Pattern> {
  const steps = stepsForMeter(7, 8); // 14
  const mainA = patternOf(steps);
  for (const i of [0, 4, 8]) mainA[i] = { tabla: ['dha'], drums: ['kick'] };
  mainA[12] = { tabla: ['dhin'], drums: ['kick', 'crash'] };
  for (const i of [2, 6, 10]) mainA[i] = { ...mainA[i], drums: ['snare'] };
  for (const i of [1, 5, 9, 13]) mainA[i] = { ...mainA[i], tabla: ['na'] };
  mainA[0] = { ...mainA[0], bass: 0, bassHoldSteps: 4, strings: [0, 1, 2], stringsHoldSteps: 4 };
  mainA[8] = { ...mainA[8], bass: 1, bassHoldSteps: 4, strings: [1, 2, 3], stringsHoldSteps: 4 };
  mainA[12] = { ...mainA[12], bass: 2, bassHoldSteps: 2 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[6] = { ...mainB[6], tabla: ['tin'], brass: [0, 1], brassHoldSteps: 2 };
  mainB[13] = { ...mainB[13], drums: ['snare', 'tom'], brass: [1, 2], brassHoldSteps: 1 };

  const fill = patternOf(steps);
  for (let i = 8; i < steps; i++) fill[i] = { drums: i % 2 === 0 ? ['snare'] : ['tom'] };
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, tabla: ['dha'] };

  const intro = patternOf(steps);
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: steps, tanpura: [0] };

  const ending = patternOf(steps);
  ending[0] = { tabla: ['dha'], drums: ['kick', 'crash'], strings: [0, 1, 2, 3], stringsHoldSteps: steps, brass: [0, 1, 2], brassHoldSteps: steps };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

function odd9to8Patterns(): Record<Section, Pattern> {
  const steps = stepsForMeter(9, 8); // 18
  const mainA = patternOf(steps);
  for (const i of [0, 4, 8, 12]) mainA[i] = { tabla: ['dha'], drums: ['kick'] };
  for (const i of [2, 6, 10]) mainA[i] = { ...mainA[i], tabla: ['tin'] };
  mainA[14] = { ...mainA[14], tabla: ['dhin'], drums: ['snare'] };
  for (const i of [1, 3, 5, 7, 9, 11, 13, 15, 17]) mainA[i] = { ...mainA[i], tabla: ['na'] };
  mainA[0] = { ...mainA[0], bass: 0, bassHoldSteps: 4, guitar: [0, 2], guitarHoldSteps: 4 };
  mainA[8] = { ...mainA[8], bass: 1, bassHoldSteps: 6, guitar: [1, 3], guitarHoldSteps: 4 };
  mainA[12] = { ...mainA[12], strings: [0, 1, 2], stringsHoldSteps: 6 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[12] = { ...mainB[12], tabla: ['dhin'], drums: ['kick', 'tom'], brass: [0, 2], brassHoldSteps: 2 };
  mainB[17] = { ...mainB[17], drums: ['crash'], brass: [1, 3], brassHoldSteps: 1 };

  const fill = patternOf(steps);
  for (let i = 10; i < steps; i++) fill[i] = { drums: i % 2 === 0 ? ['snare'] : ['tom'] };
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 12, strings: [0, 1, 2], stringsHoldSteps: 12 };

  const intro = patternOf(steps);
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: steps, tanpura: [0] };

  const ending = patternOf(steps);
  ending[0] = { tabla: ['dha'], drums: ['kick', 'crash'], strings: [0, 1, 2, 3], stringsHoldSteps: steps };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

function odd3to4Patterns(): Record<Section, Pattern> {
  const steps = stepsForMeter(3, 4); // 12
  const mainA = patternOf(steps);
  // Oom-pah-pah: bass on one, chord on two and three.
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, piano: [0], pianoHoldSteps: 2 };
  mainA[4] = { drums: ['hihat'], piano: [1, 2], pianoHoldSteps: 2, strings: [0, 1], stringsHoldSteps: 2 };
  mainA[8] = { drums: ['hihat'], piano: [1, 2, 3], pianoHoldSteps: 2, strings: [0, 1], stringsHoldSteps: 2 };
  mainA[2] = { ...mainA[2], bass: 2, bassHoldSteps: 1 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[8] = { ...mainB[8], piano: [0, 1, 2], pianoHoldSteps: 2, stringsHigh: true, strings: [0, 1, 2], stringsHoldSteps: 2 };
  mainB[10] = { ...mainB[10], drums: ['snare'] };

  const fill = patternOf(steps);
  for (let i = 0; i < steps; i += 2) fill[i] = { drums: ['tom'] };
  fill[0] = { ...fill[0], drums: ['kick', 'tom'], bass: 0, bassHoldSteps: 4 };
  fill[steps - 1] = { drums: ['crash'] };

  const intro = patternOf(steps);
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: steps, strings: [0, 1, 2], stringsHoldSteps: steps };

  const ending = patternOf(steps);
  ending[0] = { drums: ['kick', 'crash'], piano: [0, 1, 2, 3], pianoHoldSteps: steps, strings: [0, 1, 2, 3], stringsHoldSteps: steps, bass: 0, bassHoldSteps: steps };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

// ---------------------------------------------------------------------------
// Song beats — copied exactly (drums/bass only), per the player's instruction.
// Melody, tone and strings are never copied: the tonal parts here are chord
// shapes (indices into YOUR chord), so the song's tune cannot leak in.
// ---------------------------------------------------------------------------

/** Taara Velisindi — the song's complete beat: dholak-style ge/na/tin bols
 *  locked to the kit, bass pushes on the "and" of 3. 104 BPM, 4/4. */
function songTaaraVelisindiPatterns(): Record<Section, Pattern> {
  const mainA = patternOf(16);
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 3, tabla: ['ge'], guitar: [0, 1, 2], guitarHoldSteps: 2, piano: [0, 1, 2], pianoHoldSteps: 2 };
  mainA[2] = { drums: ['hihat'], tabla: ['tin'] };
  mainA[3] = { drums: ['kick'], bass: 1, bassHoldSteps: 1, tabla: ['tin'] };
  mainA[4] = { drums: ['snare'], tabla: ['na'], guitar: [0, 2], guitarHoldSteps: 2, sleighBells: true };
  mainA[6] = { drums: ['hihat'], tabla: ['tin'] };
  mainA[7] = { tabla: ['tin'], bass: 2, bassHoldSteps: 1 };
  mainA[8] = { drums: ['kick'], bass: 3, bassHoldSteps: 3, tabla: ['ge'], guitar: [0, 1, 2], guitarHoldSteps: 2, piano: [0, 2], pianoHoldSteps: 2 };
  mainA[10] = { drums: ['hihat'], tabla: ['tin'] };
  mainA[11] = { drums: ['kick'], bass: 1, bassHoldSteps: 1, tabla: ['te'] };
  mainA[12] = { drums: ['snare'], tabla: ['na'], guitar: [1, 2], guitarHoldSteps: 2, sleighBells: true };
  mainA[14] = { drums: ['hihat'], tabla: ['tin'] };
  mainA[15] = { tabla: ['tin'], bass: 0, bassHoldSteps: 1 };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[2] = { ...mainB[2], strings: [0, 1, 2], stringsHoldSteps: 2 };
  mainB[6] = { ...mainB[6], bells: [1], bellsHoldSteps: 1, shaker: true };
  mainB[10] = { ...mainB[10], strings: [1, 2], stringsHoldSteps: 2, shaker: true };
  mainB[14] = { ...mainB[14], bells: [2], bellsHoldSteps: 1 };

  const fill = patternOf(16);
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, tabla: ['dha'] };
  fill[4] = { drums: ['snare'], tabla: ['te'] };
  fill[6] = { drums: ['tom'] };
  fill[8] = { drums: ['snare'], tabla: ['na'] };
  fill[10] = { drums: ['tom'] };
  fill[12] = { drums: ['snare'], tabla: ['tin'] };
  fill[14] = { tabla: ['tin'] };
  fill[15] = { tabla: ['tin'], drums: ['crash'] };

  const intro = patternOf(16);
  intro[0] = { guitar: [0, 1, 2], guitarHoldSteps: 4, tabla: ['dha'], bass: 0, bassHoldSteps: 8, sleighBells: true };
  intro[8] = { piano: [0, 1, 2], pianoHoldSteps: 8, tabla: ['na'], sleighBells: true };

  const ending = patternOf(16);
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16, guitar: [0, 1, 2, 3], guitarHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, tabla: ['dha'] };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

/** Seetakalamlo — winter carol in true three-quarters: bass on one, brushed
 *  strokes on two and three, sleigh bells keeping the waltz. 92 BPM. */
function songSeethaKalamloPatterns(): Record<Section, Pattern> {
  const mainA = patternOf(12);
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 4, sleighBells: true };
  mainA[4] = { drums: ['snare'], piano: [0, 2], pianoHoldSteps: 2, guitar: [0, 2], guitarHoldSteps: 2, sleighBells: true };
  mainA[8] = { drums: ['snare'], piano: [1, 2], pianoHoldSteps: 2, guitar: [0, 2], guitarHoldSteps: 2, sleighBells: true };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[2] = { bells: [0], bellsHoldSteps: 1 };
  mainB[6] = { bells: [1], bellsHoldSteps: 1, shaker: true };
  mainB[10] = { bells: [2], bellsHoldSteps: 1, shaker: true };

  const fill = patternOf(12);
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, sleighBells: true };
  fill[6] = { drums: ['snare'] };
  fill[8] = { drums: ['snare'], sleighBells: true };
  fill[10] = { drums: ['tom'] };
  fill[11] = { drums: ['tom'] };

  const intro = patternOf(12);
  intro[0] = { sleighBells: true, strings: [0, 1, 2], stringsHoldSteps: 12, bells: [0], bellsHoldSteps: 6 };
  intro[6] = { sleighBells: true, piano: [0, 2], pianoHoldSteps: 6 };

  const ending = patternOf(12);
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 12, piano: [0, 1, 2, 3], pianoHoldSteps: 12, strings: [0, 1, 2, 3], stringsHoldSteps: 12, sleighBells: true };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

/** Sri Yesu Raaju — the praise anthem's complete beat: DJ kit four-on-floor,
 *  offbeat hats, tabla taans answering. 120 BPM, 4/4. */
function songYesuRaajuPatterns(): Record<Section, Pattern> {
  const mainA = patternOf(16);
  mainA[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 2, tabla: ['dha'], guitar: [0, 1, 2], guitarHoldSteps: 2, piano: [0, 1, 2], pianoHoldSteps: 2 };
  mainA[2] = { drums: ['hihat'], tabla: ['tin'] };
  mainA[4] = { drums: ['kick', 'snare'], bass: 1, bassHoldSteps: 2, tabla: ['na'], guitar: [0, 2], guitarHoldSteps: 2 };
  mainA[6] = { drums: ['hihat'], tabla: ['tin'] };
  mainA[8] = { drums: ['kick'], bass: 2, bassHoldSteps: 2, tabla: ['ge'], guitar: [0, 1, 2], guitarHoldSteps: 2, piano: [1, 2], pianoHoldSteps: 2 };
  mainA[10] = { drums: ['hihat'], tabla: ['te'] };
  mainA[12] = { drums: ['kick', 'snare'], bass: 1, bassHoldSteps: 2, tabla: ['na'], guitar: [0, 2], guitarHoldSteps: 2 };
  mainA[14] = { drums: ['hihat'], tabla: ['tin'] };
  mainA[15] = { drums: ['kick'], bass: 3, bassHoldSteps: 1, tabla: ['tin'] };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[3] = { tabla: ['dhin'], drums: ['hihat'] };
  mainB[7] = { tabla: ['dhin', 'tin'], drums: ['hihat'] };
  mainB[11] = { tabla: ['dhin'], drums: ['hihat'], shaker: true };
  mainB[15] = { ...mainB[15], tabla: ['ta', 'ti', 'te'], strings: [0, 2], stringsHoldSteps: 1 };

  const fill = patternOf(16);
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4, tabla: ['dha'] };
  fill[4] = { tabla: ['te', 'te'], drums: ['snare'] };
  fill[6] = { tabla: ['na', 'tin'] };
  fill[8] = { drums: ['tom'] };
  fill[10] = { tabla: ['ta', 'ti', 'te'] };
  fill[12] = { drums: ['snare', 'tom'] };
  fill[14] = { tabla: ['na'] };
  fill[15] = { tabla: ['tin'], drums: ['crash'] };

  const intro = patternOf(16);
  intro[0] = { bass: 0, bassHoldSteps: 8, tabla: ['dha', 'ge'], strings: [0, 1, 2], stringsHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 4 };
  intro[8] = { tabla: ['na', 'tin', 'tin'], drums: ['kick'], guitar: [0, 1, 2], guitarHoldSteps: 4 };

  const ending = patternOf(16);
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16, tabla: ['dha'] };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

/** You Have Been So Good To Me — the worship song's complete beat: soft kick
 *  on 1 and 3, tender snare on 2 and 4, eighth hats, piano bed. 72 BPM. */
function songSoGoodPatterns(): Record<Section, Pattern> {
  const mainA = patternOf(16);
  mainA[0] = { drums: ['kick', 'hihat'], bass: 0, bassHoldSteps: 6, piano: [0, 1, 2], pianoHoldSteps: 6, strings: [0, 1, 2], stringsHoldSteps: 8 };
  mainA[2] = { drums: ['hihat'] };
  mainA[4] = { drums: ['snare', 'hihat'], guitar: [0, 2], guitarHoldSteps: 2 };
  mainA[6] = { drums: ['hihat'] };
  mainA[8] = { drums: ['kick', 'hihat'], bass: 1, bassHoldSteps: 6, piano: [1, 2], pianoHoldSteps: 6, guitar: [0, 1, 2], guitarHoldSteps: 2 };
  mainA[10] = { drums: ['hihat'] };
  mainA[12] = { drums: ['snare', 'hihat'], guitar: [0, 2], guitarHoldSteps: 2, shaker: true };
  mainA[14] = { drums: ['hihat'] };
  mainA[15] = { drums: ['kick'] };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[2] = { ...mainB[2], drums: ['hihat', 'ride'] };
  mainB[6] = { ...mainB[6], drums: ['hihat', 'ride'] };
  mainB[10] = { ...mainB[10], drums: ['hihat', 'ride'], stringsHigh: true, strings: [0, 1, 2], stringsHoldSteps: 2 };
  mainB[14] = { ...mainB[14], drums: ['hihat', 'ride'], bells: [1], bellsHoldSteps: 1 };

  const fill = patternOf(16);
  fill[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 8, piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 8 };
  fill[8] = { drums: ['snare'] };
  fill[10] = { drums: ['snare'] };
  fill[12] = { drums: ['tom'] };
  fill[14] = { drums: ['tom'] };
  fill[15] = { drums: ['crash'] };

  const intro = patternOf(16);
  intro[0] = { piano: [0, 1, 2], pianoHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 12 };
  intro[8] = { bass: 0, bassHoldSteps: 8, guitar: [0, 1, 2], guitarHoldSteps: 6 };

  const ending = patternOf(16);
  ending[0] = { drums: ['kick', 'crash'], bass: 0, bassHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16, strings: [0, 1, 2, 3], stringsHoldSteps: 16 };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

/** Na Tin Tin — the counted pattern you sang: bass on ONE, strokes across
 *  2 3 4, bass again, then the Na Tin Tin tabla phrase. 100 BPM, 4/4. */
function naTinTinPatterns(): Record<Section, Pattern> {
  const mainA = patternOf(16);
  mainA[0] = { bass: 0, bassHoldSteps: 3, tabla: ['dha'], drums: ['kick'] };
  mainA[2] = { tabla: ['tin'] };
  mainA[4] = { tabla: ['na'], drums: ['hihat'] };
  mainA[6] = { tabla: ['tin'] };
  mainA[7] = { tabla: ['tin'] };
  mainA[8] = { bass: 2, bassHoldSteps: 3, tabla: ['dha'], drums: ['kick'] };
  mainA[10] = { tabla: ['na'], drums: ['hihat'] };
  mainA[12] = { tabla: ['tin'] };
  mainA[14] = { tabla: ['na'] };
  mainA[15] = { tabla: ['tin'] };

  const mainB = mainA.map((x) => ({ ...x }));
  mainB[3] = { tabla: ['te'] };
  mainB[7] = { tabla: ['ke', 'te'] };
  mainB[11] = { tabla: ['te'], shaker: true };
  mainB[13] = { tabla: ['tin'], shaker: true };
  mainB[15] = { tabla: ['tin', 'tin'] };

  const fill = patternOf(16);
  fill[0] = { bass: 0, bassHoldSteps: 4, tabla: ['dha'], drums: ['kick'] };
  fill[4] = { tabla: ['te'] };
  fill[6] = { tabla: ['ke'] };
  fill[8] = { tabla: ['na'] };
  fill[12] = { tabla: ['na'], drums: ['tom'] };
  fill[14] = { tabla: ['tin'], drums: ['tom'] };
  fill[15] = { tabla: ['tin'], drums: ['crash'] };

  const intro = patternOf(16);
  intro[0] = { tabla: ['dha'], bass: 0, bassHoldSteps: 8 };
  intro[8] = { tabla: ['na'] };
  intro[12] = { tabla: ['tin'] };
  intro[14] = { tabla: ['tin'] };

  const ending = patternOf(16);
  ending[0] = { bass: 0, bassHoldSteps: 16, tabla: ['dha'], drums: ['kick', 'crash'] };
  ending[12] = { tabla: ['na'] };
  ending[14] = { tabla: ['tin'] };
  ending[15] = { tabla: ['tin'] };

  return mapSectionsN(mainA, mainB, fill, intro, ending);
}

// ---------------------------------------------------------------------------
// Registration
//
// Runs once, after every generator above is declared. A style with a generator
// plays that generator's pattern; one without falls back to the rich band bed.
// ---------------------------------------------------------------------------
for (const style of STYLES) {
  const generator = STYLE_GENERATORS[style.id];
  STYLE_PATTERNS[style.id] = generator ? generator() : richBandPatterns();
}
