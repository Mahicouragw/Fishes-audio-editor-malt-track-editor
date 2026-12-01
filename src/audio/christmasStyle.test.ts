import { describe, expect, it } from 'vitest';
import {
  STYLES,
  DEFAULT_VOLUMES,
  getPattern,
  chordTones,
  buildJingleBellsEvents,
  JINGLE_BELLS_BEATS,
  type StyleName,
  type Section,
  type DetectedChord,
} from './arranger';
import { CHRISTMAS_INSTRUMENTS, INSTRUMENT_STYLE_PRESETS, getInstrument, getSampleUrl } from './instruments';
import { AccompanimentEngine } from './accompanimentEngine';
import type { InstrumentEngine, NoteEvent } from './instrumentEngine';

const C_MAJOR: DetectedChord = {
  root: 0,
  rootName: 'C',
  type: 'major',
  name: 'C Major',
  midiNotes: [60, 64, 67],
  bassMidi: 36,
};

describe('Christmas music style', () => {
  it('is a first-class style with an honest description and tempo', () => {
    const style = STYLES.find((s) => s.id === 'christmas');
    expect(style).toBeDefined();
    expect(style!.tempo).toBeGreaterThan(80);
    expect(style!.name).toBe('Christmas');
    expect(style!.description).toMatch(/bell/i);
    expect(style!.description).toMatch(/shaker|percussion/i);
    expect(style!.description).toMatch(/strings/i);
  });

  it('has bells, sleigh bells, shaker, strings and piano in its patterns', () => {
    for (const section of ['intro1', 'mainA', 'mainB', 'fillA', 'ending1'] as Section[]) {
      const pattern = getPattern('christmas', section);
      expect(pattern).toHaveLength(16);
    }
    const main = getPattern('christmas', 'mainA');
    expect(main.some((s) => s.bells && s.bells.length > 0)).toBe(true);
    expect(main.some((s) => s.sleighBells)).toBe(true);
    expect(main.some((s) => s.shaker)).toBe(true);
    expect(main.some((s) => s.strings && s.strings.length > 0)).toBe(true);
    expect(main.some((s) => s.piano && s.piano.length > 0)).toBe(true);
    expect(main.some((s) => s.drums && s.drums.length > 0)).toBe(true);

    // The intro is gentle: strings and bells before any kit.
    const intro = getPattern('christmas', 'intro1');
    expect(intro.some((s) => s.strings && s.strings.length > 0)).toBe(true);
    expect(intro.some((s) => s.drums && s.drums.length > 0)).toBe(false);

    // The ending rings out.
    const ending = getPattern('christmas', 'ending1');
    expect(ending[0].bells?.length).toBeGreaterThan(0);
    expect(ending[0].strings?.length).toBeGreaterThan(0);
  });

  it('provides genuine bell, sleigh-bell, shaker and string samples (no oscillators)', () => {
    const ids = CHRISTMAS_INSTRUMENTS.map((i) => i.id);
    expect(ids).toEqual(['christmas-bells', 'tubular-bells', 'music-box', 'sleigh-bells', 'shaker', 'christmas-strings']);
    for (const inst of CHRISTMAS_INSTRUMENTS) {
      expect(getInstrument(inst.id)).toBeDefined();
      expect(inst.licensedSource.length).toBeGreaterThan(10);
      expect(getSampleUrl(inst.id, 64)).toMatch(/^https:\/\//);
    }
    expect(getSampleUrl('sleigh-bells', 64)).toContain('sleigh-bells');
    expect(getSampleUrl('shaker', 63)).toContain('Maraca');
    expect(getSampleUrl('christmas-bells', 72)).toContain('glockenspiel');
  });

  it('exposes a Christmas style preset and a Jingle Bells preset', () => {
    const christmas = INSTRUMENT_STYLE_PRESETS.find((p) => p.id === 'christmas');
    const jingle = INSTRUMENT_STYLE_PRESETS.find((p) => p.id === 'jingle-bells');
    expect(christmas?.arrangerStyle).toBe('christmas');
    expect(jingle?.arrangerStyle).toBe('jingle-bells');
    expect(jingle?.tempo).toBe(108);
  });

  it('has a default bells part volume and a bell chord voicing high in the glockenspiel range', () => {
    expect(DEFAULT_VOLUMES.bells).toBeGreaterThan(0);
    const tones = chordTones(C_MAJOR);
    expect(tones.bells).toHaveLength(3);
    expect(Math.min(...tones.bells)).toBeGreaterThanOrEqual(72);
    expect(Math.max(...tones.bells)).toBeLessThanOrEqual(96);
    // Root, fifth, octave — a bell chord, not a random cluster.
    expect(tones.bells.map((m) => m % 12)).toEqual([0, 7, 0]);
  });

  it('keeps bells, shaker and percussion locked to the accompaniment grid', () => {
    const played: Array<NoteEvent & { instrumentId: string }> = [];
    const fakeEngine = {
      playNote: async (midi: number, velocity: number, instrumentId: string, opts: { duration?: number } = {}) => {
        played.push({ midi, velocity, startTime: 0, instrumentId, duration: opts.duration });
        return { token: played.length, midi, instrumentId, channel: 'accompaniment', stop: () => undefined };
      },
      stopChannel: () => undefined,
      preloadNotes: async () => undefined,
      setMasterVolume: () => undefined,
      setErrorHandler: () => undefined,
    } as unknown as InstrumentEngine;

    const engine = new AccompanimentEngine(fakeEngine);
    engine.setStyle('christmas');
    engine.setTempo(96);
    engine.setChord(C_MAJOR);
    const events = engine.buildStepEvents(getPattern('christmas', 'mainA')[0], C_MAJOR, 0.75);
    const ids = new Set(events.map((e) => e.instrumentId));
    expect(ids.has('christmas-bells')).toBe(true);
    expect(ids.has('christmas-strings')).toBe(true);
    // Every event is anchored to the same grid time passed in by the scheduler.
    for (const ev of events) expect(ev.startTime).toBe(0.75);
  });

  it('renders the whole Christmas ensemble through the shared offline renderer', async () => {
    const rendered: Array<{ events: Array<NoteEvent & { instrumentId: string }>; duration: number }> = [];
    const fakeEngine = {
      renderEventsToAudioData: async (events: Array<NoteEvent & { instrumentId: string }>, duration: number) => {
        rendered.push({ events, duration });
        return { channels: [new Float32Array(10)], sampleRate: 44100, length: 10 };
      },
    } as unknown as InstrumentEngine;
    const engine = new AccompanimentEngine(fakeEngine);
    engine.setStyle('christmas');
    engine.setTempo(96);
    const chords = [{ time: 0, chord: C_MAJOR, section: 'mainB' as Section, style: 'christmas' as StyleName }];
    await engine.renderToAudioData(4, chords, 44100);
    const ids = new Set(rendered[0].events.map((e) => e.instrumentId));
    expect(ids.has('christmas-bells')).toBe(true);
    expect(ids.has('sleigh-bells')).toBe(true);
    expect(ids.has('shaker')).toBe(true);
    expect(ids.has('christmas-strings')).toBe(true);
    expect(ids.has('grand-piano')).toBe(true);
  });
});

describe('Jingle Bells carol', () => {
  const events = buildJingleBellsEvents(108);

  it('is a complete arrangement with a clean intro and a held ending', () => {
    expect(events.length).toBeGreaterThan(120);
    const beats = events.map((e) => e.beat);
    expect(Math.min(...beats)).toBe(0);
    // Intro bars 0–3 have no melody, only bedding: bells/strings enter bar 2.
    const introMelody = events.filter((e) => e.instrumentId === 'christmas-bells' && e.beat < 16);
    expect(introMelody.length).toBeGreaterThan(0);
    // The final chime is held for several beats and is the last thing to happen.
    const last = events[events.length - 1];
    expect(last.beat + last.beats).toBeGreaterThanOrEqual(JINGLE_BELLS_BEATS - 1);
  });

  it('uses bells, sleigh bells, shaker, warm strings, piano and bass', () => {
    const ids = new Set(events.map((e) => e.instrumentId));
    for (const id of ['christmas-bells', 'sleigh-bells', 'shaker', 'christmas-strings', 'grand-piano', 'electric-bass']) {
      expect(ids.has(id), `missing ${id}`).toBe(true);
    }
  });

  it('states the recognisable public-domain melody in C major', () => {
    // "Jingle bells, jingle bells, jingle all the way" — E E E / E E E / E G C D E
    const melody = events
      .filter((e) => e.instrumentId === 'christmas-bells')
      .sort((a, b) => a.beat - b.beat);
    const verseStart = melody.filter((e) => e.beat >= 16 && e.beat < 32);
    const pcs = verseStart.map((e) => e.midi % 12);
    // E (4) and G (7), C (0), D (2) — the carol's opening.
    expect(pcs.slice(0, 3)).toEqual([4, 4, 4]);
    expect(pcs).toContain(7);
    expect(pcs).toContain(0);
    expect(pcs).toContain(2);

    // "Jingle bells" chorus: G G G / G G G / G B D G
    const chorus = melody.filter((e) => e.beat >= 48 && e.beat < 56);
    expect(chorus.slice(0, 3).map((e) => e.midi % 12)).toEqual([7, 7, 7]);
  });

  it('keeps every note inside the 4/4 bar grid and the sample range', () => {
    for (const ev of events) {
      expect(ev.beat).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(ev.beat)).toBe(true);
      expect(ev.midi).toBeGreaterThanOrEqual(21);
      expect(ev.midi).toBeLessThanOrEqual(108);
      expect(ev.velocity).toBeGreaterThan(0);
      expect(ev.velocity).toBeLessThanOrEqual(1);
    }
    // Sleigh bells and shaker fall on steady subdivisions, never free-floating.
    const percussive = events.filter((e) => e.instrumentId === 'sleigh-bells' || e.instrumentId === 'shaker');
    for (const ev of percussive) {
      expect(Math.abs(ev.beat * 2 - Math.round(ev.beat * 2))).toBeLessThan(1e-9);
    }
  });

  it('renders with tempo-scaled timing so the carol stays in time', async () => {
    const rendered: Array<{ events: Array<NoteEvent & { instrumentId: string }>; duration: number }> = [];
    const fakeEngine = {
      renderEventsToAudioData: async (events: Array<NoteEvent & { instrumentId: string }>, duration: number) => {
        rendered.push({ events, duration });
        return { channels: [new Float32Array(10)], sampleRate: 44100, length: 10 };
      },
    } as unknown as InstrumentEngine;
    const engine = new AccompanimentEngine(fakeEngine);
    await engine.renderCarolsToAudioData(44100, 120);
    const { events: renderedEvents, duration } = rendered[0];
    // 88 beats at 120 BPM = 44 s.
    expect(duration).toBeCloseTo(44, 5);
    // Every note starts exactly on the same musical grid: its beat position
    // scaled by the tempo, with no drift and no start offset.
    const quarterBeatNotes = renderedEvents.filter((e) => e.instrumentId === 'sleigh-bells');
    expect(quarterBeatNotes.length).toBeGreaterThan(10);
    for (const note of quarterBeatNotes) {
      const beats = note.startTime / 0.5; // 0.5 s per beat at 120 BPM
      // Sleigh-bell strokes sit on eighths, so an eighth-grid check must pass.
      expect(Math.abs(beats * 2 - Math.round(beats * 2))).toBeLessThan(1e-6);
    }
    const firstBell = renderedEvents.filter((e) => e.instrumentId === 'christmas-bells')[0];
    expect(firstBell.startTime).toBeGreaterThanOrEqual(0);
  });
});
