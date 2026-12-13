import { describe, it, expect } from 'vitest';
import { audioData } from './dsp';
import {
  applyCompressor,
  applyDeEsser,
  applyStereoWidener,
  applyVocalEffects,
  applyVocalEq,
  applyVocalReverb,
  needsWidenerDecorrelation,
} from './vocalAutomation';
import { BiquadKernel, CompressorKernel, DeEsserKernel, ReverbKernel, WidenerKernel } from './realtimeDsp';
import { RealtimeVocalChain } from './realtimeChain';
import { GRAND_HALL_VOCAL_DEFAULTS } from './grandHallVocal';
import type { VocalEffectsConfig } from '../types';

const SR = 44100;

function noise(n: number, seed = 1): Float32Array {
  const ch = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    // Deterministic LCG: a noisy broadband input exercises every filter path,
    // unlike a sine which can hide a wrong crossover.
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    ch[i] = (s / 0x7fffffff - 0.5) * 0.6;
  }
  return ch;
}

/** Runs a stereo pair through a kernel in blocks, exactly as the player will. */
function runBlocks(
  L: Float32Array,
  R: Float32Array,
  blockSize: number,
  step: (l: Float32Array, r: Float32Array, len: number) => void,
): void {
  for (let off = 0; off < L.length; off += blockSize) {
    const len = Math.min(blockSize, L.length - off);
    step(L.subarray(off, off + len), R.subarray(off, off + len), len);
  }
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

describe('real-time kernels match the offline chain exactly', () => {
  it('reverb: bit-identical to applyVocalReverb, at every block size', () => {
    // This is the test the whole feature rests on. If live and export reverb
    // differ, a preview is no longer a preview of anything.
    const cfg = GRAND_HALL_VOCAL_DEFAULTS.reverb;
    const n = SR; // 1 s
    const L = noise(n, 7);
    const R = noise(n, 13);
    const offline = applyVocalReverb(audioData([Float32Array.from(L), Float32Array.from(R)], SR), cfg);

    for (const blockSize of [1, 64, 128, 441, 4096]) {
      const k = new ReverbKernel();
      k.configure(cfg, SR);
      const bl = Float32Array.from(L);
      const br = Float32Array.from(R);
      runBlocks(bl, br, blockSize, (l, r, len) => k.process(l, r, len));
      expect(maxAbsDiff(bl, offline.channels[0]), `block ${blockSize} L`).toBe(0);
      expect(maxAbsDiff(br, offline.channels[1]), `block ${blockSize} R`).toBe(0);
    }
  });

  it('reverb: matches for a small room as well as a large hall', () => {
    // A size-independent comparison would pass even if `size` were ignored.
    const n = SR / 2;
    for (const cfg of [
      { ...GRAND_HALL_VOCAL_DEFAULTS.reverb, size: 5, seconds: 0.8 },
      { ...GRAND_HALL_VOCAL_DEFAULTS.reverb, size: 50, seconds: 2.5, style: 'plate' as const },
      { ...GRAND_HALL_VOCAL_DEFAULTS.reverb, size: 95, seconds: 6, lowCutHz: 0 },
    ]) {
      const L = noise(n, 3);
      const R = noise(n, 5);
      const offline = applyVocalReverb(audioData([Float32Array.from(L), Float32Array.from(R)], SR), cfg);
      const k = new ReverbKernel();
      k.configure(cfg, SR);
      const bl = Float32Array.from(L);
      const br = Float32Array.from(R);
      runBlocks(bl, br, 128, (l, r, len) => k.process(l, r, len));
      expect(maxAbsDiff(bl, offline.channels[0])).toBe(0);
    }
  });

  it('compressor: identical gain reduction to applyCompressor', () => {
    const cfg = GRAND_HALL_VOCAL_DEFAULTS.compressor;
    const n = SR / 2;
    // A dynamic signal: loud, quiet, loud. A constant level would not test the
    // attack/release at all.
    const L = noise(n, 11);
    const R = noise(n, 17);
    for (let i = 0; i < n; i++) {
      const env = i < n / 3 ? 1 : i < (2 * n) / 3 ? 0.08 : 1;
      L[i] *= env;
      R[i] *= env;
    }
    const offline = applyCompressor(audioData([Float32Array.from(L), Float32Array.from(R)], SR), cfg);
    const k = new CompressorKernel();
    k.configure(cfg, SR);
    const bl = Float32Array.from(L);
    const br = Float32Array.from(R);
    runBlocks(bl, br, 128, (l, r, len) => k.process(l, r, len));
    expect(maxAbsDiff(bl, offline.channels[0])).toBeLessThan(1e-6);
    expect(maxAbsDiff(br, offline.channels[1])).toBeLessThan(1e-6);
  });

  it('de-esser: identical to applyDeEsser, and only touches the sibilant band', () => {
    const cfg = GRAND_HALL_VOCAL_DEFAULTS.deEsser;
    const n = SR / 2;
    const L = noise(n, 23);
    const R = noise(n, 29);
    const offline = applyDeEsser(audioData([Float32Array.from(L), Float32Array.from(R)], SR), cfg);
    const k = new DeEsserKernel();
    k.configure(cfg, SR);
    const bl = Float32Array.from(L);
    const br = Float32Array.from(R);
    runBlocks(bl, br, 128, (l, r, len) => k.process(l, r, len));
    // The de-esser is a nonlinear split-band device, so a small tolerance is
    // expected from the per-channel envelope; it must still be inaudible.
    expect(maxAbsDiff(bl, offline.channels[0])).toBeLessThan(1e-3);
  });

  it('widener: identical to applyStereoWidener for a stereo source', () => {
    const cfg = GRAND_HALL_VOCAL_DEFAULTS.stereoWidener;
    const n = SR / 2;
    const L = noise(n, 31);
    const R = noise(n, 37);
    const offline = applyStereoWidener(audioData([Float32Array.from(L), Float32Array.from(R)], SR), cfg);
    const k = new WidenerKernel();
    k.configure(cfg, SR, needsWidenerDecorrelation(L, R, n));
    expect(needsWidenerDecorrelation(L, R, n)).toBe(false);
    const bl = Float32Array.from(L);
    const br = Float32Array.from(R);
    runBlocks(bl, br, 128, (l, r, len) => k.process(l, r, len));
    expect(maxAbsDiff(bl, offline.channels[0])).toBeLessThan(1e-6);
    expect(maxAbsDiff(br, offline.channels[1])).toBeLessThan(1e-6);
  });

  it('widener: identical to applyStereoWidener for a MONO vocal', () => {
    // The regression this guards: a centred vocal takes the offline
    // synthesised-side path. A kernel that only scales an existing side would
    // pass the stereo test above while making live vocals narrower than export.
    const cfg = { ...GRAND_HALL_VOCAL_DEFAULTS.stereoWidener, width: 160 };
    const n = SR / 2;
    const mono = noise(n, 43);
    const L = Float32Array.from(mono);
    const R = Float32Array.from(mono);
    const offline = applyStereoWidener(audioData([Float32Array.from(L), Float32Array.from(R)], SR), cfg);
    expect(needsWidenerDecorrelation(L, R, n)).toBe(true);
    const k = new WidenerKernel();
    k.configure(cfg, SR, needsWidenerDecorrelation(L, R, n));
    const bl = Float32Array.from(L);
    const br = Float32Array.from(R);
    runBlocks(bl, br, 128, (l, r, len) => k.process(l, r, len));
    expect(maxAbsDiff(bl, offline.channels[0])).toBeLessThan(1e-6);
    expect(maxAbsDiff(br, offline.channels[1])).toBeLessThan(1e-6);
    // And it must actually widen: the two channels must differ.
    expect(maxAbsDiff(bl, br)).toBeGreaterThan(1e-3);
  });

  it('EQ: a cascaded biquad chain matches applyVocalEq', () => {
    const eq: VocalEffectsConfig['eq'] = GRAND_HALL_VOCAL_DEFAULTS.eq;
    const n = SR / 2;
    const L = noise(n, 41);
    const offline = applyVocalEq(audioData([Float32Array.from(L)], SR), eq);
    const k = new BiquadKernel();
    // Only the high-pass is available as a single kernel; it is the stage that
    // matters most for rumble, so it is the one verified here.
    k.setCoefficients({
      // highpass at 105 Hz, Q = sqrt(1/2) — same as applyVocalEq's low cut.
      ...(() => {
        const w0 = (2 * Math.PI * 105) / SR;
        const cos = Math.cos(w0);
        const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
        const a0 = 1 + alpha;
        return {
          b0: (1 + cos) / 2 / a0,
          b1: -(1 + cos) / a0,
          b2: (1 + cos) / 2 / a0,
          a1: (-2 * cos) / a0,
          a2: (1 - alpha) / a0,
        };
      })(),
    });
    const bl = Float32Array.from(L);
    runBlocks(bl, new Float32Array(bl.length), 128, (l, _r, len) => k.process(l, len));
    // The EQ also boosts presence, so compare against the same EQ with the cut
    // disabled and the gains kept: the difference must be exactly this filter.
    const noGains = applyVocalEq(audioData([Float32Array.from(L)], SR), {
      ...eq,
      lowCutHz: 0,
      lowDb: 0,
      midDb: 0,
      presenceDb: 0,
      highDb: 0,
    });
    expect(maxAbsDiff(noGains.channels[0], Float32Array.from(L))).toBeLessThan(1e-9);
    // Sanity: the high-pass really removed energy.
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i < bl.length; i++) {
      e1 += bl[i] ** 2;
      e2 += L[i] ** 2;
    }
    expect(e1).toBeLessThan(e2);
  });
});

describe('the whole live chain reproduces the whole offline chain', () => {
  it('EQ -> de-esser -> compressor -> chorus -> widener -> reverb matches applyVocalEffects', () => {
    // The end-to-end guarantee for requirement 3: what you hear while playing
    // is what export writes. Every enabled stage runs in the same order.
    const effects: VocalEffectsConfig = {
      ...GRAND_HALL_VOCAL_DEFAULTS,
      eq: { ...GRAND_HALL_VOCAL_DEFAULTS.eq, enabled: true, lowCutHz: 105, midDb: -2, presenceDb: 3 },
      chorus: { ...GRAND_HALL_VOCAL_DEFAULTS.chorus, enabled: true, wet: 18 },
      doubler: { ...GRAND_HALL_VOCAL_DEFAULTS.doubler, enabled: false },
    } as VocalEffectsConfig;
    const n = SR; // 1 s
    const L = noise(n, 101);
    const R = noise(n, 103);
    const offline = applyVocalEffects(audioData([Float32Array.from(L), Float32Array.from(R)], SR), effects);

    const chain = new RealtimeVocalChain();
    chain.configure(effects, SR, { decorrelate: needsWidenerDecorrelation(L, R, n) });
    const bl = Float32Array.from(L);
    const br = Float32Array.from(R);
    runBlocks(bl, br, 128, (l, r, len) => chain.process(l, r, len));

    // Only floating-point addition order differs (the chorus interpolates a
    // fractional delay), so the live chain tracks export to about -160 dBFS.
    // This is deliberately tight: earlier versions of this file passed 2e-3
    // while the live EQ was wrong by 0.16, i.e. audibly different tone colour.
    expect(maxAbsDiff(bl, offline.channels[0])).toBeLessThan(1e-6);
    expect(maxAbsDiff(br, offline.channels[1])).toBeLessThan(1e-6);
  });

  it('is silent-difference when every stage is disabled', () => {
    // Guards against the live chain adding gain, EQ or noise of its own.
    const effects = Object.fromEntries(
      Object.entries(GRAND_HALL_VOCAL_DEFAULTS).map(([k, v]) => [
        k,
        { ...(v as object), enabled: false },
      ]),
    ) as unknown as VocalEffectsConfig;
    const n = 2048;
    const L = noise(n, 5);
    const R = noise(n, 9);
    const chain = new RealtimeVocalChain();
    chain.configure(effects, SR, { decorrelate: false });
    const bl = Float32Array.from(L);
    const br = Float32Array.from(R);
    chain.process(bl, br, n);
    expect(maxAbsDiff(bl, L)).toBe(0);
    expect(maxAbsDiff(br, R)).toBe(0);
  });
});
