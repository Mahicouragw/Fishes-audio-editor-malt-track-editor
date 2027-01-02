import { describe, it, expect } from 'vitest';
import { clampTempo, registerTap, stepTempo, TEMPO_MAX, TEMPO_MIN } from './tempo';

describe('tempo steps', () => {
  it('moves by the step and stays inside the range', () => {
    expect(stepTempo(100, 5)).toBe(105);
    expect(stepTempo(100, -1)).toBe(99);
    expect(stepTempo(TEMPO_MIN + 2, -5)).toBe(TEMPO_MIN);
    expect(stepTempo(TEMPO_MAX - 1, 5)).toBe(TEMPO_MAX);
  });

  it('a range passed in is respected (the song slider stops at 200)', () => {
    expect(stepTempo(198, 5, 40, 200)).toBe(200);
  });

  it('never returns NaN or a fraction', () => {
    expect(clampTempo(Number.NaN)).toBe(TEMPO_MIN);
    expect(clampTempo(120.6)).toBe(121);
    expect(Number.isInteger(stepTempo(100.4, 1))).toBe(true);
  });
});

describe('tap tempo', () => {
  it('a steady run of taps slower than 60 BPM keeps its run and gives the tempo', () => {
    // 50 BPM: one tap every 1.2 s. The old fixed 2 s timer wiped the taps
    // mid-sequence here, so only every other tap ever produced a tempo.
    let taps: number[] = [];
    let bpm: number | null = null;
    for (let i = 0; i < 6; i++) {
      const r = registerTap(taps, i * 1200);
      taps = r.taps;
      bpm = r.bpm;
    }
    expect(bpm).toBe(50);
    expect(taps).toHaveLength(4);
  });

  it('every tap from the second one onward gives a tempo (no reset mid-run)', () => {
    let taps: number[] = [];
    const results: Array<number | null> = [];
    for (let i = 0; i < 5; i++) {
      const r = registerTap(taps, i * 1200);
      taps = r.taps;
      results.push(r.bpm);
    }
    expect(results.slice(1).every((b) => b === 50)).toBe(true);
  });

  it('a real pause starts a new run', () => {
    const first = registerTap([], 0);
    const second = registerTap(first.taps, 500); // 120 BPM
    expect(second.bpm).toBe(120);
    const after = registerTap(second.taps, 500 + 5000); // long pause
    expect(after.taps).toHaveLength(1);
    expect(after.bpm).toBeNull();
  });

  it('a tempo outside the allowed range is not reported', () => {
    // 300 BPM: interval 200 ms.
    const a = registerTap([], 0);
    const b = registerTap(a.taps, 200);
    expect(b.bpm).toBeNull();
  });
});
