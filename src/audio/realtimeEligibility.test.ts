import { describe, it, expect } from 'vitest';
import { createAutomationRegion } from './automationPresets';
import { GRAND_HALL_VOCAL_DEFAULTS } from './grandHallVocal';
import { liveChainEligibleRegions, trackFullyLive } from './realtimeEligibility';
import type { AutomationRegion, Track } from '../types';

function region(overrides: Partial<AutomationRegion> = {}): AutomationRegion {
  return {
    ...createAutomationRegion({ name: 'r', scope: 'whole-track' }),
    effects: JSON.parse(JSON.stringify(GRAND_HALL_VOCAL_DEFAULTS)) as AutomationRegion['effects'],
    ...overrides,
  };
}

const trackWith = (regions: AutomationRegion[]) => ({ automationRegions: regions }) as unknown as Track;

describe('live chain eligibility', () => {
  it('accepts a whole-track chain of reverb, EQ, compressor, de-esser and widener', () => {
    expect(trackFullyLive(trackWith([region()]))).toBe(true);
  });

  it('rejects the doubler, because it is a pitch shifter', () => {
    const r = region();
    r.effects.doubler.enabled = true;
    expect(trackFullyLive(trackWith([r]))).toBe(false);
    expect(liveChainEligibleRegions([r])).toHaveLength(0);
  });

  it('rejects auto-pitch, harmony, pan and delay', () => {
    for (const flip of [
      (r: AutomationRegion) => { r.autoPitch.enabled = true; },
      (r: AutomationRegion) => { r.harmony.enabled = true; },
      (r: AutomationRegion) => { r.pan.enabled = true; },
      (r: AutomationRegion) => { r.delay.enabled = true; },
    ]) {
      const r = region();
      flip(r);
      expect(trackFullyLive(trackWith([r]))).toBe(false);
    }
  });

  it('rejects a ranged region, whose crossfaded edges are baked into the clip', () => {
    expect(trackFullyLive(trackWith([region({ scope: 'range', start: 2, end: 6 })]))).toBe(false);
  });

  it('rejects a track with no active automation at all', () => {
    // Not an error - it just means there is nothing to run live, and the plain
    // baked path already sounds correct.
    expect(trackFullyLive(trackWith([]))).toBe(false);
    expect(trackFullyLive(trackWith([region({ enabled: false })]))).toBe(false);
  });

  it('is all-or-nothing when a track mixes a live-capable and a baked region', () => {
    const good = region();
    const bad = region({ scope: 'range', start: 1, end: 3 });
    // Splitting them would put the live effects on the wrong side of the baked
    // one; the whole track must therefore stay baked.
    expect(trackFullyLive(trackWith([good, bad]))).toBe(false);
  });
});
