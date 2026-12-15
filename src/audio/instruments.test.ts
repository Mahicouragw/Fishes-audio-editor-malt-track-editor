import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ALL_INSTRUMENTS,
  BASS_INSTRUMENTS,
  DRUM_INSTRUMENTS,
  GUITAR_INSTRUMENTS,
  INDIAN_INSTRUMENTS,
  INSTRUMENT_STYLE_PRESETS,
  KEYBOARD_INSTRUMENTS,
  OTHER_INSTRUMENTS,
  STRINGS_INSTRUMENTS,
  TABLA_BOL_MIDI,
  getInstrument,
  getInstrumentSampleUrls,
  getSampleUrl,
  isDrumInstrument,
  midiToNoteName,
  midiToSoundfontNoteName,
  resolveInstrumentSample,
} from './instruments';

const REQUIRED_IDS = [
  // Keyboards
  'grand-piano',
  'upright-piano',
  'soft-piano',
  'electric-piano',
  'stage-piano',
  'digital-piano',
  'organ',
  'church-organ',
  'electric-organ',
  'synthesizer',
  // Strings & Orchestral
  'solo-violin',
  'violin-section',
  'viola',
  'cello',
  'double-bass',
  'string-ensemble',
  'orchestral-strings',
  'warm-strings',
  'cinematic-strings',
  'pizzicato-strings',
  // Indian
  'tabla',
  'tanpura',
  'flute',
  'harmonium',
  // Guitars
  'acoustic-guitar',
  'classical-guitar',
  'electric-guitar',
  'clean-electric-guitar',
  'distorted-electric-guitar',
  'steel-guitar',
  '12-string-guitar',
  // Bass
  'electric-bass',
  'acoustic-bass',
  'fingerstyle-bass',
  'pick-bass',
  'slap-bass',
  'synth-bass',
  // Drums
  'acoustic-kit',
  'electronic-kit',
  'kick',
  'snare',
  'hihat',
  'cymbals',
  'toms',
  'percussion',
  // Synth, Brass & Choir / Other
  'synth-pad',
  'brass-section',
  'choir',
  'woodblock',
  // Christmas bells & festive percussion
  'tubular-bells',
  'glockenspiel',
  'sleigh-bells',
  'shaker',
];

const ACOUSTIC_PIANO_IDS = new Set([
  'grand-piano',
  'upright-piano',
  'soft-piano',
  'studio-piano',
  'concert-piano',
]);

describe('Instrument catalog & genuine sample URL mapping', () => {
  it('defines every required keyboard, strings/orchestral, Indian, guitar, bass, drum, and other instrument with unique IDs', () => {
    const ids = ALL_INSTRUMENTS.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of REQUIRED_IDS) {
      const inst = getInstrument(id);
      expect(inst, `Missing required instrument "${id}"`).toBeDefined();
      expect(inst!.licensedSource.length).toBeGreaterThan(10);
      expect(inst!.description.length).toBeGreaterThan(5);
    }
    // The catalogue has grown; the point of these numbers is that each family
    // actually offers choices, not that it is frozen at one set.
    expect(KEYBOARD_INSTRUMENTS.length).toBeGreaterThanOrEqual(19);
    expect(STRINGS_INSTRUMENTS.length).toBeGreaterThanOrEqual(10);
    expect(INDIAN_INSTRUMENTS.length).toBeGreaterThanOrEqual(5);
    expect(GUITAR_INSTRUMENTS.length).toBeGreaterThanOrEqual(11);
    expect(BASS_INSTRUMENTS.length).toBe(6);
    expect(DRUM_INSTRUMENTS.length).toBeGreaterThanOrEqual(14);
    expect(OTHER_INSTRUMENTS.length).toBeGreaterThanOrEqual(18);
    expect(ALL_INSTRUMENTS.length).toBeGreaterThanOrEqual(80);

    // All 7 musical style presets resolve to real instruments
    expect(INSTRUMENT_STYLE_PRESETS.map((p) => p.id)).toEqual([
      'classical',
      'cinematic',
      'worship',
      'ambient',
      'soft',
      'orchestral',
      'indian-classical',
    ]);
    for (const preset of INSTRUMENT_STYLE_PRESETS) {
      expect(getInstrument(preset.instrumentId)).toBeDefined();
    }
  });

  it('uses flat note names (Db, Eb, Gb, Ab, Bb) matching midi-js-soundfonts filenames', () => {
    expect(midiToNoteName(60)).toBe('C4');
    expect(midiToNoteName(61)).toBe('C#4');
    expect(midiToSoundfontNoteName(21)).toBe('A0');
    expect(midiToSoundfontNoteName(60)).toBe('C4');
    expect(midiToSoundfontNoteName(61)).toBe('Db4');
    expect(midiToSoundfontNoteName(63)).toBe('Eb4');
    expect(midiToSoundfontNoteName(66)).toBe('Gb4');
    expect(midiToSoundfontNoteName(68)).toBe('Ab4');
    expect(midiToSoundfontNoteName(70)).toBe('Bb4');
    expect(midiToSoundfontNoteName(108)).toBe('C8');
  });

  it('resolves distinct genuine sample URLs per instrument and never substitutes piano for non-piano instruments', () => {
    for (const inst of ALL_INSTRUMENTS) {
      const url = getSampleUrl(inst.id, 60);
      // A sample is reachable if it is an https CDN URL (the big soundfonts) or
      // one of the vendored ./audio/samples/… files shipped with the app.
      expect(url, `Expected valid URL for ${inst.id} at MIDI 60`).toMatch(/^(https:\/\/|\.\/audio\/samples\/)/);

      // Non-piano instruments must NEVER resolve to acoustic_grand_piano
      if (!ACOUSTIC_PIANO_IDS.has(inst.id)) {
        expect(url).not.toContain('acoustic_grand_piano');
      }
    }

    // Distinct acoustic piano banks
    const grand = getSampleUrl('grand-piano', 60);
    const upright = getSampleUrl('upright-piano', 60);
    const soft = getSampleUrl('soft-piano', 60);
    expect(new Set([grand, upright, soft]).size).toBe(3);
    expect(grand).toContain('/FluidR3_GM/acoustic_grand_piano-mp3/C4.mp3');
    expect(upright).toContain('/FatBoy/acoustic_grand_piano-mp3/C4.mp3');
    expect(soft).toContain('/MusyngKite/acoustic_grand_piano-mp3/C4.mp3');

    // Strings & Orchestral authentic recordings
    expect(getSampleUrl('solo-violin', 60)).toContain('/FluidR3_GM/violin-mp3/C4.mp3');
    expect(getSampleUrl('violin-section', 60)).toContain('/MusyngKite/violin-mp3/C4.mp3');
    expect(getSampleUrl('viola', 60)).toContain('/FluidR3_GM/viola-mp3/C4.mp3');
    expect(getSampleUrl('cello', 48)).toContain('/FluidR3_GM/cello-mp3/C3.mp3');
    expect(getSampleUrl('double-bass', 36)).toContain('/MusyngKite/contrabass-mp3/C2.mp3');
    expect(getSampleUrl('string-ensemble', 60)).toContain('/FluidR3_GM/string_ensemble_1-mp3/C4.mp3');
    expect(getSampleUrl('orchestral-strings', 60)).toContain('/MusyngKite/string_ensemble_1-mp3/C4.mp3');
    expect(getSampleUrl('warm-strings', 60)).toContain('/FluidR3_GM/string_ensemble_2-mp3/C4.mp3');
    expect(getSampleUrl('cinematic-strings', 60)).toContain('/FatBoy/string_ensemble_1-mp3/C4.mp3');
    expect(getSampleUrl('pizzicato-strings', 60)).toContain('/FluidR3_GM/pizzicato_strings-mp3/C4.mp3');

    // Indian authentic instruments
    expect(getSampleUrl('tabla', TABLA_BOL_MIDI.dha)).toContain('./audio/samples/tabla/');
    expect(getSampleUrl('tabla', TABLA_BOL_MIDI.ge)).toContain('bahia');
    expect(new Set(Object.values(TABLA_BOL_MIDI).map((m) => getSampleUrl('tabla', m))).size).toBeGreaterThanOrEqual(7);
    expect(getSampleUrl('tanpura', 49)).toContain('./audio/samples/tanpura/Tanpura_C%233_Sa.wav');
    expect(getSampleUrl('flute', 72)).toContain('/FluidR3_GM/flute-mp3/C5.mp3');
    expect(getSampleUrl('harmonium', 60)).toContain('/FluidR3_GM/reed_organ-mp3/C4.mp3');

    // Tanpura resolves accurate playbackRate across musical keys (e.g. C#3 -> 1.0, D3 -> 2^(1/12))
    const tanpuraCSharp = resolveInstrumentSample('tanpura', 49);
    const tanpuraD = resolveInstrumentSample('tanpura', 50);
    expect(tanpuraCSharp?.playbackRate).toBeCloseTo(1, 5);
    expect(tanpuraD?.playbackRate).toBeCloseTo(Math.pow(2, 1 / 12), 4);

    // Synth Pad, Brass, Choir, Guitars, Bass
    expect(getSampleUrl('synth-pad', 60)).toContain('/FluidR3_GM/pad_2_warm-mp3/C4.mp3');
    expect(getSampleUrl('brass-section', 60)).toContain('/FluidR3_GM/brass_section-mp3/C4.mp3');
    expect(getSampleUrl('choir', 60)).toContain('/FluidR3_GM/choir_aahs-mp3/C4.mp3');
    expect(getSampleUrl('acoustic-guitar', 60)).toContain('/FluidR3_GM/acoustic_guitar_steel-mp3/C4.mp3');
    expect(getSampleUrl('electric-bass', 36)).toContain('/FluidR3_GM/electric_bass_finger-mp3/C2.mp3');
    expect(getSampleUrl('woodblock', 76)).toContain('/FluidR3_GM/woodblock-mp3/E5.mp3');
  });

  it('maps drums & percussion (and Indian Tabla) to genuine WAV/MP3 samples across pitches', () => {
    expect(isDrumInstrument('acoustic-kit')).toBe(true);
    expect(isDrumInstrument('electronic-kit')).toBe(true);
    expect(isDrumInstrument('kick')).toBe(true);
    expect(isDrumInstrument('snare')).toBe(true);
    expect(isDrumInstrument('hihat')).toBe(true);
    expect(isDrumInstrument('cymbals')).toBe(true);
    expect(isDrumInstrument('toms')).toBe(true);
    expect(isDrumInstrument('percussion')).toBe(true);
    expect(isDrumInstrument('tabla')).toBe(true);
    expect(isDrumInstrument('grand-piano')).toBe(false);

    // Distinct drum pieces map to distinct genuine drum recordings
    const kickUrl = getSampleUrl('acoustic-kit', 36);
    const snareUrl = getSampleUrl('acoustic-kit', 38);
    const hatUrl = getSampleUrl('acoustic-kit', 42);
    const crashUrl = getSampleUrl('acoustic-kit', 49);
    expect(new Set([kickUrl, snareUrl, hatUrl, crashUrl]).size).toBe(4);
    expect(kickUrl).toContain('./audio/samples/oramics/');
    expect(getSampleUrl('electronic-kit', 36)).toContain('DM/TR-505/samples/');
    expect(getSampleUrl('percussion', 54)).toContain('ORCHESTRA/percussion/samples/');

    // Playing default piano keyboard range (C4–B5) on every drum instrument resolves cleanly
    for (const drum of DRUM_INSTRUMENTS) {
      expect(getInstrumentSampleUrls(drum.id).length).toBeGreaterThan(0);
      for (let midi = 60; midi <= 71; midi++) {
        // Every drum key must resolve to a real recording, whichever open
        // sample collection it is licensed from (oramics/sampled for the
        // acoustic kits, tidalcycles/Dirt-Samples for the tabla strokes that
        // voice the dholak).
        expect(getSampleUrl(drum.id, midi)).toMatch(/\.(wav|mp3)$/);
      }
    }
  });

  it('never silently defaults unknown instrument IDs or out-of-range notes to piano', () => {
    expect(getInstrument('unknown-instrument')).toBeUndefined();
    expect(getSampleUrl('unknown-instrument', 60)).toBe('');
    expect(getSampleUrl('drum-kick', 36)).toBe('');
    expect(getSampleUrl('', 60)).toBe('');
    expect(getSampleUrl('grand-piano', 10)).toBe('');
    expect(getSampleUrl('grand-piano', 120)).toBe('');
    // SoundFont keyzone limits prevent serving silent MP3 files
    expect(getSampleUrl('electric-bass', 84)).not.toBe('');
    expect(getSampleUrl('electric-bass', 96)).toBe('');
    expect(getSampleUrl('12-string-guitar', 24)).not.toBe('');
    expect(getSampleUrl('12-string-guitar', 21)).toBe('');
  });

  it('contains zero oscillator or synthetic fallback audio in instrument and accompaniment engines', () => {
    const files = ['instruments.ts', 'instrumentEngine.ts', 'accompanimentEngine.ts'];
    for (const file of files) {
      const src = readFileSync(resolve(__dirname, file), 'utf8');
      expect(src, `${file} must not use createOscillator`).not.toContain('createOscillator');
      expect(src, `${file} must not contain generateAuthenticFallback`).not.toContain('generateAuthenticFallback');
      expect(src, `${file} must not synthesize sine waves`).not.toContain('Math.sin(2 * Math.PI * freq');
    }
  });
});
