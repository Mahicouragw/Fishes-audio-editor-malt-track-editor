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
  /** Christmas bell chimes: root, fifth and octave high in the glockenspiel range. */
  bells: number[];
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
  const fifth = base.includes(7) ? 7 : (base[1] ?? 7);
  return {
    bass,
    guitar: base.slice(0, 3).map((iv) => noteAt(4, iv)), // C3–B4
    piano: base.map((iv) => noteAt(5, iv)), // C4–B5
    strings: base.slice(0, 3).map((iv) => noteAt(5, iv)), // C4–B5
    tanpura: [noteAt(4, 0), noteAt(4, 7), noteAt(5, 0)], // Sa, Pa, upper Sa
    // Bell voicing sits an octave above the chord: sparkling but never shrill.
    bells: [
      Math.min(96, noteAt(6, 0)),   // root, C6
      Math.min(96, noteAt(6, fifth)), // fifth, G6
      Math.min(96, noteAt(7, 0)),   // octave, C7
    ],
  };
}

/**
 * Jingle Bells (James Lord Pierpont, 1857) — public-domain melody.
 *
 * A complete, singable carol arrangement: a four-bar bell/strings intro, two
 * verses and the chorus, then a held final chime. Bars are 4/4 at 108 BPM by
 * default. Everything is expressed as notes so it renders through the same
 * genuine sampled instruments as live playback. No lyrics are shipped.
 */
export interface CarolNote {
  /** MIDI note. */
  midi: number;
  /** Start, in beats from the beginning of the arrangement. */
  beat: number;
  /** Length, in beats. */
  beats: number;
  velocity: number;
  instrumentId: string;
}

const JB = {
  G4: 67, A4: 69, B4: 71, C5: 72, D5: 74, E5: 76, F5: 77, G5: 79, A5: 81, B5: 83, C6: 84,
  C3: 48, E3: 52, F3: 53, G3: 55, A3: 57, B3: 59,
  F4: 65, E4: 64, D4: 62, G2: 43, C4: 60,
} as const;

function jbNote(midi: number, beat: number, beats: number, velocity = 0.8, instrumentId = 'christmas-bells'): CarolNote {
  return { midi, beat, beats, velocity, instrumentId };
}

/** Chord tones for the carol's harmony, one entry per bar. */
const JB_CHORDS: Array<{ bass: number; piano: number[]; strings: number[] }> = [
  // Intro (bars 1–4): C – C – F – G
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  { bass: JB.F3, piano: [65, 69, 72], strings: [60, 65, 69] },
  { bass: JB.G3, piano: [67, 71, 74], strings: [62, 67, 71] },
  // Verse 1: C – C – C – C
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  // Verse 2: F – C – D – G
  { bass: JB.F3, piano: [65, 69, 72], strings: [60, 65, 69] },
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  { bass: 50, piano: [62, 66, 69], strings: [57, 62, 66] }, // D7
  { bass: JB.G3, piano: [67, 71, 74], strings: [62, 67, 71] },
  // Chorus: C – F – C – D7
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  { bass: JB.F3, piano: [65, 69, 72], strings: [60, 65, 69] },
  { bass: JB.C3, piano: [60, 64, 67], strings: [55, 60, 64] },
  { bass: 50, piano: [62, 66, 69], strings: [57, 62, 66] },
  // Ending: G7 – C
  { bass: JB.G2, piano: [59, 62, 65, 67], strings: [55, 59, 62] },
  { bass: JB.C3, piano: [60, 64, 67, 72], strings: [55, 60, 64] },
];

/**
 * Renders the complete Jingle Bells arrangement as note events for
 * `InstrumentEngine.renderEventsToAudioData` (real recorded samples only).
 *
 * @param tempo BPM (default 108, the style tempo).
 * @param beatsPerBar 4 for the default 4/4 arrangement.
 */
export function buildJingleBellsEvents(tempo = 108, parts: { bells?: boolean; sleighBells?: boolean; shaker?: boolean; strings?: boolean; piano?: boolean; bass?: boolean } = {}): CarolNote[] {
  const on = { bells: true, sleighBells: true, shaker: true, strings: true, piano: true, bass: true, ...parts };
  void tempo; // tempo only affects playback/render duration, events are in beats
  const events: CarolNote[] = [];
  const G = JB.G4, A = JB.A4, B = JB.B4, C = JB.C5, D = JB.D5, E = JB.E5, F = JB.F5, g = JB.G5, c6 = JB.C6;

  // ---- 4-bar intro (beats 0–15): sleigh bells + soft strings pad ----
  for (let bar = 0; bar < 4; bar++) {
    const base = bar * 4;
    if (on.sleighBells) {
      for (const offset of [0, 1, 2, 3]) {
        events.push(jbNote(64 + (offset % 2), base + offset, 0.5, offset === 0 ? 0.5 : 0.34, 'sleigh-bells'));
      }
    }
    if (on.shaker) {
      for (const offset of [0, 1.5, 2, 3.5]) {
        events.push(jbNote(63, base + offset, 0.25, 0.24, 'shaker'));
      }
    }
    if (on.strings) {
      for (const midi of JB_CHORDS[bar].strings) {
        events.push(jbNote(midi, base, 3.9, 0.5, 'christmas-strings'));
      }
    }
    if (on.bass) {
      events.push(jbNote(JB_CHORDS[bar].bass, base, 3.8, 0.6, 'electric-bass'));
    }
    if (on.bells && bar >= 2) {
      // A rising bell figure announces the carol.
      const pickup = [G, A, B, C][bar - 2];
      events.push(jbNote(pickup + 12, base + 0.5 * (bar - 1), 0.5, 0.55));
      events.push(jbNote(pickup + 12, base + 0.5 * (bar - 1) + 1.5, 0.5, 0.45));
    }
  }

  // ---- Verse 1 (beats 16–31): "Dashing through the snow" ----
  let b = 16;
  const verse1: Array<[number, number, number]> = [
    // [midi, beat offset within 16, length]
    [E, 0, 1], [E, 1, 1], [E, 2, 2],
    [E, 4, 1], [E, 5, 1], [E, 6, 2],
    [E, 8, 1], [G, 9, 1], [C, 10, 1.5], [D, 11.5, 0.5], [E, 12, 4],
  ];
  for (const [midi, offset, length] of verse1) events.push(jbNote(midi, b + offset, length, 0.82));

  // ---- Verse 2 (beats 32–47): "In a one-horse open sleigh" ----
  b = 32;
  const verse2: Array<[number, number, number]> = [
    [F, 0, 1], [F, 1, 1], [F, 2, 1.5], [D, 3.5, 0.5],
    [E, 4, 1], [E, 5, 1], [E, 6, 1], [E, 6.5, 0.5],
    [G, 8, 1], [G, 9, 1], [F, 10, 1], [D, 11, 1],
    [C, 12, 4],
  ];
  for (const [midi, offset, length] of verse2) events.push(jbNote(midi, b + offset, length, 0.82));

  // ---- Chorus (beats 48–79): "Jingle bells, jingle bells…" ----
  b = 48;
  const chorus: Array<[number, number, number]> = [
    [G, 0, 1], [G, 1, 1], [G, 2, 2],
    [G, 4, 1], [G, 5, 1], [G, 6, 2],
    [G, 8, 1], [B, 9, 1], [D, 10, 1], [G, 11, 1], [G, 12, 1],
    [A, 16, 1], [A, 17, 1], [A, 18, 1], [A, 18.5, 0.5],
    [A, 20, 1], [G, 21, 1], [G, 22, 1], [G, 22.5, 0.5],
    [G, 24, 0.5], [G, 24.5, 0.5], [G, 25, 1], [F, 26, 1], [D, 27, 1],
    [E, 28, 1], [E, 29, 0.5], [D, 29.5, 0.5], [E, 30, 2],
  ];
  for (const [midi, offset, length] of chorus) events.push(jbNote(midi, b + offset, length, 0.85));
  // Bell sparkle doubling the chorus melody an octave up.
  for (const [midi, offset, length] of chorus) {
    if (offset < 12) events.push(jbNote(Math.min(108, midi + 12), b + offset, Math.max(0.4, length * 0.6), 0.4, 'christmas-bells'));
  }

  // ---- Ending (beats 80–87): final held C major chime ----
  if (on.bells) {
    events.push(jbNote(JB.C5, 80, 7.5, 0.9));
    events.push(jbNote(JB.G4, 80, 7.5, 0.7));
    events.push(jbNote(c6, 80, 7.5, 0.6));
  }
  if (on.strings) {
    for (const midi of [48, 55, 60, 64]) events.push(jbNote(midi, 80, 7.5, 0.55, 'christmas-strings'));
  }
  if (on.piano) {
    for (const midi of [60, 64, 67, 72, 76]) events.push(jbNote(midi, 80, 6.5, 0.5, 'grand-piano'));
  }
  if (on.bass) events.push(jbNote(JB.C3, 80, 7, 0.6, 'electric-bass'));

  // ---- Accompaniment for every bar: shaker, sleigh bells, strings, piano, bass ----
  const lastBar = JB_CHORDS.length - 1;
  for (let bar = 4; bar <= lastBar; bar++) {
    const base = bar * 4;
    const chord = JB_CHORDS[bar];
    if (on.shaker) {
      for (const offset of [0, 1.5, 2, 3.5]) {
        events.push(jbNote(63, base + offset, 0.2, 0.2, 'shaker'));
      }
    }
    if (on.sleighBells) {
      // The classic "jingle" figure: two quick shakes on every beat.
      for (let beat = 0; beat < 4; beat++) {
        events.push(jbNote(64, base + beat, 0.4, 0.3, 'sleigh-bells'));
        events.push(jbNote(67, base + beat + 0.5, 0.35, 0.22, 'sleigh-bells'));
      }
    }
    if (on.strings) {
      for (const midi of chord.strings) events.push(jbNote(midi, base, 3.9, 0.45, 'christmas-strings'));
    }
    if (on.piano) {
      for (const midi of chord.piano) events.push(jbNote(midi, base, 1.9, 0.42, 'grand-piano'));
      for (const midi of chord.piano) events.push(jbNote(midi, base + 2, 1.9, 0.34, 'grand-piano'));
    }
    if (on.bass) {
      events.push(jbNote(chord.bass, base, 1.8, 0.55, 'electric-bass'));
      events.push(jbNote(chord.bass + 7, base + 2, 1.8, 0.45, 'electric-bass'));
    }
    if (bar === lastBar && on.bells) {
      // Sparkling arpeggio into the ending.
      const run = [JB.C5, JB.E5, JB.G5, JB.C6];
      run.forEach((midi, i) => events.push(jbNote(midi, base + i * 0.5, 0.5, 0.6)));
    }
  }

  return events.sort((a, z) => a.beat - z.beat || a.midi - z.midi);
}

/** Arrangement length in bars, used to size the rendered backing track. */
export const JINGLE_BELLS_BARS = JB_CHORDS.length;
/** Arrangement length in beats (including the held ending). */
export const JINGLE_BELLS_BEATS = 88;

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
  | 'christmas'
  | 'jingle-bells';

export const STYLES: Array<{ id: StyleName; name: string; description: string; tempo: number; timeSig: string }> = [
  { id: 'worship', name: 'Worship', description: 'Warm sustained piano chords, gentle drums & strings pad', tempo: 78, timeSig: '4/4' },
  { id: 'piano-ballad', name: 'Piano Ballad', description: 'Rich flowing sustained piano & warm strings', tempo: 66, timeSig: '4/4' },
  { id: 'classical', name: 'Classical', description: 'Expressive piano arpeggios & orchestral strings', tempo: 72, timeSig: '4/4' },
  { id: 'cinematic', name: 'Cinematic', description: 'Wide strings, brass swells, deep piano & drums', tempo: 76, timeSig: '4/4' },
  { id: 'ambient', name: 'Ambient', description: 'Continuous warm synth pad & soft piano chords', tempo: 66, timeSig: '4/4' },
  { id: 'indian-classical', name: 'Indian Classical', description: 'Rhythmic 16-beat Tabla (Teental) & Tanpura drone', tempo: 88, timeSig: '4/4' },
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
  { id: 'christmas', name: 'Christmas', description: 'Christmas bells, sleigh bells, soft shaker, warm strings & gentle festive percussion', tempo: 96, timeSig: '4/4' },
  { id: 'jingle-bells', name: 'Jingle Bells', description: 'Jingle Bells carol — bell melody over sleigh bells, shaker, strings & piano', tempo: 108, timeSig: '4/4' },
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
  /** Christmas bell chimes: indices into the current chord's bell voicing. */
  bells?: number[];
  bellsHoldSteps?: number;
  /** Sleigh-bell shake (very quiet at step level; the part volume controls it). */
  sleighBells?: number;
  /** Soft festive shaker / tambourine stroke intensity, 0..1. */
  shaker?: number;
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

// Christmas: bells + sleigh bells + soft shaker over warm strings, gentle kit,
// and optional soft piano. 96 BPM, 4/4, warm and joyful rather than busy.
function christmasPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], bells: [0, 2], bellsHoldSteps: 6, strings: [0, 1, 2], stringsHoldSteps: 16 };
  mainA[2] = { sleighBells: 1, shaker: 0.5 };
  mainA[4] = { shaker: 0.65, bells: [1], bellsHoldSteps: 3, piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[6] = { sleighBells: 1 };
  mainA[8] = { drums: ['kick'], bells: [0, 2], bellsHoldSteps: 6, piano: [1, 2, 3], pianoHoldSteps: 4 };
  mainA[10] = { sleighBells: 1, shaker: 0.55 };
  mainA[12] = { shaker: 0.7, bells: [1], bellsHoldSteps: 3 };
  mainA[14] = { sleighBells: 1, shaker: 0.4 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[3] = { ...mainB[3], sleighBells: 1, shaker: 0.4 };
  mainB[7] = { ...mainB[7], sleighBells: 1, shaker: 0.45 };
  mainB[11] = { ...mainB[11], bells: [2], bellsHoldSteps: 2 };
  mainB[15] = { ...mainB[15], sleighBells: 1 };

  const fill = emptyPattern();
  fill[0] = { drums: ['kick'], bells: [0, 1, 2], bellsHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 12 };
  fill[4] = { shaker: 0.7, sleighBells: 1 };
  fill[8] = { bells: [0, 2], bellsHoldSteps: 4, shaker: 0.6 };
  fill[12] = { sleighBells: 1, shaker: 0.8 };

  const intro = emptyPattern();
  intro[0] = { strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2], pianoHoldSteps: 8 };
  intro[4] = { bells: [2], bellsHoldSteps: 4 };
  intro[8] = { sleighBells: 1, shaker: 0.5 };
  intro[12] = { sleighBells: 1, bells: [0, 1], bellsHoldSteps: 4 };

  const ending = emptyPattern();
  ending[0] = {
    drums: ['kick'],
    bells: [0, 1, 2],
    bellsHoldSteps: 16,
    strings: [0, 1, 2],
    stringsHoldSteps: 16,
    piano: [0, 1, 2, 3],
    pianoHoldSteps: 16,
    sleighBells: 1,
  };

  return mapSections(mainA, mainB, fill, intro, ending);
}

// Jingle Bells style: lighter kit, sleigh bells every beat, shaker on offbeats,
// warm strings + piano comping. The actual carol melody is rendered by
// `buildJingleBellsEvents`; this pattern is the bed underneath it.
function jingleBellsPatterns(): Record<Section, Pattern> {
  const mainA = emptyPattern();
  mainA[0] = { drums: ['kick'], strings: [0, 1, 2], stringsHoldSteps: 12, piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[2] = { sleighBells: 1, shaker: 0.6 };
  mainA[4] = { drums: ['snare'], sleighBells: 1, piano: [1, 2], pianoHoldSteps: 2 };
  mainA[6] = { sleighBells: 1, shaker: 0.55 };
  mainA[8] = { drums: ['kick'], bells: [0, 2], bellsHoldSteps: 4, piano: [0, 1, 2], pianoHoldSteps: 4 };
  mainA[10] = { sleighBells: 1, shaker: 0.6 };
  mainA[12] = { drums: ['snare'], sleighBells: 1, piano: [1, 2, 3], pianoHoldSteps: 4 };
  mainA[14] = { shaker: 0.7, sleighBells: 1 };

  const mainB = mainA.map((step) => ({ ...step }));
  mainB[7] = { ...mainB[7], bells: [1], bellsHoldSteps: 2 };
  mainB[15] = { ...mainB[15], sleighBells: 1, shaker: 0.8 };

  const fill = emptyPattern();
  fill[0] = { drums: ['snare'], bells: [0, 1, 2], bellsHoldSteps: 6 };
  fill[4] = { sleighBells: 1, shaker: 0.7 };
  fill[8] = { drums: ['kick'], bells: [0, 2], bellsHoldSteps: 3, sleighBells: 1 };
  fill[12] = { sleighBells: 1, shaker: 0.85 };

  const intro = emptyPattern();
  intro[0] = { bells: [0, 1, 2], bellsHoldSteps: 8, strings: [0, 1, 2], stringsHoldSteps: 16 };
  intro[4] = { sleighBells: 1, shaker: 0.5 };
  intro[8] = { bells: [0, 2], bellsHoldSteps: 4, sleighBells: 1 };
  intro[12] = { sleighBells: 1, shaker: 0.6 };

  const ending = emptyPattern();
  ending[0] = { drums: ['kick'], bells: [0, 1, 2], bellsHoldSteps: 16, strings: [0, 1, 2], stringsHoldSteps: 16, piano: [0, 1, 2, 3], pianoHoldSteps: 16 };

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
  } else if (style.id === 'jingle-bells') {
    STYLE_PATTERNS[style.id] = jingleBellsPatterns();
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
  /** Christmas bell chimes + sleigh bells (0 by default outside the Christmas styles). */
  bells: number;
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
