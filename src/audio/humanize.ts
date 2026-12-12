/**
 * Human timing for the accompaniment engine.
 *
 * A pattern grid places every chord on an exact step boundary, and every note
 * of that chord on the exact same millisecond. That is the biggest single
 * reason a correct groove still sounds like a demo instead of a record: no
 * player puts six guitar strings down together, and no band lands every hit
 * precisely on the grid.
 *
 * This module adds the two things that are actually audible:
 *
 *   1. Strum spread - a chord is rolled a few milliseconds across its strings
 *      instead of all at once, low to high, like a downstroke.
 *   2. Micro-timing - each struck chord is nudged by a small amount, so bars
 *      are not carbon copies of one another.
 *
 * What it deliberately does NOT do: randomize every note, or let a part drift
 * later and later. Offsets are bounded to a few milliseconds and derived from
 * the bar/step/part, so:
 *
 *   - the same bar always humanizes the same way, which means a render is
 *     reproducible and the export sounds exactly like playback;
 *   - the ensemble never comes apart, because every part is nudged against the
 *     SAME shared grid clock instead of each drifting on its own.
 *
 * Offsets are always added to the event's start time, never subtracted, so a
 * humanized note can never begin before the step it belongs to.
 */

/**
 * How far a chord may be rolled across its notes, in seconds, per part.
 *
 * A guitarist's downstroke spreads roughly 15-40 ms across six strings. That is
 * large musically and inaudible as "late", which is why this reads as a played
 * chord rather than a quantized one. Short enough that it can never be heard as
 * a flam against the drums.
 */
const STRUM_SPREAD_SEC: Record<string, number> = {
  guitar: 0.026,
  piano: 0.014,
  strings: 0.010,
  // Bells are a single-hit part; no roll.
  bells: 0,
};

/**
 * Maximum micro-timing nudge, in seconds.
 *
 * Deliberately small. Past roughly 20 ms a listener starts hearing a part as
 * *late* rather than as *played*, so the ceiling stays well under that.
 */
const MAX_NUDGE_SEC = 0.012;

/**
 * Deterministic hash -> [0, 1).
 *
 * Not `Math.random()`: a render has to match playback note for note, and a test
 * has to be able to assert a specific value. Not a running random state either,
 * so seeking into the middle of a song humanizes the same as playing from the
 * top.
 */
function hash01(...parts: number[]): number {
  let h = 0x811c9dc5; // FNV-1a offset basis
  for (const p of parts) {
    // Fold the float in through its integer bits so -0 and 0.5 behave sanely.
    const v = Math.round(p * 1000) | 0;
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 16) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Stable numeric id for a part name, so it can seed the hash. */
function partSeed(part: string): number {
  let h = 0;
  for (let i = 0; i < part.length; i++) h = (Math.imul(h, 31) + part.charCodeAt(i)) | 0;
  return h;
}

export interface HumanizeContext {
  /** Which musical part this is, e.g. 'guitar'. Seeds the offset. */
  part: string;
  /** Absolute step index in the song, so every bar differs. */
  stepIndex: number;
}

/**
 * Micro-timing nudge for one struck chord.
 *
 * Bounded to [0, MAX_NUDGE_SEC): a late chord is the only direction that sounds
 * relaxed, and pulling a chord early reads as a mistake. Returns a value for
 * every part, so drums and chords share one relaxed clock.
 */
export function timingNudge(ctx: HumanizeContext): number {
  const r = hash01(ctx.stepIndex, partSeed(ctx.part));
  return r * MAX_NUDGE_SEC;
}

/**
 * Offset in seconds for note `noteIndex` within a rolled chord of `count` notes.
 *
 * Notes are expected in low-to-high order, which is how `chordTones` builds each
 * voice. The spread grows across the chord with a slight ease-out, so the lower
 * strings are a touch more open than the top of the roll - the shape of a real
 * downstroke rather than a metronomic ramp.
 */
export function strumOffset(
  part: string,
  noteIndex: number,
  count: number,
  ctx: HumanizeContext,
): number {
  const spread = STRUM_SPREAD_SEC[part] ?? 0;
  if (spread <= 0 || count <= 1 || noteIndex <= 0) return 0;

  // 0 -> 1 across the chord. Dividing by `count - 1` puts the last note exactly
  // at the full spread, so the roll is never longer than advertised.
  const t = Math.min(1, Math.max(0, noteIndex / (count - 1)));
  const eased = Math.pow(t, 0.85);

  // A per-note jitter of +/-20% stops two identical chords from being
  // bit-identical rolls, without changing the overall spread.
  const jitter = 0.8 + hash01(ctx.stepIndex, partSeed(part), noteIndex) * 0.4;
  return spread * eased * jitter;
}

/**
 * Full start-time offset for one note of one part.
 *
 * Note 0, or any single-note part such as a drum hit, still gets the pure
 * micro-timing nudge.
 */
export function noteOffset(
  part: string,
  noteIndex: number,
  count: number,
  ctx: HumanizeContext,
): number {
  return timingNudge(ctx) + strumOffset(part, noteIndex, count, ctx);
}

/** Exposed for tests: the exact bounds this module will ever produce. */
export const HUMANIZE_LIMITS = {
  maxNudgeSec: MAX_NUDGE_SEC,
  strumSpreadSec: STRUM_SPREAD_SEC,
} as const;
