import type { RangeEffect } from '../types';
import { makeId } from '../types';

/**
 * One-tap voice polish: the "truck-wali noise is louder than my voice" fix.
 *
 * The chain is deliberately gentle, because the singing IS the song and must
 * survive intact:
 *
 * 1. `noiseReduction` at −45 dB — the spectral (Ephraim–Malah) reducer with a
 *    soft floor, tuned a little stronger than the default so traffic, fans and
 *    room hiss drop under the voice without the vocal being carved out.
 * 2. `eq` clarity curve — low shelf −2 dB takes the truck rumble and mud off,
 *    mid +2 dB lifts the voice's presence band, high +2 dB opens the air so
 *    words and consonants read clearly ("speech clarity, dialogue clarity").
 *
 * Both are non-destructive RangeEffect entries on the CLIP, so live playback
 * and export run the exact same chain — the polished sound is what you hear.
 */
export const VOICE_POLISH_NOISE_THRESHOLD_DB = -45;
export const VOICE_POLISH_EQ = { eqLow: -2, eqMid: 2, eqHigh: 2 } as const;

export function voicePolishEffects(durationSeconds: number): RangeEffect[] {
  return [
    {
      id: makeId('effect'),
      type: 'noiseReduction',
      start: 0,
      end: durationSeconds,
      params: { noiseThresholdDb: VOICE_POLISH_NOISE_THRESHOLD_DB },
      enabled: true,
    },
    {
      id: makeId('effect'),
      type: 'eq',
      start: 0,
      end: durationSeconds,
      params: { ...VOICE_POLISH_EQ },
      enabled: true,
    },
  ];
}

/**
 * Apply the polish to one clip's effect list: any existing noiseReduction or
 * eq entries are REPLACED (polish is the clean slate), every other effect
 * (pitch, harmony, reverb, echo…) is left exactly as it was.
 */
export function applyVoicePolishToEffects(existing: RangeEffect[], durationSeconds: number): RangeEffect[] {
  return [
    ...existing.filter((e) => e.type !== 'noiseReduction' && e.type !== 'eq'),
    ...voicePolishEffects(durationSeconds),
  ];
}
