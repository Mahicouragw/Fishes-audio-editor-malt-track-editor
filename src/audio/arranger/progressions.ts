/**
 * Named chord progressions, written as scale degrees so every chord comes from
 * the key the player is in.
 *
 * Why degrees and not chord names: the existing accompaniment modes already
 * work this way for one reason — a progression that says `[1, 6, 4, 5]` cannot
 * ask for a chord the scale does not contain, in any key, with no transposition
 * pass. A progression that said "C, Am, F, G" would be correct only in C.
 *
 * The list is deliberately the progressions that are actually used, famous
 * enough that a player recognises them by ear, and short enough to audition.
 * Nothing here is a melody: these are harmonic skeletons, which is the part of
 * songwriting that is not copyrightable and is the standard vocabulary every
 * arranger keyboard ships.
 */

/** One movement of a progression. `degrees` are scale degrees, 1 = the key root. */
export interface ProgressionStep {
  /**
   * Scale degree (1-based) of the chord root. May exceed the scale length to
   * reach the next octave of the same scale (e.g. 8 = the root again), matching
   * how Indian notation numbers an octave.
   */
  degree: number;
  /**
   * Chord colour. Optional: the default takes the quality the scale gives that
   * degree (vi is minor in a major scale, I is major). Naming one overrides it,
   * which is how a borrowed chord or a dominant seventh is written.
   */
  quality?: 'major' | 'minor' | '7' | 'maj7' | 'm7' | 'sus4' | 'dim';
  /**
   * Play this chord over the previous root instead of moving the bass.
   * Inversions matter here: the app's root detection reads a single melodic
   * line, and a slash chord is how you imply that line over a held bass.
   */
  slash?: boolean;
  /** Free-text note shown in the UI, e.g. 'the four-chord turn'. */
  note?: string;
}

export interface NamedProgression {
  id: string;
  name: string;
  /** What the progression is for — the honest description, not a genre tag. */
  description: string;
  /** One chord per bar. */
  steps: ProgressionStep[];
  /** Keys this progression sounds best in; empty means any. */
  moods?: Array<'warm' | 'uplifting' | 'melancholy' | 'tense' | 'epic' | 'hopeful'>;
}

const P = (degree: number, quality?: ProgressionStep['quality']): ProgressionStep =>
  (quality ? { degree, quality } : { degree });

/**
 * The catalogue.
 *
 * Ordered roughly from the most-used worship/pop turns outward to the film
 * score shapes, because that is the order a player is likely to scroll.
 */
export const PROGRESSIONS: readonly NamedProgression[] = [
  {
    id: 'I-V-vi-IV',
    name: 'I – V – vi – IV',
    description: 'The four-chord turn. Fits more songs than any other progression; the default for a new song.',
    steps: [P(1), P(5), P(6), P(4)],
    moods: ['uplifting', 'hopeful'],
  },
  {
    id: 'vi-IV-I-V',
    name: 'vi – IV – I – V',
    description: 'The same four chords starting on the minor, so the phrase opens sad and resolves bright.',
    steps: [P(6), P(4), P(1), P(5)],
    moods: ['hopeful', 'melancholy'],
  },
  {
    id: 'I-vi-IV-V',
    name: 'I – vi – IV – V',
    description: 'The 1950s progression — doo-wop and every slow ballad chorus ever written.',
    steps: [P(1), P(6), P(4), P(5)],
    moods: ['warm'],
  },
  {
    id: 'ii-V-I',
    name: 'ii – V – I',
    description: 'The jazz cadence. The strongest way to arrive home; use it as the last three bars of anything.',
    steps: [P(2, 'm7'), P(5, '7'), P(1, 'maj7')],
    moods: ['warm'],
  },
  {
    id: 'I-IV-V',
    name: 'I – IV – V',
    description: 'Three chords, the whole of folk, country and early rock and roll.',
    steps: [P(1), P(4), P(5)],
    moods: ['uplifting'],
  },
  {
    id: 'I-V-vi-iii-IV',
    name: 'I – V – vi – iii – IV',
    description: 'The canon progression. Keeps stepping down the scale and never quite settles, which is why it lifts.',
    steps: [P(1), P(5), P(6), P(3), P(4)],
    moods: ['epic', 'uplifting'],
  },
  {
    id: 'I-bVII-IV',
    name: 'I – ♭VII – IV',
    description: 'Mixolydian rock turn — the borrowed flat seven gives it a strutting, modal feel.',
    steps: [P(1), P(7, 'major'), P(4)],
    moods: ['uplifting'],
  },
  {
    id: 'i-VI-III-VII',
    name: 'i – VI – III – VII',
    description: 'The epic minor turn used by film scores and EDM drops. Big and unresolved.',
    steps: [P(1, 'minor'), P(6, 'major'), P(3, 'major'), P(7, 'major')],
    moods: ['epic', 'tense'],
  },
  {
    id: 'i-iv-VII-III',
    name: 'i – iv – VII – III',
    description: 'Descending minor — a slow film-score fall. Pathos without a single sad word.',
    steps: [P(1, 'minor'), P(4, 'minor'), P(7, 'major'), P(3, 'major')],
    moods: ['melancholy'],
  },
  {
    id: 'i-VII-VI-VII',
    name: 'i – VII – VI – VII',
    description: 'Andalusian cadence. Spanish, cinematic, and the sound of a hero walking into trouble.',
    steps: [P(1, 'minor'), P(7, 'major'), P(6, 'major'), P(7, 'major')],
    moods: ['tense', 'epic'],
  },
  {
    id: 'i-VI-iv-V',
    name: 'i – VI – iv – V',
    description: 'Minor verse lift — the minor tonic held under a major six, then the iv and V push back.',
    steps: [P(1, 'minor'), P(6, 'major'), P(4, 'minor'), P(5, 'major')],
    moods: ['melancholy', 'hopeful'],
  },
  {
    id: 'I-iii-IV-iv',
    name: 'I – iii – IV – iv',
    description: 'The minor-four twist: the last chord borrows the minor fourth and the phrase darkens on the way out.',
    steps: [P(1), P(3, 'minor'), P(4), P(4, 'minor')],
    moods: ['melancholy'],
  },
];

const BY_ID = new Map<string, NamedProgression>(PROGRESSIONS.map((p) => [p.id, p]));

/** Look a progression up by id, or null when the id is not one of ours. */
export function progressionById(id: string | null | undefined): NamedProgression | null {
  if (!id) return null;
  return BY_ID.get(id) ?? null;
}

/**
 * The scale degrees of a progression, ready for `buildModeProgression`-style
 * conversion. Kept as a plain function so a test can assert the catalogue never
 * contains a zero or negative degree — the engine would index off the front of
 * the scale and throw.
 */
export function progressionDegrees(p: NamedProgression): number[] {
  return p.steps.map((s) => s.degree);
}

/** The chord qualities a progression may name. Mirrors arranger's ChordType. */
export type ProgressionQuality =
  | 'major' | 'minor' | 'dim' | 'aug' | '7' | 'maj7' | 'm7' | 'sus2' | 'sus4' | 'm7b5';

/** One resolved bar: a root, a chord quality and the note under it. */
export interface ResolvedChord {
  root: number;
  type: ProgressionQuality;
  name: string;
  /** Pitch class under the chord. Differs from `root` only for a slash chord. */
  bassRoot: number;
}

/**
 * Turn a progression into chords for a key and scale.
 *
 * The trap this exists to avoid: `buildModeProgression` reads degree N as index
 * N-1 of the SCALE, not of the diatonic seven. In a five-note rag (Mohanam) a
 * "vi" would wrap round and collapse onto the tonic, and a progression written
 * for major would silently play something else. So a degree above the scale
 * length is mapped back into it, and the caller is told rather than left with a
 * chord that is not what the name promised.
 */
export function chordsForProgression(
  progression: NamedProgression,
  scaleIntervals: readonly number[],
  keyPitchClass: number,
  /** Quality the scale itself gives a degree, index 0 = the tonic. */
  qualityOfDegree: (scaleIndex: number, degree: number) => ProgressionQuality,
  nameOf: (pitchClass: number) => string,
): ResolvedChord[] {
  const n = scaleIntervals.length;
  const roots: number[] = [];
  progression.steps.forEach((step) => {
    if (!Number.isInteger(step.degree) || step.degree < 1) {
      throw new RangeError(`${progression.id}: degree ${step.degree} is not a scale position`);
    }
    const idx = (step.degree - 1) % n;
    const root = (keyPitchClass + scaleIntervals[idx]) % 12;
    roots.push(root);
  });
  return progression.steps.map((step, i) => {
    const idx = (step.degree - 1) % n;
    const root = roots[i];
    const type = step.quality ?? qualityOfDegree(idx, step.degree);
    // A slash chord keeps the PREVIOUS chord's root under it; the first bar has
    // nothing under it, so it stays where it is.
    const bassRoot = step.slash && i > 0 ? roots[i - 1] : root;
    return { root, type, name: `${nameOf(root)} ${type}`, bassRoot };
  });
}
