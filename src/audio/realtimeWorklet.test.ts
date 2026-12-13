import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { audioData } from './dsp';
import { applyVocalEffects, needsWidenerDecorrelation } from './vocalAutomation';
import { GRAND_HALL_VOCAL_DEFAULTS } from './grandHallVocal';
import { REALTIME_VOCAL_SOURCE } from './realtimeWorklet';
import type { VocalEffectsConfig } from '../types';

const SR = 44100;

interface Harness {
  process(input: Float32Array[], frames: number): Float32Array[];
  configure(value: unknown): void;
  reset(): void;
}

/**
 * Loads the SHIPPED worklet source into a sandbox with the minimum AudioWorklet
 * globals, so the test exercises the same string that goes to the browser
 * rather than a convenient reimplementation of it.
 */
function loadWorklet(): Harness {
  let registered: { process: (i: Float32Array[][], o: Float32Array[][]) => boolean; port: { onmessage: (e: { data: unknown }) => void } } | null = null;
  const sandbox = {
    AudioWorkletProcessor: class {
      port = { onmessage: (_e: { data: unknown }) => {} };
    },
    sampleRate: SR,
    registerProcessor: (_name: string, cls: unknown) => {
      registered = new (cls as new () => typeof registered)();
    },
    Float32Array,
    Math,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(REALTIME_VOCAL_SOURCE, sandbox);
  if (!registered) throw new Error('worklet did not register a processor');
  const proc = registered as unknown as {
    process(i: Float32Array[][], o: Float32Array[][]): boolean;
    port: { onmessage: (e: { data: unknown }) => void };
  };
  return {
    process(input, frames) {
      const inL = input[0];
      const inR = input[1] ?? input[0];
      const outL = new Float32Array(frames);
      const outR = new Float32Array(frames);
      proc.process([[inL, inR]], [[outL, outR]]);
      return [outL, outR];
    },
    configure(value) {
      proc.port.onmessage({ data: { type: 'configure', value } });
    },
    reset() {
      proc.port.onmessage({ data: { type: 'reset' } });
    },
  };
}

function noise(n: number, seed = 1): Float32Array {
  const ch = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    ch[i] = (s / 0x7fffffff - 0.5) * 0.6;
  }
  return ch;
}

const QUANTUM = 128;

function renderThroughWorklet(cfg: VocalEffectsConfig, L: Float32Array, R: Float32Array) {
  const w = loadWorklet();
  w.configure({ effects: cfg, decorrelate: needsWidenerDecorrelation(L, R, L.length) });
  const outL = new Float32Array(L.length);
  const outR = new Float32Array(R.length);
  for (let off = 0; off < L.length; off += QUANTUM) {
    const len = Math.min(QUANTUM, L.length - off);
    const [bl, br] = w.process([L.subarray(off, off + len), R.subarray(off, off + len)], len);
    outL.set(bl.subarray(0, len), off);
    outR.set(br.subarray(0, len), off);
  }
  return { outL, outR, worklet: w };
}

function maxDiff(a: Float32Array, b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

const FULL: VocalEffectsConfig = {
  ...GRAND_HALL_VOCAL_DEFAULTS,
  eq: { ...GRAND_HALL_VOCAL_DEFAULTS.eq, enabled: true, lowCutHz: 105, presenceDb: 3 },
  chorus: { ...GRAND_HALL_VOCAL_DEFAULTS.chorus, enabled: true, wet: 18 },
} as VocalEffectsConfig;

describe('the worklet source that ships matches the export chain', () => {
  it('reproduces applyVocalEffects in 128-sample render quanta', () => {
    // This is the only test that covers the ACTUAL code the app runs during
    // playback. The TypeScript classes could be perfect and the shipped string
    // could still be stale; here the string itself is executed.
    const n = SR;
    const L = noise(n, 71);
    const R = noise(n, 73);
    const offline = applyVocalEffects(audioData([Float32Array.from(L), Float32Array.from(R)], SR), FULL);
    const { outL, outR } = renderThroughWorklet(FULL, L, R);
    expect(maxDiff(outL, offline.channels[0])).toBeLessThan(1e-5);
    expect(maxDiff(outR, offline.channels[1])).toBeLessThan(1e-5);
  });

  it('is a plain pass-through when no effect is enabled', () => {
    const n = 512;
    const L = noise(n, 3);
    const R = noise(n, 5);
    const dry = Object.fromEntries(
      Object.entries(GRAND_HALL_VOCAL_DEFAULTS).map(([k, v]) => [k, { ...(v as object), enabled: false }]),
    ) as unknown as VocalEffectsConfig;
    const w = loadWorklet();
    w.configure({ effects: dry, decorrelate: false });
    const [bl, br] = w.process([L, R], n);
    expect(maxDiff(bl, L)).toBe(0);
    expect(maxDiff(br, R)).toBe(0);
  });

  it('applies a changed setting on the NEXT block, without a re-render', () => {
    // Requirement 4: moving a slider is audible while the timeline plays.
    const n = 256;
    const L = noise(n, 9);
    const R = noise(n, 11);
    const quiet = { ...FULL, reverb: { ...FULL.reverb, enabled: false } } as VocalEffectsConfig;
    const w = loadWorklet();
    w.configure({ effects: quiet, decorrelate: false });
    const [dryL] = w.process([L, R], n);
    const loud = { ...FULL, reverb: { ...FULL.reverb, enabled: true, wet: 90 } } as VocalEffectsConfig;
    w.configure({ effects: loud, decorrelate: false });
    const [wetL] = w.process([L, R], n);
    expect(maxDiff(dryL, wetL)).toBeGreaterThan(1e-2);
  });

  it('clears its tails on reset, so a seek cannot replay the previous position', () => {
    const n = 8192;
    const quiet = new Float32Array(n);
    const reverbOnly = { ...FULL, reverb: { ...FULL.reverb, wet: 90 } } as VocalEffectsConfig;

    // Renders a burst followed by silence in 128-sample quanta (the size the
    // browser actually uses), optionally seeking in between.
    const renderTail = (seek: boolean) => {
      const w = loadWorklet();
      w.configure({ effects: reverbOnly, decorrelate: false });
      const feed = (data: Float32Array) => {
        const out = new Float32Array(data.length);
        for (let off = 0; off < data.length; off += QUANTUM) {
          const len = Math.min(QUANTUM, data.length - off);
          const [bl] = w.process([data.subarray(off, off + len), data.subarray(off, off + len)], len);
          out.set(bl.subarray(0, len), off);
        }
        return out;
      };
      feed(noise(n, 13));
      if (seek) w.reset();
      return feed(quiet);
    };

    // Establish that the reverb really does ring when no seek happens.
    const tail = renderTail(false);
    let tailPeak = 0;
    for (let i = 0; i < n; i++) tailPeak = Math.max(tailPeak, Math.abs(tail[i]));
    expect(tailPeak).toBeGreaterThan(1e-2);

    // The same run, with a seek in between, must be silent from the first sample.
    const after = renderTail(true);
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(after[i]));
    expect(peak).toBeLessThan(1e-9);
  });

  it('does not report anything back to the main thread per block', () => {
    // TalkBack reads the UI; if the audio thread posted a message per block it
    // would be a stream of announcements during playback.
    const w = loadWorklet();
    w.configure({ effects: FULL, decorrelate: false });
    const n = 128;
    const [bl] = w.process([noise(n, 19), noise(n, 23)], n);
    expect(bl.length).toBe(n);
  });
});
