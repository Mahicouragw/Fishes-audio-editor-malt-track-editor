export interface AudioData {
  /** One Float32Array per channel. Every array has the same length. */
  channels: Float32Array[];
  sampleRate: number;
  length: number;
}

export type EffectType =
  | 'pitch'
  | 'harmony'
  | 'reverb'
  | 'echo'
  | 'eq'
  | 'volume'
  | 'fadeIn'
  | 'fadeOut'
  | 'noiseReduction';

export interface RangeEffect {
  id: string;
  type: EffectType;
  /** Clip-local start/end in seconds. */
  start: number;
  end: number;
  params: {
    semitones?: number;
    intervals?: number[];
    harmonyGain?: number;
    reverbSeconds?: number;
    reverbMix?: number;
    echoDelay?: number;
    echoFeedback?: number;
    echoMix?: number;
    eqLow?: number;
    eqMid?: number;
    eqHigh?: number;
    gain?: number;
    noiseThresholdDb?: number;
  };
  enabled: boolean;
}

export type SeparationStatus = 'not-run' | 'processing' | 'ready' | 'failed';
export type SeparationMethod = 'local-approximate' | 'demucs-server' | 'none';

export interface VocalState {
  enabled: boolean;
  status: SeparationStatus;
  method: SeparationMethod;
  /** Asset ids for the isolated stems. The original clip asset is never replaced. */
  vocalAssetId?: string;
  instrumentalAssetId?: string;
  separatedFromAssetId?: string;
  quality: number;
  qualityMessage: string;
  pitchSemis: number;
  preserveTempo: boolean;
  vocalVolume: number;
  mixWithAccompaniment: boolean;
  error?: string;
  warning?: string;
}

export interface Clip {
  id: string;
  assetId: string;
  name: string;
  /** Timeline start in seconds; a numeric field is always available (no drag-only editing). */
  start: number;
  /** Offset into the source asset in seconds. */
  sourceStart: number;
  /** Playable length in seconds. */
  duration: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  effects: RangeEffect[];
}

export type MusicalKey = 'C' | 'C#' | 'D' | 'D#' | 'E' | 'F' | 'F#' | 'G' | 'G#' | 'A' | 'A#' | 'B';
export type MusicalScale = 'major' | 'minor' | 'chromatic';
export type AutoPitchPresetId =
  | 'natural'
  | 'soft'
  | 'moderate'
  | 'strong'
  | 'chocolate'
  | 'natural-warm'
  | 'smooth-retune'
  | 'radio-crisp'
  | 'hall-harmony'
  | 'custom';
export type DelayPresetId =
  | 'short-echo'
  | 'vocal-slapback'
  | 'soft-vocal-delay'
  | 'stereo-echo'
  | 'long-echo'
  | 'chorus-delay'
  | 'custom';
export type ReverbStyle = 'room' | 'hall' | 'plate';

export interface HarmonyVoiceConfig {
  id: string;
  name: string;
  enabled: boolean;
  /** Pitch interval in semitones (-24..+24, e.g. 0, +3, +4, +7). */
  semitones: number;
  /** Timing delay in milliseconds (0..250 ms, e.g. 49, 33, 23, 19). */
  delayMs: number;
  /** Voice level percentage (0..200, e.g. 40%, 30%). */
  volume: number;
  /** Stereo pan percentage (-100 Hard Left .. 0 Center .. +100 Hard Right). */
  pan: number;
  /** Optional subtle humanizing detune in cents (-25..+25). */
  detuneCents?: number;
}

export interface HarmonyAutomationConfig {
  enabled: boolean;
  /** Original lead vocal volume percentage (0..200, e.g. 100%, or 30% in 30/40/30 mix). */
  leadVolume: number;
  /** Original lead vocal pan percentage (-100..+100). */
  leadPan: number;
  /** Keep the original lead vocal intact unless user explicitly turns it off. */
  preserveLead: boolean;
  /** Preserve vocal tract formants to prevent chipmunk artifacts. */
  preserveFormants: boolean;
  voices: HarmonyVoiceConfig[];
}

export interface PanAutomationConfig {
  enabled: boolean;
  mode: 'static' | 'sweep';
  /** Pan at region start (-100 Hard Left .. 0 Center .. +100 Hard Right). */
  startPan: number;
  /** Pan at region end when mode === 'sweep' (-100..+100). */
  endPan: number;
  /** Smooth boundary transition in milliseconds. */
  transitionMs: number;
}

export interface AutoPitchConfig {
  enabled: boolean;
  key: MusicalKey;
  scale: MusicalScale;
  /** Correction strength percentage (0..100). */
  strength: number;
  /** Tracking/correction speed percentage (0..100). */
  speed: number;
  /** Retune glide speed in milliseconds (5..200 ms). */
  retuneSpeedMs: number;
  /** Humanization / vibrato preservation percentage (0..100). */
  humanize: number;
  preserveFormants: boolean;
  /** 'auto' follows the detected key of the voice; 'manual' = the player's choice wins. */
  keyMode?: 'auto' | 'manual';
  /** The singer's measured center in cents; correction targets carry it so tuning stays human. */
  centsOffset?: number;
  /** Confidence (0..1) of the last key detection, for the panel's status line. */
  detectedConfidence?: number;
  preset?: AutoPitchPresetId;
}

export interface DelayConfig {
  enabled: boolean;
  /** Shared delay time in milliseconds (10..1500 ms). */
  delayMs: number;
  /** Enable independent left/right stereo delay times. */
  stereo: boolean;
  /**
   * Bounce each repeat across the two speakers instead of running two
   * independent delays. The first repeat lands in the left channel, the next in
   * the right, and so on, at the shared `delayMs` time.
   *
   * This is a separate flag rather than a `DelayPresetId` because old saved
   * projects carry a preset id from a build that did not have this mode; a
   * missing flag reads as "off", so they keep their exact sound.
   */
  pingPong?: boolean;
  leftDelayMs: number;
  rightDelayMs: number;
  /** Feedback percentage (0..85, internally limited to prevent buildup/clipping). */
  feedback: number;
  /** Wet mix percentage (0..100, default example 50%). */
  wet: number;
  /** Dry mix percentage (0..100). */
  dry: number;
  preset?: DelayPresetId;
}

export interface VocalEffectsConfig {
  reverb: {
    enabled: boolean;
    style: ReverbStyle;
    seconds: number;
    preDelayMs: number;
    damping: number; // 0..100%
    wet: number; // 0..100%
    /**
     * Physical size of the space, 0..100.
     *
     * This is the parameter that decides whether a reverb sounds like a room or
     * a hall. Before it existed, the comb delays were fixed per style (about
     * 31-50 ms for "hall") and only the DECAY scaled - so turning the decay up
     * made a small room ring for longer rather than making a big room. That is
     * exactly the "still sounds like a small room" problem, and no amount of
     * pre-delay fixes it, because pre-delay only moves the tail later.
     *
     * Optional: a missing value means 50, which reproduces the old fixed
     * delays, so projects saved before this load unchanged.
     */
    size?: number;
    /**
     * High-pass on the way INTO the reverb, in Hz.
     *
     * Bass builds up in a hall and turns a vocal muddy. Cutting below this
     * before the tail means the tail is never fed the boom in the first place,
     * which is cleaner than filtering the wet output afterwards (that only
     * removes the low end after it has already smeared into the mix).
     */
    lowCutHz?: number;
  };
  chorus: {
    enabled: boolean;
    rateHz: number;
    depthMs: number;
    wet: number; // 0..100%
  };
  doubler: {
    enabled: boolean;
    delayMs: number;
    detuneCents: number;
    width: number; // 0..100%
    wet: number; // 0..100%
  };
  stereoWidener: {
    enabled: boolean;
    width: number; // 0..200% (100% = neutral, >100% = wider, <100% = narrower)
  };
  eq: {
    enabled: boolean;
    lowDb: number;
    midDb: number;
    presenceDb: number;
    highDb: number;
    /**
     * Gentle high-pass on the way in, in Hz. 20 Hz is effectively off; 80-120 Hz
     * is the usual vocal setting, and it is what keeps a long reverb tail from
     * turning into mud (a low-cut before the reverb removes rumble the tail
     * would otherwise repeat).
     *
     * Optional so projects saved before this existed load unchanged; a missing
     * value means "no high-pass", which is exactly the old behaviour.
     */
    lowCutHz?: number;
  };
  compressor: {
    enabled: boolean;
    thresholdDb: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
    makeupDb: number;
  };
  deEsser: {
    enabled: boolean;
    thresholdDb: number;
    reductionDb: number;
    frequencyHz: number;
  };
}

export interface AutomationRegion {
  id: string;
  name: string;
  enabled: boolean;
  /** Apply to exact timeline [start, end] or the entire track. */
  scope: 'range' | 'whole-track';
  /** Song timeline start in seconds (e.g., 5 = 00:05). */
  start: number;
  /** Song timeline end in seconds (e.g., 20 = 00:20). */
  end: number;
  /** Smooth boundary crossfade in milliseconds (default 40). */
  transitionMs: number;
  presetId?: string;
  autoPitch: AutoPitchConfig;
  harmony: HarmonyAutomationConfig;
  pan: PanAutomationConfig;
  delay: DelayConfig;
  effects: VocalEffectsConfig;
}

/**
 * A saved "Cinematic Ambience" preset, in plain JSON-safe form.
 *
 * This mirrors `CinematicAmbiencePreset` in `audio/cinematicPreset.ts` without
 * importing it: settings live in `types.ts` and importing from the audio layer
 * here would be a cycle. `deserializeCinematicPreset` is the only reader, and
 * its tests assert the two shapes stay compatible.
 */
export interface StoredCinematicPreset {
  id: string;
  name: string;
  description: string;
  target: 'spoken' | 'singing' | 'instrument';
  version: number;
  builtIn: boolean;
  settings: {
    hallSizeSec: number;
    preDelayMs: number;
    damping: number;
    dryWet: number;
    width: number;
    atmosphere: 'bloom' | 'shimmer' | 'smooth';
    modulationRateHz: number;
    modulationDepthMs: number;
    lowCutHz: number;
    compressorThresholdDb: number;
    compressorRatio: number;
    compressorAttackMs: number;
    compressorReleaseMs: number;
    compressorMakeupDb: number;
    presenceDb: number;
  };
  delay: DelayConfig;
}

export interface AutomationPreset {
  id: string;
  name: string;
  builtIn: boolean;
  description: string;
  autoPitch: AutoPitchConfig;
  harmony: HarmonyAutomationConfig;
  pan: PanAutomationConfig;
  delay: DelayConfig;
  effects: VocalEffectsConfig;
}

/**
 * A style the user built themselves, stored with the project settings next to
 * the built-in styles. A style is just its 16-step patterns per section, so it
 * plays through the exact same sampled accompaniment engine as the built-ins —
 * there is no parallel playback path.
 */
export interface CustomStyleStep {
  drums?: Array<'kick' | 'snare' | 'hihat' | 'crash' | 'ride'>;
  tabla?: Array<'dha' | 'dhin' | 'ge' | 'na' | 'tin' | 'tun' | 'te' | 'ke'>;
  bass?: number;
  bassHoldSteps?: number;
  guitar?: number[];
  guitarHoldSteps?: number;
  piano?: number[];
  pianoHoldSteps?: number;
  strings?: number[];
  stringsHoldSteps?: number;
  brass?: number[];
  brassHoldSteps?: number;
  bells?: number[];
  bellsHoldSteps?: number;
  sleighBells?: boolean;
  shaker?: boolean;
  tanpura?: number[];
}

export interface CustomStyle {
  id: string;
  name: string;
  description: string;
  tempo: number;
  timeSig: string;
  /** 16 steps of Main A (the groove the user hears by default). */
  steps: CustomStyleStep[];
  /** Optional Main B variation; falls back to Main A when absent. */
  variationB?: CustomStyleStep[];
  createdAt: number;
}

export interface Track {
  id: string;
  name: string;
  volume: number;
  /** Stereo placement, -1 = full left, 0 = centre, +1 = full right. */
  pan?: number;
  /** Echo delay time in milliseconds (0 = off). */
  delayMs?: number;
  /** Echo feedback 0..0.95 — how much of the echo echoes again. */
  delayFeedback?: number;
  /** Echo wet/dry mix 0..1 — 0 = dry, 1 = only echoes. */
  delayMix?: number;
  muted: boolean;
  solo: boolean;
  /** Committed, whole-track pitch adjustment in semitones. */
  pitchSemis: number;
  pitchFineCents: number;
  clips: Clip[];
  vocal: VocalState;
  /** Time-range & whole-track vocal automation regions (non-destructive, rendered identically in preview/playback/export). */
  automationRegions?: AutomationRegion[];
}

export interface HarmonyLayer {
  id: string;
  name: string;
  sourceTrackId: string;
  targetTrackId: string;
  /** Clip (on the target track) that holds this layer's real shifted signal. */
  clipId?: string;
  semitones: number;
  gain: number;
  muted: boolean;
  vocalsOnly: boolean;
}

export interface RecordingTake {
  id: string;
  assetId: string;
  name: string;
  trackId: string;
  start: number;
  duration: number;
  createdAt: number;
}

export type ExportFormat = 'wav' | 'mp3' | 'm4a';
export type ExportScope = 'project' | 'range' | 'track' | 'stems';

export interface ExportSettings {
  format: ExportFormat;
  scope: ExportScope;
  filename: string;
  sampleRate: 44100 | 48000 | 96000;
  bitDepth: 16 | 24 | 32;
  bitrate: 96 | 128 | 192 | 256 | 320;
  channels: 1 | 2;
  normalize: boolean;
  preventClipping: boolean;
}

export interface MediaRef {
  assetId: string;
  name: string;
  mime: string;
  size: number;
  kind: 'audio' | 'video-original' | 'extracted-audio' | 'processed' | 'recording';
  createdAt: number;
}

export interface Project {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  tracks: Track[];
  harmonies: HarmonyLayer[];
  selection: { start: number; end: number } | null;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  zoom: number;
  recordings: RecordingTake[];
  media: MediaRef[];
  exportSettings: ExportSettings;
  /** Project tempo in BPM — Arrange mode's grid and the metronome follow it. */
  tempo?: number;
  /** The scale chosen in Arrange mode (or detected from the imported song). */
  arrangeKey?: { key: MusicalKey; scale: 'major' | 'minor' };
  /**
   * Every part pasted in Arrange mode, with what it was — the chord, the
   * instrument, the time. This is what lets "add strings wherever the piano
   * is" rebuild the SAME chords on another instrument.
   */
  arrangeParts?: ArrangePart[];
  /**
   * Each arrange instrument's own octave (1..8), keyed by instrument id.
   * Independent per instrument: changing the piano octave never touches the
   * strings octave.
   */
  arrangeOctaves?: Record<string, number>;
}

/** One part placed in Arrange mode (a card, a drum hit, or a loop). */
export interface ArrangePart {
  id: string;
  /** Arrange instrument id: 'piano' | 'strings' | 'bass' | 'guitar' | 'drums' | 'tabla' | … */
  instrumentId: string;
  kind: 'chord' | 'note' | 'drum' | 'loop';
  label: string;
  /** Chord root pitch class 0..11 — present for chord and note parts. */
  rootPc?: number;
  /** Chord quality ('major', 'minor', …) — present for chord parts. */
  chordType?: string;
  /** For drum hits: the kit and pad that was pasted. */
  kitId?: string;
  padMidi?: number;
  /** Timeline position in seconds — EXACT, never quantised. */
  at: number;
  duration: number;
  /** The instrument octave this part was pasted at (1..8); absent for percussion. */
  octave?: number;
  /**
   * The part's MIDI: every note with its exact start offset and duration,
   * relative to the part's own start. This is the musician's material — copy,
   * paste and repeat preserve these numbers to the millisecond.
   */
  notes?: MidiNoteEvent[];
  /** The timeline clip this part became, so timing edits reach the audio too. */
  clipId?: string;
  /** Drum pads only: how many times this pad strikes inside one bar (1..8). */
  hitsPerBar?: number;
  /** Drum pads only: this pad's own speed multiplier (0.5..2) — other pads unaffected. */
  padSpeed?: number;
}

/** One MIDI note event. `at` is seconds from the part start — full precision. */
export interface MidiNoteEvent {
  midi: number;
  at: number;
  duration: number;
}

export interface AppSettings {
  skipSeconds: number;
  theme: 'dark' | 'light' | 'system';
  highContrast: boolean;
  reduceMotion: boolean;
  announcements: boolean;
  defaultExport: ExportSettings;
  separationApiUrl: string;
  maxFileSizeMB: number;
  masterVolume: number;
  /**
   * Optional, user-measured microphone capture latency in milliseconds.
   * 0 (the default) applies no fixed compensation; takes are aligned from
   * measured capture/playback timestamps instead.
   */
  recordingLatencyOffsetMs?: number;
  /** User-saved reusable vocal automation presets. */
  customAutomationPresets?: AutomationPreset[];
  /**
   * User-saved "Cinematic Ambience" presets: the whole chain as one object,
   * including the space settings and the echo that goes with it.
   *
   * Stored separately from `customAutomationPresets` because that type is the
   * region-level automation preset; these are effect-chain presets that can be
   * applied to a region without replacing its key, harmony or pan.
   */
  customCinematicPresets?: StoredCinematicPreset[];
  /**
   * User-authored accompaniment styles ("my own style slot"). They appear
   * alongside the built-in styles and are never overwritten by an update.
   */
  customStyles?: CustomStyle[];
}

export interface StoredAsset {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: MediaRef['kind'];
  blob: Blob;
  createdAt: number;
}

export const defaultVocalState = (): VocalState => ({
  enabled: false,
  status: 'not-run',
  method: 'none',
  quality: 0,
  qualityMessage: 'Vocal separation has not been run for this track.',
  pitchSemis: 0,
  preserveTempo: true,
  vocalVolume: 1,
  mixWithAccompaniment: true,
});

export const defaultExportSettings = (): ExportSettings => ({
  format: 'wav',
  scope: 'project',
  filename: 'wishes-mix',
  sampleRate: 44100,
  bitDepth: 16,
  bitrate: 192,
  channels: 2,
  normalize: false,
  preventClipping: true,
});

export const defaultAppSettings = (): AppSettings => ({
  skipSeconds: 5,
  theme: 'dark',
  highContrast: false,
  reduceMotion: false,
  announcements: true,
  defaultExport: defaultExportSettings(),
  separationApiUrl: 'https://fishes-audio-editor-malt-track.onrender.com',
  maxFileSizeMB: 250,
  masterVolume: 0.85,
  recordingLatencyOffsetMs: 0,
});

export const makeId = (prefix = 'id'): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const formatTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(3).padStart(6, '0')}`;
};

export const parseTime = (value: string): number | null => {
  const parts = value.trim().split(':');
  if (parts.length === 1) {
    const n = Number(parts[0]);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    return Number.isFinite(m) && Number.isFinite(s) && m >= 0 && s >= 0 && s < 60
      ? m * 60 + s
      : null;
  }
  return null;
};

export const projectDuration = (project: Project, assetLengths: Map<string, number>): number => {
  let end = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const sourceLength = assetLengths.get(clip.assetId);
      // When asset length is known we must not play past the source; otherwise
      // the clip's own duration is authoritative (sourceStart is just an offset).
      const playable = sourceLength !== undefined
        ? Math.max(0, Math.min(clip.duration, sourceLength - clip.sourceStart))
        : clip.duration;
      end = Math.max(end, clip.start + playable);
    }
  }
  return end;
};
