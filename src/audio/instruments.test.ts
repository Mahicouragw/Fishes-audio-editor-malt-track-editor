import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ALL_INSTRUMENTS,
  BASS_INSTRUMENTS,
  DRUM_INSTRUMENTS,
  GUITAR_INSTRUMENTS,
  KEYBOARD_INSTRUMENTS,
  OTHER_INSTRUMENTS,
  getInstrument,
  getInstrumentSampleUrls,
  getSampleUrl,
  isDrumInstrument,
  midiToNoteName,
  midiToSoundfontNoteName,
} from './instruments';

const REQUIRED_IDS = [
  // Keyboards
  'grand-piano',
  'upright-piano',
  'electric-piano',
  'stage-piano',
  'digital-piano',
  'organ',
  'church-organ',
  'electric-organ',
  'synthesizer',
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
  // Other / Accompaniment
  'string-ensemble',
  'brass-section',
  'flute',
  'woodblock',
];

describe('Instrument catalog & genuine sample URL mapping', () => {
  it('defines every required keyboard, guitar, bass, drum, and accompaniment instrument with unique IDs', () => {
    const ids = ALL_INSTRUMENTS.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of REQUIRED_IDS) {
      const inst = getInstrument(id);
      expect(inst, `Missing required instrument "${id}"`).toBeDefined();
      expect(inst!.licensedSource.length).toBeGreaterThan(10);
      expect(inst!.description.length).toBeGreaterThan(5);
    }
    expect(KEYBOARD_INSTRUMENTS.length).toBe(9);
    expect(GUITAR_INSTRUMENTS.length).toBe(7);
    expect(BASS_INSTRUMENTS.length).toBe(6);
    expect(DRUM_INSTRUMENTS.length).toBe(8);
    expect(OTHER_INSTRUMENTS.length).toBe(4);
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
      expect(url, `Expected valid URL for ${inst.id} at MIDI 60`).toMatch(/^https:\/\//);

      // Non-piano instruments must NEVER resolve to acoustic_grand_piano
      if (inst.id !== 'grand-piano' && inst.id !== 'upright-piano') {
        expect(url).not.toContain('acoustic_grand_piano');
      }
    }

    // Verify specific instrument mappings
    expect(getSampleUrl('grand-piano', 60)).toContain('/FluidR3_GM/acoustic_grand_piano-mp3/C4.mp3');
    expect(getSampleUrl('upright-piano', 60)).toContain('/FatBoy/acoustic_grand_piano-mp3/C4.mp3');
    expect(getSampleUrl('electric-piano', 61)).toContain('/FluidR3_GM/electric_piano_1-mp3/Db4.mp3');
    expect(getSampleUrl('church-organ', 60)).toContain('/FluidR3_GM/church_organ-mp3/C4.mp3');
    expect(getSampleUrl('acoustic-guitar', 60)).toContain('/FluidR3_GM/acoustic_guitar_steel-mp3/C4.mp3');
    expect(getSampleUrl('classical-guitar', 60)).toContain('/FluidR3_GM/acoustic_guitar_nylon-mp3/C4.mp3');
    expect(getSampleUrl('distorted-electric-guitar', 60)).toContain('/FluidR3_GM/distortion_guitar-mp3/C4.mp3');
    expect(getSampleUrl('steel-guitar', 60)).toContain('/MusyngKite/acoustic_guitar_steel-mp3/C4.mp3');
    expect(getSampleUrl('12-string-guitar', 60)).toContain('/FatBoy/acoustic_guitar_steel-mp3/C4.mp3');
    expect(getSampleUrl('electric-bass', 36)).toContain('/FluidR3_GM/electric_bass_finger-mp3/C2.mp3');
    expect(getSampleUrl('acoustic-bass', 36)).toContain('/FluidR3_GM/acoustic_bass-mp3/C2.mp3');
    expect(getSampleUrl('fingerstyle-bass', 36)).toContain('/MusyngKite/electric_bass_finger-mp3/C2.mp3');
    expect(getSampleUrl('pick-bass', 36)).toContain('/FluidR3_GM/electric_bass_pick-mp3/C2.mp3');
    expect(getSampleUrl('slap-bass', 36)).toContain('/FluidR3_GM/slap_bass_1-mp3/C2.mp3');
    expect(getSampleUrl('synth-bass', 36)).toContain('/FluidR3_GM/synth_bass_1-mp3/C2.mp3');
    expect(getSampleUrl('string-ensemble', 60)).toContain('/FluidR3_GM/string_ensemble_1-mp3/C4.mp3');
    expect(getSampleUrl('brass-section', 60)).toContain('/FluidR3_GM/brass_section-mp3/C4.mp3');
    expect(getSampleUrl('flute', 72)).toContain('/FluidR3_GM/flute-mp3/C5.mp3');
    expect(getSampleUrl('woodblock', 76)).toContain('/FluidR3_GM/woodblock-mp3/E5.mp3');
  });

  it('maps drums & percussion to genuine WAV/MP3 drum samples across GM pitches and keyboard octaves', () => {
    expect(isDrumInstrument('acoustic-kit')).toBe(true);
    expect(isDrumInstrument('electronic-kit')).toBe(true);
    expect(isDrumInstrument('kick')).toBe(true);
    expect(isDrumInstrument('snare')).toBe(true);
    expect(isDrumInstrument('hihat')).toBe(true);
    expect(isDrumInstrument('cymbals')).toBe(true);
    expect(isDrumInstrument('toms')).toBe(true);
    expect(isDrumInstrument('percussion')).toBe(true);
    expect(isDrumInstrument('grand-piano')).toBe(false);

    // Distinct drum pieces map to distinct genuine drum recordings
    const kickUrl = getSampleUrl('acoustic-kit', 36);
    const snareUrl = getSampleUrl('acoustic-kit', 38);
    const hatUrl = getSampleUrl('acoustic-kit', 42);
    const crashUrl = getSampleUrl('acoustic-kit', 49);
    expect(new Set([kickUrl, snareUrl, hatUrl, crashUrl]).size).toBe(4);
    expect(kickUrl).toContain('oramics.github.io/sampled/');
    expect(getSampleUrl('electronic-kit', 36)).toContain('DM/TR-505/samples/');
    expect(getSampleUrl('percussion', 54)).toContain('ORCHESTRA/percussion/samples/');

    // Playing default piano keyboard range (C4–B5) on every drum instrument resolves cleanly
    for (const drum of DRUM_INSTRUMENTS) {
      expect(getInstrumentSampleUrls(drum.id).length).toBeGreaterThan(0);
      for (let midi = 60; midi <= 71; midi++) {
        expect(getSampleUrl(drum.id, midi)).toMatch(/^https:\/\/oramics\.github\.io\/sampled\/.+\.(wav|mp3)$/);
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
