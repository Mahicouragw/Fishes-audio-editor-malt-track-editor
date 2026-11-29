/**
 * Real Instrument Studio — Authentic Sampled Instruments
 *
 * Every instrument maps directly to genuine, verified recorded audio samples with
 * open usage licenses:
 * - Melodic instruments: FluidR3_GM (MIT / CC BY 3.0), MusyngKite (CC BY-SA 3.0),
 *   and FatBoy (CC BY-SA 3.0) via gleitz/midi-js-soundfonts (88 individual notes A0–C8, MP3).
 * - Acoustic drums & pieces: Pearl Master Studio Pack 1 (CC BY 3.0) and
 *   AVL Drumkits 1.1 (CC BY-SA) via oramics/sampled (16-bit 44.1kHz WAV).
 * - Electronic drum kit: Roland TR-505 hardware recordings (Public Domain) via oramics/sampled (WAV).
 * - Percussion: Philharmonia Orchestra Percussion (CC BY-SA 3.0, MP3),
 *   AVL Drumkits 1.1 (CC BY-SA, WAV), and LinnDrum LM-2 (Public Domain, WAV) via oramics/sampled.
 *
 * No oscillator synthesis, no AI-generated audio, and no silent piano fallback.
 */

export type InstrumentCategory = 'instruments' | 'bass' | 'drums' | 'other';
export type KeyboardType =
  | 'grand-piano'
  | 'upright-piano'
  | 'electric-piano'
  | 'stage-piano'
  | 'digital-piano'
  | 'organ'
  | 'synthesizer'
  | 'electric-organ'
  | 'church-organ';
export type GuitarType =
  | 'acoustic-guitar'
  | 'classical-guitar'
  | 'electric-guitar'
  | 'clean-electric-guitar'
  | 'distorted-electric-guitar'
  | 'steel-guitar'
  | '12-string-guitar';
export type BassType =
  | 'electric-bass'
  | 'acoustic-bass'
  | 'fingerstyle-bass'
  | 'pick-bass'
  | 'slap-bass'
  | 'synth-bass';
export type DrumType =
  | 'acoustic-kit'
  | 'electronic-kit'
  | 'kick'
  | 'snare'
  | 'hihat'
  | 'cymbals'
  | 'toms'
  | 'percussion';
export type OtherInstrumentType = 'string-ensemble' | 'brass-section' | 'flute' | 'woodblock';

export type SoundfontBank = 'FluidR3_GM' | 'MusyngKite' | 'FatBoy';

export interface InstrumentDef {
  id: string;
  name: string;
  category: InstrumentCategory;
  midiProgram?: number; // General MIDI program
  sampleSet: string; // soundfont directory or sample pack identifier
  soundfontBank?: SoundfontBank; // for melodic soundfont instruments
  isPercussive?: boolean; // true for one-shot drums / percussion
  minMidi?: number; // lowest audible recorded MIDI note (defaults to MIN_MELODIC_MIDI for melodic)
  maxMidi?: number; // highest audible recorded MIDI note (defaults to MAX_MELODIC_MIDI for melodic)
  gainTrim?: number; // static loudness calibration applied identically in live + offline render
  drumMap?: Record<number, string>; // MIDI -> relative path in oramics/sampled
  drumCycle?: string[]; // ordered relative paths in oramics/sampled for single-piece / multi-hit instruments
  description: string;
  licensedSource: string;
}

const SOUNDFONT_BASE = 'https://gleitz.github.io/midi-js-soundfonts';
const ORAMICS_SAMPLED_BASE = 'https://oramics.github.io/sampled';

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
    category: 'instruments',
    midiProgram: 0,
    sampleSet: 'acoustic_grand_piano',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.4,
    description: 'Concert acoustic grand piano — 88 sampled keys (A0–C8)',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'upright-piano',
    name: 'Upright Piano',
    category: 'instruments',
    midiProgram: 0,
    sampleSet: 'acoustic_grand_piano',
    soundfontBank: 'FatBoy',
    gainTrim: 3.4,
    description: 'Warm intimate upright-voiced acoustic piano — 88 sampled keys',
    licensedSource: 'FatBoy SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'electric-piano',
    name: 'Electric Piano',
    category: 'instruments',
    midiProgram: 4,
    sampleSet: 'electric_piano_1',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.5,
    description: 'Rhodes-style tine electric piano — authentic recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'stage-piano',
    name: 'Stage Piano',
    category: 'instruments',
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
    category: 'instruments',
    midiProgram: 5,
    sampleSet: 'electric_piano_2',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.4,
    description: 'Chorused digital FM electric piano — genuine sample bank',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'organ',
    name: 'Organ',
    category: 'instruments',
    midiProgram: 18,
    sampleSet: 'rock_organ',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 1.9,
    description: 'Tonewheel rock/Hammond organ — rich harmonic drawbars',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'synthesizer',
    name: 'Synthesizer',
    category: 'instruments',
    midiProgram: 81,
    sampleSet: 'lead_2_sawtooth',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.0,
    description: 'Recorded hardware synthesizer lead sample bank (not oscillator fallback)',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'electric-organ',
    name: 'Electric Organ',
    category: 'instruments',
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
    category: 'instruments',
    midiProgram: 19,
    sampleSet: 'church_organ',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 1.9,
    description: 'Cathedral pipe organ — genuine pipe recordings',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
];

export const GUITAR_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'acoustic-guitar',
    name: 'Acoustic Guitar',
    category: 'instruments',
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
    category: 'instruments',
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
    category: 'instruments',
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
    category: 'instruments',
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
    category: 'instruments',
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
    category: 'instruments',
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
    category: 'instruments',
    midiProgram: 25,
    sampleSet: 'acoustic_guitar_steel',
    soundfontBank: 'FatBoy',
    minMidi: 24,
    gainTrim: 3.0,
    description: 'Bright steel-string acoustic guitar voicing — distinct sampled set',
    licensedSource: 'FatBoy SoundFont (CC BY-SA 3.0 via midi-js-soundfonts)',
  },
];

export const BASS_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'electric-bass',
    name: 'Electric Bass',
    category: 'bass',
    midiProgram: 33,
    sampleSet: 'electric_bass_finger',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 84,
    gainTrim: 2.1,
    description: 'Electric fingered bass — warm fundamental punch',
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
];

export const OTHER_INSTRUMENTS: InstrumentDef[] = [
  {
    id: 'string-ensemble',
    name: 'String Ensemble',
    category: 'other',
    midiProgram: 48,
    sampleSet: 'string_ensemble_1',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 2.1,
    description: 'Orchestral bowed string section — violins, violas, cellos & basses',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'brass-section',
    name: 'Brass Section',
    category: 'other',
    midiProgram: 61,
    sampleSet: 'brass_section',
    soundfontBank: 'FluidR3_GM',
    maxMidi: 96,
    gainTrim: 1.8,
    description: 'Orchestral & studio brass ensemble — trumpets, trombones & horns',
    licensedSource: 'FluidR3_GM (Frank Wen, MIT / CC BY 3.0 via midi-js-soundfonts)',
  },
  {
    id: 'flute',
    name: 'Concert Flute',
    category: 'other',
    midiProgram: 73,
    sampleSet: 'flute',
    soundfontBank: 'FluidR3_GM',
    gainTrim: 2.2,
    description: 'Acoustic concert flute woodwind — genuine recordings',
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
];

export const ALL_INSTRUMENTS: InstrumentDef[] = [
  ...KEYBOARD_INSTRUMENTS,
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
): Array<{ midi: number; name: string; isBlack: boolean }> {
  const notes = [];
  const startMidi = noteNameToMidi(`C${startOctave}`);
  const endMidi = startMidi + octaves * 12;
  for (let midi = startMidi; midi < endMidi; midi++) {
    const isBlack = !WHITE_NOTES.includes(((midi % 12) + 12) % 12);
    notes.push({ midi, name: midiToNoteName(midi), isBlack });
  }
  return notes;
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
    // Wrap notes outside GM drum range (e.g., default keyboard C4–B5) across GM drum range 36–59
    const wrapped = 36 + (((midiNote - 36) % 24) + 24) % 24;
    if (inst.drumMap[wrapped]) return inst.drumMap[wrapped];
  }
  return null;
}

function sampleUrl(instrument: InstrumentDef, midiNote: number): string {
  if (!Number.isInteger(midiNote) || midiNote < 0 || midiNote > 127) {
    return '';
  }

  if (instrument.drumMap || instrument.drumCycle) {
    const relPath = resolveDrumPath(instrument, midiNote);
    if (!relPath) return '';
    return `${ORAMICS_SAMPLED_BASE}/${relPath}`;
  }

  if (!instrument.soundfontBank) {
    return '';
  }

  const minMidi = instrument.minMidi ?? MIN_MELODIC_MIDI;
  const maxMidi = instrument.maxMidi ?? MAX_MELODIC_MIDI;
  if (midiNote < minMidi || midiNote > maxMidi) {
    return '';
  }

  const noteFile = midiToSoundfontNoteName(midiNote);
  return `${SOUNDFONT_BASE}/${instrument.soundfontBank}/${instrument.sampleSet}-mp3/${noteFile}.mp3`;
}

/**
 * Returns the verified genuine sample URL for a given instrument ID and MIDI note,
 * or empty string '' if the instrument ID is unknown or the note is out of range.
 * Never substitutes another instrument.
 */
export function getSampleUrl(instrumentId: string, midiNote: number): string {
  const inst = getInstrument(instrumentId);
  if (!inst) return '';
  return sampleUrl(inst, midiNote);
}

/**
 * Enumerates every unique sample URL referenced by an instrument definition
 * (for melodic instruments, returns a representative sample across playable octaves
 * or the full playable note range when `allMelodicNotes` is true).
 */
export function getInstrumentSampleUrls(instrumentId: string, allMelodicNotes = false): string[] {
  const inst = getInstrument(instrumentId);
  if (!inst) return [];
  const urls = new Set<string>();
  if (inst.drumMap) {
    for (const rel of Object.values(inst.drumMap)) {
      urls.add(`${ORAMICS_SAMPLED_BASE}/${rel}`);
    }
  }
  if (inst.drumCycle) {
    for (const rel of inst.drumCycle) {
      urls.add(`${ORAMICS_SAMPLED_BASE}/${rel}`);
    }
  }
  if (inst.soundfontBank) {
    const minMidi = inst.minMidi ?? MIN_MELODIC_MIDI;
    const maxMidi = inst.maxMidi ?? MAX_MELODIC_MIDI;
    if (allMelodicNotes) {
      for (let midi = minMidi; midi <= maxMidi; midi++) {
        urls.add(sampleUrl(inst, midi));
      }
    } else {
      for (const midi of [minMidi, 36, 48, 60, 61, 64, 67, 72, maxMidi]) {
        const u = sampleUrl(inst, midi);
        if (u) urls.add(u);
      }
    }
  }
  return [...urls];
}

export const SAMPLE_CACHE_NAME = 'wishes-instrument-samples-v2';

/**
 * Fetches, decodes, and caches a genuine recorded instrument sample using the provided
 * AudioContext. Returns null only if no AudioContext is available; throws clearly if
 * the instrument is unknown or its sample cannot be loaded/decoded.
 */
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
      // Cache API unavailable in non-secure context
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
      // Ignore cache write errors (quota / non-secure context)
    }
  }

  return decoded;
}

// Create instrument track name
export function instrumentTrackName(instrumentId: string): string {
  const inst = getInstrument(instrumentId);
  return inst ? `${inst.name} Track` : 'Instrument Track';
}
