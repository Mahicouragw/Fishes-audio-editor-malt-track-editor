import { describe, it, expect } from 'vitest';
import { applyRangeEffect, audioData } from './dsp';
import type { RangeEffect } from '../types';

const RATE = 8000;

function impulseTrack(seconds = 1, impulseAt = 0.1, amplitude = 1): ReturnType<typeof audioData> {
  const length = Math.round(seconds * RATE);
  const channel = new Float32Array(length);
  channel[Math.round(impulseAt * RATE)] = amplitude;
  return audioData([channel], RATE);
}

function effect(patch: Partial<RangeEffect> & { type: RangeEffect['type'] }): RangeEffect {
  return {
    id: 'fx',
    type: patch.type,
    start: patch.start ?? 0,
    end: patch.end ?? 0.5,
    enabled: true,
    params: patch.params ?? {},
  };
}

describe('range effects never shift the dry signal or the clip position', () => {
  it('keeps an echo on the dry sample and puts repeats after it, never before', () => {
    const source = impulseTrack(1, 0.1);
    const delaySeconds = 0.1;
    const mix = 0.5;
    const { data } = applyRangeEffect(
      source,
      effect({ type: 'echo', start: 0.05, end: 0.5, params: { echoDelay: delaySeconds, echoFeedback: 0.3, echoMix: mix } }),
    );

    const impulseIndex = Math.round(0.1 * RATE);
    const repeatIndex = Math.round(0.2 * RATE);

    // The dry attack is still exactly where it was recorded — the delay adds a
    // repeat after it and never moves or attenuates the dry sample.
    expect(data.channels[0][impulseIndex]).toBeCloseTo(1, 4);
    // Nothing appears before the original attack.
    for (let i = 0; i < impulseIndex - 1; i++) {
      expect(Math.abs(data.channels[0][i])).toBeLessThan(1e-6);
    }
    // The first repeat lands exactly one delay later.
    expect(Math.abs(data.channels[0][repeatIndex])).toBeGreaterThan(0.01);
    expect(data.length).toBeGreaterThanOrEqual(source.length);
  });

  it('keeps a reverb on the dry sample and only adds a tail', () => {
    const source = impulseTrack(1, 0.1);
    const mix = 0.4;
    const { data, tailSeconds } = applyRangeEffect(
      source,
      effect({ type: 'reverb', start: 0.05, end: 0.5, params: { reverbSeconds: 0.8, reverbMix: mix } }),
    );
    const impulseIndex = Math.round(0.1 * RATE);
    expect(data.channels[0][impulseIndex]).toBeCloseTo(1 - mix, 4);
    for (let i = 0; i < impulseIndex - 1; i++) {
      expect(Math.abs(data.channels[0][i])).toBeLessThan(1e-6);
    }
    expect(tailSeconds).toBeGreaterThan(0);
  });

  it('leaves audio outside the processed range bit-identical', () => {
    const source = impulseTrack(1, 0.1);
    const before = Float32Array.from(source.channels[0]);
    const { data } = applyRangeEffect(
      source,
      effect({ type: 'echo', start: 0.4, end: 0.6, params: { echoDelay: 0.05, echoMix: 0.5 } }),
    );
    // The dry lead at 0.1 s was outside the range: untouched.
    expect(data.channels[0][Math.round(0.1 * RATE)]).toBeCloseTo(before[Math.round(0.1 * RATE)], 6);
    // Everything before the selection is untouched too.
    for (let i = 0; i < Math.round(0.4 * RATE) - 1; i++) {
      expect(data.channels[0][i]).toBe(before[i]);
    }
  });
});
