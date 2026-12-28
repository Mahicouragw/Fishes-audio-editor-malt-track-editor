/**
 * A settings change during playback must not wipe the reverb tail.
 *
 * Every slider sends a fresh `configure` to the running worklet. The reverb used
 * to rebuild (and zero) every comb and all-pass delay line on each one, so the
 * tail that was ringing dropped to silence and the change was heard as a
 * dropout. A change that does not alter the delay lengths must keep their state.
 */
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { REALTIME_VOCAL_SOURCE } from './realtimeWorklet';
import { GRAND_HALL_VOCAL_DEFAULTS } from './grandHallVocal';
import type { VocalEffectsConfig } from '../types';

const SR = 44100;

function loadWorklet() {
  let registered: unknown = null;
  const sandbox = {
    AudioWorkletProcessor: class {
      port = { onmessage: (_e: { data: unknown }) => {} };
    },
    sampleRate: SR,
    registerProcessor: (_name: string, cls: unknown) => {
      registered = new (cls as new () => unknown)();
    },
    Float32Array,
    Math,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(REALTIME_VOCAL_SOURCE, sandbox);
  const proc = registered as {
    process(i: Float32Array[][], o: Float32Array[][]): boolean;
    port: { onmessage: (e: { data: unknown }) => void };
  };
  return {
    process(frames: number, fill: (i: number) => number) {
      const inL = new Float32Array(frames);
      for (let i = 0; i < frames; i++) inL[i] = fill(i);
      const outL = new Float32Array(frames);
      const outR = new Float32Array(frames);
      proc.process([[inL, inL]], [[outL, outR]]);
      return outL;
    },
    configure(value: unknown) {
      proc.port.onmessage({ data: { type: 'configure', value } });
    },
  };
}

function reverbOnly(wet: number, damping = 40): VocalEffectsConfig {
  const base = GRAND_HALL_VOCAL_DEFAULTS as unknown as VocalEffectsConfig;
  return {
    ...base,
    eq: { ...base.eq, enabled: false },
    deEsser: { ...base.deEsser, enabled: false },
    compressor: { ...base.compressor, enabled: false },
    chorus: { ...base.chorus, enabled: false },
    stereoWidener: { ...base.stereoWidener, enabled: false },
    reverb: { ...base.reverb, enabled: true, wet, damping, size: 60, preDelayMs: 0, lowCutHz: 0 },
  } as unknown as VocalEffectsConfig;
}

const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('reverb settings change during playback', () => {
  it('a wet/damping change keeps ringing (no tail wipe, no dropout)', () => {
    const w = loadWorklet();
    w.configure({ effects: reverbOnly(80), decorrelate: false });
    // Excite the reverb with a short burst, then let it ring in silence.
    const burst = (i: number) => (i < 2000 ? Math.sin(i * 0.31) * 0.5 : 0);
    w.process(4096, burst);
    const before = w.process(2048, () => 0);
    expect(peak(before)).toBeGreaterThan(1e-3);

    // The user moves the wet slider while the tail is still ringing.
    w.configure({ effects: reverbOnly(60, 55), decorrelate: false });
    const after = w.process(2048, () => 0);

    // The very next block must still carry the tail. The buggy code zeroed the
    // delay lines here, so this was exactly 0.
    expect(peak(after)).toBeGreaterThan(1e-3);
  });

  it('a change that keeps the delay lengths keeps their buffers', () => {
    const w = loadWorklet();
    w.configure({ effects: reverbOnly(80), decorrelate: false });
    w.process(4096, (i) => (i < 2000 ? Math.sin(i * 0.31) * 0.5 : 0));
    const tailBefore = w.process(512, () => 0);
    w.configure({ effects: reverbOnly(70), decorrelate: false });
    const tailAfter = w.process(512, () => 0);
    // Continuity: the first samples after the change are close to where the
    // tail was heading, not a jump to zero.
    expect(peak(tailAfter.subarray(0, 64))).toBeGreaterThan(peak(tailBefore) * 0.3);
  });
});
