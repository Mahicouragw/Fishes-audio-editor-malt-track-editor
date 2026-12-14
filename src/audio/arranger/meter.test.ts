import { describe, expect, it } from 'vitest';
import {
  barSeconds,
  DEFAULT_METER,
  fitPatternToSteps,
  groupStarts,
  isKnownMeter,
  METERS,
  meterById,
  stepSeconds,
  stepsForMeter,
} from './meter';

describe('time signatures the engine can actually count', () => {
  it('gives a 4/4 bar sixteen sixteenth-note steps', () => {
    expect(stepsForMeter(4, 4)).toBe(16);
  });

  it('gives each signature the step count its bar length implies', () => {
    // The whole point of the change: these are not all 16 any more.
    expect(stepsForMeter(3, 4)).toBe(12);
    expect(stepsForMeter(2, 4)).toBe(8);
    expect(stepsForMeter(5, 8)).toBe(10);
    expect(stepsForMeter(7, 8)).toBe(14);
    expect(stepsForMeter(9, 8)).toBe(18);
    expect(stepsForMeter(6, 8)).toBe(12);
    expect(stepsForMeter(12, 8)).toBe(24);
  });

  it('refuses a bar that does not land on a sixteenth', () => {
    // On a sixteenth grid, x/4 and x/8 always land exactly, so the only way to
    // ask for a fractional bar is a fractional beat count.
    expect(() => stepsForMeter(1.3, 4)).toThrow(/sixteenth grid/);
    expect(() => stepsForMeter(0, 4)).toThrow(/bad beat count/);
    expect(() => stepsForMeter(3, 16 as 4)).toThrow(/bad note value/);
  });

  it('makes step length depend on the note value, not just the tempo', () => {
    // At 120bpm a quarter note is 0.5s. In x/4 the beat is a quarter, so a
    // sixteenth is 0.125s; in x/8 the beat is an eighth, so a sixteenth is half
    // of that. Getting this wrong would silently double the tempo of x/8.
    const quarter = meterById('4/4');
    const eighth = meterById('6/8');
    // BPM counts quarters at 120bpm = 0.5s each.
    // 4/4: four quarters = 2.0s across 16 steps = 0.125s a step.
    // 6/8: six eighths = three quarters = 1.5s across 12 steps = 0.125s a step.
    // Both have the same step length; the x/8 BAR is shorter. That is the
    // number the engine multiplies by, so it is the one asserted here.
    expect(stepSeconds(quarter, 120)).toBeCloseTo(0.125, 6);
    expect(stepSeconds(eighth, 120)).toBeCloseTo(0.125, 6);
    expect(barSeconds(eighth, 120)).toBeCloseTo(1.5, 6);
    expect(barSeconds(quarter, 120)).toBeCloseTo(2, 6);
    // A 5/8 bar is 2.5 quarters = 1.25s, i.e. 10 steps of 0.125s.
    expect(barSeconds(meterById('5/8'), 120)).toBeCloseTo(1.25, 6);
  });

  it('makes a 5/8 bar shorter than a 4/4 bar at the same tempo', () => {
    const tempo = 100;
    const fiveEight = barSeconds(meterById('5/8'), tempo);
    const fourFour = barSeconds(meterById('4/4'), tempo);
    // 5 eighths = 2.5 quarters vs 4 quarters.
    expect(fiveEight).toBeCloseTo((2.5 * 60) / tempo, 6);
    expect(fiveEightRatio(fiveEight, fourFour)).toBeCloseTo(2.5 / 4, 6);
  });

  it('distinguishes 3+2 from 2+3, which are the same length', () => {
    const a = meterById('3+2/8');
    const b = meterById('2+3/8');
    expect(a.steps).toBe(b.steps); // same duration in sixteenths
    // ...but the accents are in different places, which is the whole reason
    // the grouping is stored instead of discarded.
    expect(groupStarts(a)).toEqual([0, 6]);
    expect(groupStarts(b)).toEqual([0, 4]);
  });

  it('places group accents where the signature says for 7/8 and 9/8', () => {
    expect(groupStarts(meterById('2+2+3/8'))).toEqual([0, 4, 8]);
    expect(groupStarts(meterById('3+2+2/8'))).toEqual([0, 6, 10]);
    expect(groupStarts(meterById('2+2+2+3/8'))).toEqual([0, 4, 8, 12]);
  });

  it('reports a simple metre as a single group starting at zero', () => {
    expect(groupStarts(DEFAULT_METER)).toEqual([0]);
  });

  it('lets a plain "5/8" find a grouped metre, so stored settings keep working', () => {
    expect(isKnownMeter('5/8')).toBe(true);
    const m = meterById('5/8');
    expect(m.unit).toBe(8);
    expect(m.beats).toBe(5);
  });

  it('falls back to 4/4 for anything it does not recognise, rather than throwing', () => {
    // A bad value in storage must not take the whole accompaniment down.
    expect(meterById('13/16').id).toBe('4/4');
    expect(meterById('not a metre').id).toBe('4/4');
    expect(meterById(null).id).toBe('4/4');
    expect(meterById(undefined).id).toBe('4/4');
  });

  it('offers the signatures the request named, and more', () => {
    const ids = METERS.map((m) => m.id);
    for (const wanted of ['4/4', '3/4', '6/8', '5/8', '3+2/8', '2+3/8', '7/8', '2+2+3/8', '9/8']) {
      expect(ids).toContain(wanted);
    }
    // Every metre's id must round-trip, or a saved signature would change
    // meaning when the app restarts.
    for (const m of METERS) expect(meterById(m.id).id).toBe(m.id);
  });

  it('never offers a metre with a fractional bar', () => {
    for (const m of METERS) {
      expect(Number.isInteger(m.steps)).toBe(true);
      expect(m.steps).toBeGreaterThan(0);
      // The grouping has to add up to the beat count, or the accents would run
      // past the end of the bar.
      if (m.groups.length > 0) {
        expect(m.groups.reduce((a, b) => a + b, 0)).toBe(m.beats);
      }
    }
  });
});

describe('re-laying a pattern onto a different bar length', () => {
  it('keeps every event when the bar grows', () => {
    const original = [{ v: 'a' }, {}, { v: 'b' }, {}];
    const fitted = fitPatternToSteps(original, 8);
    expect(fitted.length).toBe(8);
    // Nothing invented, nothing lost.
    expect(fitted.filter((s) => (s as { v?: string }).v).length).toBe(2);
  });

  it('stretches a 16-step pattern across a 10-step 5/8 bar', () => {
    const original = Array.from({ length: 16 }, (_, i) => ({ i }));
    const fitted = fitPatternToSteps(original, 10);
    expect(fitted.length).toBe(10);
    // The downbeat is still the downbeat.
    expect(fitted[0]).toEqual({ i: 0 });
  });

  it('returns an empty bar rather than throwing on a nonsense length', () => {
    expect(fitPatternToSteps([{ v: 1 }], 0)).toEqual([]);
  });
});

function fiveEightRatio(a: number, b: number): number {
  return a / b;
}
