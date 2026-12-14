/**
 * Time signatures as something the engine can count in, not a label on a
 * dropdown.
 *
 * Every accompaniment pattern in this app is a row of STEPS. Until now the row
 * was always 16 steps long and a step was always a sixteenth note, so the
 * "Time Signature" control in the studio changed a string and nothing else:
 * every style, labelled or not, was 4/4. This module owns the arithmetic that
 * turns a signature into a step count and a step in seconds, so a 5/8 pattern
 * and a 4/4 pattern can live in the same engine.
 *
 * Two kinds of signature, because they count differently:
 *
 * - Simple metres (4/4, 3/4, 2/4, 5/4, 7/4, 3/8, 6/8…). The beat is the
 *   denominator note, so the bar is `beats` of them. Resolution is fixed at
 *   sixteenth notes — four steps per beat in x/4, two per beat in x/8.
 * - Additive metres written as a sum (3+2+3/8, 3+3+2/8, 2+2+3/8…). These are
 *   how a 5/8 or an 8/8 is actually felt: a group of three and a group of two
 *   is a different groove from two then three, even though both are five
 *   eighth notes long. The grouping decides where the accents go, so it is
 *   stored, not discarded.
 */

/** A signature the engine can play. */
export interface Meter {
  /** Canonical id, e.g. '4/4', '5/8', '3+2+3/8'. */
  id: string;
  /** Beats per bar as counted by the player (for '3+2+3/8' this is 3 groups). */
  beats: number;
  /** Note value that gets the beat: 4 for a quarter, 8 for an eighth. */
  unit: 4 | 8;
  /** Group lengths in beats for additive metres; empty for simple ones. */
  groups: number[];
  /** Steps in one bar (sixteenth-note grid). Always a whole number. */
  steps: number;
  /** How the bar is counted, for display: '4/4', '5/8 (3+2)'. */
  label: string;
}

const SIMPLE: ReadonlyArray<[number, 4 | 8]> = [
  [2, 4], [3, 4], [4, 4], [5, 4], [6, 4], [7, 4],
  [3, 8], [4, 8], [5, 8], [6, 8], [7, 8], [9, 8], [12, 8],
];

/** The groups a player would actually feel for each additive metre. */
const ADDITIVE: ReadonlyArray<{ beats: number; unit: 4 | 8; groups: number[] }> = [
  { beats: 5, unit: 8, groups: [3, 2] },
  { beats: 5, unit: 8, groups: [2, 3] },
  { beats: 7, unit: 8, groups: [2, 2, 3] },
  { beats: 7, unit: 8, groups: [3, 2, 2] },
  { beats: 8, unit: 8, groups: [3, 3, 2] },
  { beats: 8, unit: 8, groups: [3, 2, 3] },
  { beats: 8, unit: 8, groups: [2, 3, 3] },
  { beats: 9, unit: 8, groups: [2, 2, 2, 3] },
  { beats: 10, unit: 8, groups: [3, 3, 2, 2] },
  { beats: 11, unit: 8, groups: [3, 3, 3, 2] },
  { beats: 5, unit: 4, groups: [3, 2] },
  { beats: 7, unit: 4, groups: [4, 3] },
];

/**
 * Steps per bar for a bar of `beats` in a signature of note value `unit`.
 *
 * A sixteenth is a quarter of a quarter note. In x/4 metres a beat is that
 * quarter, so four steps. In x/8 metres a beat is an eighth — half a quarter —
 * so two. A bar therefore always lands on a whole sixteenth, which is what
 * keeps a pattern grid and a bar length in agreement.
 */
export function stepsForMeter(beats: number, unit: 4 | 8): number {
  if (!Number.isFinite(beats) || beats <= 0) throw new RangeError(`bad beat count: ${beats}`);
  if (unit !== 4 && unit !== 8) throw new RangeError(`bad note value: ${unit}`);
  const steps = (beats * 16) / unit;
  if (!Number.isInteger(steps)) {
    // 1/16 would give one step; 3/16 would give 0.75 — the grid cannot show it.
    throw new RangeError(`${beats}/${unit} is not expressible on a sixteenth grid`);
  }
  return steps;
}

function makeMeter(beats: number, unit: 4 | 8, groups: number[]): Meter {
  const steps = stepsForMeter(beats, unit);
  const id = groups.length > 0 ? `${groups.join('+')}/${unit}` : `${beats}/${unit}`;
  const label = groups.length > 0 ? `${beats}/${unit} (${groups.join('+')})` : `${beats}/${unit}`;
  return { id, beats, unit, groups: [...groups], steps, label };
}

/** Every signature the studio offers, simple first, then the additive ones. */
export const METERS: readonly Meter[] = [
  ...SIMPLE.map(([beats, unit]) => makeMeter(beats, unit, [])),
  ...ADDITIVE.map(({ beats, unit, groups }) => makeMeter(beats, unit, groups)),
];

const BY_ID = new Map<string, Meter>(METERS.map((m) => [m.id, m]));

/** 4/4 — what every style played before metres were real, and the fallback. */
export const DEFAULT_METER: Meter = BY_ID.get('4/4')!;

/**
 * Look up a signature by id. Accepts the plain form ('5/8') as a shorthand for
 * the commonest grouping, so a stored setting of '5/8' keeps working even if
 * the picker later shows the grouped id.
 */
export function meterById(id: string | null | undefined): Meter {
  if (!id) return DEFAULT_METER;
  const exact = BY_ID.get(id);
  if (exact) return exact;
  const first = METERS.find((m) => m.id.split('/')[0] === id.split('/')[0] && m.unit === Number(id.split('/')[1]));
  return first ?? DEFAULT_METER;
}

/** True when `id` names a signature the engine can play. */
export function isKnownMeter(id: string | null | undefined): boolean {
  if (!id) return false;
  if (BY_ID.has(id)) return true;
  return METERS.some((m) => m.id.split('/')[0] === id.split('/')[0] && m.unit === Number(id.split('/')[1]));
}

/** Bar length in seconds for a tempo and a metre. */
export function barSeconds(meter: Meter, tempo: number): number {
  if (!(tempo > 0)) throw new RangeError(`bad tempo: ${tempo}`);
  // BPM always counts QUARTER notes, whatever the bar is written in — that is
  // what a musician's metronome means. So the bar's length in quarters is
  // beats * (4/unit): a 6/8 bar is six eighths = three quarters = 1.5s at
  // 120bpm, not 6s. (Multiplying by unit/4 instead inverts it and makes every
  // x/8 metre play at double length; the test that measures the bar caught
  // exactly that.)
  return (meter.beats * 60) / tempo * (4 / meter.unit);
}

/** Length of one step (sixteenth note) in seconds. */
export function stepSeconds(meter: Meter, tempo: number): number {
  return barSeconds(meter, tempo) / meter.steps;
}

/**
 * How many steps into the bar a group starts, so an accent can be placed on the
 * group boundary rather than on a fixed beat. For 3+2/8 that is steps 0 and 6.
 */
export function groupStarts(meter: Meter): number[] {
  if (meter.groups.length === 0) return [0];
  const perBeat = 16 / meter.unit;
  const out: number[] = [];
  let at = 0;
  for (const g of meter.groups) {
    out.push(at);
    at += g * perBeat;
  }
  return out;
}

/**
 * Re-lay a 16-step 4/4 pattern onto a bar of a different length.
 *
 * A style's pattern was written as one 4/4 bar. Played under another metre it
 * still has to make rhythmic sense: the simplest honest answer is to keep each
 * event at the same FRACTION of the bar, which stretches a 3/4 figure across
 * 5/8 rather than chopping its last event off. For metres with more steps than
 * the pattern the spare steps stay empty, so nothing is invented.
 */
export function fitPatternToSteps<T>(steps: readonly T[], barSteps: number): T[] {
  const empty = (): T => ({} as T);
  if (barSteps <= 0) return [];
  const out: T[] = Array.from({ length: barSteps }, empty);
  if (steps.length === 0) return out;
  for (let i = 0; i < steps.length; i++) {
    const target = Math.round((i * barSteps) / steps.length) % barSteps;
    out[target] = steps[i];
  }
  return out;
}
