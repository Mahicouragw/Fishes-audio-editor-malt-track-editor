// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import { createLiveEffectsNode, setAudioWorkletNodeCtor, type LiveEffectsHandle } from './realtimeVocalNode';
import { applyVocalEffects } from './vocalAutomation';
import { GRAND_HALL_VOCAL_DEFAULTS } from './grandHallVocal';
import { audioData } from './dsp';
import type { VocalEffectsConfig } from '../types';

const require_ = createRequire(import.meta.url);

/**
 * These tests run a REAL Web Audio graph: real AudioBufferSourceNodes, real
 * GainNodes, a real ScriptProcessorNode, real AudioBuffers and a real render
 * clock (`web-audio-api`), with the DSP executing on every block.
 *
 * Two things about this host are worth recording, because both produced a test
 * that passed while proving nothing:
 *
 *   1. `audioWorklet.addModule()` RESOLVES without evaluating the module, and
 *      the AudioWorkletNode it builds passes its input straight through. An
 *      earlier version of this file "verified" the reverb chain against that
 *      passthrough. The transport is therefore forced to ScriptProcessor here,
 *      which really does execute the DSP.
 *   2. That host is not deterministic for a nonlinear chain: the same graph run
 *      twice with the compressor enabled differs by ~0.19. So the bit-exact
 *      comparison to export is done on a LINEAR chain (reverb), which is
 *      reproducible, and the full chain is covered by `realtimeWorklet.test.ts`
 *      executing the shipped source block by block.
 */

const SR = 44100;

const DRY_CHAIN: VocalEffectsConfig = {
  ...GRAND_HALL_VOCAL_DEFAULTS,
  eq: { ...GRAND_HALL_VOCAL_DEFAULTS.eq, enabled: false },
  deEsser: { ...GRAND_HALL_VOCAL_DEFAULTS.deEsser, enabled: false },
  compressor: { ...GRAND_HALL_VOCAL_DEFAULTS.compressor, enabled: false },
  chorus: { ...GRAND_HALL_VOCAL_DEFAULTS.chorus, enabled: false },
  doubler: { ...GRAND_HALL_VOCAL_DEFAULTS.doubler, enabled: false },
  stereoWidener: { ...GRAND_HALL_VOCAL_DEFAULTS.stereoWidener, enabled: false },
  reverb: { ...GRAND_HALL_VOCAL_DEFAULTS.reverb, enabled: false },
} as VocalEffectsConfig;

const REVERB_CHAIN: VocalEffectsConfig = {
  ...DRY_CHAIN,
  reverb: { ...GRAND_HALL_VOCAL_DEFAULTS.reverb, enabled: true, wet: 60 },
} as VocalEffectsConfig;

/**
 * A LINEAR chain (EQ + reverb, every envelope-follower disabled).
 *
 * Linearity is deliberate: this host re-renders the graph non-reproducibly when
 * the chain contains the compressor or de-esser, so a bit-exact comparison to
 * export is only meaningful without them. Those two stages are pinned
 * block-exactly against export in `realtimeWorklet.test.ts` and
 * `realtimeDsp.test.ts`.
 */
const EQ_REVERB_CHAIN: VocalEffectsConfig = {
  ...DRY_CHAIN,
  eq: { ...GRAND_HALL_VOCAL_DEFAULTS.eq, enabled: true, lowCutHz: 105, presenceDb: 3, midDb: -2 },
  reverb: { ...GRAND_HALL_VOCAL_DEFAULTS.reverb, enabled: true, wet: 30 },
} as VocalEffectsConfig;

function noise(n: number, seed = 1): Float32Array {
  const ch = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    ch[i] = (s / 0x7fffffff - 0.5) * 0.6;
  }
  return ch;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let wa: {
  AudioContext: new (o?: { sampleRate?: number }) => AudioContext;
  AudioWorkletNode: typeof AudioWorkletNode;
};

beforeAll(async () => {
  wa = require_('web-audio-api') as typeof wa;
  // This host exports the worklet node constructor rather than putting it on
  // the global. In a browser it is simply there.
  setAudioWorkletNodeCtor(wa.AudioWorkletNode);
});

/** Records everything that passes through `node`'s output, block by block. */
function tap(context: AudioContext) {
  const blocks: Float32Array[][] = [];
  const sp = context.createScriptProcessor(1024, 2, 2);
  sp.onaudioprocess = (event) => {
    blocks.push([
      Float32Array.from(event.inputBuffer.getChannelData(0)),
      Float32Array.from(event.inputBuffer.getChannelData(1)),
    ]);
  };
  return {
    node: sp,
    blocks,
    drain(channel: 0 | 1): Float32Array {
      const total = blocks.reduce((n, b) => n + b[channel].length, 0);
      const out = new Float32Array(total);
      let at = 0;
      for (const b of blocks) {
        out.set(b[channel], at);
        at += b[channel].length;
      }
      return out;
    },
    clear() {
      blocks.length = 0;
    },
  };
}

async function playThrough(
  effects: VocalEffectsConfig,
  left: Float32Array,
  right: Float32Array,
  ms: number,
): Promise<{ recorded: Float32Array; handle: LiveEffectsHandle; capture: ReturnType<typeof tap>; context: AudioContext }> {
  const context = new wa.AudioContext({ sampleRate: SR });
  await context.resume();
  // See the file comment: force the path whose DSP this host really executes.
  (context as unknown as { audioWorklet: { addModule: () => Promise<void> } }).audioWorklet.addModule =
    () => Promise.reject(new Error('worklet not executable in this host'));
  const handle = await createLiveEffectsNode(context, { effects, decorrelate: false });
  if (!handle) throw new Error('no live node available');
  const source = context.createBufferSource();
  const buffer = context.createBuffer(2, left.length, SR);
  buffer.copyToChannel(new Float32Array(left), 0);
  buffer.copyToChannel(new Float32Array(right), 1);
  source.buffer = buffer;
  const capture = tap(context);
  source.connect(handle.node);
  handle.node.connect(capture.node);
  capture.node.connect(context.destination);
  source.start();
  await wait(ms);
  return { recorded: capture.drain(0), handle, capture, context };
}

/**
 * Stops everything a test started.
 *
 * Leaving a context open keeps its render clock running, and several live
 * clocks at once made results bleed between tests - one run matched export
 * exactly and the next did not, with no code change. Closing the context is what
 * makes the assertion trustworthy.
 */
function teardown(context: AudioContext, capture: ReturnType<typeof tap>, handle?: LiveEffectsHandle) {
  try {
    (capture.node as unknown as { onaudioprocess: null }).onaudioprocess = null;
    capture.node.disconnect();
  } catch { /* already gone */ }
  try {
    handle?.node.disconnect();
  } catch { /* already gone */ }
  try {
    void (context as unknown as { close: () => Promise<void> }).close();
  } catch { /* already closed */ }
}

/**
 * Finds the offset at which `recorded` best matches `expected`, which removes
 * the ScriptProcessor's fixed transport latency.
 *
 * Aligning on "the first non-silent sample" does NOT work with a noisy signal:
 * noise crosses zero constantly, so that returns 0 and the comparison is then
 * made against the wrong samples (and reported as a chain mismatch).
 */
function alignOffset(recorded: Float32Array, expected: Float32Array, probe = 2000): number {
  let best = 0;
  let bestErr = Infinity;
  for (let off = 0; off < 4096; off++) {
    let err = 0;
    for (let i = 0; i < probe; i++) err += Math.abs((recorded[off + i] ?? 0) - expected[i]);
    if (err < bestErr) {
      bestErr = err;
      best = off;
    }
  }
  return best;
}

describe('live effects in a real Web Audio graph, with real sound', () => {
  it('runs the chain through a ScriptProcessor fallback and changes the signal', { timeout: 30000 }, async () => {
    // A dry chain must be a pass-through; the same graph WITH reverb must not be.
    // If the node were connected but doing nothing, both runs would match.
    const L = noise(8000, 41);
    const R = noise(8000, 42);
    const dry = await playThrough(DRY_CHAIN, L, R, 600);
    const wet = await playThrough(REVERB_CHAIN, L, R, 600);

    expect(dry.recorded.length).toBeGreaterThan(4000);
    expect(wet.recorded.length).toBeGreaterThan(4000);
    expect(dry.handle.kind).toBe('script');

    const dryStart = alignOffset(dry.recorded, L);
    let dryPeak = 0;
    let dryWorst = 0;
    for (let i = 0; i < 4000; i++) {
      dryPeak = Math.max(dryPeak, Math.abs(dry.recorded[dryStart + i]));
      dryWorst = Math.max(dryWorst, Math.abs(dry.recorded[dryStart + i] - L[i]));
    }
    // No gain of its own and no colouring: the "no double amplification" check.
    expect(dryPeak).toBeGreaterThan(0.1);
    expect(dryWorst).toBeLessThan(1e-6);

    const wetStart = alignOffset(wet.recorded, L);
    let diff = 0;
    for (let i = 0; i < 4000; i++) diff = Math.max(diff, Math.abs(wet.recorded[wetStart + i] - L[i]));
    expect(diff).toBeGreaterThan(1e-2);

    teardown(dry.context, dry.capture, dry.handle);
    teardown(wet.context, wet.capture, wet.handle);
  });

  it('matches the export render sample for sample (EQ plus reverb)', { timeout: 30000 }, async () => {
    // The headline claim: live playback == export, measured on audio that the
    // graph really rendered. The chain is linear so the result is reproducible
    // on this host; the compressor and de-esser are covered block-exactly in
    // `realtimeWorklet.test.ts` and `realtimeDsp.test.ts`.
    const n = 8000;
    const L = noise(n, 51);
    const R = noise(n, 52);
    const expected = applyVocalEffects(audioData([Float32Array.from(L), Float32Array.from(R)], SR), EQ_REVERB_CHAIN);
    const { recorded, context: runContext, capture, handle } = await playThrough(EQ_REVERB_CHAIN, L, R, 700);
    expect(recorded.length).toBeGreaterThan(n);
    const start = alignOffset(recorded, expected.channels[0]);
    expect(start).toBeGreaterThan(0);

    let worst = 0;
    for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(recorded[start + i] - expected.channels[0][i]));
    expect(worst).toBeLessThan(1e-4);
    teardown(runContext, capture, handle);
  });

  it('keeps audio flowing across a settings change (no gap, no dropout)', { timeout: 30000 }, async () => {
    const context = new wa.AudioContext({ sampleRate: SR });
    await context.resume();
    (context as unknown as { audioWorklet: { addModule: () => Promise<void> } }).audioWorklet.addModule =
      () => Promise.reject(new Error('worklet not executable in this host'));
    const handle = await createLiveEffectsNode(context, { effects: DRY_CHAIN, decorrelate: false });
    expect(handle!.kind).toBe('script');
    const steady = new Float32Array(SR);
    for (let i = 0; i < steady.length; i++) steady[i] = Math.sin((2 * Math.PI * 220 * i) / SR) * 0.3;
    const source = context.createBufferSource();
    const buffer = context.createBuffer(2, steady.length, SR);
    buffer.copyToChannel(steady, 0);
    buffer.copyToChannel(steady, 1);
    source.buffer = buffer;
    source.loop = true;
    const capture = tap(context);
    source.connect(handle!.node);
    handle!.node.connect(capture.node);
    capture.node.connect(context.destination);
    source.start();
    await wait(400);
    const beforeBlocks = capture.blocks.length;
    handle!.configure(REVERB_CHAIN, false);
    await wait(500);

    expect(capture.blocks.length).toBeGreaterThan(beforeBlocks + 4);
    // The change must not open a hole in the audio. The first two blocks are the
    // transport's own priming latency (the ScriptProcessor delay line), so they
    // are excluded; everything after them must carry signal.
    let silent = 0;
    capture.blocks.slice(2).forEach((block) => {
      let peak = 0;
      for (let i = 0; i < block[0].length; i++) peak = Math.max(peak, Math.abs(block[0][i]));
      if (peak < 1e-6) silent++;
    });
    expect(silent).toBe(0);
    teardown(context, capture, handle!);
  });

  it('goes truly silent when the source stops, with no lingering tail or hang', { timeout: 30000 }, async () => {
    const context = new wa.AudioContext({ sampleRate: SR });
    await context.resume();
    (context as unknown as { audioWorklet: { addModule: () => Promise<void> } }).audioWorklet.addModule =
      () => Promise.reject(new Error('worklet not executable in this host'));
    const handle = await createLiveEffectsNode(context, {
      effects: { ...REVERB_CHAIN, reverb: { ...GRAND_HALL_VOCAL_DEFAULTS.reverb, enabled: true, wet: 100 } },
      decorrelate: false,
    });
    expect(handle!.kind).toBe('script');
    const burst = noise(4000, 61);
    const source = context.createBufferSource();
    const buffer = context.createBuffer(2, burst.length, SR);
    buffer.copyToChannel(new Float32Array(burst), 0);
    buffer.copyToChannel(new Float32Array(burst), 1);
    source.buffer = buffer;
    const capture = tap(context);
    source.connect(handle!.node);
    handle!.node.connect(capture.node);
    capture.node.connect(context.destination);
    source.start();
    await wait(400);
    // The live chain really is producing sound before the stop.
    let peakBefore = 0;
    for (const block of capture.blocks) {
      for (let i = 0; i < block[0].length; i++) peakBefore = Math.max(peakBefore, Math.abs(block[0][i]));
    }
    expect(peakBefore).toBeGreaterThan(0.05);

    // The ScriptProcessor holds 2 * bufferSize frames (2048 here) of queued
    // audio, so output recorded AFTER the stop is partly material that was
    // already rendered. Drain that latency first, then clear, then measure.
    source.stop();
    source.disconnect();
    handle!.reset();
    await wait(250);
    capture.clear();
    await wait(300);
    let peakAfter = 0;
    for (const block of capture.blocks) {
      for (let i = 0; i < block[0].length; i++) peakAfter = Math.max(peakAfter, Math.abs(block[0][i]));
    }
    expect(peakAfter).toBeLessThan(1e-6);
  });
});
