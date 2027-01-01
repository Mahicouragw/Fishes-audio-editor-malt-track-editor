/**
 * Tempo helpers shared by the song tempo and the custom rhythm tempo.
 *
 * BPM is kept as a whole number and always clamped, so a step button, a typed
 * value and a tap all agree on the same range.
 */
export const TEMPO_MIN = 40;
export const TEMPO_MAX = 220;
/** Tap tempo forgets the taps when the gap before the next tap is longer than this. */
export const TAP_RESET_MS = 2000;
/** Step sizes offered as buttons, in BPM (negative = slower). */
export const TEMPO_STEPS = [-5, -1, 1, 5] as const;

/** Clamps a BPM into [min, max] and rounds it to a whole number. */
export function clampTempo(value: number, min = TEMPO_MIN, max = TEMPO_MAX): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** The tempo after one step button press, always inside the range. */
export function stepTempo(current: number, delta: number, min = TEMPO_MIN, max = TEMPO_MAX): number {
  return clampTempo(clampTempo(current, min, max) + delta, min, max);
}

/**
 * One tap of tap-tempo. Returns the taps to keep and the BPM they give, or
 * null while there are not yet two taps in the same run.
 *
 * A run is broken only by a real pause (longer than TAP_RESET_MS). The old
 * code cleared the list on a fixed timer that kept running while the user was
 * still tapping, so anything slower than about 60 BPM kept resetting.
 */
export function registerTap(
  taps: number[],
  now: number,
  options: { resetMs?: number; min?: number; max?: number } = {},
): { taps: number[]; bpm: number | null } {
  const resetMs = options.resetMs ?? TAP_RESET_MS;
  const min = options.min ?? TEMPO_MIN;
  const max = options.max ?? TEMPO_MAX;
  const last = taps[taps.length - 1];
  const run = last !== undefined && now - last > resetMs ? [] : taps;
  const kept = [...run, now].slice(-4);
  if (kept.length < 2) return { taps: kept, bpm: null };
  const intervals = kept.slice(1).map((t, i) => t - kept[i]);
  const average = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  if (!(average > 0)) return { taps: kept, bpm: null };
  const bpm = Math.round(60000 / average);
  return { taps: kept, bpm: bpm >= min && bpm <= max ? bpm : null };
}
