import { describe, it, expect } from 'vitest';
import {
  STYLES,
  STYLE_GROUPS,
  GRAND_ANTHEM_PROGRESSION_DEGREES,
  buildModeProgression,
  getPattern,
  getAccompanimentMode,
  type StyleName,
} from './arranger';
import { STYLE_VOICES, AccompanimentEngine } from './accompanimentEngine';

const ID: StyleName = 'telugu-grand-anthem';

describe('Telugu Grand Anthem style', () => {
  it('is offered in the style table with a usable tempo and meter', () => {
    const style = STYLES.find((s) => s.id === ID);
    expect(style).toBeDefined();
    expect(style!.name).toBe('Telugu Grand Anthem');
    // Mid-to-up tempo, as an anthem should be, and genuinely 4/4.
    expect(style!.tempo).toBeGreaterThanOrEqual(88);
    expect(style!.tempo).toBeLessThanOrEqual(112);
    expect(style!.timeSig).toBe('4/4');
  });

  it('appears in the Telugu worship group, so it is findable in the picker', () => {
    const group = STYLE_GROUPS.find((g) => g.ids.includes(ID));
    expect(group?.label).toBe('Telugu worship');
  });

  it('uses a real drum kit with toms, not a placeholder lane', () => {
    const voice = STYLE_VOICES[ID];
    expect(voice?.drums).toBe('acoustic-kit');
    // The swell must be a real brass section, not a synth pad standing in.
    expect(voice?.brass).toBe('brass-section');
    // The percussion-shift section must actually use toms, otherwise the
    // "drum/tom fills at section transitions" idea is only words in a comment.
    const mainC = getPattern(ID, 'mainC');
    const usesToms = mainC.some((step) => (step.drums ?? []).includes('tom'));
    expect(usesToms).toBe(true);
  });

  it('has a firm backbeat, not a formless wash', () => {
    const mainA = getPattern(ID, 'mainA');
    const snareSteps = mainA.flatMap((step, i) => ((step.drums ?? []).includes('snare') ? [i] : []));
    // A backbeat on 2 and 4 is what makes an anthem feel like an anthem.
    expect(snareSteps).toContain(4);
    expect(snareSteps).toContain(12);
    const crashSteps = mainA.flatMap((step, i) => ((step.drums ?? []).includes('crash') ? [i] : []));
    expect(crashSteps).toContain(0); // phrase starts
  });

  it('layers tabla without colliding with the snare backbeat', () => {
    // A tabla stroke landing exactly on the snare both muddies the groove and
    // masks the consonant the singer needs. It must sit away from steps 4/12.
    const mainA = getPattern(ID, 'mainA');
    for (const step of [4, 12]) {
      expect(mainA[step].tabla ?? []).not.toContain('na');
      expect(mainA[step].tabla ?? []).not.toContain('tin');
    }
    // And it must genuinely be present: open bass strokes plus treble strokes.
    const all = mainA.flatMap((step) => step.tabla ?? []);
    expect(all).toContain('dha');
    expect(all.some((bol) => bol === 'na' || bol === 'tin' || bol === 'ti')).toBe(true);
  });

  it('gives guitar, strings, brass and piano distinct jobs', () => {
    const mainA = getPattern(ID, 'mainA');
    expect(mainA.some((s) => (s.guitar ?? []).length > 0)).toBe(true);
    expect(mainA.some((s) => (s.strings ?? []).length > 0)).toBe(true);
    expect(mainA.some((s) => (s.brass ?? []).length > 0)).toBe(true);
    expect(mainA.some((s) => (s.piano ?? []).length > 0)).toBe(true);
    // Strings are the long bed, so they must be held, not re-struck constantly.
    const stringHolds = mainA.filter((s) => (s.strings ?? []).length > 0).map((s) => s.stringsHoldSteps ?? 0);
    expect(Math.max(...stringHolds)).toBeGreaterThanOrEqual(8);
  });

  it('builds through its sections instead of repeating one bar', () => {
    const fingerprint = (section: Parameters<typeof getPattern>[1]) =>
      JSON.stringify(getPattern(ID, section));
    const a = fingerprint('mainA');
    const d = fingerprint('mainD');
    const c = fingerprint('mainC');
    expect(c).not.toBe(a); // the rhythmic shift is a real change
    expect(d).not.toBe(a); // the swell is a real change
    // The swell has brass on more steps than the opening.
    const brassSteps = (section: Parameters<typeof getPattern>[1]) =>
      getPattern(ID, section).filter((s) => (s.brass ?? []).length > 0).length;
    expect(brassSteps('mainD')).toBeGreaterThan(brassSteps('mainA'));
  });

  it('actually schedules an audible instrument for every part it writes', () => {
    // The distinctness tests compare pattern DATA. This goes through the real
    // event builder that live playback and export both use, so a part pointing
    // at a non-existent instrument would fail here rather than be silent.
    const engine = new AccompanimentEngine();
    engine.setStyle(ID);
    engine.setTempo(96);
    const chord = {
      root: 2, rootName: 'D', type: 'major' as const, name: 'D Major',
      midiNotes: [50, 54, 57], bassMidi: 38,
    };
    const mainC = getPattern(ID, 'mainC');
    const toms = mainC.flatMap((step, i) =>
      (step.drums ?? []).includes('tom')
        ? engine.buildStepEvents(step, chord, 0, i).filter((e) => e.instrumentId === 'acoustic-kit' && e.midi === 47)
        : [],
    );
    expect(toms.length).toBeGreaterThan(0);
    // Every event the anthem's busiest bar produces must name a real instrument
    // id; an empty id would throw at play time, not here.
    const busiest = getPattern(ID, 'mainD')
      .flatMap((step, i) => engine.buildStepEvents(step, chord, 0, i));
    expect(busiest.length).toBeGreaterThan(20);
    for (const event of busiest) {
      expect(event.instrumentId, JSON.stringify(event)).toBeTruthy();
      expect(event.instrumentId).not.toBe('tom-mid'); // a pad id, not an instrument
      expect(Number.isFinite(event.startTime)).toBe(true);
      expect(event.startTime).toBeGreaterThanOrEqual(0);
    }
    // Brass must reach the brass section, which is the whole point of the swell.
    expect(busiest.some((e) => e.instrumentId === 'brass-section')).toBe(true);
    // And no event may be scheduled in the past or with zero velocity, either of
    // which would be an inaudible "silent" part that tests on data cannot see.
    for (const event of busiest) {
      expect(event.velocity).toBeGreaterThan(0);
    }
  });

  it('spreads its layers across octaves instead of stacking them in one', () => {
    // Piano, strings and brass all used to be voiced C4-B5, so a "wide"
    // arrangement was one clump of notes in the middle. Each layer must now
    // occupy its own band, and the peak must lift above the verse.
    const engine = new AccompanimentEngine();
    engine.setStyle(ID);
    engine.setTempo(96);
    const chord = {
      root: 2, rootName: 'D', type: 'major' as const, name: 'D Major',
      midiNotes: [50, 54, 57], bassMidi: 38,
    };
    const range = (events: Array<{ midi: number }>) => {
      const midis = events.map((e) => e.midi);
      return { low: Math.min(...midis), high: Math.max(...midis) };
    };
    const bar = (section: Parameters<typeof getPattern>[1]) =>
      getPattern(ID, section).flatMap((step, i) => engine.buildStepEvents(step, chord, 0, i));

    const mainD = bar('mainD');
    const brass = range(mainD.filter((e) => e.instrumentId === 'brass-section'));
    const strings = range(mainD.filter((e) => e.instrumentId === 'orchestral-strings'));
    const piano = range(mainD.filter((e) => e.instrumentId === 'studio-piano'));

    // Brass answers UNDER the strings; strings reach ABOVE the piano.
    expect(brass.high).toBeLessThanOrEqual(strings.low);
    expect(strings.high).toBeGreaterThan(piano.high);

    // The peak really is higher than the verse, not just marked as such.
    const mainAStrings = range(bar('mainA').filter((e) => e.instrumentId === 'orchestral-strings'));
    expect(strings.high).toBeGreaterThan(mainAStrings.high);

    // Nothing is voiced into an unplayable or inaudible extreme.
    for (const event of mainD) {
      expect(event.midi).toBeGreaterThanOrEqual(21);
      expect(event.midi).toBeLessThanOrEqual(108);
    }
  });

  it('carries an original, well-formed chord progression', () => {
    expect(GRAND_ANTHEM_PROGRESSION_DEGREES).toEqual([1, 4, 5, 1, 1, 5, 4, 5]);
    // Degrees index the mode's own scale, and this progression is written for
    // the five-note Mohanam rag. A degree above 5 would wrap to the tonic, so
    // the bound is the scale length, not the usual 1-7.
    const mode = getAccompanimentMode('telugu')!;
    const scaleNotes = new Set(buildModeProgression({ ...mode, progression: [1, 2, 3, 4, 5, 6, 7] }, mode.key).map((c) => c.root)).size;
    for (const degree of GRAND_ANTHEM_PROGRESSION_DEGREES) {
      expect(degree).toBeGreaterThanOrEqual(1);
      expect(degree).toBeLessThanOrEqual(5);
    }
    // Guard the trap: the rag really is five notes, so the 1-5 bound above is
    // the honest one and would fail loudly if the scale ever grew.
    expect(scaleNotes).toBe(5);
  });

  it('projects its progression into real chords in a Telugu key', () => {
    const mode = getAccompanimentMode('telugu');
    expect(mode).toBeDefined();
    const chords = buildModeProgression(
      { ...mode!, progression: [...GRAND_ANTHEM_PROGRESSION_DEGREES] },
      mode!.key,
    );
    expect(chords).toHaveLength(GRAND_ANTHEM_PROGRESSION_DEGREES.length);
    for (const chord of chords) {
      expect(chord.root).toBeGreaterThanOrEqual(0);
      expect(chord.root).toBeLessThan(12);
      expect(chord.name.length).toBeGreaterThan(0);
      // A usable bass note for the accompaniment to play.
      expect(chord.bassMidi).toBeGreaterThanOrEqual(24);
      expect(chord.bassMidi).toBeLessThanOrEqual(48);
    }
    // The phrase must actually change chord, in the shape documented in
    // arranger.ts: 1 - 4 - 5 - 1 / 1 - 5 - 4 - 5 in D Mohanam.
    expect(chords.map((c) => c.rootName)).toEqual(['D', 'A', 'B', 'D', 'D', 'B', 'A', 'B']);
    expect(chords.map((c) => c.type)).toEqual([
      'major', 'major', 'minor', 'major', 'major', 'minor', 'major', 'minor',
    ]);
    // A real minor third under the two B chords is what gives the anthem its
    // emotional pull; a major chord there would be a different, blander song.
    expect(chords[6].rootName).not.toBe('D');
    expect(new Set(chords.map((c) => c.rootName)).size).toBe(3);
  });
});
