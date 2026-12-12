import { describe, it, expect, vi } from 'vitest';
import { AccompanimentEngine } from './accompanimentEngine';
import { getPattern, detectChord } from './arranger';

function stubEngine() {
  const played: Array<{ midi: number; at?: number }> = [];
  const engine = {
    playNote: async (midi: number, _v: number, _i: string, opts?: { startAt?: number }) => {
      played.push({ midi, at: opts?.startAt });
      return { token: played.length, midi, instrumentId: _i, channel: 'accompaniment', stop: () => {} };
    },
    getCurrentTime: () => 0,
    releaseGroup: () => {},
  };
  return { engine, played };
}

const chord = detectChord([48], true)!;
const step = getPattern('acoustic', 'mainA')[0];

/** Earliest scheduled start for a step, at a given swing amount. */
function anchorFor(swing: number, stepIndex: number): number | undefined {
  const played: Array<{ at?: number }> = [];
  // One engine only. Returning a fresh stub here is what made an earlier
  // version of this test read undefined and compare 0 against 0.
  const engine = {
    playNote: async (_m: number, _v: number, _i: string, o?: { startAt?: number }) => {
      played.push({ at: o?.startAt });
      return { token: played.length, midi: _m, instrumentId: _i, channel: 'accompaniment', stop: () => {} };
    },
    getCurrentTime: () => 0,
    releaseGroup: () => {},
  };
  const accomp = new AccompanimentEngine(engine as never);
  accomp.setStyle('acoustic');
  accomp.setSwing(swing);
  (accomp as unknown as { step: number; bar: number }).step = stepIndex % 16;
  (accomp as unknown as { step: number; bar: number }).bar = Math.floor(stepIndex / 16);
  (accomp as unknown as { playStep: (s: unknown, c: unknown) => void }).playStep(step, chord);
  const times = played.map((p) => p.at).filter((t): t is number => typeof t === 'number');
  return times.length ? Math.min(...times) : undefined;
}

describe('swing', () => {
  it('leaves the downbeat exactly on the grid', () => {
    // If swing moved even steps, the whole bar would slide and the drums would
    // fight the vocal.
    expect(anchorFor(0, 0)).toBe(anchorFor(1, 0));
  });

  it('delays the off-beat sixteenth as swing increases', () => {
    const straight = anchorFor(0, 1)!;
    const half = anchorFor(0.5, 1)!;
    const full = anchorFor(1, 1)!;
    expect(half).toBeGreaterThan(straight);
    expect(full).toBeGreaterThan(half);
  });

  it('swings by a musical fraction of the step, not an arbitrary delay', () => {
    const accomp = new AccompanimentEngine(stubEngine().engine as never);
    accomp.setTempo(120);
    // 120 bpm -> a sixteenth is 60/120/4 = 0.125 s, so half-step is 0.0625 s.
    const offBeat = (accomp as unknown as { swingOffsetSec: (s: number, stepSec: number) => number })
      .swingOffsetSec.call(accomp, 1, 0.125);
    expect(offBeat).toBeCloseTo(0, 5);
    accomp.setSwing(1);
    const fullSwing = (accomp as unknown as { swingOffsetSec: (s: number, stepSec: number) => number })
      .swingOffsetSec.call(accomp, 1, 0.125);
    expect(fullSwing).toBeCloseTo(0.0625, 5);
  });

  it('clamps out-of-range and non-finite input', () => {
    const accomp = new AccompanimentEngine(stubEngine().engine as never);
    accomp.setSwing(-3);
    expect(accomp.getSwing()).toBe(0);
    accomp.setSwing(9);
    expect(accomp.getSwing()).toBe(1);
    accomp.setSwing(Number.NaN);
    expect(accomp.getSwing()).toBe(0);
  });

  it('never moves an even step', () => {
    const accomp = new AccompanimentEngine(stubEngine().engine as never);
    accomp.setSwing(1);
    const offset = (
      (s2: number, stepSec: number) =>
        (accomp as unknown as { swingOffsetSec: (a: number, b: number) => number })
          .swingOffsetSec.call(accomp, s2, stepSec)
    );
    for (const even of [0, 2, 4, 8, 14]) {
      expect(offset(even, 0.125)).toBe(0);
    }
  });
});
