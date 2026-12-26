import {
  makeId,
  type AutomationPreset,
  type AutomationRegion,
  type AutoPitchConfig,
  type AutoPitchPresetId,
  type DelayConfig,
  type DelayPresetId,
  type HarmonyAutomationConfig,
  type HarmonyVoiceConfig,
  type MusicalKey,
  type PanAutomationConfig,
  type VocalEffectsConfig,
} from '../types';
import { audioData } from './dsp';
import { levelledEffects } from './vocalAutomation';
export {
  applyCinematicPreset,
  createCinematicPreset,
  settingsFromEffects,
  type CinematicAmbiencePreset,
} from './cinematicPreset';

export const MUSICAL_KEYS: MusicalKey[] = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function defaultAutoPitchConfig(): AutoPitchConfig {
  return {
    enabled: false,
    key: 'C',
    scale: 'major',
    strength: 45,
    speed: 45,
    retuneSpeedMs: 80,
    humanize: 70,
    preserveFormants: true,
    preset: 'natural',
  };
}

export function defaultHarmonyConfig(): HarmonyAutomationConfig {
  return {
    enabled: false,
    leadVolume: 100,
    leadPan: 0,
    preserveLead: true,
    preserveFormants: true,
    voices: [],
  };
}

export function defaultPanConfig(): PanAutomationConfig {
  return {
    enabled: false,
    mode: 'static',
    startPan: 0,
    endPan: 0,
    transitionMs: 40,
  };
}

export function defaultDelayConfig(): DelayConfig {
  return {
    enabled: false,
    delayMs: 320,
    stereo: false,
    leftDelayMs: 280,
    rightDelayMs: 420,
    feedback: 40,
    wet: 50,
    dry: 100,
    preset: 'stereo-echo',
  };
}

export function defaultVocalEffectsConfig(): VocalEffectsConfig {
  return {
    reverb: {
      enabled: false,
      style: 'hall',
      seconds: 2.2,
      preDelayMs: 20,
      damping: 40,
      wet: 28,
    },
    chorus: {
      enabled: false,
      rateHz: 1.1,
      depthMs: 5,
      wet: 35,
    },
    doubler: {
      enabled: false,
      delayMs: 22,
      detuneCents: 8,
      width: 75,
      wet: 40,
    },
    stereoWidener: {
      enabled: false,
      width: 140,
    },
    eq: {
      enabled: false,
      lowDb: 0,
      midDb: 0,
      presenceDb: 0,
      highDb: 0,
    },
    compressor: {
      enabled: false,
      thresholdDb: -18,
      ratio: 3,
      attackMs: 12,
      releaseMs: 140,
      makeupDb: 3,
    },
    deEsser: {
      enabled: false,
      thresholdDb: -22,
      reductionDb: 6,
      frequencyHz: 6500,
    },
  };
}

export function makeHarmonyVoice(partial: Partial<HarmonyVoiceConfig> & { semitones: number }): HarmonyVoiceConfig {
  const semiLabel = partial.semitones === 0
    ? 'Unison (0)'
    : `${partial.semitones > 0 ? '+' : ''}${partial.semitones} st`;
  return {
    id: partial.id ?? makeId('hvoice'),
    name: partial.name ?? `Harmony ${semiLabel}`,
    enabled: partial.enabled ?? true,
    semitones: partial.semitones,
    delayMs: partial.delayMs ?? 25,
    volume: partial.volume ?? 40,
    pan: partial.pan ?? 0,
    detuneCents: partial.detuneCents ?? 0,
  };
}

/**
 * Harmony Preset A:
 * - Lead: 30%
 * - Voice 1: +4 semitones, 49 ms delay, 40% volume, Left
 * - Voice 2: +7 semitones, 33 ms delay, 30% volume, Right
 */
export function harmonyPresetA(): HarmonyAutomationConfig {
  return {
    enabled: true,
    leadVolume: 30,
    leadPan: 0,
    preserveLead: true,
    preserveFormants: true,
    voices: [
      makeHarmonyVoice({ name: 'Voice 1 (+4 Major 3rd)', semitones: 4, delayMs: 49, volume: 40, pan: -70, detuneCents: -4 }),
      makeHarmonyVoice({ name: 'Voice 2 (+7 Perfect 5th)', semitones: 7, delayMs: 33, volume: 30, pan: 70, detuneCents: 4 }),
    ],
  };
}

/**
 * Harmony Preset B:
 * - Voice 1: 0 semitones, 0 ms delay
 * - Voice 2: +3 semitones, 23 ms delay
 * - Voice 3: +7 semitones, 19 ms delay
 */
export function harmonyPresetB(): HarmonyAutomationConfig {
  return {
    enabled: true,
    leadVolume: 100,
    leadPan: 0,
    preserveLead: true,
    preserveFormants: true,
    voices: [
      makeHarmonyVoice({ name: 'Voice 1 (Unison 0 st)', semitones: 0, delayMs: 0, volume: 45, pan: 0, detuneCents: 0 }),
      makeHarmonyVoice({ name: 'Voice 2 (+3 Minor 3rd)', semitones: 3, delayMs: 23, volume: 40, pan: -65, detuneCents: -5 }),
      makeHarmonyVoice({ name: 'Voice 3 (+7 Perfect 5th)', semitones: 7, delayMs: 19, volume: 35, pan: 65, detuneCents: 5 }),
    ],
  };
}

/**
 * Left/Right double-track: the SAME voice, twice, one hard left and one hard
 * right, each with its own delay in milliseconds.
 *
 * This is the "keep one voice left and the other right, with adjustable
 * milliseconds" request. It is deliberately NOT a harmony in pitch: both voices
 * are the lead at 0 semitones, micro-detuned so they cannot comb-filter. The
 * width comes from the two delays and the two pans, which is how a real double
 * track is made - and because the delay lives on the voice, each side can be
 * moved independently (one at 12 ms, the other at 27 ms, say).
 *
 * Why it is not phase-coherent with itself: a 0 ms copy on one side and a 25 ms
 * copy on the other is the classic Haas trick. Both stay mono sources, so they
 * never collapse when summed to mono, which a hard-panned stereo-widened voice
 * does.
 */
export function harmonyPresetDoubleTrack(): HarmonyAutomationConfig {
  return {
    enabled: true,
    leadVolume: 100,
    leadPan: 0,
    preserveLead: true,
    preserveFormants: true,
    voices: [
      makeHarmonyVoice({ name: 'Left double', semitones: 0, delayMs: 12, volume: 55, pan: -100, detuneCents: -3 }),
      makeHarmonyVoice({ name: 'Right double', semitones: 0, delayMs: 27, volume: 55, pan: 100, detuneCents: 3 }),
    ],
  };
}

/**
 * Octave up: the singer's own voice an octave higher, formants preserved.
 *
 * +12 is the top of the semitone control and the hardest shift to keep natural.
 * It is here as a preset because the formant restoration and the phase-vocoder
 * settings matter far more at an octave than at a third, and a player should
 * not have to find that combination by hand.
 */
export function harmonyPresetOctaveUp(): HarmonyAutomationConfig {
  return {
    enabled: true,
    leadVolume: 45,
    leadPan: 0,
    preserveLead: true,
    preserveFormants: true,
    voices: [
      makeHarmonyVoice({ name: 'Octave up (+12)', semitones: 12, delayMs: 0, volume: 45, pan: 0, detuneCents: 0 }),
    ],
  };
}

export const AUTO_PITCH_PRESETS: Record<Exclude<AutoPitchPresetId, 'custom'>, {
  label: string;
  description: string;
  strength: number;
  speed: number;
  retuneSpeedMs: number;
  humanize: number;
}> = {
  natural: {
    label: 'Natural',
    description: 'Transparent vocal pitch support preserving natural vibrato',
    strength: 45,
    speed: 45,
    retuneSpeedMs: 80,
    humanize: 70,
  },
  soft: {
    label: 'Soft',
    description: 'Very gentle intonation polish for expressive performances',
    strength: 30,
    speed: 35,
    retuneSpeedMs: 110,
    humanize: 85,
  },
  moderate: {
    label: 'Moderate',
    description: 'Balanced studio pop/worship vocal tuning',
    strength: 70,
    speed: 65,
    retuneSpeedMs: 40,
    humanize: 40,
  },
  strong: {
    label: 'Strong',
    description: 'Tight locked-in pitch correction with minimal drift',
    strength: 95,
    speed: 95,
    retuneSpeedMs: 10,
    humanize: 10,
  },
  chocolate: {
    label: 'Chocolate',
    description: 'Rich, velvety tuning — fully in key but glides there slowly, so it melts like chocolate, never robotic',
    strength: 85,
    speed: 55,
    retuneSpeedMs: 55,
    humanize: 55,
  },

  // ---- Studio-grade set: applied automatically the moment the key is
  // measured. Every one keeps the singer's natural timbre and formant
  // balance (period-synced formant-preserving correction) — never chipmunk.
  'natural-warm': {
    label: 'Natural Warm',
    description: 'Studio default: full correction (100%) with speed 0 — warm, smooth glides that keep your timbre, vibrato and formants, never a hard cut',
    strength: 100,
    speed: 0,
    retuneSpeedMs: 90,
    humanize: 80,
  },
  'smooth-retune': {
    label: 'Smooth Retune',
    description: 'Gentle note-to-note glide — modern pop polish without a single hard snap',
    strength: 75,
    speed: 45,
    retuneSpeedMs: 120,
    humanize: 60,
  },
  'radio-crisp': {
    label: 'Radio Crisp',
    description: 'Tight, locked-in radio lead tuning — fast retune, minimal drift, still human',
    strength: 95,
    speed: 90,
    retuneSpeedMs: 15,
    humanize: 15,
  },
  'hall-harmony': {
    label: 'Hall Harmony',
    description: 'Tuned for stacked harmonies and hall vocals — strong enough to lock, slow enough to breathe',
    strength: 80,
    speed: 60,
    retuneSpeedMs: 70,
    humanize: 50,
  },
};

/** The preset auto-pitch turns on with when the key is measured (if none chosen). */
export const AUTO_APPLY_PRESET_ID = 'natural-warm' as const;

/** The parameter patch for a preset id (or the auto-apply default). */
export function autoPitchPresetPatch(id: Exclude<AutoPitchPresetId, 'custom'> = AUTO_APPLY_PRESET_ID) {
  const preset = AUTO_PITCH_PRESETS[id];
  return {
    preset: id,
    strength: preset.strength,
    speed: preset.speed,
    retuneSpeedMs: preset.retuneSpeedMs,
    humanize: preset.humanize,
    preserveFormants: true,
  };
}


export const DELAY_PRESETS: Record<Exclude<DelayPresetId, 'custom'>, {
  label: string;
  description: string;
  config: Omit<DelayConfig, 'enabled' | 'preset'>;
}> = {
  'short-echo': {
    label: 'Short Echo',
    description: 'Crisp 180 ms vocal echo',
    config: { delayMs: 180, stereo: false, leftDelayMs: 180, rightDelayMs: 180, feedback: 30, wet: 35, dry: 100 },
  },
  'vocal-slapback': {
    label: 'Vocal Slapback',
    description: 'Classic 95 ms slapback thickening',
    config: { delayMs: 95, stereo: false, leftDelayMs: 95, rightDelayMs: 95, feedback: 15, wet: 35, dry: 100 },
  },
  'soft-vocal-delay': {
    label: 'Soft Vocal Delay',
    description: 'Warm subtle stereo echo behind lead vocal',
    config: { delayMs: 320, stereo: true, leftDelayMs: 300, rightDelayMs: 340, feedback: 32, wet: 28, dry: 100 },
  },
  'stereo-echo': {
    label: 'Stereo Echo',
    description: 'Wide dual-channel echo (50% wet, 40% feedback)',
    config: { delayMs: 360, stereo: true, leftDelayMs: 280, rightDelayMs: 420, feedback: 40, wet: 50, dry: 100 },
  },
  'long-echo': {
    label: 'Long Echo',
    description: 'Spacious 580 ms atmospheric stereo echo',
    config: { delayMs: 580, stereo: true, leftDelayMs: 520, rightDelayMs: 640, feedback: 50, wet: 42, dry: 100 },
  },
  'chorus-delay': {
    label: 'Chorus Delay',
    description: 'Tight stereo doubling delay for chorus lift',
    config: { delayMs: 35, stereo: true, leftDelayMs: 28, rightDelayMs: 42, feedback: 20, wet: 45, dry: 100 },
  },
};

export type VocalEffectPresetId =
  | 'vocal-presence'
  | 'warm-vocal'
  | 'hall-reverb'
  | 'plate-reverb'
  | 'cinematic-ambience'
  | 'fog-mist'
  | 'cathedral'
  | 'dream-shimmer';

export const VOCAL_EFFECT_PRESETS: Record<VocalEffectPresetId, {
  label: string;
  description: string;
  apply: (current: VocalEffectsConfig) => VocalEffectsConfig;
  /**
   * Optional delay transform for presets whose sound includes an echo.
   *
   * Delay is a region field rather than an effect, so a preset that needs one
   * says so here instead of silently applying only half of its character.
   */
  delay?: (current: DelayConfig) => DelayConfig;
}> = {
  'vocal-presence': {
    label: 'Vocal Presence',
    description: 'Crisp +4 dB presence boost, smooth compression & gentle de-esser',
    apply: (current) => ({
      ...cloneEffects(current),
      eq: { enabled: true, lowDb: -1.5, midDb: 0.5, presenceDb: 4, highDb: 2 },
      compressor: { enabled: true, thresholdDb: -18, ratio: 3, attackMs: 10, releaseMs: 120, makeupDb: 2.5 },
      deEsser: { enabled: true, thresholdDb: -22, reductionDb: 5, frequencyHz: 6500 },
    }),
  },
  'warm-vocal': {
    label: 'Warm Vocal',
    description: 'Rich low-mid warmth, silky highs, gentle compression & light plate',
    apply: (current) => ({
      ...cloneEffects(current),
      eq: { enabled: true, lowDb: 3, midDb: 1.5, presenceDb: 0.5, highDb: -1.5 },
      compressor: { enabled: true, thresholdDb: -20, ratio: 2.5, attackMs: 16, releaseMs: 160, makeupDb: 2 },
      reverb: { enabled: true, style: 'plate', seconds: 1.3, preDelayMs: 12, damping: 55, wet: 18 },
    }),
  },
  'hall-reverb': {
    label: 'Hall Reverb',
    description: 'Spacious concert hall reverb with 28 ms pre-delay',
    apply: (current) => ({
      ...cloneEffects(current),
      reverb: { enabled: true, style: 'hall', seconds: 2.6, preDelayMs: 28, damping: 45, wet: 34 },
    }),
  },
  'plate-reverb': {
    label: 'Plate Reverb',
    description: 'Bright studio vocal plate reverb with tight shimmer',
    apply: (current) => ({
      ...cloneEffects(current),
      reverb: { enabled: true, style: 'plate', seconds: 1.6, preDelayMs: 12, damping: 25, wet: 28 },
    }),
  },

  // --- Ambience ------------------------------------------------------------
  // These four all drive the same engine (applyVocalReverb), so their names
  // have to describe what that engine actually does: comb-filter reverb with
  // room/hall/plate spacing, a pre-delay and a damping coefficient, optionally
  // with the chorus and stereo widener in front. They shape SPACE. None of
  // them is a granular or pitch-shifting atmosphere generator, and the preset
  // descriptions say so where a user might otherwise expect one.
  'cinematic-ambience': {
    // "Close and upfront, but standing in a cathedral" needs three things the
    // earlier version of this preset did not do: the vocal kept dry and
    // present, a real ping-pong delay, and blends measured in wet-over-dry
    // terms instead of guessed control values.
    //
    // The wet levels are targets for levelledEffects, which renders the chain
    // and solves for the control value that hits them. Setting
    // `reverb.wet = 25` would NOT give 25% wet: the reverb mixes against
    // `dry = 1 - wet * 0.35`, so the number on the slider is not the blend.
    label: 'Cinematic Ambience',
    description:
      'Close, upfront vocal inside a wide 2.2 s hall: +3 dB presence and gentle compression, 25% hall, subtle 350 ms ping-pong echo',
    // The delay cannot be set from `apply` (it is a region field, not an effect
    // setting), so this preset also carries a delay transform. The panel
    // applies both. Solving once here keeps the two in step: the echo level is
    // measured against the same chain that will render it.
    delay: () => cinematicAmbience(defaultVocalEffectsConfig()).delay,
    apply: (current) => cinematicAmbience(current).effects,
  },
  'fog-mist': {
    // "Fog" means diffuse and dark: nothing arrives with an attack. That is a
    // short pre-delay so the wet never separates from the dry, a long tail,
    // and heavy damping so every reflection loses its highs. A wide spread
    // pushes it out to the sides without making it bright.
    label: 'Fog / Mist',
    description: 'Dark, diffuse wash: 5 s tail, 8 ms pre-delay, 80% damping, wide — no sharp attack, used low',
    apply: (current) => ({
      ...cloneEffects(current),
      reverb: { enabled: true, style: 'hall', seconds: 5, preDelayMs: 8, damping: 80, wet: 30 },
      stereoWidener: { enabled: true, width: 150 },
    }),
  },
  cathedral: {
    label: 'Cathedral',
    description: 'Longest, brightest tail: 6 s hall, 45 ms pre-delay, only 15% damping so the highs ring',
    apply: (current) => ({
      ...cloneEffects(current),
      reverb: { enabled: true, style: 'hall', seconds: 6, preDelayMs: 45, damping: 15, wet: 42 },
    }),
  },
  'dream-shimmer': {
    // Named for how it is made, not for a pitch effect: a long bright plate
    // with slow chorus and a wide spread. It shimmers because a modulated
    // short-modulated plate tail beats against itself - it is NOT an octave-up
    // shimmer, and the description says so rather than implying one.
    label: 'Dream Shimmer',
    description: 'Long bright plate with slow chorus and 190% width. Space and movement only — no octave-up shimmer',
    apply: (current) => ({
      ...cloneEffects(current),
      reverb: { enabled: true, style: 'plate', seconds: 3.6, preDelayMs: 18, damping: 20, wet: 34 },
      chorus: { enabled: true, rateHz: 0.35, depthMs: 4, wet: 26 },
      stereoWidener: { enabled: true, width: 190 },
    }),
  },
};

/**
 * The full Cinematic Ambience chain: effects plus the region delay.
 *
 * Exported because the delay is not part of `VocalEffectsConfig`, and because
 * the two wet levels are solved against the same probe — the echo is measured
 * through the delay the user will actually get, not a guess.
 */
export function cinematicAmbience(current: VocalEffectsConfig): {
  effects: VocalEffectsConfig;
  delay: DelayConfig;
} {
  const target = cinematicAmbienceDelayTarget();
  const base: VocalEffectsConfig = {
    ...cloneEffects(current),
    eq: { enabled: true, lowDb: -1, midDb: 0.5, presenceDb: 3, highDb: 1 },
    compressor: { enabled: true, thresholdDb: -18, ratio: 2.5, attackMs: 8, releaseMs: 130, makeupDb: 2 },
    deEsser: { enabled: true, thresholdDb: -24, reductionDb: 3, frequencyHz: 7000 },
    reverb: { enabled: true, style: 'hall', seconds: 2.2, preDelayMs: 26, damping: 40, wet: 25 },
    stereoWidener: { enabled: true, width: 150 },
  };
  const { effects, delay } = levelledEffects(
    base,
    { reverbWet: 0.25, delayWet: 0.12, delay: target },
    vocalProbe(),
  );
  return { effects, delay: delay ?? target };
}

/** Starting shape of the ping-pong echo; `levelledEffects` sets its level. */
function cinematicAmbienceDelayTarget(): DelayConfig {
  return {
    enabled: true,
    delayMs: 350,
    stereo: true,
    pingPong: true,
    leftDelayMs: 350,
    rightDelayMs: 350,
    feedback: 22,
    wet: 12,
    dry: 100,
    preset: 'custom',
  };
}

/**
 * A short synthetic "voice" used to measure wet levels.
 *
 * Harmonics and a decaying envelope matter: a pure sine through a compressor
 * and a comb reverb measures very differently from speech, and the solved wet
 * value would not transfer to a real recording.
 */
function vocalProbe(): ReturnType<typeof audioData> {
  const sr = 22050;
  const len = Math.round(sr * 1.2);
  const samples = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const env = Math.min(1, t / 0.02) * Math.exp(-t * 1.6);
    samples[i] =
      0.34 * env * Math.sin(2 * Math.PI * 196 * t) +
      0.17 * env * Math.sin(2 * Math.PI * 392 * t) +
      0.09 * env * Math.sin(2 * Math.PI * 588 * t) +
      0.05 * env * Math.sin(2 * Math.PI * 3000 * t);
  }
  return audioData([samples], sr);
}

export function cloneEffects(effects: VocalEffectsConfig): VocalEffectsConfig {
  return {
    reverb: { ...effects.reverb },
    chorus: { ...effects.chorus },
    doubler: { ...effects.doubler },
    stereoWidener: { ...effects.stereoWidener },
    eq: { ...effects.eq },
    compressor: { ...effects.compressor },
    deEsser: { ...effects.deEsser },
  };
}

export function cloneHarmony(harmony: HarmonyAutomationConfig): HarmonyAutomationConfig {
  return {
    ...harmony,
    voices: harmony.voices.map((v) => ({ ...v, id: makeId('hvoice') })),
  };
}

/**
 * 7 built-in reusable Automation Presets covering Verse, Chorus, Doubling,
 * Left/Right Harmony, Three-Part Harmony, Soft Background, and Wide Stereo Chorus.
 */
export const BUILT_IN_AUTOMATION_PRESETS: AutomationPreset[] = [
  {
    id: 'preset-verse-vocal',
    name: 'Verse Vocal',
    builtIn: true,
    description: 'Clean intimate lead vocal with natural pitch polish, presence EQ, compression, de-esser & subtle plate reverb.',
    autoPitch: { ...defaultAutoPitchConfig(), enabled: true, preset: 'natural' },
    harmony: defaultHarmonyConfig(),
    pan: defaultPanConfig(),
    delay: defaultDelayConfig(),
    effects: {
      ...defaultVocalEffectsConfig(),
      eq: { enabled: true, lowDb: -1, midDb: 0.5, presenceDb: 3, highDb: 1.5 },
      compressor: { enabled: true, thresholdDb: -18, ratio: 3, attackMs: 12, releaseMs: 130, makeupDb: 2 },
      deEsser: { enabled: true, thresholdDb: -22, reductionDb: 5, frequencyHz: 6500 },
      reverb: { enabled: true, style: 'plate', seconds: 1.3, preDelayMs: 14, damping: 40, wet: 16 },
    },
  },
  {
    id: 'preset-chorus-wide-harmony',
    name: 'Chorus Wide Harmony',
    builtIn: true,
    description: 'Preset A 30/40/30 mix (+4 st @ 49 ms Left, +7 st @ 33 ms Right) with Stereo Widener, Soft Vocal Delay & Hall Reverb.',
    autoPitch: { ...defaultAutoPitchConfig(), enabled: false },
    harmony: harmonyPresetA(),
    pan: defaultPanConfig(),
    delay: { ...DELAY_PRESETS['soft-vocal-delay'].config, enabled: true, preset: 'soft-vocal-delay' },
    effects: {
      ...defaultVocalEffectsConfig(),
      stereoWidener: { enabled: true, width: 135 },
      reverb: { enabled: true, style: 'hall', seconds: 2.3, preDelayMs: 24, damping: 45, wet: 26 },
      compressor: { enabled: true, thresholdDb: -16, ratio: 2.8, attackMs: 12, releaseMs: 140, makeupDb: 2 },
    },
  },
  {
    id: 'preset-double-vocal',
    name: 'Double Vocal',
    builtIn: true,
    description: 'Rich stereo vocal doubler + tight unison layer with warm EQ and smooth studio compression.',
    autoPitch: { ...defaultAutoPitchConfig(), enabled: false },
    harmony: {
      enabled: true,
      leadVolume: 100,
      leadPan: 0,
      preserveLead: true,
      preserveFormants: true,
      voices: [
        makeHarmonyVoice({ name: 'Double Left (0 st)', semitones: 0, delayMs: 21, volume: 42, pan: -60, detuneCents: -7 }),
        makeHarmonyVoice({ name: 'Double Right (0 st)', semitones: 0, delayMs: 27, volume: 42, pan: 60, detuneCents: 7 }),
      ],
    },
    pan: defaultPanConfig(),
    delay: defaultDelayConfig(),
    effects: {
      ...defaultVocalEffectsConfig(),
      doubler: { enabled: true, delayMs: 22, detuneCents: 8, width: 80, wet: 38 },
      eq: { enabled: true, lowDb: 2, midDb: 1, presenceDb: 2, highDb: 0.5 },
      compressor: { enabled: true, thresholdDb: -18, ratio: 3, attackMs: 12, releaseMs: 140, makeupDb: 2 },
    },
  },
  {
    id: 'preset-left-right-harmony',
    name: 'Left/Right Harmony',
    builtIn: true,
    description: 'Harmony Voice 1 panned Hard Left (-100%, +4 st @ 49 ms) and Harmony Voice 2 panned Hard Right (+100%, +7 st @ 33 ms) around centered Lead.',
    autoPitch: { ...defaultAutoPitchConfig(), enabled: false },
    harmony: {
      enabled: true,
      leadVolume: 100,
      leadPan: 0,
      preserveLead: true,
      preserveFormants: true,
      voices: [
        makeHarmonyVoice({ name: 'Left Harmony (+4 st)', semitones: 4, delayMs: 49, volume: 55, pan: -100, detuneCents: -4 }),
        makeHarmonyVoice({ name: 'Right Harmony (+7 st)', semitones: 7, delayMs: 33, volume: 50, pan: 100, detuneCents: 4 }),
      ],
    },
    pan: defaultPanConfig(),
    delay: defaultDelayConfig(),
    effects: {
      ...defaultVocalEffectsConfig(),
      reverb: { enabled: true, style: 'plate', seconds: 1.5, preDelayMs: 14, damping: 35, wet: 20 },
    },
  },
  {
    id: 'preset-three-part-harmony',
    name: 'Three-Part Harmony',
    builtIn: true,
    description: 'Preset B three-voice vocal stack (0 st @ 0 ms, +3 st @ 23 ms Left, +7 st @ 19 ms Right) preserving natural vocal formants.',
    autoPitch: { ...defaultAutoPitchConfig(), enabled: false },
    harmony: harmonyPresetB(),
    pan: defaultPanConfig(),
    delay: defaultDelayConfig(),
    effects: {
      ...defaultVocalEffectsConfig(),
      eq: { enabled: true, lowDb: 0, midDb: 0.5, presenceDb: 2.5, highDb: 1 },
      reverb: { enabled: true, style: 'plate', seconds: 1.7, preDelayMs: 16, damping: 38, wet: 22 },
    },
  },
  {
    id: 'preset-soft-background-harmony',
    name: 'Soft Background Harmony',
    builtIn: true,
    description: 'Gentle background vocal choir (+3 st @ 25 ms, +7 st @ 38 ms) tucked softly behind intact Lead with lush Hall Reverb.',
    autoPitch: { ...defaultAutoPitchConfig(), enabled: false },
    harmony: {
      enabled: true,
      leadVolume: 100,
      leadPan: 0,
      preserveLead: true,
      preserveFormants: true,
      voices: [
        makeHarmonyVoice({ name: 'Soft Left (+3 st)', semitones: 3, delayMs: 25, volume: 28, pan: -55, detuneCents: -4 }),
        makeHarmonyVoice({ name: 'Soft Right (+7 st)', semitones: 7, delayMs: 38, volume: 24, pan: 55, detuneCents: 4 }),
      ],
    },
    pan: defaultPanConfig(),
    delay: { ...DELAY_PRESETS['soft-vocal-delay'].config, enabled: true, wet: 22, preset: 'soft-vocal-delay' },
    effects: {
      ...defaultVocalEffectsConfig(),
      reverb: { enabled: true, style: 'hall', seconds: 2.7, preDelayMs: 28, damping: 50, wet: 30 },
    },
  },
  {
    id: 'preset-wide-stereo-chorus',
    name: 'Wide Stereo Chorus',
    builtIn: true,
    description: 'Lush chorus lift combining Stereo Chorus, Doubler, Stereo Widener (150%), Preset A Harmony, Stereo Echo (50% wet, 40% feedback) & Hall Reverb.',
    autoPitch: { ...defaultAutoPitchConfig(), enabled: false },
    harmony: harmonyPresetA(),
    pan: defaultPanConfig(),
    delay: { ...DELAY_PRESETS['stereo-echo'].config, enabled: true, preset: 'stereo-echo' },
    effects: {
      ...defaultVocalEffectsConfig(),
      chorus: { enabled: true, rateHz: 1.2, depthMs: 6, wet: 35 },
      doubler: { enabled: true, delayMs: 24, detuneCents: 9, width: 85, wet: 35 },
      stereoWidener: { enabled: true, width: 150 },
      reverb: { enabled: true, style: 'hall', seconds: 2.5, preDelayMs: 25, damping: 42, wet: 28 },
    },
  },
];

export function createAutomationRegion(options: {
  name?: string;
  start?: number;
  end?: number;
  scope?: 'range' | 'whole-track';
  preset?: AutomationPreset;
} = {}): AutomationRegion {
  const preset = options.preset;
  const start = Math.max(0, options.start ?? 5);
  const end = Math.max(start + 0.5, options.end ?? start + 15);
  return {
    id: makeId('auto'),
    name: options.name ?? preset?.name ?? 'Vocal Automation',
    enabled: true,
    scope: options.scope ?? 'range',
    start,
    end,
    transitionMs: 40,
    presetId: preset?.id,
    autoPitch: preset ? { ...preset.autoPitch } : defaultAutoPitchConfig(),
    harmony: preset ? cloneHarmony(preset.harmony) : defaultHarmonyConfig(),
    pan: preset ? { ...preset.pan } : defaultPanConfig(),
    delay: preset ? { ...preset.delay } : defaultDelayConfig(),
    effects: preset ? cloneEffects(preset.effects) : defaultVocalEffectsConfig(),
  };
}

export function applyPresetToRegion(region: AutomationRegion, preset: AutomationPreset): AutomationRegion {
  return {
    ...region,
    presetId: preset.id,
    autoPitch: { ...preset.autoPitch },
    harmony: cloneHarmony(preset.harmony),
    pan: { ...preset.pan },
    delay: { ...preset.delay },
    effects: cloneEffects(preset.effects),
  };
}

export function duplicateAutomationRegion(region: AutomationRegion, shiftSeconds = 0): AutomationRegion {
  const length = Math.max(0.5, region.end - region.start);
  const nextStart = Math.max(0, region.start + shiftSeconds);
  return {
    ...region,
    id: makeId('auto'),
    name: `${region.name} copy`,
    start: nextStart,
    end: nextStart + length,
    autoPitch: { ...region.autoPitch },
    harmony: cloneHarmony(region.harmony),
    pan: { ...region.pan },
    delay: { ...region.delay },
    effects: cloneEffects(region.effects),
  };
}

export function presetFromRegion(region: AutomationRegion, name: string, existingId?: string): AutomationPreset {
  return {
    id: existingId ?? makeId('preset'),
    name: name.trim() || 'Custom Vocal Preset',
    builtIn: false,
    description: `Saved from "${region.name}"`,
    autoPitch: { ...region.autoPitch },
    harmony: cloneHarmony(region.harmony),
    pan: { ...region.pan },
    delay: { ...region.delay },
    effects: cloneEffects(region.effects),
  };
}
