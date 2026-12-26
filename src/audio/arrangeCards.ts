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
import type { AudioData, MidiNoteEvent, MusicalKey } from '../types';
import { padPatternDuration, planPadHits } from './midiArrange';
import type { ChordType, DetectedChord, PartVolumes, Section } from './arranger';
import type { DrumPad } from './drumPads';
import { chordTones, NOTE_NAMES, transposeChord } from './arranger';
import { chordTypeForKeyScale, getScaleDef, keyToPitchClass } from './scales';
import { audioData, applyFades } from './dsp';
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
  /**
   * The octave this instrument's default voicing sits in (1..8), or null for
   * percussion, where an octave means nothing.
   */
  defaultOctave: number | null;
}

export const ARRANGE_INSTRUMENTS: ArrangeInstrumentOption[] = [
  { id: 'piano', label: 'Piano', part: 'piano', defaultOctave: 4 },
  { id: 'strings', label: 'Strings', part: 'strings', defaultOctave: 4 },
  { id: 'bass', label: 'Bass', part: 'bass', defaultOctave: 2 },
  { id: 'guitar', label: 'Guitar', part: 'guitar', defaultOctave: 3 },
  { id: 'tabla', label: 'Tabla', part: 'tabla', defaultOctave: null },
  { id: 'drums', label: 'Drums', part: 'drums', defaultOctave: null },
  { id: 'flute', label: 'Flute', part: 'solo', defaultOctave: 4 },
  { id: 'sitar', label: 'Sitar', part: 'solo', defaultOctave: 4 },
  { id: 'violin-section', label: 'Violin section', part: 'solo', defaultOctave: 4 },
];

/** The octaves the selector offers — 1 to 8, as asked. */
export const OCTAVE_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8];

export function clampOctave(octave: number): number {
  return Math.max(1, Math.min(8, Math.round(Number.isFinite(octave) ? octave : 4)));
}

/** The MIDI note of pitch class `pc` (0..11) in the given octave (C4 = 60). */
export function noteMidiForOctave(pc: number, octave: number): number {
  const safePc = ((pc % 12) + 12) % 12;
  return Math.max(21, Math.min(108, 12 * (clampOctave(octave) + 1) + safePc));
}

/**
 * The octave the user chose for this instrument (1..8), or null when the
 * instrument is percussion. Falls back to the instrument's own default.
 */
export function instrumentOctave(
  instrument: ArrangeInstrumentOption,
  selected: Record<string, number> | undefined,
): number | null {
  if (instrument.defaultOctave === null) return null;
  return clampOctave(selected?.[instrument.id] ?? instrument.defaultOctave);
}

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
  /**
   * The instrument's selected octave (1..8). The voicing is moved to this
   * octave without changing the chord's internal intervals. Omitted → the
   * instrument's own default voicing.
   */
  octave?: number;
}

/** One bar of 4/4 at the given tempo, in seconds. */
export function barSeconds(tempo: number): number {
  const bpm = Math.max(40, Math.min(220, Number.isFinite(tempo) ? tempo : 100));
  return (60 / bpm) * 4;
}

/**
 * Natural release tail per instrument, in seconds.
 *
 * A real string section does not stop dead at a bar line — it rings and fades
 * the way the bow leaves the string. Sustained instruments therefore render
 * with a tail after the bar and fade out across it, so a pasted card ENDS the
 * way the real instrument ends, instead of being chopped off mid-note.
 */
export function cardTailSeconds(part: ArrangeInstrumentOption['part']): number {
  switch (part) {
    case 'strings': return 0.8;
    case 'solo': return 0.6;
    case 'piano': return 0.5;
    case 'bass': return 0.35;
    case 'guitar': return 0.35;
    case 'tabla': return 0.05;
    case 'drums': return 0.05;
    default: return 0.3;
  }
}

/** Fade-in/out at the clip edges: no clicks, a smooth natural ending. */
export function applyEdgeFades(data: AudioData, tailSeconds: number): AudioData {
  const fadeIn = Math.min(0.005, tailSeconds);
  const fadeOut = Math.max(0.05, tailSeconds + 0.05);
  return applyFades(data, fadeIn, fadeOut);
}

/** Trims trailing silence so a pasted drum hit is only as long as it rings. */
export function trimTrailingSilence(data: AudioData, threshold = 0.001, keepSeconds = 0.05): AudioData {
  let lastLoud = 0;
  for (const ch of data.channels) {
    for (let i = 0; i < ch.length; i++) {
      if (Math.abs(ch[i]) > threshold) lastLoud = Math.max(lastLoud, i);
    }
  }
  const keep = Math.min(data.length, lastLoud + Math.round(keepSeconds * data.sampleRate));
  if (keep >= data.length) return data;
  return audioData(data.channels.map((ch) => ch.slice(0, keep)), data.sampleRate);
}

/**
 * Renders a card to stereo audio at the project tempo. One bar, so cards line
 * up with the metronome grid wherever they are pasted.
 */
export async function renderArrangeCard(card: ArrangeCard, options: RenderCardOptions): Promise<AudioData> {
  const sampleRate = options.sampleRate ?? 44100;
  const tempo = Math.max(40, Math.min(220, options.tempo));
  const bar = barSeconds(tempo);
  // The bar plus the instrument's own release tail: strings ring out and fade
  // like real strings instead of stopping dead at the bar line.
  const tail = cardTailSeconds(options.instrument.part);
  const dur = bar + tail;
  const section: Section = options.section ?? 'mainA';
  const style = options.styleId ?? 'piano-ballad';
  // Octave shift relative to this instrument's own default voicing — chord
  // intervals inside the voicing are untouched.
  const octaveShift = octaveShiftSemitones(options.instrument, options.octave);

  if (card.kind === 'note' || options.instrument.part === 'solo') {
    // A single sampled voice: the root note, or the chord tones for solo
    // instruments (flute, sitar, violin section…).
    const instrumentId = options.instrument.part === 'solo'
      ? options.instrument.id
      : soloInstrumentIdForPart(options.instrument.part);
    const notes: Array<{ midi: number; velocity: number; startTime: number; duration: number }> =
      card.kind === 'note'
        ? [{ midi: noteMidiForOctave(card.chord.root, options.octave ?? options.instrument.defaultOctave ?? 4), velocity: 0.9, startTime: 0, duration: dur }]
        : chordTones(card.chord).piano.slice(0, 3).map((midi) => ({
            midi: clampMidi(midi + octaveShift),
            velocity: 0.85,
            startTime: 0,
            duration: dur,
          }));
    const rendered = await instrumentEngine.renderToAudioData(notes, instrumentId, dur, sampleRate);
    return applyEdgeFades(rendered, tail);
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
    const rendered = await engine.renderToAudioData(
      dur,
      [{ time: 0, chord: shiftChord(card.chord, octaveShift), style, section }],
      sampleRate,
    );
    return applyEdgeFades(rendered, tail);
  } finally {
    engine.setVolumes(savedVolumes);
    if (savedSong) engine.setSong(savedSong);
    engine.setTempo(savedTempo);
  }
}

/**
 * One drum-pad hit (kick, snare, a tabla bol, a dhol stroke…) as audio the
 * user can paste. The sample rings out naturally; trailing silence is trimmed
 * so a hit is only as long as it actually sounds.
 */
export async function renderDrumPadHit(
  kitId: string,
  pad: DrumPad,
  sampleRate = 44100,
): Promise<AudioData> {
  const rendered = await instrumentEngine.renderToAudioData(
    [{ midi: pad.midi, velocity: 1, startTime: 0, duration: 1.5 }],
    kitId,
    1.5,
    sampleRate,
  );
  return trimTrailingSilence(rendered);
}

/**
 * Rebuilds the card a stored part was pasted from — this is how "add strings
 * wherever the piano is" renders the SAME chord on another instrument.
 */
export function cardFromStoredPart(part: {
  kind: 'chord' | 'note';
  rootPc: number;
  chordType?: string;
}): ArrangeCard | null {
  const type = (part.chordType ?? 'major') as ChordType;
  if (part.kind === 'note') {
    const chord = makeChord(part.rootPc, 'major');
    return {
      id: `note-${part.rootPc}`,
      label: NOTE_NAMES[((part.rootPc % 12) + 12) % 12],
      spoken: spokenNoteName(part.rootPc),
      kind: 'note',
      chord,
      degree: 0,
    };
  }
  const chord = makeChord(part.rootPc, type);
  return {
    id: `chord-${chord.root}-${chord.type}`,
    label: chord.name,
    spoken: spokenChordName(chord),
    kind: 'chord',
    chord,
    degree: 1,
  };
}

function clampMidi(midi: number): number {
  return Math.max(21, Math.min(108, Math.round(midi)));
}

/** Semitones to move this instrument's default voicing to the selected octave. */
export function octaveShiftSemitones(instrument: ArrangeInstrumentOption, octave: number | undefined): number {
  if (instrument.defaultOctave === null || octave === undefined) return 0;
  return (clampOctave(octave) - instrument.defaultOctave) * 12;
}

/** The same chord, moved up or down by octaves — intervals untouched. */
function shiftChord(chord: DetectedChord, semitones: number): DetectedChord {
  return semitones === 0 ? chord : transposeChord(chord, semitones);
}

/**
 * The MIDI note events of one card at the given instrument octave — the
 * musician's material, stored on every pasted part so copy/paste/repeat can
 * preserve it exactly. `at` is relative to the part start, full precision.
 */
export function buildCardNoteEvents(
  card: ArrangeCard,
  instrument: ArrangeInstrumentOption,
  octave: number | null,
  durationSeconds: number,
): MidiNoteEvent[] {
  const effectiveOctave = octave ?? instrument.defaultOctave ?? 4;
  const shift = octaveShiftSemitones(instrument, octave ?? undefined);
  if (card.kind === 'note') {
    return [{ midi: noteMidiForOctave(card.chord.root, effectiveOctave), at: 0, duration: durationSeconds }];
  }
  const tones = chordTones(card.chord);
  const voicing = tones.piano.slice(0, 4);
  return voicing.map((midi) => ({
    midi: clampMidi(midi + shift),
    at: 0,
    duration: durationSeconds,
  }));
}

export function soloInstrumentIdForPart(part: ArrangeInstrumentOption['part']): string {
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

/**
 * One drum pad repeated inside one bar — the musician's "play it two times",
 * "tin tin", "dinner dinner". The single hit is rendered once, then placed at
 * the EXACT planned positions (start, half, …). `speed` is this pad's own
 * tempo multiplier — it never changes the song tempo or any other pad.
 */
export async function renderDrumPadPattern(
  kitId: string,
  pad: DrumPad,
  options: { hitsPerBar: number; speed: number; barSeconds: number },
  sampleRate = 44100,
): Promise<AudioData> {
  const hit = await renderDrumPadHit(kitId, pad, sampleRate);
  const hitDuration = hit.length / hit.sampleRate;
  const total = padPatternDuration({ ...options, hitDurationSeconds: hitDuration });
  const length = Math.max(1, Math.ceil(total * sampleRate));
  const channels = [new Float32Array(length), new Float32Array(length)];
  const starts = planPadHits({ at: 0, barSeconds: options.barSeconds, hitsPerBar: options.hitsPerBar, speed: options.speed });
  for (const start of starts) {
    const offset = Math.round(start * sampleRate);
    for (let c = 0; c < 2; c++) {
      const src = hit.channels[Math.min(c, hit.channels.length - 1)];
      for (let i = 0; i < src.length && offset + i < length; i++) {
        channels[c][offset + i] += src[i];
      }
    }
  }
  return applyEdgeFades({ channels, sampleRate, length }, 0.01);
}
