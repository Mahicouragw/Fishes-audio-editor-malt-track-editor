import { describe, expect, it } from 'vitest';
import { applyVoicePolishToEffects, VOICE_POLISH_EQ, VOICE_POLISH_NOISE_THRESHOLD_DB } from './voicePolish';
import type { RangeEffect } from '../types';

/**
 * "Background noise (truck/traffic) is louder than my voice — reduce it, keep
 * the singing." The polish chain must reduce noise gently, add clarity, and
 * never delete any other effect the player set up.
 */
describe('voice polish chain', () => {
  it('adds noise reduction tuned for loud background + a clarity EQ', () => {
    const out = applyVoicePolishToEffects([], 10);
    expect(out.map((e) => e.type).sort()).toEqual(['eq', 'noiseReduction']);
    const noise = out.find((e) => e.type === 'noiseReduction')!;
    expect(noise.params.noiseThresholdDb).toBe(VOICE_POLISH_NOISE_THRESHOLD_DB);
    expect(noise.params.noiseThresholdDb).toBeLessThanOrEqual(-45); // strong enough for traffic
    const eq = out.find((e) => e.type === 'eq')!;
    // Clarity curve: rumble/mud down, voice presence and air up.
    expect(eq.params.eqLow).toBeLessThan(0);
    expect(eq.params.eqMid).toBeGreaterThan(0);
    expect(eq.params.eqHigh).toBeGreaterThan(0);
    expect(eq.params.eqLow).toBe(VOICE_POLISH_EQ.eqLow);
    // Gentle — the singing must survive.
    expect(Math.abs(eq.params.eqLow!)).toBeLessThanOrEqual(4);
    expect(eq.params.eqMid!).toBeLessThanOrEqual(4);
    for (const e of out) {
      expect(e.enabled).toBe(true);
      expect(e.start).toBe(0);
      expect(e.end).toBe(10);
    }
  });

  it('replaces an old polish but keeps pitch, harmony, reverb, echo untouched', () => {
    const existing: RangeEffect[] = [
      { id: 'a', type: 'reverb', start: 0, end: 10, params: { reverbSeconds: 1.2 }, enabled: true },
      { id: 'b', type: 'echo', start: 0, end: 10, params: { echoDelay: 0.3 }, enabled: true },
      { id: 'c', type: 'noiseReduction', start: 0, end: 10, params: { noiseThresholdDb: -20 }, enabled: true },
      { id: 'd', type: 'eq', start: 0, end: 10, params: { eqLow: 5 }, enabled: true },
    ];
    const out = applyVoicePolishToEffects(existing, 10);
    expect(out.filter((e) => e.type === 'noiseReduction')).toHaveLength(1);
    expect(out.filter((e) => e.type === 'eq')).toHaveLength(1);
    expect(out.find((e) => e.type === 'noiseReduction')!.params.noiseThresholdDb).toBe(-45);
    expect(out.find((e) => e.type === 'reverb')).toBeTruthy();
    expect(out.find((e) => e.type === 'echo')).toBeTruthy();
  });
});
