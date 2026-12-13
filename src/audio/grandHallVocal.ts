/**
 * "Grand Hall Vocal" - a complete lead-vocal chain for a large hall.
 *
 * The problem this preset exists to solve: raising pre-delay on a small reverb
 * does not make the space bigger, it only moves a small room later. A convincing
 * grand hall needs all four of these at once:
 *
 *   1. a genuinely large reverb SIZE (long reflection times, not just long
 *      decay), with wide stereo decorrelation;
 *   2. a long but smoothly damped tail, so it decays instead of ringing;
 *   3. the low end removed BEFORE the tail, so the hall never gets boomy;
 *   4. a mostly-dry mix (20-30% wet) so the vocal stays upfront. A big hall at
 *      50% wet sounds distant and muddy no matter how good the tail is.
 *
 * Pre-delay is part of it, but it is the smallest part: it keeps consonants out
 * of the wash. The size and the dry/wet balance do the real work.
 *
 * Order of the chain matters and is fixed here:
 *
 *   EQ (low-cut, presence) -> de-esser -> compressor -> widener -> reverb
 *
 * De-essing BEFORE compression: a compressor turns up on a hard "s", so
 * de-essing afterwards would have to duck it back down again. Low-cut before the
 * compressor also stops a boomy low end from triggering gain reduction on
 * material that does not need it.
 */

import type { VocalEffectsConfig } from '../types';

export const GRAND_HALL_VOCAL_ID = 'grand-hall-vocal';

export const GRAND_HALL_VOCAL_VERSION = 1;

/**
 * Defaults chosen as a set, not one at a time.
 *
 * Every number below is a deliberate trade-off and they only work together:
 * a 4.6 s hall at 26% wet is a large space that still leaves the voice on top;
 * the same hall at 55% wet would be unusable as a lead vocal.
 */
export const GRAND_HALL_VOCAL_DEFAULTS: VocalEffectsConfig = {
  reverb: {
    enabled: true,
    style: 'hall',
    // A long tail, but under the 8 s cap and rendered with damping so it blooms
    // and fades rather than sitting as a wash.
    seconds: 4.6,
    preDelayMs: 40,
    // Moderate damping: a hall with no damping is metallic, and damping at 80+
    // makes the tail a muffled thud. 58 keeps air in it.
    damping: 58,
    wet: 26,
    // The important one: 88 out of 100. The comb network's reflection times
    // scale to roughly 2.5x the base room, so the first reflections arrive
    // around 80-125 ms - unmistakably a hall, and impossible to get from
    // pre-delay alone.
    size: 88,
    // 130 Hz: keeps the tail away from the fundamental of most singing voices
    // while leaving the low end of the dry signal completely untouched.
    lowCutHz: 130,
  },
  eq: {
    enabled: true,
    // Rumble and proximity boom out of the way before anything else.
    lowCutHz: 105,
    lowDb: -1.5,
    midDb: 0,
    // A little presence so the voice survives the wet mix.
    presenceDb: 2.2,
    highDb: 0.6,
  },
  deEsser: {
    enabled: true,
    // Centred in the sibilance band. 7 kHz is where "s" actually lives; the old
    // mapping split at 5 kHz for this setting and dulled the voice.
    frequencyHz: 7000,
    thresholdDb: -26,
    reductionDb: 6,
  },
  compressor: {
    enabled: true,
    // Gentle leveling, not pumping: 3:1 with a slow-ish release rides a verse
    // and chorus together without flattening the performance.
    thresholdDb: -22,
    ratio: 3,
    attackMs: 12,
    releaseMs: 180,
    makeupDb: 3,
  },
  stereoWidener: {
    enabled: true,
    // 128%: wide, but not so wide that the centre image collapses. The reverb
    // must not be given more width than this or the lead vocal smears.
    width: 128,
  },
  chorus: {
    // Off. A shimmer is a lovely effect and wrong for a lead vocal in a hall:
    // it detunes the fundamental and fights the pitch.
    enabled: false,
    rateHz: 0.6,
    depthMs: 3,
    wet: 0,
  },
  doubler: {
    enabled: false,
    delayMs: 22,
    detuneCents: 9,
    width: 40,
    wet: 0,
  },
};

/** A named preset, in the shape the settings and the UI both use. */
export interface GrandHallVocalPreset {
  id: string;
  name: string;
  description: string;
  version: number;
  builtIn: boolean;
  effects: VocalEffectsConfig;
}

export function createGrandHallVocalPreset(): GrandHallVocalPreset {
  return {
    id: GRAND_HALL_VOCAL_ID,
    name: 'Grand Hall Vocal',
    description:
      'Lead vocal in a large hall: even dynamics, tamed sibilance, a wide 4.6 s tail and a dry-forward 26% mix so the voice stays upfront.',
    version: GRAND_HALL_VOCAL_VERSION,
    builtIn: true,
    // Deep-copied so applying the preset can never mutate the defaults.
    effects: cloneEffects(GRAND_HALL_VOCAL_DEFAULTS),
  };
}

function cloneEffects(e: VocalEffectsConfig): VocalEffectsConfig {
  return {
    reverb: { ...e.reverb },
    eq: { ...e.eq },
    deEsser: { ...e.deEsser },
    compressor: { ...e.compressor },
    stereoWidener: { ...e.stereoWidener },
    chorus: { ...e.chorus },
    doubler: { ...e.doubler },
  };
}

/**
 * Fill in a loaded preset so a project saved by an older version still has
 * every field. Missing keys come from the defaults, never from zero: a missing
 * `size` must mean "grand hall", not "no hall".
 */
export function normalizeGrandHallPreset(input: Partial<VocalEffectsConfig>): VocalEffectsConfig {
  const base = cloneEffects(GRAND_HALL_VOCAL_DEFAULTS);
  return {
    reverb: { ...base.reverb, ...(input.reverb ?? {}) },
    eq: { ...base.eq, ...(input.eq ?? {}) },
    deEsser: { ...base.deEsser, ...(input.deEsser ?? {}) },
    compressor: { ...base.compressor, ...(input.compressor ?? {}) },
    stereoWidener: { ...base.stereoWidener, ...(input.stereoWidener ?? {}) },
    chorus: { ...base.chorus, ...(input.chorus ?? {}) },
    doubler: { ...base.doubler, ...(input.doubler ?? {}) },
  };
}
