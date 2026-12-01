/**
 * Professional Arranger Keyboard Engine — Split keyboard, key/scale-aware
 * chord recognition, continuous sustained piano/strings patterns, and
 * authentic Indian Classical Tabla + Tanpura rhythmic patterns.
 */
import type { MusicalKey } from '../types';
import { chordTypeForKeyScale, type KeyboardScaleId } from './scales';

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

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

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
  };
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
  | 'ambient'
  | 'indian-classical'
  | 'christmas';

export const STYLES: Array<{ id: StyleName; name: string; description: string; tempo: number; timeSig: string }> = [
  { id: 'worship', name: 'Worship', description: 'Warm sustained piano chords, gentle drums & strings pad', tempo: 78, timeSig: '4/4' },
  { id: 'piano-ballad', name: 'Piano Ballad', description: 'Rich flowing sustained piano & warm strings', tempo: 66, timeSig: '4/4' },
  { id: 'classical', name: 'Classical', description: 'Expressive piano arpeggios & orchestral strings', tempo: 72, timeSig: '4/4' },
  { id: 'cinematic', name: 'Cinematic', description: 'Wide strings, brass swells, deep piano & drums', tempo: 76, timeSig: '4/4' },
  { id: 'ambient', name: 'Ambient', description: 'Continuous warm synth pad & soft piano chords', tempo: 66, timeSig: '4/4' },
  { id: 'indian-classical', name: 'Indian Classical', description: 'Rhythmic 16-beat Tabla (Teental) & Tanpura drone', tempo: 88, timeSig: '4/4' },
  { id: 'christmas', name: 'Christmas', description: 'Christmas bells, jingle/sleigh bells, soft shaker, warm strings & gentle festive percussion', tempo: 96, timeSig: '4/4' },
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
];

export type Section =
  | 'intro1' | 'intro2' | 'intro3'
  | 'mainA' | 'mainB' | 'mainC' | 'mainD'
  | 'fillA' | 'fillB' | 'fillC' | 'fillD'
  | 'break'
  | 'ending1' | 'ending2' | 'ending3';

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

export type TablaBol = 'dha' | 'dhin' | 'ge' | 'na' | 'tin' | 'tun' | 'te' | 'ke';

// Accompaniment pattern: 16 steps per 4/4 bar with explicit musical sustain lengths (in 16th steps)
export interface PatternStep {
  drums?: Array<'kick' | 'snare' | 'hihat' | 'crash' | 'ride'>;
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
  brass?: number[];
  brassHoldSteps?: number;
  /** Christmas bells (tubular bells) — chord-tone indices, pitched an octave above the piano voicing. */
  bells?: number[];
  bellsHoldSteps?: number;
  /** Jingle/sleigh bells accent on this step. */
  sleighBells?: boolean;
  /** Soft shaker on this step. */
  shaker?: boolean;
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
): Record<Section, Pattern> {
  const result = {} as Record<Section, Pattern>;
  for (const s of SECTIONS) {
    if (s.id === 'mainA' || s.id === 'mainC') result[s.id] = mainA;
    else if (s.id === 'mainB' || s.id === 'mainD') result[s.id] = mainB;
    else if (s.id.startsWith('fill')) result[s.id] = fill;
    else if (s.id.startsWith('intro')) result[s.id] = intro;
    else if (s.id.startsWith('ending')) result[s.id] = ending;
    else if (s.id === 'break') result[s.id] = emptyPattern();
    else result[s.id] = mainA;
  }
  return result;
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

  const intro = mainA.map((step) => ({ ...step }));
  intro[0] = { ...intro[0], strings: [0, 1, 2], stringsHoldSteps: 16 };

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

// Initialize all styles
for (const style of STYLES) {
  if (style.id === 'worship' || style.id === 'slow-worship') {
    STYLE_PATTERNS[style.id] = worshipPatterns();
  } else if (style.id === 'piano-ballad' || style.id === 'ballad' || style.id === 'classical' || style.id === 'ambient') {
    STYLE_PATTERNS[style.id] = pianoBalladPatterns();
  } else if (style.id === 'pop' || style.id === 'contemporary-worship') {
    STYLE_PATTERNS[style.id] = popPatterns();
  } else if (style.id === 'indian-classical') {
    STYLE_PATTERNS[style.id] = indianClassicalPatterns();
  } else if (style.id === 'christmas') {
    STYLE_PATTERNS[style.id] = christmasPatterns();
  } else {
    STYLE_PATTERNS[style.id] = richBandPatterns();
  }
}

export function getPattern(style: StyleName, section: Section): Pattern {
  return STYLE_PATTERNS[style]?.[section] || richBandPatterns().mainA;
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
