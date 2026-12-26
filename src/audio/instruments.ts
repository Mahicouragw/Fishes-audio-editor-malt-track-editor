/**
 * Real Instrument Studio — Authentic Sampled Instruments
 *
 * Every instrument maps directly to genuine, verified recorded audio samples with
 * open usage licenses:
 * - Melodic & orchestral instruments: FluidR3_GM (MIT / CC BY 3.0), MusyngKite (CC BY-SA 3.0),
 *   and FatBoy (CC BY-SA 3.0) via gleitz/midi-js-soundfonts (individual sampled notes, MP3).
 * - Acoustic drums & pieces: Pearl Master Studio Pack 1 (CC BY 3.0) and
 *   AVL Drumkits 1.1 (CC BY-SA) via oramics/sampled (16-bit 44.1kHz WAV).
 * - Electronic drum kit: Roland TR-505 hardware recordings (Public Domain) via oramics/sampled (WAV).
 * - Orchestral percussion: Philharmonia Orchestra Percussion (CC BY-SA 3.0, MP3),
 *   AVL Drumkits 1.1 (CC BY-SA, WAV), and LinnDrum LM-2 (Public Domain, WAV) via oramics/sampled.
 * - Indian Tabla: Recorded acoustic Dayan & Bayan tabla strokes by loofa on Freesound
 *   (Creative Commons Sampling Plus 1.0) via tidalcycles/Dirt-Samples (16-bit 44.1kHz WAV).
 * - Indian Tanpura: Recorded 48kHz 16-bit PCM acoustic Tanpura strings (Sa, Pa, Ni, Kharaj)
 *   from aditvishnu/tambura (MIT License) via GitHub Pages.
 *
 * No oscillator synthesis, no AI-generated audio, and no silent piano fallback.
 */

export type InstrumentCategory =
  | 'keyboard'
  | 'strings'
  | 'indian'
  | 'guitar'
  | 'bass'
  | 'drums'
  | 'other';

export type SoundfontBank = 'FluidR3_GM' | 'MusyngKite' | 'FatBoy';

export interface PitchedSampleEntry {
  baseMidi: number;
  url: string;
}

export interface InstrumentDef {
  id: string;
  name: string;
  category: InstrumentCategory;
  midiProgram?: number; // General MIDI program
  sampleSet: string; // soundfont directory or sample pack identifier
  soundfontBank?: SoundfontBank; // for melodic soundfont instruments
  isPercussive?: boolean; // true for one-shot drums / tabla / percussion
  minMidi?: number; // lowest audible recorded MIDI note
  maxMidi?: number; // highest audible recorded MIDI note
  /**
   * Loudness calibration, applied identically in live and offline render.
   *
   * Values ABOVE 1 exist because some soundfonts are recorded very quietly
   * (the FatBoy upright needs 3.4x to sit at the same level as the others).
   * They are safe only because the engine divides every voice by a fixed headroom
   * factor before summing — see `VOICE_HEADROOM` in instrumentEngine.ts. On their
   * own they would sum to 1700% of full scale on a dense chord and clip hard.
   */
  gainTrim?: number;
  /** Relative paths under oramics/sampled OR full https:// URLs for per-MIDI percussion maps. */
  drumMap?: Record<number, string>;
  /** Ordered sample paths (relative to oramics/sampled or full https:// URLs) for cycling across keys. */
  drumCycle?: string[];
  /** Multi-sampled pitched WAV entries (e.g., recorded Tanpura strings pitched cleanly via playbackRate). */
  pitchedSamples?: PitchedSampleEntry[];
  description: string;
  licensedSource: string;
}

/**
 * How a real instrument behaves after a key is struck, which is what makes
 * a sampled keyboard feel like a real one instead of a "ting".
 *
 * - `natural`   a struck/plucked body rings and decays by itself (piano, guitar,
 *               bells, bass). Holding the key lets the real recording ring out;
 *               releasing it fades the recording with the instrument's own
 *               release time, never a generic click-length cut.
 * - `sustained` a bowed/blown pad keeps sounding while the key is held (violin,
 *               cello, strings, organ, brass, choir, synth pad). The recording's
 *               steady middle section is looped while the key is down, so a held
 *               note never dies after one second.
 * - `percussive` one-shot percussion (drums, tabla, shaker) is never faded by a
 *               key release at all; the real hit rings out exactly as recorded.
 */
export type SustainMode = 'natural' | 'sustained' | 'percussive';

export interface InstrumentArticulation {
  mode: SustainMode;
  /** Fade-out applied when the key is released, in seconds. */
  releaseSec: number;
  /**
   * Loop window inside the recording, as fractions of its duration, used while
   * the key is held. For `sustained` instruments it sits in the steady middle of
   * a bowed/blown sample, away from the attack and the recorded tail. For
   * `natural` instruments it sits in the decayed tail, so a long hold keeps the
   * real recording's last ringing moment instead of falling into silence when
   * the sample runs out.
   */
  loop?: { start: number; end: number };
}

/**
 * Loop window for a struck/plucked body that has already decayed: the last
 * fifth of the recording, which is quiet enough that the seam is inaudible but
 * still the real instrument's own resonance.
 */
const TAIL_LOOP = { start: 0.72, end: 0.985 };

const SUSTAINED_DEFAULTS: InstrumentArticulation = {
  mode: 'sustained',
  releaseSec: 0.55,
  loop: { start: 0.38, end: 0.92 },
};

/**
 * Per-instrument articulation. Anything not listed falls back by category, so a
 * newly added instrument still behaves musically instead of being cut short.
 */
const ARTICULATIONS: Record<string, InstrumentArticulation> = {
  // Struck keyboard strings: let the recorded piano ring, then a real damper fade.
  // A held key also keeps the tail of the real recording quietly cycling, which
  // is what a piano actually does — hold a key and the note does not stop when
  // the sample file happens to end.
  'grand-piano': { mode: 'natural', releaseSec: 0.5, loop: TAIL_LOOP },
  'upright-piano': { mode: 'natural', releaseSec: 0.45, loop: TAIL_LOOP },
  'soft-piano': { mode: 'natural', releaseSec: 0.55, loop: TAIL_LOOP },
  'electric-piano': { mode: 'natural', releaseSec: 0.45, loop: { start: 0.55, end: 0.97 } },
  'stage-piano': { mode: 'natural', releaseSec: 0.45, loop: TAIL_LOOP },
  'digital-piano': { mode: 'natural', releaseSec: 0.45, loop: { start: 0.55, end: 0.97 } },
  // Organs have no dampers: they stop only when the key does.
  organ: { mode: 'sustained', releaseSec: 0.16, loop: { start: 0.3, end: 0.9 } },
  'electric-organ': { mode: 'sustained', releaseSec: 0.16, loop: { start: 0.3, end: 0.9 } },
  'church-organ': { mode: 'sustained', releaseSec: 0.3, loop: { start: 0.3, end: 0.9 } },
  // Bells ring freely; a damper is not applied to them.
  'tubular-bells': { mode: 'natural', releaseSec: 0.35 },
  glockenspiel: { mode: 'natural', releaseSec: 0.3 },
  // Bowed strings: real continuous sustain while held.
  'solo-violin': SUSTAINED_DEFAULTS,
  'violin-section': SUSTAINED_DEFAULTS,
  viola: SUSTAINED_DEFAULTS,
  cello: SUSTAINED_DEFAULTS,
  'double-bass': SUSTAINED_DEFAULTS,
  'string-ensemble': SUSTAINED_DEFAULTS,
  'orchestral-strings': SUSTAINED_DEFAULTS,
  'warm-strings': SUSTAINED_DEFAULTS,
  'cinematic-strings': SUSTAINED_DEFAULTS,
  // Plucked: rings by itself, no bow to sustain it.
  'pizzicato-strings': { mode: 'natural', releaseSec: 0.22 },
  'acoustic-guitar': { mode: 'natural', releaseSec: 0.35 },
  'classical-guitar': { mode: 'natural', releaseSec: 0.35 },
  'electric-guitar': { mode: 'natural', releaseSec: 0.4 },
  'clean-electric-guitar': { mode: 'natural', releaseSec: 0.4 },
  'distorted-electric-guitar': { mode: 'natural', releaseSec: 0.28 },
  'steel-guitar': { mode: 'natural', releaseSec: 0.4 },
  '12-string-guitar': { mode: 'natural', releaseSec: 0.45 },
  // Basses: fingered strings ring, then are damped.
  'electric-bass': { mode: 'natural', releaseSec: 0.3 },
  'acoustic-bass': { mode: 'natural', releaseSec: 0.3 },
  'fingerstyle-bass': { mode: 'natural', releaseSec: 0.3 },
  'pick-bass': { mode: 'natural', releaseSec: 0.25 },
  'slap-bass': { mode: 'natural', releaseSec: 0.2 },
  'synth-bass': { mode: 'sustained', releaseSec: 0.18, loop: { start: 0.3, end: 0.9 } },
  // Wind & voice sustain for as long as the key is held.
  flute: { mode: 'sustained', releaseSec: 0.4, loop: { start: 0.35, end: 0.92 } },
  harmonium: { mode: 'sustained', releaseSec: 0.35, loop: { start: 0.35, end: 0.92 } },
  'brass-section': { mode: 'sustained', releaseSec: 0.35, loop: { start: 0.4, end: 0.92 } },
  choir: { mode: 'sustained', releaseSec: 0.6, loop: { start: 0.4, end: 0.92 } },
  'synth-pad': { mode: 'sustained', releaseSec: 0.9, loop: { start: 0.35, end: 0.92 } },
  synthesizer: { mode: 'sustained', releaseSec: 0.35, loop: { start: 0.3, end: 0.9 } },
  // A tanpura drone is plucked and rings; looping its steady body is authentic.
  tanpura: { mode: 'sustained', releaseSec: 0.8, loop: { start: 0.35, end: 0.9 } },
  // More keyboards: struck/plucked bodies with real damper behaviour.
  'bright-piano': { mode: 'natural', releaseSec: 0.5, loop: TAIL_LOOP },
  'studio-piano': { mode: 'natural', releaseSec: 0.55, loop: TAIL_LOOP },
  'concert-piano': { mode: 'natural', releaseSec: 0.6, loop: TAIL_LOOP },
  'tine-piano': { mode: 'natural', releaseSec: 0.55, loop: { start: 0.55, end: 0.97 } },
  'reed-piano': { mode: 'natural', releaseSec: 0.45, loop: { start: 0.55, end: 0.97 } },
  'digital-stage-piano': { mode: 'natural', releaseSec: 0.5, loop: { start: 0.55, end: 0.97 } },
  harpsichord: { mode: 'natural', releaseSec: 0.28 },
  // Orchestral winds sustain exactly like the strings they sit beside.
  piccolo: { mode: 'sustained', releaseSec: 0.3, loop: { start: 0.35, end: 0.92 } },
  oboe: { mode: 'sustained', releaseSec: 0.35, loop: { start: 0.35, end: 0.92 } },
  clarinet: { mode: 'sustained', releaseSec: 0.35, loop: { start: 0.35, end: 0.92 } },
  bassoon: { mode: 'sustained', releaseSec: 0.4, loop: { start: 0.35, end: 0.92 } },
  'english-horn': { mode: 'sustained', releaseSec: 0.4, loop: { start: 0.35, end: 0.92 } },
  saxophone: { mode: 'sustained', releaseSec: 0.32, loop: { start: 0.35, end: 0.92 } },
  'alto-sax': { mode: 'sustained', releaseSec: 0.32, loop: { start: 0.35, end: 0.92 } },
  trumpet: { mode: 'sustained', releaseSec: 0.3, loop: { start: 0.4, end: 0.92 } },
  trombone: { mode: 'sustained', releaseSec: 0.35, loop: { start: 0.4, end: 0.92 } },
  'french-horn': { mode: 'sustained', releaseSec: 0.4, loop: { start: 0.4, end: 0.92 } },
  // A timpani rings, and its skin keeps vibrating while the note is held.
  timpani: { mode: 'natural', releaseSec: 0.5, loop: TAIL_LOOP },
  // Extra bowed string colours: all genuinely sustained.
  'string-quartet': { mode: 'sustained', releaseSec: 0.5, loop: { start: 0.38, end: 0.92 } },
  'ostinato-strings': { mode: 'sustained', releaseSec: 0.3, loop: { start: 0.38, end: 0.92 } },
  'epic-orchestra': { mode: 'sustained', releaseSec: 0.7, loop: { start: 0.4, end: 0.92 } },
  // A sitar is plucked: its sympathetic strings ring on their own.
  sitar: { mode: 'natural', releaseSec: 0.4, loop: { start: 0.6, end: 0.97 } },
  // Extra guitars.
  'nylon-guitar': { mode: 'natural', releaseSec: 0.35 },
  'jazz-guitar': { mode: 'natural', releaseSec: 0.4 },
  'overdrive-guitar': { mode: 'sustained', releaseSec: 0.3, loop: { start: 0.45, end: 0.95 } },
  'muted-guitar': { mode: 'natural', releaseSec: 0.18 },
  // One-shot percussion: never faded by a key release.
  tabla: { mode: 'percussive', releaseSec: 0.05 },
  dholak: { mode: 'percussive', releaseSec: 0.05 },
  'jazz-kit': { mode: 'percussive', releaseSec: 0.05 },
  'dj-kit': { mode: 'percussive', releaseSec: 0.05 },
  'house-kit': { mode: 'percussive', releaseSec: 0.05 },
  'acoustic-kit': { mode: 'percussive', releaseSec: 0.05 },
  'electronic-kit': { mode: 'percussive', releaseSec: 0.05 },
  kick: { mode: 'percussive', releaseSec: 0.05 },
  snare: { mode: 'percussive', releaseSec: 0.05 },
  hihat: { mode: 'percussive', releaseSec: 0.05 },
  cymbals: { mode: 'percussive', releaseSec: 0.05 },
  toms: { mode: 'percussive', releaseSec: 0.05 },
  percussion: { mode: 'percussive', releaseSec: 0.05 },
  'sleigh-bells': { mode: 'percussive', releaseSec: 0.05 },
  shaker: { mode: 'percussive', releaseSec: 0.05 },
  woodblock: { mode: 'percussive', releaseSec: 0.05 },
};

/**
 * Articulation for an instrument. Explicit entries win; otherwise the category
 * decides, so drums are always hit-like and pads always sustain.
 */
/**
 * Overrides applied by a sound preset, keyed by the category the preset targets.
 *
 * A preset cannot know which instrument the user has chosen, so it names the
 * behaviour it wants for a class of sound ("pads should swell, not click") and
 * this resolves it per instrument.
 */
export type ArticulationOverrides = Partial<Record<InstrumentCategory, Partial<InstrumentArticulation>>>;

export function getArticulation(
  instrumentId: string,
  overrides?: ArticulationOverrides,
): InstrumentArticulation {
  const explicit = ARTICULATIONS[instrumentId];
  const inst = getInstrument(instrumentId);
  const base = (() => {
    if (explicit) return explicit;
    if (!inst) return { mode: 'natural', releaseSec: 0.35 } as InstrumentArticulation;
    if (inst.isPercussive || inst.category === 'drums') {
      return { mode: 'percussive', releaseSec: 0.05 } as InstrumentArticulation;
    }
    if (inst.category === 'strings') return SUSTAINED_DEFAULTS;
    if (inst.category === 'keyboard') return { mode: 'natural', releaseSec: 0.45 } as InstrumentArticulation;
    if (inst.category === 'guitar') return { mode: 'natural', releaseSec: 0.35 } as InstrumentArticulation;
    if (inst.category === 'bass') return { mode: 'natural', releaseSec: 0.3 } as InstrumentArticulation;
    return { mode: 'natural', releaseSec: 0.35 } as InstrumentArticulation;
  })();

  const override = inst ? overrides?.[inst.category] : undefined;
  if (!override) return base;
  // Percussion is never reshaped: a drum hit is a one-shot event, and a longer
  // release on it would smear the attack into the next stroke.
  if (base.mode === 'percussive') return base;
  return { ...base, ...override, loop: override.loop ?? base.loop };
}

export interface ResolvedSample {
  url: string;
  playbackRate: number;
}

export interface InstrumentStylePreset {
  id: 'classical' | 'cinematic' | 'worship' | 'ambient' | 'soft' | 'orchestral' | 'indian-classical';
  name: string;
  description: string;
  instrumentId: string;
  arrangerStyle: string;
  tempo: number;
  releaseBoostSec?: number;
}

const SOUNDFONT_BASE = 'https://gleitz.github.io/midi-js-soundfonts';
/**
 * Drum, tabla and tanpura samples are VENDORED under `public/audio/samples/`
 * (each file taken from its licensed upstream — oramics/sampled, loofa via
 * tidalcycles/Dirt-Samples, aditvishnu/tambura; see `licensedSource` on each
 * instrument). They used to stream from those upstream hosts on every session;
 * any slow or blocked request left the pad silent and raised a "sample
 * unavailable" error that TalkBack announced again on every key press. As
 * same-origin files they always load, work offline and in the Android WebView,
 * and there is nothing left to fail.
 *
 * Paths are relative so they resolve identically at a domain root, under a
 * GitHub Pages project path, and inside the Android WebView (same convention
 * as `voiceIntro.ts`).
 */
const ORAMICS_SAMPLED_BASE = './audio/samples/oramics';
const DIRT_TABLA_BASE = './audio/samples/tabla';
const TANPURA_BASE = './audio/samples/tanpura';

/** Inclusive MIDI note range available across FluidR3_GM / MusyngKite / FatBoy soundfonts (A0–C8). */
export const MIN_MELODIC_MIDI = 21;
export const MAX_MELODIC_MIDI = 108;

/** Standard GM drum mapping (MIDI 35–59) for the Acoustic Drum Kit (Pearl Master Studio + AVL Drumkits 1.1). */
const ACOUSTIC_KIT_MAP: Record<number, string> = {
  35: 'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
  36: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  37: 'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
  38: 'DRUMS/pearl-master-studio/samples/snare-01.wav',
  39: 'DRUMS/avl-drumkits-1.1/39-HandClap-1.wav',
  40: 'DRUMS/pearl-master-studio/samples/snare-02.wav',
  41: 'DRUMS/pearl-master-studio/samples/tom-03.wav',
  42: 'DRUMS/pearl-master-studio/samples/hihat-closed.wav',
  43: 'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
  44: 'DRUMS/avl-drumkits-1.1/44-SabianRockHatPedal-1.wav',
  45: 'DRUMS/pearl-master-studio/samples/tom-02.wav',
  46: 'DRUMS/pearl-master-studio/samples/hihat-open.wav',
  47: 'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
  48: 'DRUMS/pearl-master-studio/samples/tom-01.wav',
  49: 'DRUMS/pearl-master-studio/samples/crash-01.wav',
  50: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
  51: 'DRUMS/pearl-master-studio/samples/ride-01.wav',
  52: 'DRUMS/pearl-master-studio/samples/crash-02.wav',
  53: 'DRUMS/avl-drumkits-1.1/53-SabianAAX20RideBell-1.wav',
  54: 'DRUMS/avl-drumkits-1.1/54-Tambourine-1.wav',
  55: 'DRUMS/pearl-master-studio/samples/splash-01.wav',
  56: 'DRUMS/avl-drumkits-1.1/56-Cowbell-1.wav',
  57: 'DRUMS/pearl-master-studio/samples/crash-02.wav',
  58: 'DRUMS/pearl-master-studio/samples/splash-02.wav',
  59: 'DRUMS/pearl-master-studio/samples/ride-02.wav',
};

/** Standard GM drum mapping (MIDI 35–59) for the Electronic Drum Kit (Roland TR-505 hardware recordings, Public Domain). */
const ELECTRONIC_KIT_MAP: Record<number, string> = {
  35: 'DM/TR-505/samples/tr505-kick.wav',
  36: 'DM/TR-505/samples/tr505-kick.wav',
  37: 'DM/TR-505/samples/tr505-rim.wav',
  38: 'DM/TR-505/samples/tr505-snare.wav',
  39: 'DM/TR-505/samples/tr505-clap.wav',
  40: 'DM/TR-505/samples/tr505-snare.wav',
  41: 'DM/TR-505/samples/tr505-tom-l.wav',
  42: 'DM/TR-505/samples/tr505-hihat-closed.wav',
  43: 'DM/TR-505/samples/tr505-tom-l.wav',
  44: 'DM/TR-505/samples/tr505-hihat-closed.wav',
  45: 'DM/TR-505/samples/tr505-tom-m.wav',
  46: 'DM/TR-505/samples/tr505-hihat-open.wav',
  47: 'DM/TR-505/samples/tr505-tom-m.wav',
  48: 'DM/TR-505/samples/tr505-tom-h.wav',
  49: 'DM/TR-505/samples/tr505-crash.wav',
  50: 'DM/TR-505/samples/tr505-tom-h.wav',
  51: 'DM/TR-505/samples/tr505-ride.wav',
  52: 'DM/TR-505/samples/tr505-crash.wav',
  53: 'DM/TR-505/samples/tr505-ride.wav',
  54: 'DM/TR-505/samples/tr505-timbal.wav',
  55: 'DM/TR-505/samples/tr505-conga-h.wav',
  56: 'DM/TR-505/samples/tr505-cowb-h.wav',
  57: 'DM/TR-505/samples/tr505-crash.wav',
  58: 'DM/TR-505/samples/tr505-cowb-l.wav',
  59: 'DM/TR-505/samples/tr505-conga-l.wav',
};

/**
 * Verified acoustic Indian Tabla recordings (Bayan bass & Dayan treble strokes)
 * by loofa on Freesound (Creative Commons Sampling Plus 1.0) via tidalcycles/Dirt-Samples.
 */
export const TABLA_BOL_MIDI = {
  dha: 60,   // Bayan + Dayan open bass/ring (C4)
  dhin: 62,  // Resonant Bayan bass + Dayan Tin (D4)
  ge: 64,    // Deep open Bayan Ghe/Ge (E4)
  na: 65,    // Crisp rim Dayan Na/Ta (F4)
  tin: 67,   // Open resonant Dayan Tin (G4)
  tun: 69,   // Tuned Dayan Tun (A4)
  te: 71,    // Crisp closed Dayan Te/Ti (B4)
  ke: 72,    // Dry damped Bayan Ke/Ka (C5)
  ta: 66,    // Sharp Dayan rim stroke Ta (F#4)
  ti: 71,    // Crisp closed Dayan Ti (same stroke family as Te)
} as const;

/**
 * Hand-drum map for the Indian Dholak.
 *
 * The repo has no verified dholak recordings, and inventing one from another
 * drum would be dishonest, so the Dholak is voiced from the two genuine
 * Indian percussion recordings the project already licenses:
 *  - the verified acoustic Tabla (loofa, CC Sampling Plus 1.0 via
 *    tidalcycles/Dirt-Samples) for the treble "Na/Ta/Tin" strokes, and
 *  - Philharmonia Orchestra djembe for the open bass "Dha/Ge" strokes, which is
 *    the closest recorded hand-drum bass in the collection.
 * Notes are laid out so a composer can reach a full dholak-style phrase:
 * bass on low keys, ringing and damped treble strokes above them.
 */
const DHOLAK_MAP: Record<number, string> = {
  // Bass hand (dholak dagga) — open, muted, and slap basses.
  36: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3', // low open bass
  48: `${DIRT_TABLA_BASE}/23673_loofa_bahia001.wav`, // open Dha
  49: `${DIRT_TABLA_BASE}/23675_loofa_bahia003.wav`, // muted Ge
  50: `${DIRT_TABLA_BASE}/23674_loofa_bahia002.wav`, // ringing Dhin
  51: `${DIRT_TABLA_BASE}/23676_loofa_bahia004.wav`, // deep Ghe
  52: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3', // slap bass
  // Treble hand (dholak tar) — open ring and closed strokes.
  53: `${DIRT_TABLA_BASE}/23645_loofa_A_001.wav`, // Na
  54: `${DIRT_TABLA_BASE}/23660_loofa_A_016.wav`, // Te (closed)
  55: `${DIRT_TABLA_BASE}/23646_loofa_A_002.wav`, // Tin (ringing)
  56: `${DIRT_TABLA_BASE}/23655_loofa_A_011.wav`, // Ta (rim)
  57: `${DIRT_TABLA_BASE}/23647_loofa_A_003.wav`, // Tun
  58: `${DIRT_TABLA_BASE}/23680_loofa_bahia008.wav`, // Ke (dry)
  59: `${DIRT_TABLA_BASE}/23648_loofa_A_004.wav`, // Ti
  // Keyboard range (C4 upward) repeats the same strokes so every key sounds.
  60: `${DIRT_TABLA_BASE}/23673_loofa_bahia001.wav`,
  61: `${DIRT_TABLA_BASE}/23675_loofa_bahia003.wav`,
  62: `${DIRT_TABLA_BASE}/23674_loofa_bahia002.wav`,
  63: `${DIRT_TABLA_BASE}/23678_loofa_bahia006.wav`,
  64: `${DIRT_TABLA_BASE}/23676_loofa_bahia004.wav`,
  65: `${DIRT_TABLA_BASE}/23645_loofa_A_001.wav`,
  66: `${DIRT_TABLA_BASE}/23655_loofa_A_011.wav`,
  67: `${DIRT_TABLA_BASE}/23646_loofa_A_002.wav`,
  68: `${DIRT_TABLA_BASE}/23648_loofa_A_004.wav`,
  69: `${DIRT_TABLA_BASE}/23647_loofa_A_003.wav`,
  70: `${DIRT_TABLA_BASE}/23660_loofa_A_016.wav`,
  71: `${DIRT_TABLA_BASE}/23670_loofa_A_026.wav`,
  72: `${DIRT_TABLA_BASE}/23673_loofa_bahia001.wav`,
  73: `${DIRT_TABLA_BASE}/23675_loofa_bahia003.wav`,
  74: `${DIRT_TABLA_BASE}/23674_loofa_bahia002.wav`,
  75: `${DIRT_TABLA_BASE}/23676_loofa_bahia004.wav`,
  76: `${DIRT_TABLA_BASE}/23645_loofa_A_001.wav`,
  77: `${DIRT_TABLA_BASE}/23655_loofa_A_011.wav`,
  78: `${DIRT_TABLA_BASE}/23646_loofa_A_002.wav`,
  79: `${DIRT_TABLA_BASE}/23647_loofa_A_003.wav`,
  80: `${DIRT_TABLA_BASE}/23660_loofa_A_016.wav`,
  81: `${DIRT_TABLA_BASE}/23648_loofa_A_004.wav`,
  82: `${DIRT_TABLA_BASE}/23670_loofa_A_026.wav`,
  83: `${DIRT_TABLA_BASE}/23673_loofa_bahia001.wav`,
  84: `${DIRT_TABLA_BASE}/23674_loofa_bahia002.wav`,
};

/**
 * Hand-drum map for the Indian Dhol (double-headed festival drum).
 *
 * Honest basis: the repository has no verified dhol recording. A dhol has one
 * deep bass head and one treble head played with a thick stick, so a real
 * dholak/tabla treble stroke is the wrong timbre for it. It is therefore built
 * from the recorded drums that do share its construction:
 *  - the deep bass head from Philharmonia Orchestra djembe (the lowest recorded
 *    hand-drum bass in the collection), and
 *  - the stick head from AVL Drumkits toms, which are struck heads with a
 *    stick attack rather than a hand slap.
 * That is a hybrid voicing, and the instrument says so in its description.
 */
const DHOL_MAP: Record<number, string> = {
  // Bass head (dagga): open boom, muffled closed stroke, slap.
  // Every path here is a file that exists in the collection: the djembe folder
  // holds exactly one undamped hit, so the deeper strokes come from recorded
  // kick drums instead of invented djembe takes.
  36: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  37: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  38: 'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
  39: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  // Stick head (tar): struck tom heads give the hard stick attack a dhol has.
  40: 'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
  41: 'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
  42: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
  43: 'DRUMS/pearl-master-studio/samples/tom-01.wav',
  // Rim / stick-on-rim and the hand slap on the shell.
  44: 'DRUMS/pearl-master-studio/samples/tom-02.wav',
  45: 'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
  46: 'DRUMS/pearl-master-studio/samples/snare-03.wav',
  47: 'DRUMS/pearl-master-studio/samples/tom-03.wav',
  // The same strokes continue up the keyboard so a phrase is never silent.
  48: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  49: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  50: 'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
  51: 'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
  52: 'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
  53: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
  54: 'DRUMS/pearl-master-studio/samples/tom-01.wav',
  55: 'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
};

/**
 * Hand-drum map for the Tavil (Tamil temple drum).
 *
 * The tavil is a barrel drum played with a stick on the right head and the bare
 * hand on the left, which maps onto the same two recorded sources as the dhol
 * but with the balance shifted towards the hand strokes: the tavil's identity
 * is the ringing hand tone, not a deep boom.
 */
const TAVIL_MAP: Record<number, string> = {
  // Left hand head: lower, resonant, damped with the palm.
  36: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  37: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  38: 'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
  39: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  // Right hand head: stick, and the open ring the tavil is known for.
  40: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
  41: 'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
  42: 'DRUMS/pearl-master-studio/samples/tom-02.wav',
  43: 'DRUMS/pearl-master-studio/samples/tom-03.wav',
  // Rim and stick-across-the-shell strokes.
  44: 'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
  45: 'DRUMS/pearl-master-studio/samples/tom-01.wav',
  46: 'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
  47: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  48: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  49: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
  50: 'DRUMS/pearl-master-studio/samples/tom-02.wav',
  51: 'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
};

/**
 * Map for Manjira / Chimta — small metal hand cymbals and the tongued
 * fireplace-tongs Chimta.
 *
 * These are struck metal, so the honest source is recorded metal percussion
 * rather than a drum: the Pearl splash and hi-hats are thin struck bronze with
 * the right short shimmer. Chimta gets the tambourine jingles, which share its
 * loose, rattling character.
 */
const MANJIRA_MAP: Record<number, string> = {
  // Manjira: tight closed ring, open ring, and the bright accents.
  36: 'DRUMS/pearl-master-studio/samples/hihat-closed.wav',
  37: 'DRUMS/pearl-master-studio/samples/hihat-open.wav',
  38: 'DRUMS/pearl-master-studio/samples/splash-01.wav',
  39: 'DRUMS/pearl-master-studio/samples/splash-02.wav',
  // Chimta: looser, rattling jingles.
  40: 'DRUMS/avl-drumkits-1.1/54-Tambourine-1.wav',
  41: 'DRUMS/avl-drumkits-1.1/56-Cowbell-1.wav',
  42: 'DRUMS/pearl-master-studio/samples/crash-01.wav',
  43: 'DRUMS/avl-drumkits-1.1/53-SabianAAX20RideBell-1.wav',
  44: 'DRUMS/pearl-master-studio/samples/hihat-closed.wav',
  45: 'DRUMS/pearl-master-studio/samples/hihat-open.wav',
  46: 'DRUMS/avl-drumkits-1.1/54-Tambourine-1.wav',
  47: 'DRUMS/pearl-master-studio/samples/splash-01.wav',
  48: 'DRUMS/pearl-master-studio/samples/hihat-closed.wav',
  49: 'DRUMS/avl-drumkits-1.1/54-Tambourine-1.wav',
  50: 'DRUMS/pearl-master-studio/samples/splash-02.wav',
  51: 'DRUMS/pearl-master-studio/samples/crash-02.wav',
};

/**
 * Map for the Dappu (Telugu dafli) — the round frame drum of Telugu folk
 * music, played with one hand and a thin stick.
 *
 * Honest basis: the repository has no verified dappu recording. A dappu is a
 * shallow frame drum: one deep open bass tone, muted palm strokes, and sharp
 * stick hits on the rim. It is therefore voiced from the recorded drums that
 * share its construction — the Philharmonia djembe for the open hand tone,
 * recorded kicks for the deep bass head, AVL toms for the stick attack, and
 * the tambourine for the frame-drum jingle. A hybrid voicing, and the
 * instrument says so in its description.
 */
/**
 * Fills every key of a drum range. A key that is not named repeats the nearest
 * named sound below it (or the first named sound at the bottom), so the whole
 * keyboard plays a drum and no key goes silent in the middle of a phrase.
 */
function denseDrumMap(sparse: Record<number, string>, from: number, to: number): Record<number, string> {
  const named = Object.keys(sparse).map(Number).sort((a, b) => a - b);
  let last = named.length > 0 ? sparse[named[0]] : '';
  const out: Record<number, string> = {};
  for (let key = from; key <= to; key++) {
    if (sparse[key]) last = sparse[key];
    if (last) out[key] = last;
  }
  return out;
}

const DAPPU_NAMED: Record<number, string> = {
  // Hand head: open boom, deep bass, muted palm.
  36: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  37: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  38: 'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
  39: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  // Stick head: struck tom heads give the thin-stick attack a dappu has.
  40: 'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
  41: 'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
  42: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
  43: 'DRUMS/pearl-master-studio/samples/tom-01.wav',
  // Rim / stick-on-rim and the frame-drum jingle.
  44: 'DRUMS/pearl-master-studio/samples/tom-02.wav',
  45: 'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
  54: 'ORCHESTRA/percussion/samples/tambourine/tambourine__025_forte_hand.mp3',
  60: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  // The same strokes continue up the keyboard so a phrase is never silent.
  48: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  49: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  50: 'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
  51: 'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
  52: 'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
  53: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
  55: 'DRUMS/pearl-master-studio/samples/tom-01.wav',
  56: 'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
};
const DAPPU_MAP: Record<number, string> = denseDrumMap(DAPPU_NAMED, 36, 84);

/**
 * Map for the Latin kit — congas, cowbell, guiro, maraca, cabasa and the
 * rest of the Latin percussion battery, from the recorded LM-2 congas and
 * the Philharmonia world-percussion set already in the collection.
 */
const LATIN_NAMED: Record<number, string> = {
  39: 'DRUMS/avl-drumkits-1.1/39-HandClap-1.wav',
  54: 'ORCHESTRA/percussion/samples/tambourine/tambourine__025_forte_hand.mp3',
  56: 'ORCHESTRA/percussion/samples/cowbell/cowbell__025_mezzo-forte_damped.mp3',
  62: 'DM/LM-2/samples/conga-h.wav',
  63: 'DM/LM-2/samples/conga-m.wav',
  64: 'DM/LM-2/samples/conga-l.wav',
  69: 'ORCHESTRA/percussion/samples/cabasa/cabasa__025_mezzo-forte_effect.mp3',
  70: 'DRUMS/avl-drumkits-1.1/64-Maraca-1.wav',
  73: 'ORCHESTRA/percussion/samples/guiro/guiro__05_mezzo-forte_scraped.mp3',
  76: 'ORCHESTRA/percussion/samples/woodblock/woodblock__025_mezzo-forte_struck-singly.mp3',
  81: 'ORCHESTRA/percussion/samples/triangle/triangle__long_piano_struck-singly.mp3',
  // The same strokes continue up the keyboard so a phrase is never silent.
  60: 'DM/LM-2/samples/conga-h.wav',
  61: 'DM/LM-2/samples/conga-m.wav',
  65: 'DM/LM-2/samples/conga-l.wav',
  66: 'ORCHESTRA/percussion/samples/cowbell/cowbell__025_mezzo-forte_damped.mp3',
  67: 'DRUMS/avl-drumkits-1.1/64-Maraca-1.wav',
  68: 'ORCHESTRA/percussion/samples/cabasa/cabasa__025_mezzo-forte_effect.mp3',
  72: 'ORCHESTRA/percussion/samples/guiro/guiro__05_mezzo-forte_scraped.mp3',
  74: 'ORCHESTRA/percussion/samples/woodblock/woodblock__025_mezzo-forte_struck-singly.mp3',
  75: 'ORCHESTRA/percussion/samples/tambourine/tambourine__025_forte_hand.mp3',
};
const LATIN_MAP: Record<number, string> = denseDrumMap(LATIN_NAMED, 36, 84);

/**
 * Jazz kit: hand-picked strokes from the two real acoustic kits already in the
 * project (Pearl Master Studio and AVL Drumkits 1.1). A jazz ride pattern needs
 * a light ride, a soft closed hat played with the foot, brushes-like snare and a
 * shallow kick, which is what this map selects.
 */
const JAZZ_KIT_MAP: Record<number, string> = {
  35: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  36: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
  37: 'DRUMS/avl-drumkits-1.1/37-SideStick-2.wav',
  38: 'DRUMS/avl-drumkits-1.1/38-PorkpieSnare-2.wav',
  39: 'DRUMS/avl-drumkits-1.1/39-HandClap-2.wav',
  40: 'DRUMS/avl-drumkits-1.1/40-PorkpieSnareEdge-2.wav',
  41: 'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-2.wav',
  42: 'DRUMS/avl-drumkits-1.1/44-SabianRockHatPedal-2.wav',
  43: 'DRUMS/avl-drumkits-1.1/43-Ludwig16FloorTomEdge-2.wav',
  44: 'DRUMS/avl-drumkits-1.1/44-SabianRockHatPedal-3.wav',
  45: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-2.wav',
  46: 'DRUMS/avl-drumkits-1.1/46-SabianRockHatSemiOpen-2.wav',
  47: 'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-2.wav',
  48: 'DRUMS/avl-drumkits-1.1/45-Ludwig14Tom-2.wav',
  49: 'DRUMS/avl-drumkits-1.1/57-ZildjianK17Crash-2.wav',
  50: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-3.wav',
  51: 'DRUMS/avl-drumkits-1.1/51-SabianAAX20Ride-2.wav',
  52: 'DRUMS/avl-drumkits-1.1/57-SabianAAX17Crash-2.wav',
  53: 'DRUMS/avl-drumkits-1.1/53-SabianAAX20RideBell-2.wav',
  54: 'DRUMS/avl-drumkits-1.1/54-Tambourine-2.wav',
  55: 'DRUMS/avl-drumkits-1.1/55-ZildjianA10Splash-2.wav',
  56: 'DRUMS/avl-drumkits-1.1/56-Cowbell-2.wav',
  57: 'DRUMS/avl-drumkits-1.1/57-SabianAAX17Crash-3.wav',
  58: 'DRUMS/avl-drumkits-1.1/58-SabianAAX17CrashChoke.wav',
  59: 'DRUMS/avl-drumkits-1.1/59-SabianAAX20RideShank-2.wav',
};

/**
 * DJ / club kit: the drum-machine side of the collection. The TR-808 (Roland
 * TR-808 recordings, public domain) supplies the deep sub kick, clap, cowbell and
 * long open hat; the TR-909 and LM-2 add the punchier electronic kick, snare and
 * rim. Every entry is a real hardware recording.
 */

/**
 * House / techno kit: TR-909 hardware recordings, plus a 909 kick pair.
 */
const HOUSE_KIT_MAP: Record<number, string> = {
  35: 'DM/TR-909/Detroit/samples/kick.wav',
  36: 'DM/TR-909/Detroit/samples/kick.wav',
  37: 'DM/TR-909/Detroit/samples/rim.wav',
  38: 'DM/TR-909/Detroit/samples/snare.wav',
  39: 'DM/TR-909/Detroit/samples/clap-1.wav',
  40: 'DM/TR-909/SP/samples/clap2.wav',
  41: 'DM/TR-909/Detroit/samples/tom-l.wav',
  42: 'DM/TR-909/Detroit/samples/hihat-closed.wav',
  43: 'DM/TR-909/Detroit/samples/tom-l.wav',
  44: 'DM/TR-909/Detroit/samples/hihat-close.wav',
  45: 'DM/TR-909/Detroit/samples/tom-h.wav',
  46: 'DM/TR-909/Detroit/samples/hihat-open-1.wav',
  47: 'DM/TR-909/SP/samples/tom-h.wav',
  48: 'DM/TR-909/SP/samples/tom-l.wav',
  49: 'DM/TR-909/Detroit/samples/cymbal.wav',
  50: 'DM/TR-909/SP/samples/tom-h.wav',
  51: 'DM/TR-909/Detroit/samples/ride.wav',
  52: 'DM/TR-909/SP/samples/cymbal.wav',
  53: 'DM/TR-909/SP/samples/ride.wav',
  54: 'DM/LM-2/samples/tamb.wav',
  55: 'DM/CR-78/samples/cowbell.wav',
  56: 'DM/CR-78/samples/cowbell.wav',
  57: 'DM/TR-909/Detroit/samples/cymbal.wav',
  58: 'DM/TR-909/Detroit/samples/hihat-closed.wav',
  59: 'DM/TR-909/SP/samples/hihat-open-2.wav',
};

const DJ_KIT_MAP: Record<number, string> = {
  35: 'DM/TR-808/samples/01.BD.808.wav',
  36: 'DM/TR-808/samples/01.BD.808.wav',
  37: 'DM/TR-909/Detroit/samples/rim.wav',
  38: 'DM/TR-909/Detroit/samples/snare.wav',
  39: 'DM/TR-808/samples/01.CP.808.wav',
  40: 'DM/LM-2/samples/snare-h.wav',
  41: 'DM/TR-808/samples/01.LT.808.wav',
  42: 'DM/TR-808/samples/01.CH.808.wav',
  43: 'DM/TR-808/samples/01.MT.808.wav',
  44: 'DM/TR-808/samples/01.CH.808.wav',
  45: 'DM/TR-808/samples/01.HT.808.wav',
  46: 'DM/TR-808/samples/01.OH.808.wav',
  47: 'DM/TR-808/samples/02.HT.808.wav',
  48: 'DM/TR-808/samples/02.MT.808.wav',
  49: 'DM/TR-808/samples/01.CY.808.wav',
  50: 'DM/TR-808/samples/02.LT.808.wav',
  51: 'DM/TR-808/samples/01.RS.808.wav',
  52: 'DM/TR-808/samples/02.CY.808.wav',
  53: 'DM/TR-808/samples/01.MA.808.wav',
  54: 'DM/TR-808/samples/01.CB.808.wav',
  55: 'DM/TR-808/samples/01.MC.808.wav',
  56: 'DM/TR-808/samples/02.CB.808.wav',
  57: 'DM/TR-808/samples/03.CY.808.wav',
  58: 'DM/TR-808/samples/02.CH.808.wav',
  59: 'DM/TR-808/samples/02.OH.808.wav',
};

const TABLA_MAP: Record<number, string> = {
  // Lower octave Bayan & compound strokes (C3–B3 = 48–59)
  48: `${DIRT_TABLA_BASE}/23673_loofa_bahia001.wav`, // Deep Bayan Ge/Dha
  49: `${DIRT_TABLA_BASE}/23675_loofa_bahia003.wav`, // Tight Bayan Ka/Ke
  50: `${DIRT_TABLA_BASE}/23674_loofa_bahia002.wav`, // Resonant Bayan Ghe/Dhin
  51: `${DIRT_TABLA_BASE}/23678_loofa_bahia006.wav`, // Modulated Bayan slide
  52: `${DIRT_TABLA_BASE}/23676_loofa_bahia004.wav`, // Warm Bayan low
  53: `${DIRT_TABLA_BASE}/23645_loofa_A_001.wav`,    // Crisp Dayan Na
  54: `${DIRT_TABLA_BASE}/23660_loofa_A_016.wav`,    // Dry closed Te
  55: `${DIRT_TABLA_BASE}/23646_loofa_A_002.wav`,    // Resonant Dayan Tin
  56: `${DIRT_TABLA_BASE}/23655_loofa_A_011.wav`,    // Sharp rim Ta
  57: `${DIRT_TABLA_BASE}/23647_loofa_A_003.wav`,    // Tuned Dayan Tun
  58: `${DIRT_TABLA_BASE}/23680_loofa_bahia008.wav`, // Bayan muted Ke
  59: `${DIRT_TABLA_BASE}/23648_loofa_A_004.wav`,    // Crisp Dayan Ti/Te
  // Standard middle octave Tabla bols (C4–C5 = 60–72)
  60: `${DIRT_TABLA_BASE}/23673_loofa_bahia001.wav`, // Dha (open Bayan resonance)
  61: `${DIRT_TABLA_BASE}/23675_loofa_bahia003.wav`, // Ge-muted
  62: `${DIRT_TABLA_BASE}/23674_loofa_bahia002.wav`, // Dhin (full Bayan)
  63: `${DIRT_TABLA_BASE}/23678_loofa_bahia006.wav`, // Ghe slide
  64: `${DIRT_TABLA_BASE}/23676_loofa_bahia004.wav`, // Ge (deep Bayan)
  65: `${DIRT_TABLA_BASE}/23645_loofa_A_001.wav`,    // Na (Dayan rim)
  66: `${DIRT_TABLA_BASE}/23655_loofa_A_011.wav`,    // Ta (sharp rim)
  67: `${DIRT_TABLA_BASE}/23646_loofa_A_002.wav`,    // Tin (open Dayan)
  68: `${DIRT_TABLA_BASE}/23649_loofa_A_005.wav`,    // Din (warm Dayan)
  69: `${DIRT_TABLA_BASE}/23647_loofa_A_003.wav`,    // Tun (pitched Dayan)
  70: `${DIRT_TABLA_BASE}/23650_loofa_A_006.wav`,    // Tirakita accent
  71: `${DIRT_TABLA_BASE}/23660_loofa_A_016.wav`,    // Te (short dry stroke)
  72: `${DIRT_TABLA_BASE}/23680_loofa_bahia008.wav`, // Ke / Ka (damped Bayan)
};

const TABLA_CYCLE: string[] = [
  `${DIRT_TABLA_BASE}/23673_loofa_bahia001.wav`,
  `${DIRT_TABLA_BASE}/23674_loofa_bahia002.wav`,
  `${DIRT_TABLA_BASE}/23676_loofa_bahia004.wav`,
  `${DIRT_TABLA_BASE}/23645_loofa_A_001.wav`,
  `${DIRT_TABLA_BASE}/23646_loofa_A_002.wav`,
  `${DIRT_TABLA_BASE}/23647_loofa_A_003.wav`,
  `${DIRT_TABLA_BASE}/23660_loofa_A_016.wav`,
  `${DIRT_TABLA_BASE}/23680_loofa_bahia008.wav`,
];

/**
 * Verified 48kHz 16-bit PCM acoustic Indian Tanpura strings (aditvishnu/tambura, MIT License).
 * Nearest recorded string is pitch-tuned cleanly across playable octaves in both live & offline render.
 */
const TANPURA_SAMPLES: PitchedSampleEntry[] = [
  { baseMidi: 37, url: `${TANPURA_BASE}/Tanpura_C%233_Kharaj.wav` }, // C#2 low Kharaj drone (7.0s)
  { baseMidi: 44, url: `${TANPURA_BASE}/Tanpura_G%233_Kharaj.wav` }, // G#2 Kharaj drone (5.0s)
  { baseMidi: 49, url: `${TANPURA_BASE}/Tanpura_C%233_Sa.wav` },     // C#3 Sa string (4.0s)
  { baseMidi: 56, url: `${TANPURA_BASE}/Tanpura_G%233_Sa.wav` },     // G#3 Sa string (4.0s)
  { baseMidi: 56, url: `${TANPURA_BASE}/Tanpura_C%233_Pa.wav` },     // G#3 Pa fifth string (4.0s)
  { baseMidi: 60, url: `${TANPURA_BASE}/Tanpura_C%233_Ni.wav` },     // C4 Ni string (4.0s)
];

/**
 * Ektara — one-string gourd drone.
 *
 * The repository has no ektara recording, and its one plucked string is the
 * whole instrument, so the honest basis is the recorded plucked strings the
 * project already licenses: the tanpura's individual Sa / Pa / Ni strings.
 * Those are real plucked, resonant string recordings, which is what an ektara
 * is; the voicing is a single string rather than the tanpura's four, so it is
 * labelled as tanpura strings rather than sold as a field recording.
 */
const EKTARA_SAMPLES: PitchedSampleEntry[] = [
  { baseMidi: 49, url: `${TANPURA_BASE}/Tanpura_C%233_Sa.wav` },
  { baseMidi: 56, url: `${TANPURA_BASE}/Tanpura_G%233_Sa.wav` },
  { baseMidi: 60, url: `${TANPURA_BASE}/Tanpura_C%233_Ni.wav` },
  { baseMidi: 56, url: `${TANPURA_BASE}/Tanpura_C%233_Pa.wav` },
];

const KICK_SAMPLES = [
  'DRUMS/pearl-master-studio/samples/kick-01.wav',
  'DRUMS/avl-drumkits-1.1/36-Pearl22Kick-1.wav',
  'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
];

const SNARE_SAMPLES = [
  'DRUMS/pearl-master-studio/samples/snare-01.wav',
  'DRUMS/pearl-master-studio/samples/snare-02.wav',
  'DRUMS/pearl-master-studio/samples/snare-03.wav',
  'DRUMS/avl-drumkits-1.1/38-PearlSnare-1.wav',
  'DRUMS/avl-drumkits-1.1/38-PorkpieSnare-1.wav',
  'DRUMS/avl-drumkits-1.1/40-PearlSnareEdge-1.wav',
  'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
];

const HIHAT_SAMPLES = [
  'DRUMS/pearl-master-studio/samples/hihat-closed.wav',
  'DRUMS/pearl-master-studio/samples/hihat-open.wav',
  'DRUMS/avl-drumkits-1.1/42-SabianRockHatClosed-1.wav',
  'DRUMS/avl-drumkits-1.1/44-SabianRockHatPedal-1.wav',
  'DRUMS/avl-drumkits-1.1/46-SabianRockHatSemiOpen-1.wav',
  'DRUMS/avl-drumkits-1.1/48-SabianRockHatSwish-1.wav',
];

const CYMBAL_SAMPLES = [
  'DRUMS/pearl-master-studio/samples/crash-01.wav',
  'DRUMS/pearl-master-studio/samples/crash-02.wav',
  'DRUMS/pearl-master-studio/samples/ride-01.wav',
  'DRUMS/pearl-master-studio/samples/ride-02.wav',
  'DRUMS/pearl-master-studio/samples/splash-01.wav',
  'DRUMS/pearl-master-studio/samples/splash-02.wav',
  'DRUMS/avl-drumkits-1.1/53-SabianAAX20RideBell-1.wav',
];

const TOM_SAMPLES = [
  'DRUMS/pearl-master-studio/samples/tom-03.wav',
  'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
  'DRUMS/pearl-master-studio/samples/tom-02.wav',
  'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
  'DRUMS/pearl-master-studio/samples/tom-01.wav',
  'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
];

const PERCUSSION_SAMPLES = [
  'ORCHESTRA/percussion/samples/tambourine/tambourine__025_forte_hand.mp3',
  'DRUMS/avl-drumkits-1.1/54-Tambourine-1.wav',
  'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
  'DM/LM-2/samples/conga-h.wav',
  'DM/LM-2/samples/conga-m.wav',
  'DM/LM-2/samples/conga-l.wav',
  'DRUMS/avl-drumkits-1.1/64-Maraca-1.wav',
  'ORCHESTRA/percussion/samples/cabasa/cabasa__025_mezzo-forte_effect.mp3',
  'ORCHESTRA/percussion/samples/cowbell/cowbell__025_mezzo-forte_damped.mp3',
  'DRUMS/avl-drumkits-1.1/56-Cowbell-1.wav',
  'ORCHESTRA/percussion/samples/woodblock/woodblock__025_mezzo-forte_struck-singly.mp3',
  'ORCHESTRA/percussion/samples/guiro/guiro__05_mezzo-forte_scraped.mp3',
  'DRUMS/avl-drumkits-1.1/39-HandClap-1.wav',
  'ORCHESTRA/percussion/samples/triangle/triangle__long_piano_struck-singly.mp3',
];

export const KEYBOARD_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'grand-piano',
    name: 'Grand Piano',
    category: 'keyboard',
    midiProgram: 0,
    sampleSet: 'acoustic_grand_piano',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.4,
    description: 'Concert acoustic grand piano — 88 sampled keys (A0–C8)',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'electric-piano',
    name: 'Electric Piano',
    category: 'keyboard',
    midiProgram: 4,
    sampleSet: 'electric_piano_1',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.5,
    description: 'Rhodes-style tine electric piano — authentic recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'upright-piano',
    name: 'Upright Piano',
    category: 'keyboard',
    midiProgram: 0,
    sampleSet: 'acoustic_grand_piano',
    soundfontBank: 'FatBoy',
    gainTrim: 3.4,
    description: 'Warm intimate upright-voiced acoustic piano — 88 sampled keys',
    licensedSource: 'FatBoy SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'soft-piano',
    name: 'Soft Piano',
    category: 'keyboard',
    midiProgram: 0,
    sampleSet: 'acoustic_grand_piano',
    soundfontBank: 'MusyngKite',
    gainTrim: 2.0,
    description: 'Mellow felt-style soft acoustic piano — gentle studio voicing',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'organ',
    name: 'Organ',
    category: 'keyboard',
    midiProgram: 18,
    sampleSet: 'rock_organ',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 1.9,
    description: 'Tonewheel organ — rich harmonic drawbars',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'stage-piano',
    name: 'Stage Piano',
    category: 'keyboard',
    midiProgram: 1,
    sampleSet: 'bright_acoustic_piano',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.4,
    description: 'Bright acoustic stage piano — clear concert projection',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'digital-piano',
    name: 'Digital Piano',
    category: 'keyboard',
    midiProgram: 5,
    sampleSet: 'electric_piano_2',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.4,
    description: 'Chorused digital FM electric piano — genuine sample bank',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'electric-organ',
    name: 'Electric Organ',
    category: 'keyboard',
    midiProgram: 16,
    sampleSet: 'drawbar_organ',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.8,
    description: 'Drawbar electric organ — authentic sampled stops',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'church-organ',
    name: 'Church Organ',
    category: 'keyboard',
    midiProgram: 19,
    sampleSet: 'church_organ',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 1.9,
    description: 'Cathedral pipe organ — genuine pipe recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'synthesizer',
    name: 'Synthesizer',
    category: 'keyboard',
    midiProgram: 81,
    sampleSet: 'lead_2_sawtooth',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.0,
    description: 'Recorded hardware synthesizer lead sample bank',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'tubular-bells',
    name: 'Tubular Bells',
    category: 'keyboard',
    midiProgram: 14,
    sampleSet: 'tubular_bells',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.0,
    description: 'Struck orchestral tubular bells — warm Christmas chime',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'glockenspiel',
    name: 'Glockenspiel',
    category: 'keyboard',
    midiProgram: 9,
    sampleSet: 'glockenspiel',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 1.9,
    description: 'Bright metallic bell keyboard — classic festive bell tone',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },


  {
    id: 'bright-piano',
    name: 'Bright Grand Piano',
    category: 'keyboard',
    midiProgram: 1,
    sampleSet: 'bright_acoustic_piano',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 1.5,
    description: 'Bright concert grand — a second, distinctly brighter piano recording',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'studio-piano',
    name: 'Studio Grand',
    category: 'keyboard',
    midiProgram: 0,
    sampleSet: 'acoustic_grand_piano',
    soundfontBank: 'MusyngKite',
    gainTrim: 1.5,
    description: 'Studio grand piano from the Musyng Kite bank — wider, darker voicing',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'concert-piano',
    name: 'Concert Grand',
    category: 'keyboard',
    midiProgram: 0,
    sampleSet: 'acoustic_grand_piano',
    soundfontBank: 'FatBoy',
    gainTrim: 1.5,
    description: 'Full concert-hall grand — deep body from the FatBoy bank',
    licensedSource: 'FatBoy SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'tine-piano',
    name: 'Tine Electric Piano',
    category: 'keyboard',
    midiProgram: 4,
    sampleSet: 'electric_piano_1',
    soundfontBank: 'MusyngKite',
    gainTrim: 1.9,
    description: 'Classic tine (Rhodes-style) electric piano — warm bell attack',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'reed-piano',
    name: 'Reed Electric Piano',
    category: 'keyboard',
    midiProgram: 4,
    sampleSet: 'electric_piano_1',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.0,
    description: 'Reed (Wurlitzer-style) electric piano — gritty, singing sustain',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'digital-stage-piano',
    name: 'Digital Stage Piano',
    category: 'keyboard',
    midiProgram: 5,
    sampleSet: 'electric_piano_2',
    soundfontBank: 'MusyngKite',
    gainTrim: 1.9,
    description: 'Modern digital stage piano — clear FM bell and glassy top',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'harpsichord',
    name: 'Harpsichord',
    category: 'keyboard',
    midiProgram: 6,
    sampleSet: 'harpsichord',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 1.7,
    description: 'Baroque harpsichord — plucked quill strings, no dynamics',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
];

export const STRINGS_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'solo-violin',
    name: 'Solo Violin',
    category: 'strings',
    midiProgram: 40,
    sampleSet: 'violin',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.2,
    description: 'Expressive solo concert violin — bowed acoustic recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'violin-section',
    name: 'Violin Section',
    category: 'strings',
    midiProgram: 40,
    sampleSet: 'violin',
    soundfontBank: 'MusyngKite',
    gainTrim: 2.3,
    description: 'Lush orchestral violin section voicing — distinct studio sample set',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'viola',
    name: 'Viola',
    category: 'strings',
    midiProgram: 41,
    sampleSet: 'viola',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.2,
    description: 'Warm alto orchestral viola — genuine bowed recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'cello',
    name: 'Cello',
    category: 'strings',
    midiProgram: 42,
    sampleSet: 'cello',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.3,
    description: 'Rich orchestral solo cello — full bowed resonance',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'double-bass',
    name: 'Double Bass',
    category: 'strings',
    midiProgram: 43,
    sampleSet: 'contrabass',
    soundfontBank: 'MusyngKite',
    gainTrim: 2.4,
    description: 'Deep bowed orchestral contrabass — verified full range',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'string-ensemble',
    name: 'String Ensemble',
    category: 'strings',
    midiProgram: 48,
    sampleSet: 'string_ensemble_1',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.1,
    description: 'Full orchestral string section — violins, violas, cellos & basses',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'orchestral-strings',
    name: 'Orchestral Strings',
    category: 'strings',
    midiProgram: 48,
    sampleSet: 'string_ensemble_1',
    soundfontBank: 'MusyngKite',
    gainTrim: 2.2,
    description: 'Symphonic concert-hall orchestral strings — lush wide ensemble',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'warm-strings',
    name: 'Warm Strings',
    category: 'strings',
    midiProgram: 49,
    sampleSet: 'string_ensemble_2',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.2,
    description: 'Slow-swell warm legato string ensemble — ideal for worship & ballads',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'cinematic-strings',
    name: 'Cinematic Strings',
    category: 'strings',
    midiProgram: 48,
    sampleSet: 'string_ensemble_1',
    soundfontBank: 'FatBoy',
    gainTrim: 2.5,
    description: 'Broad film-score cinematic string ensemble — rich dramatic swell',
    licensedSource: 'FatBoy SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'pizzicato-strings',
    name: 'Pizzicato Strings',
    category: 'strings',
    midiProgram: 45,
    sampleSet: 'pizzicato_strings',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.4,
    description: 'Plucked orchestral pizzicato strings — crisp rhythmic articulation',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

];

export const INDIAN_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'tabla',
    name: 'Tabla',
    category: 'indian',
    sampleSet: 'loofa_acoustic_tabla',
    isPercussive: true,
    gainTrim: 0.72,
    drumMap: TABLA_MAP,
    drumCycle: TABLA_CYCLE,
    description: 'Authentic acoustic Indian Tabla — Dayan (Na, Tin, Tun, Te) & Bayan (Dha, Dhin, Ge, Ke)',
    licensedSource: 'Freesound Acoustic Tabla by loofa (CC Sampling Plus 1.0 via tidalcycles/Dirt-Samples)',
  },
  {
    id: 'tanpura',
    name: 'Tanpura',
    category: 'indian',
    sampleSet: 'aditvishnu_tanpura',
    minMidi: 24,
    maxMidi: 84,
    gainTrim: 1.55,
    pitchedSamples: TANPURA_SAMPLES,
    description: 'Authentic acoustic Indian Tanpura drone strings (Sa, Pa, Ni, Kharaj — 48kHz PCM)',
    licensedSource: 'aditvishnu/tambura Recorded Tanpura Samples (MIT License)',
  },
  {
    id: 'flute',
    name: 'Flute',
    category: 'indian',
    midiProgram: 73,
    sampleSet: 'flute',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Acoustic concert / classical flute — genuine breathy woodwind recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'harmonium',
    name: 'Harmonium',
    category: 'indian',
    midiProgram: 20,
    sampleSet: 'reed_organ',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Acoustic free-reed pump organ / Indian Harmonium — full 88-key sampled reeds',
    licensedSource: 'FluidR3_GM Reed Organ / Harmonium (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'sitar',
    name: 'Sitar',
    category: 'indian',
    midiProgram: 104,
    sampleSet: 'sitar',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.0,
    description: 'Indian sitar — buzzing sympathetic strings on a plucked raga voice',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'ektara',
    name: 'Ektara',
    category: 'indian',
    midiProgram: 105,
    sampleSet: 'ektara_single_string',
    isPercussive: false,
    pitchedSamples: EKTARA_SAMPLES,
    gainTrim: 1.5,
    description: 'One-string gourd drone — a single plucked, resonant string held for a raga bed',
    licensedSource:
      'Tanpura string recordings (aditvishnu.github.io/tambura). Real plucked strings, voiced as a single string; not an ektara field recording',
  },
];

export const GUITAR_INSTRUMENTS: InstrumentDef[] = [

  {
    id: 'acoustic-guitar',
    name: 'Acoustic Guitar',
    category: 'guitar',
    midiProgram: 25,
    sampleSet: 'acoustic_guitar_steel',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Acoustic steel-string guitar — genuine fingerpicked samples',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'classical-guitar',
    name: 'Classical Guitar',
    category: 'guitar',
    midiProgram: 24,
    sampleSet: 'acoustic_guitar_nylon',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.1,
    description: 'Spanish classical nylon-string guitar — genuine recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'electric-guitar',
    name: 'Electric Guitar',
    category: 'guitar',
    midiProgram: 26,
    sampleSet: 'electric_guitar_jazz',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.0,
    description: 'Warm hollowbody electric guitar — genuine recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'clean-electric-guitar',
    name: 'Clean Electric Guitar',
    category: 'guitar',
    midiProgram: 27,
    sampleSet: 'electric_guitar_clean',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Clean electric guitar — bright single-coil amp tone',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'distorted-electric-guitar',
    name: 'Distorted Electric Guitar',
    category: 'guitar',
    midiProgram: 30,
    sampleSet: 'distortion_guitar',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 1.8,
    description: 'High-gain distorted electric guitar — genuine amp distortion',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'steel-guitar',
    name: 'Steel Guitar',
    category: 'guitar',
    midiProgram: 25,
    sampleSet: 'acoustic_guitar_steel',
    soundfontBank: 'MusyngKite',
    gainTrim: 2.6,
    description: 'Steel-string dreadnought guitar — bright resonant acoustic samples',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: '12-string-guitar',
    name: '12-String Guitar',
    category: 'guitar',
    midiProgram: 25,
    sampleSet: 'acoustic_guitar_steel',
    soundfontBank: 'FatBoy',
    minMidi: 24,
    gainTrim: 3.0,
    description: 'Bright steel-string acoustic guitar voicing — distinct sampled set',
    licensedSource: 'FatBoy SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'nylon-guitar',
    name: 'Nylon Guitar',
    category: 'guitar',
    midiProgram: 24,
    sampleSet: 'acoustic_guitar_nylon',
    soundfontBank: 'MusyngKite',
    maxMidi: 96,
    gainTrim: 2.0,
    description: 'Classical nylon-string guitar — soft rounded fingerstyle tone',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'jazz-guitar',
    name: 'Jazz Guitar',
    category: 'guitar',
    midiProgram: 26,
    sampleSet: 'electric_guitar_jazz',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.1,
    description: 'Hollow-body jazz guitar — warm mellow comping and single lines',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'overdrive-guitar',
    name: 'Overdrive Guitar',
    category: 'guitar',
    midiProgram: 29,
    sampleSet: 'overdriven_guitar',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 1.5,
    description: 'Overdriven electric guitar — singing rock lead with real amp bite',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'muted-guitar',
    name: 'Muted Guitar',
    category: 'guitar',
    midiProgram: 28,
    sampleSet: 'electric_guitar_clean',
    soundfontBank: 'MusyngKite',
    maxMidi: 96,
    gainTrim: 2.2,
    description: 'Palm-muted electric guitar — tight percussive funk and pop chops',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  // Folk plucks last, so every pre-existing guitar keeps its position in the picker.
  // No mandolin here on purpose. There is no mandolin set in FluidR3_GM,
  // MusyngKite or FatBoy, and General MIDI has no mandolin program either
  // (105 is Banjo). This entry used to point at a set that does not exist, so
  // the instrument could never make a sound - it only ever produced
  // "sample unavailable". Offering an instrument that cannot be heard is worse
  // than not offering it, so it is gone until a licensed mandolin sample is
  // available. See SOUNDFONT_SETS in soundfontSets.ts for the guard test.
  {
    id: 'banjo',
    name: 'Banjo',
    category: 'guitar',
    midiProgram: 105,
    sampleSet: 'banjo',
    soundfontBank: 'MusyngKite',
    gainTrim: 1.5,
    description: 'Five-string clawhammer banjo — sharp, percussive plucked attack',
    licensedSource: 'MusyngKite soundfont (CC BY 3.0 via midi-js-soundfonts), program 105',
  },
];

export const BASS_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'electric-bass',
    name: 'Bass Guitar',
    category: 'bass',
    midiProgram: 33,
    sampleSet: 'electric_bass_finger',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 84,
    gainTrim: 2.1,
    description: 'Electric fingered bass guitar — warm fundamental punch',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'acoustic-bass',
    name: 'Acoustic Bass',
    category: 'bass',
    midiProgram: 32,
    sampleSet: 'acoustic_bass',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.1,
    description: 'Upright acoustic double bass — plucked real wood resonance',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'fingerstyle-bass',
    name: 'Fingerstyle Bass',
    category: 'bass',
    midiProgram: 33,
    sampleSet: 'electric_bass_finger',
    soundfontBank: 'MusyngKite',
    gainTrim: 1.7,
    description: 'Fingerstyle electric bass — distinct studio-sampled set',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'pick-bass',
    name: 'Pick Bass',
    category: 'bass',
    midiProgram: 34,
    sampleSet: 'electric_bass_pick',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 84,
    gainTrim: 2.1,
    description: 'Picked electric bass — crisp plectrum attack',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'slap-bass',
    name: 'Slap Bass',
    category: 'bass',
    midiProgram: 36,
    sampleSet: 'slap_bass_1',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 84,
    gainTrim: 2.0,
    description: 'Funk slap electric bass — authentic thumb & pop samples',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'synth-bass',
    name: 'Synth Bass',
    category: 'bass',
    midiProgram: 38,
    sampleSet: 'synth_bass_1',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.4,
    description: 'Recorded analog hardware synth bass samples',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
];

export const DRUM_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'acoustic-kit',
    name: 'Acoustic Drum Kit',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'pearl_master_studio_avl',
    isPercussive: true,
    gainTrim: 0.55,
    drumMap: ACOUSTIC_KIT_MAP,
    description: 'Full acoustic drum kit (kick, snare, hats, toms, cymbals, percussion)',
    licensedSource: 'Pearl Master Studio (CC BY 3.0) & AVL Drumkits 1.1 (CC BY-SA) via oramics/sampled',
  },
  {
    id: 'electronic-kit',
    name: 'Electronic Drum Kit',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'roland_tr505',
    isPercussive: true,
    gainTrim: 0.6,
    drumMap: ELECTRONIC_KIT_MAP,
    description: 'Roland TR-505 hardware drum machine recordings',
    licensedSource: 'Roland TR-505 Samples (Public Domain via oramics/sampled)',
  },
  {
    id: 'kick',
    name: 'Kick',
    category: 'drums',
    midiProgram: 36,
    sampleSet: 'acoustic_kick',
    isPercussive: true,
    gainTrim: 0.55,
    drumMap: {
      35: 'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
      36: 'DRUMS/pearl-master-studio/samples/kick-01.wav',
    },
    drumCycle: KICK_SAMPLES,
    description: 'Recorded acoustic bass/kick drums (Pearl Master Studio & Ludwig 26")',
    licensedSource: 'Pearl Master Studio (CC BY 3.0) & AVL Drumkits 1.1 (CC BY-SA) via oramics/sampled',
  },
  {
    id: 'snare',
    name: 'Snare',
    category: 'drums',
    midiProgram: 38,
    sampleSet: 'acoustic_snare',
    isPercussive: true,
    gainTrim: 0.55,
    drumMap: {
      37: 'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
      38: 'DRUMS/pearl-master-studio/samples/snare-01.wav',
      40: 'DRUMS/pearl-master-studio/samples/snare-02.wav',
    },
    drumCycle: SNARE_SAMPLES,
    description: 'Recorded acoustic snare drums, rimshots & sidestick',
    licensedSource: 'Pearl Master Studio (CC BY 3.0) & AVL Drumkits 1.1 (CC BY-SA) via oramics/sampled',
  },
  {
    id: 'hihat',
    name: 'Hi-Hat',
    category: 'drums',
    midiProgram: 42,
    sampleSet: 'acoustic_hihat',
    isPercussive: true,
    gainTrim: 0.55,
    drumMap: {
      42: 'DRUMS/pearl-master-studio/samples/hihat-closed.wav',
      44: 'DRUMS/avl-drumkits-1.1/44-SabianRockHatPedal-1.wav',
      46: 'DRUMS/pearl-master-studio/samples/hihat-open.wav',
    },
    drumCycle: HIHAT_SAMPLES,
    description: 'Recorded acoustic closed, pedal, semi-open & open hi-hats',
    licensedSource: 'Pearl Master Studio (CC BY 3.0) & AVL Drumkits 1.1 (CC BY-SA) via oramics/sampled',
  },
  {
    id: 'cymbals',
    name: 'Cymbals',
    category: 'drums',
    midiProgram: 49,
    sampleSet: 'acoustic_cymbals',
    isPercussive: true,
    gainTrim: 0.55,
    drumMap: {
      49: 'DRUMS/pearl-master-studio/samples/crash-01.wav',
      51: 'DRUMS/pearl-master-studio/samples/ride-01.wav',
      52: 'DRUMS/pearl-master-studio/samples/crash-02.wav',
      53: 'DRUMS/avl-drumkits-1.1/53-SabianAAX20RideBell-1.wav',
      55: 'DRUMS/pearl-master-studio/samples/splash-01.wav',
      57: 'DRUMS/pearl-master-studio/samples/crash-02.wav',
      59: 'DRUMS/pearl-master-studio/samples/ride-02.wav',
    },
    drumCycle: CYMBAL_SAMPLES,
    description: 'Recorded crash, ride, ride bell & splash cymbals',
    licensedSource: 'Pearl Master Studio (CC BY 3.0) & AVL Drumkits 1.1 (CC BY-SA) via oramics/sampled',
  },
  {
    id: 'toms',
    name: 'Toms',
    category: 'drums',
    midiProgram: 47,
    sampleSet: 'acoustic_toms',
    isPercussive: true,
    gainTrim: 0.55,
    drumMap: {
      41: 'DRUMS/pearl-master-studio/samples/tom-03.wav',
      43: 'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
      45: 'DRUMS/pearl-master-studio/samples/tom-02.wav',
      47: 'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
      48: 'DRUMS/pearl-master-studio/samples/tom-01.wav',
      50: 'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
    },
    drumCycle: TOM_SAMPLES,
    description: 'Recorded floor, mid & rack acoustic toms',
    licensedSource: 'Pearl Master Studio (CC BY 3.0) & AVL Drumkits 1.1 (CC BY-SA) via oramics/sampled',
  },
  {
    id: 'percussion',
    name: 'Percussion',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'orchestral_world_percussion',
    isPercussive: true,
    gainTrim: 0.7,
    drumMap: {
      39: 'DRUMS/avl-drumkits-1.1/39-HandClap-1.wav',
      54: 'ORCHESTRA/percussion/samples/tambourine/tambourine__025_forte_hand.mp3',
      56: 'ORCHESTRA/percussion/samples/cowbell/cowbell__025_mezzo-forte_damped.mp3',
      60: 'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
      62: 'DM/LM-2/samples/conga-h.wav',
      63: 'DM/LM-2/samples/conga-m.wav',
      64: 'DM/LM-2/samples/conga-l.wav',
      69: 'ORCHESTRA/percussion/samples/cabasa/cabasa__025_mezzo-forte_effect.mp3',
      70: 'DRUMS/avl-drumkits-1.1/64-Maraca-1.wav',
      73: 'ORCHESTRA/percussion/samples/guiro/guiro__05_mezzo-forte_scraped.mp3',
      76: 'ORCHESTRA/percussion/samples/woodblock/woodblock__025_mezzo-forte_struck-singly.mp3',
      81: 'ORCHESTRA/percussion/samples/triangle/triangle__long_piano_struck-singly.mp3',
    },
    drumCycle: PERCUSSION_SAMPLES,
    description: 'Recorded tambourine, djembe, congas, maraca, cabasa, cowbell, woodblock, guiro & triangle',
    licensedSource: 'Philharmonia Orchestra (CC BY-SA 3.0), AVL Drumkits 1.1 (CC BY-SA) & LinnDrum LM-2 (Public Domain) via oramics/sampled',
  },
  {
    id: 'sleigh-bells',
    name: 'Sleigh Bells',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'philharmonia_sleigh_bells',
    isPercussive: true,
    gainTrim: 0.75,
    drumMap: {
      60: 'ORCHESTRA/percussion/samples/sleigh%20bells/sleigh-bells__05_mezzo-forte_shaken.mp3',
      61: 'ORCHESTRA/percussion/samples/sleigh%20bells/sleigh-bells__long_mezzo-forte_shaken.mp3',
    },
    drumCycle: [
      'ORCHESTRA/percussion/samples/sleigh%20bells/sleigh-bells__05_mezzo-forte_shaken.mp3',
      'ORCHESTRA/percussion/samples/sleigh%20bells/sleigh-bells__long_forte_shaken.mp3',
    ],
    description: 'Recorded orchestral sleigh/jingle bells — shaken festive jingle',
    licensedSource: 'Philharmonia Orchestra Percussion (CC BY-SA 3.0) via oramics/sampled',
  },
  {
    id: 'shaker',
    name: 'Shaker',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'philharmonia_shakers',
    isPercussive: true,
    gainTrim: 0.8,
    drumMap: {
      60: 'ORCHESTRA/percussion/samples/lemon%20shaker/lemon-shaker__long_mezzo-forte_shaken.mp3',
      61: 'ORCHESTRA/percussion/samples/banana%20shaker/banana-shaker__long_forte_shaken.mp3',
    },
    drumCycle: [
      'ORCHESTRA/percussion/samples/lemon%20shaker/lemon-shaker__long_mezzo-forte_shaken.mp3',
      'ORCHESTRA/percussion/samples/banana%20shaker/banana-shaker__long_forte_shaken.mp3',
    ],
    description: 'Recorded hand shakers — soft sustained festive shaker',
    licensedSource: 'Philharmonia Orchestra Percussion (CC BY-SA 3.0) via oramics/sampled',
  },

  {
    id: 'dhol',
    name: 'Dhol',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'dhol_hybrid_voicing',
    isPercussive: true,
    gainTrim: 1.3,
    drumMap: DHOL_MAP,
    description:
      'Punjabi festival double-headed drum — recorded djembe bass head under struck tom stick-head',
    licensedSource:
      'Philharmonia Orchestra djembe (CC BY-SA 3.0) + AVL Drumkits 1.1 and Pearl Master Studio (via oramics/sampled). No dhol recording exists in the collection, so this is a hybrid voicing, not a field recording',
  },
  {
    id: 'tavil',
    name: 'Tavil',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'tavil_hybrid_voicing',
    isPercussive: true,
    gainTrim: 1.25,
    drumMap: TAVIL_MAP,
    description:
      'Tamil temple barrel drum — hand tone on the low head, stick strokes on the high head',
    licensedSource:
      'Philharmonia Orchestra djembe (CC BY-SA 3.0) + AVL Drumkits 1.1 and Pearl Master Studio (via oramics/sampled). A hybrid voicing, not a tavil field recording',
  },
  {
    id: 'manjira',
    name: 'Manjira / Chimta',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'manjira_chimta_metal',
    isPercussive: true,
    gainTrim: 1.15,
    drumMap: MANJIRA_MAP,
    description:
      'Small metal hand cymbals (Manjira) and the rattling tongued Chimta — tight ring, open shimmer and jingles',
    licensedSource:
      'Pearl Master Studio splashes, hi-hats and cymbals + AVL Drumkits tambourine and cowbell (via oramics/sampled). Struck metal percussion standing in for Indian hand cymbals: a hybrid voicing, not a Manjira field recording',
  },
  {
    id: 'dholak',
    name: 'Dholak',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'loofa_acoustic_tabla_dholak_voicing',
    isPercussive: true,
    gainTrim: 1.4,
    drumMap: DHOLAK_MAP,
    description:
      'North-Indian dholak hand drum — real tabla strokes voiced as a dholak bass/treble pair',
    licensedSource:
      'Freesound Acoustic Tabla by loofa (CC Sampling Plus 1.0 via tidalcycles/Dirt-Samples) + Philharmonia Orchestra djembe',
  },
  {
    id: 'jazz-kit',
    name: 'Jazz Drum Kit',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'pearl_master_studio_jazz_selection',
    isPercussive: true,
    gainTrim: 1.05,
    drumMap: JAZZ_KIT_MAP,
    description: 'Jazz brush-and-stick kit — light ride, foot hat, shallow kick',
    licensedSource: 'Pearl Master Studio + AVL Drumkits 1.1 (via oramics/sampled)',
  },
  {
    id: 'dj-kit',
    name: 'DJ / Club Kit',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'roland_tr808_tr909_lm2',
    isPercussive: true,
    gainTrim: 0.95,
    drumMap: DJ_KIT_MAP,
    description: 'Club drum machine — TR-808 sub kick, house clap, 909 snare and long hats',
    licensedSource: 'Roland TR-808 / TR-909 / Linn LM-2 hardware recordings (via oramics/sampled)',
  },
  {
    id: 'house-kit',
    name: 'House Kit',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'roland_tr909_detroit',
    isPercussive: true,
    gainTrim: 1.0,
    drumMap: HOUSE_KIT_MAP,
    description: 'House / techno kit — punchy 909 kick, off-beat hats and rim clicks',
    licensedSource: 'Roland TR-909 recordings, Detroit set (via oramics/sampled)',
  },
  {
    id: 'dappu',
    name: 'Dappu (Telugu folk drum)',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'dappu_hybrid_voicing',
    isPercussive: true,
    gainTrim: 1.3,
    drumMap: DAPPU_MAP,
    description:
      'Telugu dappu frame drum — open hand tone, deep bass head and thin-stick strokes for folk rhythms',
    licensedSource:
      'Philharmonia Orchestra djembe & tambourine (CC BY-SA 3.0), Pearl Master Studio and AVL Drumkits 1.1 (via oramics/sampled). No dappu field recording exists in the collection, so this is a hybrid voicing, not a field recording',
  },
  {
    id: 'latin',
    name: 'Latin Percussion Kit',
    category: 'drums',
    midiProgram: 0,
    sampleSet: 'latin_percussion',
    isPercussive: true,
    gainTrim: 0.9,
    drumMap: LATIN_MAP,
    description:
      'Latin percussion battery — congas, cowbell, guiro, maraca, cabasa, woodblock and tambourine',
    licensedSource:
      'LinnDrum LM-2 congas (Public Domain), Philharmonia Orchestra world percussion (CC BY-SA 3.0) & AVL Drumkits 1.1 (via oramics/sampled)',
  },
];

export const OTHER_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'synth-pad',
    name: 'Synth Pad',
    category: 'other',
    midiProgram: 89,
    sampleSet: 'pad_2_warm',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Lush warm ambient synth pad — recorded hardware pad bank',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'brass-section',
    name: 'Brass',
    category: 'other',
    midiProgram: 61,
    sampleSet: 'brass_section',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 1.8,
    description: 'Orchestral & studio brass section — trumpets, trombones & horns',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'choir',
    name: 'Choir',
    category: 'other',
    midiProgram: 52,
    sampleSet: 'choir_aahs',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.1,
    description: 'Vocal Choir Aahs ensemble — authentic recorded choir',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'woodblock',
    name: 'Woodblock',
    category: 'other',
    midiProgram: 115,
    sampleSet: 'woodblock',
    soundfontBank: 'FluidR3_GM',
    isPercussive: true,
    gainTrim: 2.0,
    description: 'Recorded pitched orchestral woodblock',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'string-quartet',
    name: 'String Quartet',
    category: 'strings',
    midiProgram: 48,
    sampleSet: 'string_ensemble_2',
    soundfontBank: 'MusyngKite',
    gainTrim: 2.2,
    description: 'Close chamber string quartet — intimate small-ensemble bowing',
    licensedSource: 'Musyng Kite SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'ostinato-strings',
    name: 'Ostinato Strings',
    category: 'strings',
    midiProgram: 48,
    sampleSet: 'string_ensemble_1',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.35,
    description: 'Tight short-bow string section — built for driving repeated figures',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'epic-orchestra',
    name: 'Epic Orchestra',
    category: 'other',
    midiProgram: 48,
    sampleSet: 'string_ensemble_1',
    soundfontBank: 'FatBoy',
    maxMidi: 96,
    gainTrim: 2.3,
    description: 'Full film-score orchestra bed — huge string and brass body',
    licensedSource: 'FatBoy SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'piccolo',
    name: 'Piccolo',
    category: 'other',
    midiProgram: 72,
    sampleSet: 'piccolo',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.3,
    description: 'Orchestral piccolo — piercing high woodwind, an octave above the flute',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'oboe',
    name: 'Oboe',
    category: 'other',
    midiProgram: 68,
    sampleSet: 'oboe',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Orchestral oboe — reedy double-reed solo voice',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'clarinet',
    name: 'Clarinet',
    category: 'other',
    midiProgram: 71,
    sampleSet: 'clarinet',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Orchestral clarinet — warm hollow chalumeau register',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'bassoon',
    name: 'Bassoon',
    category: 'other',
    midiProgram: 70,
    sampleSet: 'bassoon',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 88,
    gainTrim: 2.2,
    description: 'Orchestral bassoon — deep reedy bass of the woodwind section',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'english-horn',
    name: 'English Horn',
    category: 'other',
    midiProgram: 69,
    sampleSet: 'english_horn',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Cor anglais — plaintive alto double reed, a fifth below the oboe',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'saxophone',
    name: 'Saxophone',
    category: 'other',
    midiProgram: 65,
    sampleSet: 'tenor_sax',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 88,
    gainTrim: 2.1,
    description: 'Tenor sax — smoky jazz lead and section voice',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'alto-sax',
    name: 'Alto Sax',
    category: 'other',
    midiProgram: 65,
    sampleSet: 'alto_sax',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 88,
    gainTrim: 2.1,
    description: 'Alto sax — bright, singing jazz and pop horn',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'trumpet',
    name: 'Trumpet',
    category: 'other',
    midiProgram: 56,
    sampleSet: 'trumpet',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 88,
    gainTrim: 2.1,
    description: 'Solo trumpet — bright brass lead with real attack and bloom',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'trombone',
    name: 'Trombone',
    category: 'other',
    midiProgram: 57,
    sampleSet: 'trombone',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 84,
    gainTrim: 2.2,
    description: 'Tenor trombone — full brass slide voice',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'french-horn',
    name: 'French Horn',
    category: 'other',
    midiProgram: 60,
    sampleSet: 'french_horn',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 88,
    gainTrim: 2.2,
    description: 'French horn — round noble brass, the classic film-score colour',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },

  {
    id: 'timpani',
    name: 'Timpani',
    category: 'other',
    midiProgram: 47,
    sampleSet: 'timpani',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 72,
    gainTrim: 1.8,
    description: 'Orchestral timpani — tuned kettledrum with real skin resonance',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
];

export const INSTRUMENT_STYLE_PRESETS: InstrumentStylePreset[] = [
  {
    id: 'classical',
    name: 'Classical',
    description: 'Concert Grand Piano with refined classical accompaniment',
    instrumentId: 'grand-piano',
    arrangerStyle: 'classical',
    tempo: 72,
  },
  {
    id: 'cinematic',
    name: 'Cinematic',
    description: 'Wide Cinematic Strings with epic orchestral accompaniment',
    instrumentId: 'cinematic-strings',
    arrangerStyle: 'cinematic',
    tempo: 76,
  },
  {
    id: 'worship',
    name: 'Worship',
    description: 'Grand Piano with warm worship pad & sustained chords',
    instrumentId: 'grand-piano',
    arrangerStyle: 'worship',
    tempo: 76,
  },
  {
    id: 'ambient',
    name: 'Ambient',
    description: 'Lush Synth Pad with spacious atmospheric sustain',
    instrumentId: 'synth-pad',
    arrangerStyle: 'ambient',
    tempo: 66,
  },
  {
    id: 'soft',
    name: 'Soft',
    description: 'Mellow Soft Piano with gentle piano-ballad accompaniment',
    instrumentId: 'soft-piano',
    arrangerStyle: 'piano-ballad',
    tempo: 64,
  },
  {
    id: 'orchestral',
    name: 'Orchestral',
    description: 'Symphonic Orchestral Strings for full string arrangements',
    instrumentId: 'orchestral-strings',
    arrangerStyle: 'classical',
    tempo: 74,
  },
  {
    id: 'indian-classical',
    name: 'Indian Classical',
    description: 'Harmonium lead with authentic rhythmic Tabla & Tanpura drone',
    instrumentId: 'harmonium',
    arrangerStyle: 'indian-classical',
    tempo: 88,
  },
];

export const ALL_INSTRUMENTS: InstrumentDef[] = [
  ...KEYBOARD_INSTRUMENTS,
  ...STRINGS_INSTRUMENTS,
  ...INDIAN_INSTRUMENTS,
  ...GUITAR_INSTRUMENTS,
  ...BASS_INSTRUMENTS,
  ...DRUM_INSTRUMENTS,
  ...OTHER_INSTRUMENTS,
];

const INSTRUMENTS_BY_ID = new Map<string, InstrumentDef>(ALL_INSTRUMENTS.map((inst) => [inst.id, inst]));

export function getInstrument(id: string): InstrumentDef | undefined {
  return INSTRUMENTS_BY_ID.get(id);
}

export function isDrumInstrument(instrumentId: string): boolean {
  const inst = getInstrument(instrumentId);
  return Boolean(inst?.isPercussive || inst?.category === 'drums');
}

// Note definitions for keyboard
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const SOUNDFONT_NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
export const WHITE_NOTES = [0, 2, 4, 5, 7, 9, 11]; // C D E F G A B

export function midiToNoteName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  const pc = ((midi % 12) + 12) % 12;
  return `${NOTE_NAMES[pc]}${octave}`;
}

/**
 * Soundfont note naming used by gleitz/midi-js-soundfonts (uses flats: Db, Eb, Gb, Ab, Bb).
 */
export function midiToSoundfontNoteName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  const pc = ((midi % 12) + 12) % 12;
  return `${SOUNDFONT_NOTE_NAMES[pc]}${octave}`;
}

export function noteNameToMidi(name: string): number {
  const match = name.match(/^([A-G]#?)(-?\d+)$/);
  if (!match) throw new Error(`Invalid note ${name}`);
  const [, note, octStr] = match;
  const octave = parseInt(octStr, 10);
  const idx = NOTE_NAMES.indexOf(note as (typeof NOTE_NAMES)[number]);
  if (idx < 0) throw new Error(`Invalid note ${name}`);
  return (octave + 1) * 12 + idx;
}

// Generate keyboard layout for given octave range
export function getKeyboardNotes(
  startOctave: number,
  octaves: number,
): Array<{ midi: number; name: string; noteLetter: string; isBlack: boolean }> {
  const notes = [];
  const startMidi = noteNameToMidi(`C${startOctave}`);
  const endMidi = startMidi + octaves * 12;
  for (let midi = startMidi; midi < endMidi; midi++) {
    const pc = ((midi % 12) + 12) % 12;
    const isBlack = !WHITE_NOTES.includes(pc);
    notes.push({ midi, name: midiToNoteName(midi), noteLetter: NOTE_NAMES[pc], isBlack });
  }
  return notes;
}

function toAbsoluteSampleUrl(pathOrUrl: string): string {
  // Full http(s) URLs and page-relative paths (the vendored ./audio/samples/…)
  // are already complete; only bare oramics-relative paths (DRUMS/…, DM/…,
  // ORCHESTRA/…) get the base prepended.
  if (/^https?:\/\//i.test(pathOrUrl) || pathOrUrl.startsWith('./') || pathOrUrl.startsWith('/')) return pathOrUrl;
  return `${ORAMICS_SAMPLED_BASE}/${pathOrUrl}`;
}

function resolveDrumPath(inst: InstrumentDef, midiNote: number): string | null {
  if (inst.drumMap && inst.drumMap[midiNote]) {
    return inst.drumMap[midiNote];
  }
  if (inst.drumCycle && inst.drumCycle.length > 0) {
    const idx = ((midiNote % inst.drumCycle.length) + inst.drumCycle.length) % inst.drumCycle.length;
    return inst.drumCycle[idx];
  }
  if (inst.drumMap) {
    // Fold any note above the mapped range back into it, so the top of the
    // keyboard still plays the drum instead of going silent. Previously notes
    // above 59 resolved to null and the key did nothing, which mattered for
    // the melodic octave range (C3-C6) these instruments are played across.
    const mapped = Object.keys(inst.drumMap).map(Number);
    const lo = Math.min(...mapped);
    const hi = Math.max(...mapped);
    const span = hi - lo + 1;
    const folded = lo + (((midiNote - lo) % span) + span) % span;
    if (inst.drumMap[folded]) return inst.drumMap[folded];
  }
  return null;
}

/**
 * Resolves the exact genuine sample URL AND playbackRate for `(instrumentId, midiNote)`.
 * Never substitutes an unrelated instrument.
 */
export function resolveInstrumentSample(instrumentId: string, midiNote: number): ResolvedSample | null {
  const inst = getInstrument(instrumentId);
  if (!inst || !Number.isInteger(midiNote) || midiNote < 0 || midiNote > 127) {
    return null;
  }

  if (inst.drumMap || inst.drumCycle) {
    const relOrAbs = resolveDrumPath(inst, midiNote);
    if (!relOrAbs) return null;
    return { url: toAbsoluteSampleUrl(relOrAbs), playbackRate: 1 };
  }

  if (inst.pitchedSamples && inst.pitchedSamples.length > 0) {
    const minMidi = inst.minMidi ?? MIN_MELODIC_MIDI;
    const maxMidi = inst.maxMidi ?? MAX_MELODIC_MIDI;
    if (midiNote < minMidi || midiNote > maxMidi) return null;
    let best = inst.pitchedSamples[0];
    let bestDist = Math.abs(midiNote - best.baseMidi);
    for (const entry of inst.pitchedSamples) {
      const dist = Math.abs(midiNote - entry.baseMidi);
      if (dist < bestDist) {
        best = entry;
        bestDist = dist;
      }
    }
    const playbackRate = 2 ** ((midiNote - best.baseMidi) / 12);
    return { url: toAbsoluteSampleUrl(best.url), playbackRate };
  }

  if (!inst.soundfontBank) return null;

  const minMidi = inst.minMidi ?? MIN_MELODIC_MIDI;
  const maxMidi = inst.maxMidi ?? MAX_MELODIC_MIDI;
  if (midiNote < minMidi || midiNote > maxMidi) return null;

  const noteFile = midiToSoundfontNoteName(midiNote);
  return {
    url: `${SOUNDFONT_BASE}/${inst.soundfontBank}/${inst.sampleSet}-mp3/${noteFile}.mp3`,
    playbackRate: 1,
  };
}

/**
 * Returns the verified genuine sample URL for a given instrument ID and MIDI note,
 * or empty string '' if the instrument ID is unknown or the note is out of range.
 */
export function getSampleUrl(instrumentId: string, midiNote: number): string {
  return resolveInstrumentSample(instrumentId, midiNote)?.url ?? '';
}

/**
 * Enumerates every unique sample URL referenced by an instrument definition.
 */
export function getInstrumentSampleUrls(instrumentId: string, allMelodicNotes = false): string[] {
  const inst = getInstrument(instrumentId);
  if (!inst) return [];
  const urls = new Set<string>();
  if (inst.drumMap) {
    for (const rel of Object.values(inst.drumMap)) {
      urls.add(toAbsoluteSampleUrl(rel));
    }
  }
  if (inst.drumCycle) {
    for (const rel of inst.drumCycle) {
      urls.add(toAbsoluteSampleUrl(rel));
    }
  }
  if (inst.pitchedSamples) {
    for (const entry of inst.pitchedSamples) {
      urls.add(toAbsoluteSampleUrl(entry.url));
    }
  }
  if (inst.soundfontBank) {
    const minMidi = inst.minMidi ?? MIN_MELODIC_MIDI;
    const maxMidi = inst.maxMidi ?? MAX_MELODIC_MIDI;
    if (allMelodicNotes) {
      for (let midi = minMidi; midi <= maxMidi; midi++) {
        const u = getSampleUrl(instrumentId, midi);
        if (u) urls.add(u);
      }
    } else {
      for (const midi of [minMidi, 36, 48, 60, 61, 64, 67, 72, maxMidi]) {
        const u = getSampleUrl(instrumentId, midi);
        if (u) urls.add(u);
      }
    }
  }
  return [...urls];
}

export const SAMPLE_CACHE_NAME = 'wishes-instrument-samples-v3';

export async function loadInstrumentSample(
  instrumentId: string,
  midiNote: number,
  ctx?: AudioContext,
): Promise<AudioBuffer | null> {
  const url = getSampleUrl(instrumentId, midiNote);
  if (!url) {
    throw new Error(`No genuine sample URL available for instrument "${instrumentId}" at MIDI ${midiNote}`);
  }
  const AudioCtx = typeof globalThis !== 'undefined'
    ? (globalThis.AudioContext || (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
    : undefined;
  const audioCtx = ctx ?? (AudioCtx ? new AudioCtx() : null);
  if (!audioCtx) return null;

  let response: Response | undefined;
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(SAMPLE_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) response = cached;
    } catch {
      // Cache API unavailable
    }
  }

  if (!response) {
    response = await fetch(url, { mode: 'cors' });
  }
  if (!response.ok) {
    throw new Error(`Genuine sample unavailable for "${instrumentId}" MIDI ${midiNote} (HTTP ${response.status}): ${url}`);
  }

  const bytes = await response.arrayBuffer();
  const decoded = await audioCtx.decodeAudioData(bytes.slice(0));

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(SAMPLE_CACHE_NAME);
      const contentType = response.headers.get('content-type') || (url.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg');
      await cache.put(url, new Response(bytes.slice(0), { headers: { 'Content-Type': contentType } }));
    } catch {
      // Ignore cache write errors
    }
  }

  return decoded;
}

export const INSTRUMENT_CATEGORIES: Array<{ id: InstrumentCategory; name: string }> = [
  { id: 'keyboard', name: 'Keyboards' },
  { id: 'strings', name: 'Strings & Orchestral' },
  { id: 'indian', name: 'Indian' },
  { id: 'guitar', name: 'Guitar' },
  { id: 'bass', name: 'Bass' },
  { id: 'drums', name: 'Drums' },
  { id: 'other', name: 'Synth, Brass & Choir' },
];

export function getInstrumentsByCategory(category: InstrumentCategory): InstrumentDef[] {
  return ALL_INSTRUMENTS.filter((inst) => inst.category === category);
}

export function instrumentTrackName(instrumentId: string): string {
  const inst = getInstrument(instrumentId);
  return inst ? `${inst.name} Track` : 'Instrument Track';
}
