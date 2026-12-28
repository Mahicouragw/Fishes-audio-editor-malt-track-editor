import { describe, expect, it } from 'vitest';
import {
  clampCustomBeats,
  clampCustomHits,
  clampCustomTempo,
  clampCustomUnit,
  customRhythmBarSeconds,
  customRhythmSpacingSeconds,
  describeCustomRhythm,
  planCustomRhythm,
  renderCustomRhythm,
} from './customRhythm';
import { audioData } from './dsp';

const base = { hitsPerBar: 2, everyBars: 1, totalBars: 1, tempo: 60 };

describe('custom rhythm limits', () => {
  it('allows 1 to 10 strikes in one bar and clamps anything outside', () => {
    expect(clampCustomHits(0)).toBe(1);
    expect(clampCustomHits(1)).toBe(1);
    expect(clampCustomHits(10)).toBe(10);
    expect(clampCustomHits(11)).toBe(10);
    expect(clampCustomHits(Number.NaN)).toBe(1);
    expect(clampCustomHits(3.6)).toBe(4);
  });

  it('clamps the rhythm tempo to the 40–220 BPM range', () => {
    expect(clampCustomTempo(10)).toBe(40);
    expect(clampCustomTempo(500)).toBe(220);
    expect(clampCustomTempo(96)).toBe(96);
    expect(clampCustomTempo(Number.NaN)).toBe(100);
  });

  it('computes one 4/4 bar from the rhythm tempo', () => {
    expect(customRhythmBarSeconds(60)).toBe(4);
    expect(customRhythmBarSeconds(120)).toBe(2);
  });
});

describe('planCustomRhythm', () => {
  it('places the strikes evenly inside each bar', () => {
    const plan = planCustomRhythm({ ...base, hitsPerBar: 4, totalBars: 1, tempo: 120 });
    expect(plan.starts).toEqual([0, 0.5, 1, 1.5]);
    expect(plan.totalSeconds).toBe(2);
  });

  it('plays only on every Nth bar', () => {
    const plan = planCustomRhythm({ hitsPerBar: 3, everyBars: 2, totalBars: 4, tempo: 120 });
    // bars 0 and 2 play; bar length 2 s, strikes every 2/3 s inside a bar
    expect(plan.starts).toHaveLength(6);
    expect(plan.starts.slice(0, 3)).toEqual([0, 2 / 3, 4 / 3]);
    expect(plan.starts.slice(3)).toEqual([4, 4 + 2 / 3, 4 + 4 / 3]);
  });

  it('keeps the whole rhythm on exact multiples — no drift over a long loop', () => {
    const tempo = 97;
    const plan = planCustomRhythm({ hitsPerBar: 7, everyBars: 1, totalBars: 16, tempo });
    const barSeconds = (60 / tempo) * 4;
    const last = plan.starts[plan.starts.length - 1];
    // Computed directly from the bar index, not by adding up earlier positions.
    expect(last).toBe(15 * barSeconds + (6 * barSeconds) / 7);
    expect(plan.totalSeconds).toBe(16 * barSeconds);
    expect(plan.starts).toHaveLength(16 * 7);
  });

  it('uses the rhythm tempo only — it never reads another tempo', () => {
    const slow = planCustomRhythm({ ...base, tempo: 60 });
    const fast = planCustomRhythm({ ...base, tempo: 120 });
    expect(slow.barSeconds).toBe(4);
    expect(fast.barSeconds).toBe(2);
  });
});

describe('renderCustomRhythm', () => {
  it('lays the strike at each planned position and leaves the gaps silent', () => {
    const sr = 1000;
    const hit = audioData([new Float32Array(20).fill(1), new Float32Array(20).fill(1)], sr);
    // tempo 60 → 4 s bars, 2 strikes per bar, every 2nd bar, 4 bars → starts 0, 2, 8, 10 s
    const out = renderCustomRhythm(hit, { hitsPerBar: 2, everyBars: 2, totalBars: 4, tempo: 60 }, sr);
    expect(out.sampleRate).toBe(sr);
    expect(out.length).toBe(Math.ceil((16 + 0.02) * sr));
    const left = out.channels[0];
    for (const start of [0, 2, 8, 10]) {
      expect(left[start * sr + 10]).toBeGreaterThan(0.5);
    }
    // a bar that does not play (bar 1 starts at 4 s) stays silent
    expect(left[4 * sr + 10]).toBe(0);
    expect(left[6 * sr + 10]).toBe(0);
  });

  it('is deterministic — the same settings render the same samples', () => {
    const sr = 1000;
    const hit = audioData([new Float32Array(30).fill(0.5), new Float32Array(30).fill(0.5)], sr);
    const a = renderCustomRhythm(hit, { hitsPerBar: 5, everyBars: 1, totalBars: 2, tempo: 150 }, sr);
    const b = renderCustomRhythm(hit, { hitsPerBar: 5, everyBars: 1, totalBars: 2, tempo: 150 }, sr);
    expect(a.length).toBe(b.length);
    expect(Array.from(a.channels[0])).toEqual(Array.from(b.channels[0]));
  });
});

describe('describeCustomRhythm', () => {
  it('speaks the settings in plain words', () => {
    expect(describeCustomRhythm('Dappu stick 1', { hitsPerBar: 1, everyBars: 1, totalBars: 1, tempo: 96 }))
      .toBe('Dappu stick 1, once in one bar, every bar, 1 bar long at 96 BPM');
    expect(describeCustomRhythm('Piano C', { hitsPerBar: 3, everyBars: 2, totalBars: 8, tempo: 120 }))
      .toBe('Piano C, 3 times in one bar, every 2 bars, 8 bars long at 120 BPM');
  });
});

describe('custom rhythm time signatures', () => {
  it('keeps 4/4 exactly as before: four quarter notes per bar', () => {
    expect(customRhythmBarSeconds(120, 4, 4)).toBe(2);
    expect(customRhythmBarSeconds(120)).toBe(2);
  });

  it('a bar is beats x (4 / unit) quarter notes', () => {
    // 3/4 at 120 BPM: three quarter notes of 0.5 s.
    expect(customRhythmBarSeconds(120, 3, 4)).toBe(1.5);
    // 5/8 at 120 BPM: five eighth notes, each half a quarter note.
    expect(customRhythmBarSeconds(120, 5, 8)).toBe(1.25);
    // 8/8 at 120 BPM: eight eighths, the same length as 4/4.
    expect(customRhythmBarSeconds(120, 8, 8)).toBe(2);
  });

  it('plans the strikes of a 5/8 bar evenly across the odd bar', () => {
    const plan = planCustomRhythm({ hitsPerBar: 5, everyBars: 1, totalBars: 2, tempo: 120, beatsPerBar: 5, beatUnit: 8 });
    expect(plan.barSeconds).toBe(1.25);
    expect(plan.totalSeconds).toBe(2.5);
    expect(plan.starts).toHaveLength(10);
    // Second bar starts exactly one bar later, by multiplication.
    expect(plan.starts[5]).toBe(1.25);
    expect(plan.starts[9]).toBeCloseTo(1.25 + 4 * 0.25, 12);
  });

  it('spacing for a 3/4 bar with 3 times is one beat, so 3 strikes make a clean waltz', () => {
    const spacing = customRhythmSpacingSeconds({ hitsPerBar: 3, everyBars: 1, totalBars: 1, tempo: 120, beatsPerBar: 3, beatUnit: 4 });
    expect(spacing).toBe(0.5);
  });

  it('a long odd-meter loop does not drift: bar starts are exact multiples', () => {
    const settings = { hitsPerBar: 7, everyBars: 1, totalBars: 1000, tempo: 97, beatsPerBar: 7, beatUnit: 8 as const };
    const plan = planCustomRhythm(settings);
    const bar = customRhythmBarSeconds(97, 7, 8);
    const lastBarStart = plan.starts[plan.starts.length - 7];
    expect(Math.abs(lastBarStart - 999 * bar)).toBeLessThan(1e-9);
  });

  it('clamps beats to 2–12 and the unit to 4 or 8', () => {
    expect(clampCustomBeats(1)).toBe(2);
    expect(clampCustomBeats(40)).toBe(12);
    expect(clampCustomBeats(undefined)).toBe(4);
    expect(clampCustomUnit(16)).toBe(4);
    expect(clampCustomUnit(8)).toBe(8);
  });

  it('speaks a non-4/4 signature and stays silent about 4/4', () => {
    expect(describeCustomRhythm('Tabla Na', { hitsPerBar: 2, everyBars: 1, totalBars: 2, tempo: 90, beatsPerBar: 5, beatUnit: 8 }))
      .toBe('Tabla Na, in 5/8 time, 2 times in one bar, every bar, 2 bars long at 90 BPM');
    expect(describeCustomRhythm('Piano C', { hitsPerBar: 3, everyBars: 2, totalBars: 8, tempo: 120, beatsPerBar: 4, beatUnit: 4 }))
      .toBe('Piano C, 3 times in one bar, every 2 bars, 8 bars long at 120 BPM');
  });
});
