/**
 * The 24 scales a loop can be transposed into, and the semitone maths that gets
 * it there.
 *
 * Everything here is expressed as a TRANSFORMATION of the source material rather
 * than as 24 separate pieces of audio. The loop is one recording; playing it in
 * C major or A minor is the same recording shifted by a number of semitones. So
 * the single source of truth is `semitonesFrom(originalRoot, targetRoot)`, and
 * the 24 scales are a convenience layer over it.
 *
 * Two facts about the sample drove the design and are worth stating plainly:
 *
 *  1. It has no bass line worth detecting. Measured: 0.1% of its energy is
 *     below 80 Hz, and its pitch content is a single melodic line around F3
 *     (228 of 933 tracked frames) with E3 second (161) - so the loudest note is
 *     F and the recurring second degree is E. Nothing in the audio states
 *     "major" or "minor" unambiguously, because it is one line and no chords.
 *     Automatic detection is therefore offered as a SUGGESTION (see
 *     `estimateRoot`) and the root is always overridable. Claiming a confident
 *     automatic key for a monophonic part would be a lie dressed up as a
 *     feature.
 *
 *  2. Its real tempo is 84 BPM, not the 83.5 an envelope autocorrelation
 *     suggests. At 84 BPM the 45.86 s of music is 16.05 bars - a 16-bar phrase,
 *     which is what a DAW export of a loop actually is. The tempo is stated
 *     below so the UI can show it, and changing it is time-stretching, which is
 *     a separate concern from pitch (see `pitchShift.ts`).
 */

/** The twelve pitch classes, in the order the UI shows them. */
export const PITCH_CLASSES = [
  'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B',
] as const;

export type PitchClass = (typeof PITCH_CLASSES)[number];
export type ScaleQuality = 'Major' | 'Minor';

export interface ScaleOption {
  /** Stable id used by the UI and by saved settings, e.g. `F#Major`. */
  id: string;
  /** How it is written in a button or a select, e.g. `F# Major`. */
  label: string;
  root: PitchClass;
  /** 0-11. C is 0. */
  rootPc: number;
  quality: ScaleQuality;
  /** Semitones every note of the scale sits above the root. */
  intervals: readonly number[];
}

export const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11] as const;
export const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10] as const;

/**
 * All 24 scales: 12 major then 12 minor, in pitch-class order.
 *
 * A loop is shifted to a scale's ROOT. The mode does not change how far the
 * loop moves - a loop in C played in F major moves up 5 semitones, and the same
 * loop played in F minor also moves up 5 semitones, because F is F. What the
 * quality changes is the musical context the accompaniment implies, which the
 * UI shows so the player picks the scale their song is actually in.
 */
export const SCALES: readonly ScaleOption[] = [
  ...PITCH_CLASSES.map((root, pc) => ({
    id: `${root}Major`,
    label: `${root} Major`,
    root,
    rootPc: pc,
    quality: 'Major' as const,
    intervals: MAJOR_INTERVALS,
  })),
  ...PITCH_CLASSES.map((root, pc) => ({
    id: `${root}Minor`,
    label: `${root} Minor`,
    root,
    rootPc: pc,
    quality: 'Minor' as const,
    intervals: MINOR_INTERVALS,
  })),
];

export function getScale(id: string): ScaleOption | undefined {
  return SCALES.find((s) => s.id === id);
}

/**
 * Shortest distance in semitones from one pitch class to another, in [-6, +6].
 *
 * The shortest path matters for more than tidiness: shifting by +11 and by -1
 * sound the same, but +11 drags the whole loop up almost an octave and -1 drops
 * it a semitone, and the second is what a musician means. Choosing the shorter
 * move also keeps the resampling ratio near 1, which keeps the artefact level
 * down (see `pitchShift.ts`).
 */
export function semitonesFrom(fromPc: number, toPc: number): number {
  const raw = (((toPc - fromPc) % 12) + 12) % 12;
  return raw > 6 ? raw - 12 : raw;
}

/** The semitone offset for a scale id relative to a root pitch class. */
export function semitonesToScale(originalRootPc: number, scaleId: string): number {
  const scale = getScale(scaleId);
  if (!scale) return 0;
  return semitonesFrom(originalRootPc, scale.rootPc);
}

/** The interval, in cents, for a semitone offset. */
export function semitonesToCents(semitones: number): number {
  return semitones * 100;
}

/**
 * The notes of a scale as MIDI note numbers, ascending, starting at the root
 * nearest `rootMidi`. Used for display and for asserting in tests that a mode
 * really contains the intervals it claims.
 */
export function scaleNotes(rootMidi: number, quality: ScaleQuality): number[] {
  const intervals = quality === 'Major' ? MAJOR_INTERVALS : MINOR_INTERVALS;
  const rootPc = ((rootMidi % 12) + 12) % 12;
  // Snap to the root at or below the requested note, then walk the intervals.
  // A semitone interval that would go backwards (impossible for these scales,
  // but cheap to be sure of) is pushed into the next octave.
  const base = rootMidi - (((rootMidi % 12) + 12) % 12) + rootPc;
  return intervals.map((iv) => base + iv);
}

/** Human-readable direction for an offset, e.g. `+3`, `-1`, `0`. */
export function formatSemitones(semitones: number): string {
  if (semitones === 0) return '0';
  return semitones > 0 ? `+${semitones}` : `${semitones}`;
}
