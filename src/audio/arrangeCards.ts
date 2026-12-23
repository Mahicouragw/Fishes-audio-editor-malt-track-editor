/**
 * Arrange-mode cards.
 *
 * A card is one musical building block from the SELECTED scale — a chord or
 * the root note — that the user can hear first, copy, and paste at a chosen
 * time in the song. Only cards that belong to the chosen scale exist: pick
 * C# minor and the first cards are C# minor and C# itself, then the other
 * chords of C# minor — never anything outside it.
 *
 * Card audio is rendered through the app's own engines:
 *  - chord cards for a part (piano/strings/bass/guitar/drums/tabla) render the
 *    real style pattern of that part via the accompaniment engine — the same
 *    sound the arranger plays live, so a pasted card sounds like the app;
 *  - solo instruments (flute, sitar, violin…) and the single root-note card
 *    render through the instrument engine's sampled voices.
 */
import type { AudioData, MusicalKey } from '../types';
import type { ChordType, DetectedChord, PartVolumes, Section } from './arranger';
import { chordTones, NOTE_NAMES } from './arranger';
import { chordTypeForKeyScale, getScaleDef, keyToPitchClass } from './scales';
import { audioData } from './dsp';
import { instrumentEngine } from './instrumentEngine';
import { accompanimentEngine } from './accompanimentEngine';

export type ArrangeScale = 'major' | 'minor';

export interface ArrangeCard {
  id: string;
  /** Display label, e.g. "C# minor" or "C#" for the root-note card. */
  label: string;
  /** Spoken label for screen readers, e.g. "C sharp minor". */
  spoken: string;
  kind: 'chord' | 'note';
  chord: DetectedChord;
  /** 0 for the root-note card, 1..7 for the scale degrees. */
  degree: number;
}

const TYPE_NAMES: Record<ChordType, string> = {
  major: 'major',
  minor: 'minor',
  dim: 'diminished',
  aug: 'augmented',
  '7': '7',
  maj7: 'major 7',
  m7: 'minor 7',
  m7b5: 'half-diminished',
  sus2: 'sus2',
  sus4: 'sus4',
};

const SPOKEN_NOTES = ['C', 'C sharp', 'D', 'D sharp', 'E', 'F', 'F sharp', 'G', 'G sharp', 'A', 'A sharp', 'B'];

export function spokenNoteName(pc: number): string {
  return SPOKEN_NOTES[((pc % 12) + 12) % 12];
}

export function makeChord(rootPc: number, type: ChordType): DetectedChord {
  const pc = ((rootPc % 12) + 12) % 12;
  const rootName = NOTE_NAMES[pc];
  return {
    root: pc,
    rootName,
    type,
    name: `${rootName} ${TYPE_NAMES[type] ?? type}`,
    midiNotes: [pc],
    bassMidi: 36 + pc,
  };
}

export function spokenChordName(chord: DetectedChord): string {
  return `${spokenNoteName(chord.root)} ${TYPE_NAMES[chord.type] ?? chord.type}`;
}

/**
 * The cards of one scale, in playing order:
 *   1. the tonic chord   ("C# minor")
 *   2. the root note     ("C#")
 *   3. the other chords OF THAT SCALE, degree by degree
 * Nothing outside the scale is ever listed.
 */
export function scaleCards(rootKey: MusicalKey, scale: ArrangeScale): ArrangeCard[] {
  const keyPc = keyToPitchClass(rootKey);
  const def = getScaleDef(scale);
  const intervals: number[] = Array.isArray(def.intervals) ? def.intervals : [];
  const cards: ArrangeCard[] = [];

  const tonicChord = makeChord(keyPc, chordTypeForKeyScale(keyPc, rootKey, scale));
  cards.push({
    id: `chord-${tonicChord.root}-${tonicChord.type}`,
    label: tonicChord.name,
    spoken: spokenChordName(tonicChord),
    kind: 'chord',
    chord: tonicChord,
    degree: 1,
  });

  cards.push({
    id: `note-${keyPc}`,
    label: NOTE_NAMES[((keyPc % 12) + 12) % 12],
    spoken: spokenNoteName(keyPc),
    kind: 'note',
    chord: tonicChord,
    degree: 0,
  });

  for (let i = 1; i < intervals.length; i++) {
    const root = (keyPc + intervals[i]) % 12;
    const type = chordTypeForKeyScale(root, rootKey, scale);
    const chord = makeChord(root, type);
    cards.push({
      id: `chord-${chord.root}-${chord.type}`,
      label: chord.name,
      spoken: spokenChordName(chord),
      kind: 'chord',
      chord,
      degree: i + 1,
    });
  }
  return cards;
}

/** The instruments Arrange mode offers, grouped the way a singer thinks. */
export interface ArrangeInstrumentOption {
  id: string;
  label: string;
  /** Which rendering path this instrument uses. */
  part: 'piano' | 'strings' | 'bass' | 'guitar' | 'drums' | 'tabla' | 'solo';
}

export const ARRANGE_INSTRUMENTS: ArrangeInstrumentOption[] = [
  { id: 'piano', label: 'Piano', part: 'piano' },
  { id: 'strings', label: 'Strings', part: 'strings' },
  { id: 'bass', label: 'Bass', part: 'bass' },
  { id: 'guitar', label: 'Guitar', part: 'guitar' },
  { id: 'tabla', label: 'Tabla', part: 'tabla' },
  { id: 'drums', label: 'Drums', part: 'drums' },
  { id: 'flute', label: 'Flute', part: 'solo' },
  { id: 'sitar', label: 'Sitar', part: 'solo' },
  { id: 'violin-section', label: 'Violin section', part: 'solo' },
];

export function arrangeInstrumentById(id: string): ArrangeInstrumentOption {
  return ARRANGE_INSTRUMENTS.find((i) => i.id === id) ?? ARRANGE_INSTRUMENTS[0];
}

/** Accompaniment-engine volume keys, per arrange part. */
const PART_VOLUME_KEY: Partial<Record<ArrangeInstrumentOption['part'], keyof PartVolumes>> = {
  piano: 'piano',
  strings: 'strings',
  bass: 'bass',
  guitar: 'guitar',
  drums: 'drums',
  tabla: 'percussion',
};

export interface RenderCardOptions {
  instrument: ArrangeInstrumentOption;
  /** Style id for pattern-based parts (chord strums and grooves). */
  styleId?: string;
  section?: Section;
  tempo: number;
  sampleRate?: number;
}

/** One bar of 4/4 at the given tempo, in seconds. */
export function barSeconds(tempo: number): number {
  const bpm = Math.max(40, Math.min(220, Number.isFinite(tempo) ? tempo : 100));
  return (60 / bpm) * 4;
}

/**
 * Renders a card to stereo audio at the project tempo. One bar, so cards line
 * up with the metronome grid wherever they are pasted.
 */
export async function renderArrangeCard(card: ArrangeCard, options: RenderCardOptions): Promise<AudioData> {
  const sampleRate = options.sampleRate ?? 44100;
  const tempo = Math.max(40, Math.min(220, options.tempo));
  const dur = barSeconds(tempo);
  const section: Section = options.section ?? 'mainA';
  const style = options.styleId ?? 'piano-ballad';

  if (card.kind === 'note' || options.instrument.part === 'solo') {
    // A single sampled voice: the root note, or the chord tones for solo
    // instruments (flute, sitar, violin section…).
    const instrumentId = options.instrument.part === 'solo'
      ? options.instrument.id
      : soloInstrumentIdForPart(options.instrument.part);
    const notes: Array<{ midi: number; velocity: number; startTime: number; duration: number }> =
      card.kind === 'note'
        ? [{ midi: 60 + card.chord.root, velocity: 0.9, startTime: 0, duration: dur }]
        : chordTones(card.chord).piano.slice(0, 3).map((midi) => ({
            midi,
            velocity: 0.85,
            startTime: 0,
            duration: dur,
          }));
    return instrumentEngine.renderToAudioData(notes, instrumentId, dur, sampleRate);
  }

  // A real part of the style's arrangement — strums, grooves, the works.
  const volumeKey = PART_VOLUME_KEY[options.instrument.part];
  const engine = accompanimentEngine;
  const savedVolumes = engine.getVolumes();
  const savedSong = engine.getSongId();
  const savedTempo = engine.getTempo();
  try {
    if (savedSong) engine.setSong(null);
    engine.setTempo(tempo);
    const isolated: Partial<PartVolumes> = {};
    for (const key of Object.keys(savedVolumes) as Array<keyof PartVolumes>) {
      isolated[key] = key === volumeKey ? Math.max(0.9, savedVolumes[key] ?? 0.9) : 0;
    }
    engine.setVolumes(isolated);
    return await engine.renderToAudioData(
      dur,
      [{ time: 0, chord: card.chord, style, section }],
      sampleRate,
    );
  } finally {
    engine.setVolumes(savedVolumes);
    if (savedSong) engine.setSong(savedSong);
    engine.setTempo(savedTempo);
  }
}

function soloInstrumentIdForPart(part: ArrangeInstrumentOption['part']): string {
  switch (part) {
    case 'piano': return 'grand-piano';
    case 'strings': return 'string-ensemble';
    case 'bass': return 'acoustic-bass';
    case 'guitar': return 'acoustic-guitar';
    case 'tabla': return 'tabla';
    case 'drums': return 'acoustic-kit';
    default: return 'grand-piano';
  }
}

/** The track a part pastes onto — one track per instrument, created once. */
export function arrangeTrackName(instrument: ArrangeInstrumentOption): string {
  return `Arrange ${instrument.label}`;
}

/** The aria-label of a card's preview button. */
export function previewAriaLabel(card: ArrangeCard): string {
  return `Preview ${card.spoken}${card.kind === 'note' ? ' note' : ' chord'}`;
}

/** The aria-label of a card's copy button. */
export function copyAriaLabel(card: ArrangeCard): string {
  return `Copy ${card.spoken}${card.kind === 'note' ? ' note' : ' chord'}`;
}
