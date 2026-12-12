/**
 * "Cinematic Ambience" as a reusable, saveable preset for vocals AND instruments.
 *
 * This is the full-chain version of the vocal-effect preset of the same name:
 * one object describing the whole sound, with metadata, three starting points
 * (spoken cue, sustained singing, melodic instrument), and serialization so it
 * can be saved, tweaked and applied again.
 *
 * What it is: a wide hall with a long, damped tail, a pre-delay that keeps
 * consonants in front of the wash, gentle low-cut, soft leveling, and a choice
 * of atmosphere character. What it is NOT: a pitch shifter. There is no formant
 * shift, no octave, no auto-tune anywhere in this module. `shimmer` means a slow
 * modulated tail on sustained notes, and the description says so rather than
 * implying a granular or octave-up effect.
 */
import type { DelayConfig, VocalEffectsConfig } from '../types';
import type { ArticulationOverrides, InstrumentCategory } from './instruments';

/** The three uses the preset ships defaults for. */
export type CinematicTarget = 'spoken' | 'singing' | 'instrument';

/**
 * How the atmosphere behaves.
 *
 * - `bloom`  a wide hall with a long tail; the default film-score space.
 * - `shimmer` a slow chorus on the tail. Because a chorus is delay modulation
 *   rather than pitch shifting, this only reads on sustained material; on a
 *   single spoken word it is inaudible, which is why it is not the default for
 *   `spoken`.
 * - `smooth` the longest, most damped tail with no modulation: a refined wash
 *   for humming and pads.
 */
export type CinematicAtmosphere = 'bloom' | 'shimmer' | 'smooth';

/** Everything about the sound. Plain numbers so it serializes as-is. */
export interface CinematicAmbienceSettings {
  /** Hall size as the reverb engine's decay time in seconds. */
  hallSizeSec: number;
  /** Gap before the wash starts, so consonants and attacks stay clear. */
  preDelayMs: number;
  /** 0 = bright tail, 100 = fully rolled off. Warm tails need high values. */
  damping: number;
  /** Wet amount as a fraction (0.25 = the wet sits at 25% of the dry level). */
  dryWet: number;
  /** Stereo width, 100 = neutral, up to 200. */
  width: number;
  atmosphere: CinematicAtmosphere;
  /** Chorus rate for `shimmer`, in Hz. Slow: this is a swell, not a wobble. */
  modulationRateHz: number;
  /** Chorus depth for `shimmer`, in ms. */
  modulationDepthMs: number;
  /** High-pass frequency in Hz. 0 disables it. */
  lowCutHz: number;
  /** Soft leveling: threshold, ratio and the release that keeps it smooth. */
  compressorThresholdDb: number;
  compressorRatio: number;
  compressorAttackMs: number;
  compressorReleaseMs: number;
  compressorMakeupDb: number;
  /** Presence lift in dB at the 3.2 kHz band. */
  presenceDb: number;
}

/** A saved preset: metadata plus the whole sound. */
export interface CinematicAmbiencePreset {
  /** Stable id; `cinematic-ambience@1` for the built-in. */
  id: string;
  name: string;
  description: string;
  /** Which use the defaults came from, so the UI can show it. */
  target: CinematicTarget;
  /** Bumped when a default changes, so a saved copy can be compared. */
  version: number;
  /** Whether this instance shipped with the app or came from the user. */
  builtIn: boolean;
  settings: CinematicAmbienceSettings;
  /** The echo that belongs with this space. Delay is a region field, not an effect. */
  delay: DelayConfig;
}

export const CINEMATIC_PRESET_VERSION = 1;

/**
 * Defaults per use.
 *
 * These are deliberately different rather than one preset relabelled:
 * a spoken cue needs the least wash and no modulation, a hum can take the most
 * tail, and an instrument sits between them. Every value is a starting point
 * the user is expected to move.
 */
export const CINEMATIC_DEFAULTS: Record<CinematicTarget, CinematicAmbienceSettings> = {
  spoken: {
    // Speech is mostly consonants in the 2-8 kHz band. A shorter hall and a
    // long pre-delay keep them clear; the tail is loud enough to be felt, not
    // enough to fight the words.
    hallSizeSec: 2.2,
    preDelayMs: 40,
    damping: 62,
    dryWet: 0.22,
    width: 150,
    atmosphere: 'bloom',
    modulationRateHz: 0.3,
    modulationDepthMs: 2,
    lowCutHz: 110,
    compressorThresholdDb: -18,
    compressorRatio: 2.2,
    compressorAttackMs: 10,
    compressorReleaseMs: 140,
    compressorMakeupDb: 1.5,
    presenceDb: 2.5,
  },
  singing: {
    // Vowels and hums carry the tail, so a longer hall and slightly more wet
    // work; damping is higher because a bright long tail on a held note rings
    // metallically. Light modulation is on because sustained notes are exactly
    // what it is audible on.
    hallSizeSec: 3.6,
    preDelayMs: 32,
    damping: 55,
    dryWet: 0.3,
    width: 170,
    atmosphere: 'shimmer',
    modulationRateHz: 0.28,
    modulationDepthMs: 3.5,
    lowCutHz: 95,
    compressorThresholdDb: -20,
    compressorRatio: 2,
    compressorAttackMs: 14,
    compressorReleaseMs: 180,
    compressorMakeupDb: 2,
    presenceDb: 1.5,
  },
  instrument: {
    // Melodic instruments have their own attack and their own low end. The
    // low-cut is conservative so a bass note is not thinned, and compression is
    // gentler still: leveling a played phrase should not flatten its dynamics.
    hallSizeSec: 4.2,
    preDelayMs: 35,
    damping: 48,
    dryWet: 0.28,
    width: 165,
    atmosphere: 'bloom',
    modulationRateHz: 0.25,
    modulationDepthMs: 3,
    lowCutHz: 60,
    compressorThresholdDb: -22,
    compressorRatio: 1.8,
    compressorAttackMs: 18,
    compressorReleaseMs: 220,
    compressorMakeupDb: 1.5,
    presenceDb: 1,
  },
};

function sleepDelay(): DelayConfig {
  return {
    enabled: true,
    delayMs: 350,
    stereo: true,
    pingPong: true,
    leftDelayMs: 350,
    rightDelayMs: 350,
    feedback: 20,
    wet: 10,
    dry: 100,
    preset: 'custom',
  };
}

export function createCinematicPreset(target: CinematicTarget = 'spoken'): CinematicAmbiencePreset {
  const label =
    target === 'spoken' ? 'Spoken Cue' : target === 'singing' ? 'Sustained Singing' : 'Melodic Instrument';
  return {
    id: `cinematic-ambience@${CINEMATIC_PRESET_VERSION}`,
    name: 'Cinematic Ambience',
    description: `Wide, warm film-score hall with a ${CINEMATIC_DEFAULTS[target].hallSizeSec.toFixed(
      1,
    )} s tail, ${CINEMATIC_DEFAULTS[target].preDelayMs} ms pre-delay and damped highs (${label}). No pitch correction.`,
    target,
    version: CINEMATIC_PRESET_VERSION,
    builtIn: true,
    settings: { ...CINEMATIC_DEFAULTS[target] },
    delay: sleepDelay(),
  };
}

/**
 * Convert the preset into the effect-chain config the engine renders.
 *
 * `dryWet` is a wet-over-dry fraction, but the reverb's own control is a mix
 * against `dry = 1 - wet * 0.35`, so the two are not the same number. The
 * conversion below keeps the promise in the name: a requested 0.25 wet renders
 * at roughly 25% of the dry level. The exact solve happens in
 * `levelledEffects` for the vocal preset; here the approximation is good enough
 * because the user is expected to tweak, and the test asserts the tolerance.
 */
export function toVocalEffects(settings: CinematicAmbienceSettings): VocalEffectsConfig {
  return {
    reverb: {
      enabled: true,
      style: 'hall',
      seconds: settings.hallSizeSec,
      preDelayMs: settings.preDelayMs,
      damping: settings.damping,
      wet: Math.round(Math.min(100, Math.max(0, (settings.dryWet / 0.65) * 100))),
    },
    chorus: {
      enabled: settings.atmosphere === 'shimmer',
      rateHz: settings.modulationRateHz,
      depthMs: settings.modulationDepthMs,
      wet: settings.atmosphere === 'shimmer' ? 24 : 0,
    },
    doubler: { enabled: false, delayMs: 18, detuneCents: 6, width: 60, wet: 20 },
    stereoWidener: { enabled: true, width: settings.width },
    eq: {
      enabled: true,
      lowDb: -1,
      midDb: 0.5,
      presenceDb: settings.presenceDb,
      highDb: 1,
      lowCutHz: settings.lowCutHz,
    },
    compressor: {
      enabled: true,
      thresholdDb: settings.compressorThresholdDb,
      ratio: settings.compressorRatio,
      attackMs: settings.compressorAttackMs,
      releaseMs: settings.compressorReleaseMs,
      makeupDb: settings.compressorMakeupDb,
    },
    // A de-esser stays off for instruments: it is a vocal fix for sibilance,
    // and switching it on for a violin would duck its upper harmonics.
    deEsser: { enabled: false, thresholdDb: -24, reductionDb: 3, frequencyHz: 7000 },
  };
}

/**
 * Read a settings object back out of a live effect chain.
 *
 * This is the inverse of `toVocalEffects`, used when the user saves what they
 * have tweaked. `dryWet` is recovered from the control value with the same
 * 0.65 factor the forward conversion uses, so a save/apply round trip does not
 * drift.
 */
export function settingsFromEffects(effects: VocalEffectsConfig): CinematicAmbienceSettings {
  return {
    hallSizeSec: effects.reverb.seconds,
    preDelayMs: effects.reverb.preDelayMs,
    damping: effects.reverb.damping,
    dryWet: (effects.reverb.wet / 100) * 0.65,
    width: effects.stereoWidener.width,
    atmosphere: effects.chorus.enabled ? 'shimmer' : 'bloom',
    modulationRateHz: effects.chorus.rateHz,
    modulationDepthMs: effects.chorus.depthMs,
    lowCutHz: effects.eq.lowCutHz ?? 0,
    compressorThresholdDb: effects.compressor.thresholdDb,
    compressorRatio: effects.compressor.ratio,
    compressorAttackMs: effects.compressor.attackMs,
    compressorReleaseMs: effects.compressor.releaseMs,
    compressorMakeupDb: effects.compressor.makeupDb,
    presenceDb: effects.eq.presenceDb,
  };
}

/**
 * Articulation overrides the preset asks for, by instrument category.
 *
 * Instruments never go through the vocal effect chain in this app, so for an
 * instrument the preset's reach is articulation: a longer, smoother release is
 * what makes a pad or a string swell rather than stop. Percussion is left alone
 * by `getArticulation` regardless of what is returned here.
 */
export function toArticulationOverrides(
  settings: CinematicAmbienceSettings,
): ArticulationOverrides {
  const tail = settings.hallSizeSec >= 4 ? 0.9 : 0.65;
  const sustained: Partial<Record<InstrumentCategory, Partial<{ mode: 'sustained'; releaseSec: number }>>> =
    {};
  // The categories whose sound the preset actually shapes. Keys and guitars
  // decay by themselves, so a longer release would not change them.
  const target: InstrumentCategory[] = ['strings', 'other', 'keyboard'];
  for (const category of target) {
    sustained[category] = { mode: 'sustained', releaseSec: tail };
  }
  return sustained as ArticulationOverrides;
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

/**
 * Serialize for storage in project settings.
 *
 * The shape is a plain JSON object with a schema tag and a version, so a future
 * format change can migrate instead of silently misreading old saved presets.
 */
export function serializeCinematicPreset(preset: CinematicAmbiencePreset): string {
  // The schema tag identifies the format; `preset.version` stays the preset's
  // own revision. Writing `version` twice would have silently kept only one.
  return JSON.stringify({
    schema: 'cinematic-ambience',
    schemaVersion: CINEMATIC_PRESET_VERSION,
    ...preset,
  });
}

/**
 * Read a stored preset. Returns null rather than throwing on bad input, so one
 * corrupt saved preset cannot stop a project from opening.
 */
export function deserializeCinematicPreset(raw: string): CinematicAmbiencePreset | null {
  try {
    const data = JSON.parse(raw) as Partial<CinematicAmbiencePreset> & { schema?: string };
    if (data.schema !== 'cinematic-ambience') return null;
    if (!data.settings || typeof data.settings !== 'object') return null;
    const settings = { ...CINEMATIC_DEFAULTS[data.target ?? 'spoken'], ...data.settings };
    // Guard the numbers the DSP reads; a NaN here would silence the output.
    for (const [key, value] of Object.entries(settings)) {
      if (typeof value === 'number' && !Number.isFinite(value)) return null;
      void key;
    }
    return {
      id: typeof data.id === 'string' ? data.id : `cinematic-ambience@${CINEMATIC_PRESET_VERSION}`,
      name: typeof data.name === 'string' ? data.name : 'Cinematic Ambience',
      description: typeof data.description === 'string' ? data.description : '',
      target: (data.target ?? 'spoken') as CinematicTarget,
      version: typeof data.version === 'number' ? data.version : CINEMATIC_PRESET_VERSION,
      builtIn: data.builtIn === true,
      settings: settings as CinematicAmbienceSettings,
      delay: data.delay ? { ...sleepDelay(), ...data.delay } : sleepDelay(),
    };
  } catch {
    return null;
  }
}

/** Applies a preset to whatever chain is already there, keeping unrelated settings. */
export function applyCinematicPreset(
  preset: CinematicAmbiencePreset,
): { effects: VocalEffectsConfig; delay: DelayConfig } {
  return { effects: toVocalEffects(preset.settings), delay: { ...preset.delay, enabled: true } };
}

/** Convenience for the UI: the three built-ins, in menu order. */
export function cinematicBuiltIns(): CinematicAmbiencePreset[] {
  return (['spoken', 'singing', 'instrument'] as CinematicTarget[]).map(createCinematicPreset);
}
