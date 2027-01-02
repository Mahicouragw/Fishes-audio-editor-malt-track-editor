import { describe, it, expect } from 'vitest';
import {
  clampChordProgression, clampMelody, customChordMidi, customSourceKey, customStrikeNotes,
  describeChordProgression, describeMelody, planCustomStrikes, renderCustomRhythmLayers,
  type CustomRhythmSource,
} from './customRhythm';
import { audioData } from './dsp';

const SETTINGS = { hitsPerBar: 2, everyBars: 1, totalBars: 4, tempo: 120, beatsPerBar: 4, beatUnit: 4 as const };

describe('chord progression source', () => {
  it('names chords the way a musician says them', () => {
    expect(describeChordProgression([{ rootPc: 0, type: 'major' }, { rootPc: 9, type: 'minor' }]))
      .toBe('C major, A minor');
    expect(describeChordProgression([{ rootPc: 7, type: '7' }])).toBe('G dominant seventh');
  });

  it('keeps 1 to 4 chords, and a valid root and quality', () => {
    const many = Array.from({ length: 7 }, () => ({ rootPc: 14, type: 'major' as const }));
    expect(clampChordProgression(many)).toHaveLength(4);
    expect(clampChordProgression(many)[0].rootPc).toBe(2);
    expect(clampChordProgression([])).toEqual([{ rootPc: 0, type: 'major' }]);
    expect(clampChordProgression([{ rootPc: 0, type: 'bogus' as never }])[0].type).toBe('major');
  });

  it('the progression advances by PLAYED bar, and every strike of a bar sounds the whole chord', () => {
    const chords = [{ rootPc: 0, type: 'major' as const }, { rootPc: 9, type: 'minor' as const }];
    const source: CustomRhythmSource = { kind: 'chords', chords };
    const plan = planCustomStrikes({ ...SETTINGS, everyBars: 2 });
    // Played bars are 0 and 2 (every 2 bars), so chord 1 then chord 2.
    const firstBar = plan.strikes.filter((s) => s.bar === 0).map((s) => customStrikeNotes(source, s, 'piano'));
    const secondBar = plan.strikes.filter((s) => s.bar === 2).map((s) => customStrikeNotes(source, s, 'piano'));
    expect(firstBar[0]).toEqual(customChordMidi(chords[0], 'piano'));
    expect(firstBar[1]).toEqual(customChordMidi(chords[0], 'piano'));
    expect(secondBar[0]).toEqual(customChordMidi(chords[1], 'piano'));
    // The chord is a real voicing: more than one note.
    expect(firstBar[0].length).toBeGreaterThan(2);
  });

  it('a progression of one chord repeats that chord every bar', () => {
    const source: CustomRhythmSource = { kind: 'chords', chords: [{ rootPc: 5, type: 'minor' }] };
    const plan = planCustomStrikes(SETTINGS);
    const notes = plan.strikes.map((s) => customStrikeNotes(source, s, 'strings').join(','));
    expect(new Set(notes).size).toBe(1);
  });
});

describe('melody source', () => {
  it('names a melody in plain words', () => {
    expect(describeMelody([60, 64, 67, 64])).toBe('C, E, G, E');
  });

  it('plays one note per strike and repeats from the start', () => {
    const source: CustomRhythmSource = { kind: 'melody', midi: [60, 62, 64] };
    const plan = planCustomStrikes({ ...SETTINGS, hitsPerBar: 2, totalBars: 3 });
    const played = plan.strikes.map((s) => customStrikeNotes(source, s, 'piano')[0]);
    expect(played).toEqual([60, 62, 64, 60, 62, 64]);
  });

  it('an empty melody plays nothing (the UI asks for notes first)', () => {
    const source: CustomRhythmSource = { kind: 'melody', midi: [] };
    const plan = planCustomStrikes(SETTINGS);
    expect(customStrikeNotes(source, plan.strikes[0], 'piano')).toEqual([]);
  });

  it('keeps at most 16 notes inside the playable range', () => {
    const notes = clampMelody(Array.from({ length: 20 }, (_, i) => 200 + i));
    expect(notes).toHaveLength(16);
    expect(Math.max(...notes)).toBe(108);
  });
});

describe('strike timing is unchanged by the source', () => {
  it('a 5/8 chord rhythm keeps the exact signature spacing', () => {
    const plan = planCustomStrikes({ hitsPerBar: 5, everyBars: 1, totalBars: 2, tempo: 120, beatsPerBar: 5, beatUnit: 8 });
    expect(plan.barSeconds).toBe(1.25);
    expect(plan.strikes[5].start).toBe(1.25);
    expect(plan.strikes[9].start).toBeCloseTo(1.25 + 4 * 0.25, 12);
  });

  it('a long chord loop does not drift', () => {
    const plan = planCustomStrikes({ hitsPerBar: 3, everyBars: 1, totalBars: 2000, tempo: 97, beatsPerBar: 3, beatUnit: 4 });
    const bar = (60 / 97) * 3;
    expect(Math.abs(plan.strikes[plan.strikes.length - 1].start - (1999 * bar + 2 * (bar / 3)))).toBeLessThan(1e-7);
  });
});

describe('rendering layered strikes', () => {
  it('places each strike\'s own audio at its planned start', () => {
    const sr = 1000;
    // Longer than the 10 ms edge fade, so the middle of each hit is untouched.
    const a = audioData([new Float32Array(200).fill(0.5)], sr);
    const b = audioData([new Float32Array(200).fill(-0.25)], sr);
    const out = renderCustomRhythmLayers(
      [{ start: 0, hit: a }, { start: 0.5, hit: b }],
      { hitsPerBar: 1, everyBars: 1, totalBars: 1, tempo: 120, beatsPerBar: 4, beatUnit: 4 },
      sr,
    );
    expect(out.channels[0][100]).toBeCloseTo(0.5, 6);
    expect(out.channels[0][600]).toBeCloseTo(-0.25, 6);
    expect(out.channels[0][350]).toBeCloseTo(0, 6);
  });

  it('a source key tells two different progressions apart', () => {
    const a = customSourceKey({ kind: 'chords', chords: [{ rootPc: 0, type: 'major' }] });
    const b = customSourceKey({ kind: 'chords', chords: [{ rootPc: 0, type: 'minor' }] });
    expect(a).not.toBe(b);
    expect(customSourceKey({ kind: 'sound' })).toBe('sound');
  });
});
