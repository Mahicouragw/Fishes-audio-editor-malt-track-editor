/**
 * MIDI arrangement mathematics for Arrange mode.
 *
 * Everything here is pure and timing-exact. The rules the app commits to:
 *
 *  - A part's `at` is seconds on the timeline, full floating precision — it is
 *    never rounded, quantised, aligned or "corrected".
 *  - A part's `notes` carry their own start offsets and durations, also exact.
 *  - Loop boundaries are measured from the ACTUAL event positions, never from
 *    "the end of the last chord", so an intentional gap before the loop
 *    restarts is respected.
 *  - Repetition positions are computed as `base + i * period` — multiplication,
 *    never accumulation, so no floating-point drift builds up over long loops.
 *  - Octave transposition moves every note by whole octaves; intervals inside
 *    a chord are never altered.
 */
import type { ArrangePart, MidiNoteEvent } from '../types';

/* ------------------------------------------------------------------ timing */

/** Exact placement time — kept at full precision, never rounded. */
export function exactPosition(seconds: number): number {
  return Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
}

/** The relative gap between two parts on the timeline, in exact seconds. */
export function gapBetween(a: { at: number }, b: { at: number }): number {
  return b.at - a.at;
}

/* -------------------------------------------------------------- octave math */

/** Moves every note by whole octaves. Intervals inside the part are untouched. */
export function transposeNotesByOctaves(notes: MidiNoteEvent[], octaves: number): MidiNoteEvent[] {
  const shift = Math.round(octaves) * 12;
  return notes.map((n) => ({
    ...n,
    midi: Math.max(21, Math.min(108, n.midi + shift)),
  }));
}

/**
 * Mode A — preserve original octaves: the notes come back exactly as copied,
 * same MIDI numbers, same timing.
 */
export function notesWithOriginalOctaves(notes: MidiNoteEvent[]): MidiNoteEvent[] {
  return notes.map((n) => ({ ...n }));
}

/**
 * Mode B — destination octave: the material is moved from the octave it was
 * recorded in to the destination's selected octave. Chord intervals and every
 * millisecond of timing are preserved; only the register changes.
 */
export function notesAtDestinationOctave(
  notes: MidiNoteEvent[],
  sourceOctave: number | undefined,
  destinationOctave: number,
): MidiNoteEvent[] {
  if (sourceOctave === undefined) return notes.map((n) => ({ ...n }));
  const delta = Math.round(destinationOctave) - Math.round(sourceOctave);
  return transposeNotesByOctaves(notes, delta);
}

/* ------------------------------------------------------------- loop planning */

export interface LoopSourcePart {
  /** Stable id of the source part/clip. */
  id: string;
  /** What it is — the clip name ('C major', 'A minor', …). */
  label: string;
  instrumentId: string;
  /** EXACT timeline start, in seconds. */
  at: number;
  /** EXACT duration, in seconds. */
  duration: number;
}

export interface LoopPlan {
  /** Seconds from the first part to where the progression starts again. */
  period: number;
  /** How the period was found — for the announcement. */
  periodSource: 'repeat' | 'gap' | 'manual';
  /** Every placement of every repeat: which source, and its exact new start. */
  placements: Array<{ sourceId: string; newAt: number; repetition: number }>;
}

/**
 * The loop period measured from actual event positions.
 *
 * The canonical case: C → Am → F → G → C, with hand-set gaps. The period is
 * the distance from the first C to the SECOND C — the musician already told us
 * exactly how long one round is, including the breath before it comes round
 * again. We never use "the end of the last chord" as the boundary, because
 * that is precisely what cut the loop off too early.
 *
 * Fallbacks, in order: an explicit manual period; otherwise the last start
 * plus the median gap between consecutive starts.
 */
export function detectLoopPeriod(parts: LoopSourcePart[], manualPeriod?: number): { period: number; source: LoopPlan['periodSource'] } {
  if (manualPeriod !== undefined && Number.isFinite(manualPeriod) && manualPeriod > 0) {
    return { period: manualPeriod, source: 'manual' };
  }
  if (parts.length === 0) return { period: 0, source: 'gap' };
  const sorted = [...parts].sort((a, b) => a.at - b.at);
  const first = sorted[0];

  // Does the progression itself come round again? The first later part with
  // the same label on the same instrument marks the start of the next round.
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].label === first.label && sorted[i].instrumentId === first.instrumentId) {
      const period = sorted[i].at - first.at;
      if (period > 0) return { period, source: 'repeat' };
    }
  }

  // No repeat inside the material: the last start plus the typical gap.
  if (sorted.length === 1) return { period: Math.max(first.duration, 0.1), source: 'gap' };
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i].at - sorted[i - 1].at);
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  const period = sorted[sorted.length - 1].at - first.at + Math.max(median, 0.1);
  return { period, source: 'gap' };
}

/**
 * Plans the repetition of a whole progression from `startAt`, `times` rounds.
 *
 * Every repeat keeps the EXACT gaps of the original: a part that sat 1.237 s
 * after the first chord sits 1.237 s after the first chord in every round.
 * Positions are `base + i * period` — computed, never accumulated, so no
 * drift creeps in however long the loop runs.
 */
export function planLoopRepetition(
  parts: LoopSourcePart[],
  options: { startAt: number; times: number; manualPeriod?: number },
): LoopPlan {
  const sorted = [...parts].sort((a, b) => a.at - b.at);
  const times = Math.max(0, Math.floor(options.times));
  if (sorted.length === 0 || times === 0) {
    return { period: 0, periodSource: 'gap', placements: [] };
  }
  const { period, source } = detectLoopPeriod(sorted, options.manualPeriod);
  const firstAt = sorted[0].at;
  const startAt = exactPosition(options.startAt);
  const placements: LoopPlan['placements'] = [];
  for (let i = 0; i < times; i++) {
    const roundStart = startAt + i * period; // multiplication — zero drift
    for (const part of sorted) {
      placements.push({
        sourceId: part.id,
        newAt: roundStart + (part.at - firstAt), // exact original offset
        repetition: i,
      });
    }
  }
  return { period, periodSource: source, placements };
}

/* ------------------------------------------------------------- copy & paste */

export type PasteOctaveMode = 'preserve' | 'destination';

export interface PastedPartSpec {
  sourceId: string;
  label: string;
  /** EXACT timeline start for the pasted part. */
  at: number;
  duration: number;
  notes: MidiNoteEvent[];
  octave?: number;
}

/**
 * Builds the pasted copies of a progression.
 *
 * - The sequence, the durations and every millisecond-level gap between
 *   consecutive chords survive untouched: each pasted part sits at
 *   `pasteAt + (source.at - firstSource.at)` — full precision.
 * - Mode 'preserve': notes keep their original MIDI numbers (original octaves).
 * - Mode 'destination': notes move to the destination instrument's selected
 *   octave as a whole — chord intervals and timing identical, register moved.
 *
 * The source parts are only read, never modified — pasting one progression
 * can never overwrite another track's independent arrangement.
 */
export function buildPasteParts(
  sources: ArrangePart[],
  options: {
    pasteAt: number;
    mode: PasteOctaveMode;
    destinationOctave: number | null;
  },
): PastedPartSpec[] {
  if (sources.length === 0) return [];
  const sorted = [...sources].sort((a, b) => a.at - b.at);
  const firstAt = sorted[0].at;
  const pasteAt = exactPosition(options.pasteAt);
  return sorted.map((source) => {
    const baseNotes = source.notes && source.notes.length > 0
      ? source.notes.map((n) => ({ ...n }))
      : [];
    let notes: MidiNoteEvent[];
    let octave: number | undefined;
    if (options.mode === 'destination' && options.destinationOctave !== null && options.destinationOctave !== undefined) {
      notes = notesAtDestinationOctave(baseNotes, source.octave, options.destinationOctave);
      octave = options.destinationOctave;
    } else {
      // Mode A — preserve original octaves (and timing) exactly.
      notes = notesWithOriginalOctaves(baseNotes);
      octave = source.octave;
    }
    return {
      sourceId: source.id,
      label: source.label,
      at: pasteAt + (source.at - firstAt),
      duration: source.duration,
      notes,
      octave,
    };
  });
}

/* ------------------------------------------------- drum pad repetition */

/** Choices offered to the musician for "how many times in one bar". */
export const HITS_PER_BAR_OPTIONS = [1, 2, 3, 4, 6, 8] as const;
/** Choices offered for one pad's own speed (its personal tempo multiplier). */
export const PAD_SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export interface PadPatternSettings {
  /** How many times the pad strikes inside one bar — 1..8. */
  hitsPerBar: number;
  /** This pad's own speed multiplier — 0.5..2. 1 = exactly the song tempo. */
  speed: number;
}

/** Clamps the musician's pad settings to values the app can really play. */
export function normalisePadSettings(settings: Partial<PadPatternSettings> | undefined): PadPatternSettings {
  const hits = Math.round(settings?.hitsPerBar ?? 1);
  const speed = settings?.speed ?? 1;
  return {
    hitsPerBar: Number.isFinite(hits) ? Math.max(1, Math.min(8, hits)) : 1,
    speed: Number.isFinite(speed) ? Math.max(0.5, Math.min(2, speed)) : 1,
  };
}

/**
 * The EXACT strike positions of one pad inside one bar, in seconds from
 * `at`. "Two times in one bar" puts the strikes at the start and the half —
 * `at + i * (barSeconds / speed / hitsPerBar)` — pure multiplication, full
 * floating precision, never rounded or snapped. A pad's speed stretches or
 * squeezes ITS OWN bar only; other pads and the song tempo are untouched.
 */
export function planPadHits(options: {
  at: number;
  barSeconds: number;
  hitsPerBar: number;
  speed: number;
}): number[] {
  const { hitsPerBar, speed } = normalisePadSettings(options);
  const at = exactPosition(options.at);
  const barSeconds = Number.isFinite(options.barSeconds) && options.barSeconds > 0 ? options.barSeconds : 2;
  const spacing = barSeconds / speed / hitsPerBar;
  const hits: number[] = [];
  for (let i = 0; i < hitsPerBar; i++) hits.push(at + i * spacing);
  return hits;
}

/**
 * How long one pasted pad-pattern clip lasts: its own (speed-scaled) bar, or
 * the last strike plus the hit's natural ring-out — whichever is longer.
 */
export function padPatternDuration(options: {
  barSeconds: number;
  hitsPerBar: number;
  speed: number;
  hitDurationSeconds: number;
}): number {
  const { hitsPerBar, speed } = normalisePadSettings(options);
  const barSeconds = Number.isFinite(options.barSeconds) && options.barSeconds > 0 ? options.barSeconds : 2;
  const hits = planPadHits({ at: 0, barSeconds, hitsPerBar, speed });
  const last = hits[hits.length - 1];
  const hitDuration = Number.isFinite(options.hitDurationSeconds) ? Math.max(0, options.hitDurationSeconds) : 0;
  return Math.max(barSeconds / speed, last + hitDuration);
}
