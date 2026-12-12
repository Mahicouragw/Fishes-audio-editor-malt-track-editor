import { describe, it, expect } from 'vitest';
import { STYLES, DEFAULT_VOLUMES, getPattern, type StyleName, type PartVolumes } from './arranger';
import { AccompanimentEngine } from './accompanimentEngine';
import type { InstrumentEngine } from './instrumentEngine';
import {
  SONGS,
  buildJingleBellsEvents,
  buildSongEvents,
  songDurationSeconds,
  barSeconds,
  stepSeconds,
} from './songs';
import { getInstrument, getSampleUrl, isDrumInstrument } from './instruments';
import { detectChord } from './arranger';
import { audioData } from './dsp';

function stubEngine() {
  const played: Array<{ midi: number; velocity: number; instrumentId: string; options: unknown }> = [];
  const rendered: Array<{ events: Array<{ instrumentId: string; startTime: number }>; duration: number }> = [];
  const engine = {
    preloadNotes: async () => {},
    playNote: async (midi: number, velocity: number, instrumentId: string, options: unknown) => {
      played.push({ midi, velocity, instrumentId, options });
      return { token: played.length, midi, instrumentId, channel: 'accompaniment', stop: () => {} };
    },
    renderEventsToAudioData: async (events: Array<{ instrumentId: string; startTime: number }>, duration: number, sampleRate = 44100) => {
      rendered.push({ events, duration });
      const length = Math.ceil(duration * sampleRate);
      return audioData([new Float32Array(length), new Float32Array(length)], sampleRate);
    },
    getCurrentTime: () => 0,
    stopChannel: () => {},
  } as unknown as InstrumentEngine;
  return { engine, played, rendered };
}

const chord = detectChord([60], true)!;

describe('Christmas style preset', () => {
  it('is selectable through the existing style list and is a full 4/4 tempo grid', () => {
    const christmas = STYLES.find((s) => s.id === 'christmas');
    expect(christmas).toBeDefined();
    expect(christmas!.name).toBe('Christmas');
    expect(christmas!.timeSig).toBe('4/4');
    expect(christmas!.tempo).toBeGreaterThan(60);
    expect(christmas!.description).toMatch(/bell/i);
    expect(christmas!.description).toMatch(/string/i);
    expect(STYLES.map((s) => s.id as StyleName)).toContain('christmas');

    const pattern = getPattern('christmas', 'mainA');
    expect(pattern).toHaveLength(16);
    // Every step exists (no holes in the grid).
    for (let step = 0; step < 16; step++) expect(pattern[step]).toBeDefined();
  });

  it('schedules bells, sleigh bells, shaker, warm strings and optional piano on the tempo grid', () => {
    const pattern = getPattern('christmas', 'mainA');
    const step0 = pattern[0];
    expect(step0.bells).toEqual([0, 1, 2]);
    expect(step0.strings).toEqual([0, 1, 2]);
    expect(step0.piano).toEqual([0, 1, 2]);
    expect(step0.sleighBells).toBe(true);
    expect(step0.shaker).toBe(true);

    const sleighSteps = pattern.map((step, i) => (step.sleighBells ? i : -1)).filter((i) => i >= 0);
    const shakerSteps = pattern.map((step, i) => (step.shaker ? i : -1)).filter((i) => i >= 0);
    // Jingle pulse on beats 2 and 4 of the bar; shaker on the eighth-note grid.
    expect(sleighSteps).toEqual(expect.arrayContaining([0, 4, 8, 12]));
    expect(shakerSteps.every((step) => step % 2 === 0)).toBe(true);
    expect(shakerSteps.length).toBeGreaterThanOrEqual(8);

    // Intro and ending are real patterns, not empty gaps.
    expect(getPattern('christmas', 'intro1')[0].strings).toEqual([0, 1, 2]);
    expect(getPattern('christmas', 'ending1')[0].bells).toEqual([0, 1, 2, 3]);
    expect(getPattern('christmas', 'ending1')[0].sleighBells).toBe(true);
  });

  it('renders the Christmas parts with genuine bell / sleigh-bell / shaker samples and never oscillators', () => {
    expect(getInstrument('tubular-bells')).toBeDefined();
    expect(getInstrument('glockenspiel')).toBeDefined();
    expect(getInstrument('sleigh-bells')).toBeDefined();
    expect(getInstrument('shaker')).toBeDefined();
    expect(getSampleUrl('tubular-bells', 72)).toContain('tubular_bells-mp3');
    expect(getSampleUrl('glockenspiel', 72)).toContain('glockenspiel-mp3');
    expect(getSampleUrl('sleigh-bells', 60)).toContain('sleigh%20bells');
    expect(getSampleUrl('shaker', 60)).toContain('shaker');
    expect(isDrumInstrument('sleigh-bells')).toBe(true);
    expect(isDrumInstrument('shaker')).toBe(true);
    expect(isDrumInstrument('tubular-bells')).toBe(false);

    const { engine } = stubEngine();
    const accomp = new AccompanimentEngine(engine);
    accomp.setStyle('christmas');
    const events = accomp.buildStepEvents(getPattern('christmas', 'mainA')[0], chord, 4.5);
    const ids = new Set(events.map((e) => e.instrumentId));
    expect(ids).toContain('tubular-bells');
    expect(ids).toContain('warm-strings');
    expect(ids).toContain('grand-piano');
    expect(ids).toContain('sleigh-bells');
    expect(ids).toContain('shaker');

    // Every event lands on its step, within the human-timing window. Chords
    // are rolled rather than stacked, so the notes of one chord may differ by a
    // few milliseconds - but nothing may ever start before its step.
    for (const ev of events) {
      expect(ev.startTime).toBeGreaterThanOrEqual(4.5);
      expect(ev.startTime).toBeLessThan(4.5 + 0.06);
    }
    // Bells are pitched in a warm, audible range.
    for (const ev of events.filter((e) => e.instrumentId === 'tubular-bells')) {
      expect(ev.midi).toBeGreaterThanOrEqual(60);
      expect(ev.midi).toBeLessThanOrEqual(96);
      expect(ev.duration).toBeGreaterThan(0.5);
    }
  });

  it('exposes an accessible part volume for every Christmas layer', () => {
    const parts: Array<keyof PartVolumes> = ['bells', 'sleighBells', 'shaker', 'strings', 'piano'];
    for (const part of parts) {
      expect(typeof DEFAULT_VOLUMES[part]).toBe('number');
      expect(DEFAULT_VOLUMES[part]).toBeGreaterThan(0);
      expect(DEFAULT_VOLUMES[part]).toBeLessThanOrEqual(1);
    }
    // Mixing a part out removes it from the performance.
    const { engine } = stubEngine();
    const accomp = new AccompanimentEngine(engine);
    accomp.setStyle('christmas');
    accomp.setVolumes({ bells: 0, sleighBells: 0, shaker: 0 });
    const ids = new Set(accomp.buildStepEvents(getPattern('christmas', 'mainA')[0], chord, 0).map((e) => e.instrumentId));
    expect(ids.has('tubular-bells')).toBe(false);
    expect(ids.has('sleigh-bells')).toBe(false);
    expect(ids.has('shaker')).toBe(false);
    // Strings and piano are still there (balanced, not silenced entirely).
    expect(ids.has('warm-strings')).toBe(true);
    expect(ids.has('grand-piano')).toBe(true);
  });
});

describe('Jingle Bells arrangement', () => {
  it('is a public-domain song in the song list', () => {
    const jingle = SONGS.find((s) => s.id === 'jingle-bells');
    expect(jingle).toBeDefined();
    expect(jingle!.name).toBe('Jingle Bells');
    expect(jingle!.publicDomain).toBe(true);
    expect(jingle!.bars).toBe(18);
  });

  it('lays every note on the tempo grid, starting at timeline 0', () => {
    const tempo = 96;
    const step = stepSeconds(tempo);
    const bar = barSeconds(tempo);
    expect(bar).toBeCloseTo(2.5, 10);
    expect(songDurationSeconds('jingle-bells', tempo)).toBeCloseTo(45, 10);

    const events = buildJingleBellsEvents(tempo);
    expect(events.length).toBeGreaterThan(100);
    expect(Math.min(...events.map((e) => e.startTime))).toBe(0);

    for (const ev of events) {
      expect(ev.startTime).toBeGreaterThanOrEqual(0);
      expect(ev.startTime).toBeLessThan(songDurationSeconds('jingle-bells', tempo));
      // Every note sits exactly on a sixteenth-note step.
      const steps = ev.startTime / step;
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
    }

    // Sorted, so live playback can consume them in order.
    for (let i = 1; i < events.length; i++) {
      expect(events[i].startTime).toBeGreaterThanOrEqual(events[i - 1].startTime);
    }

    // Bar timing: the melody starts on bar 1 (after the one-bar intro)...
    const melody = events.filter((e) => e.instrumentId === 'glockenspiel');
    const firstMelody = melody[0];
    expect(firstMelody.startTime).toBeCloseTo(bar, 10);
    expect(firstMelody.midi).toBe(64); // E4 "Jin-gle"
    // ...the final cadence lands on bar 17.
    const cadence = melody[melody.length - 1];
    expect(cadence.startTime).toBeCloseTo(17 * bar, 10);
    expect(cadence.midi).toBe(72); // C5
  });

  it('accompanies the melody with bells, sleigh bells, shaker, warm strings and soft piano', () => {
    const tempo = 96;
    const bar = barSeconds(tempo);
    const beat = stepSeconds(tempo) * 4;
    const events = buildJingleBellsEvents(tempo);
    const ids = new Set(events.map((e) => e.instrumentId));
    expect(ids).toEqual(new Set(['glockenspiel', 'grand-piano', 'warm-strings', 'tubular-bells', 'sleigh-bells', 'shaker']));

    // Two sleigh-bell hits per bar, on beats 2 and 4.
    const sleigh = events.filter((e) => e.instrumentId === 'sleigh-bells');
    const bar2Sleigh = sleigh.filter((e) => e.startTime >= 1 * bar && e.startTime < 2 * bar).map((e) => e.startTime - bar);
    expect(bar2Sleigh.length).toBe(2);
    expect(bar2Sleigh[0]).toBeCloseTo(1 * beat, 10);
    expect(bar2Sleigh[1]).toBeCloseTo(3 * beat, 10);

    // Shaker on every eighth note.
    const shaker = events.filter((e) => e.instrumentId === 'shaker');
    const bar2Shaker = shaker.filter((e) => e.startTime >= 1 * bar && e.startTime < 2 * bar);
    expect(bar2Shaker.length).toBe(8);

    // Warm string pad holds one chord per bar.
    const strings = events.filter((e) => e.instrumentId === 'warm-strings');
    const bar2Strings = strings.filter((e) => Math.abs(e.startTime - bar) < 1e-9);
    expect(bar2Strings.length).toBe(3);
    for (const ev of bar2Strings) expect(ev.duration).toBeCloseTo(bar, 10);

    // The piano doubles the melody softly (it can be mixed out with its part volume).
    const piano = events.filter((e) => e.instrumentId === 'grand-piano');
    const melody = events.filter((e) => e.instrumentId === 'glockenspiel');
    expect(piano.length).toBe(melody.length);
    expect(Math.max(...piano.map((e) => e.velocity))).toBeLessThan(Math.min(...melody.map((e) => e.velocity)));
  });

  it('follows a tempo change without leaving the bar grid', () => {
    const events = buildJingleBellsEvents(120);
    const bar = barSeconds(120);
    expect(bar).toBeCloseTo(2, 10);
    expect(songDurationSeconds('jingle-bells', 120)).toBeCloseTo(36, 10);
    // The melody still starts exactly one bar in.
    const melody = events.filter((e) => e.instrumentId === 'glockenspiel');
    expect(melody[0].startTime).toBeCloseTo(bar, 10);
  });
});

describe('song playback through the existing accompaniment engine', () => {
  it('selects Jingle Bells, plays it from 0 and renders exactly the same events', async () => {
    const { engine, rendered } = stubEngine();
    const accomp = new AccompanimentEngine(engine);
    expect(accomp.getSongId()).toBeNull();
    expect(buildSongEvents(null, 96)).toEqual([]);

    accomp.setStyle('christmas');
    accomp.setSong('jingle-bells');
    expect(accomp.getSongId()).toBe('jingle-bells');
    expect(accomp.getSongEvents().length).toBe(buildJingleBellsEvents(96).length);

    const renderedAudio = await accomp.renderToAudioData(45, []);
    expect(rendered.length).toBe(1);
    expect(rendered[0].duration).toBe(45);
    // The export contains the song from timeline 0 — not an empty buffer.
    expect(rendered[0].events[0].startTime).toBe(0);
    expect(rendered[0].events.length).toBe(accomp.getSongEvents().length);
    expect(renderedAudio.length).toBe(Math.ceil(45 * 44100));

    // Clearing the song returns to the style patterns.
    accomp.setSong(null);
    expect(accomp.getSongId()).toBeNull();
    expect(accomp.getSongEvents()).toEqual([]);
  });
});
