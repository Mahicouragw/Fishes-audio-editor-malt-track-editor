/**
 * Two clips that play through the ScriptProcessor fallback must not share DSP
 * state. Before the fix, every chain drove ONE processor instance, so the reverb
 * tail of one clip was mixed into the other and each clip's `reset()` wiped the
 * other's history.
 *
 * Driven directly through the node callbacks, so the result is deterministic
 * and needs no audio host.
 */
import { describe, it, expect } from 'vitest';
import { createLiveEffectsNode } from './realtimeVocalNode';
import { GRAND_HALL_VOCAL_DEFAULTS } from './grandHallVocal';
import type { VocalEffectsConfig } from '../types';

const SR = 44100;
const BLOCK = 512;

interface FakeNode {
  onaudioprocess: ((e: unknown) => void) | null;
  connect: () => void;
  disconnect: () => void;
}

function fakeContext() {
  return {
    state: 'running',
    sampleRate: SR,
    currentTime: 0,
    destination: {},
    audioWorklet: undefined,
    createScriptProcessor: () => {
      const node: FakeNode = { onaudioprocess: null, connect() {}, disconnect() {} };
      return node as unknown as ScriptProcessorNode;
    },
  } as unknown as AudioContext;
}

function block(input: Float32Array, out: Float32Array[]) {
  const outL = new Float32Array(BLOCK);
  const outR = new Float32Array(BLOCK);
  return { outL, outR, input };
}

/** Feeds one block through a fake ScriptProcessor node and returns its left output. */
function run(node: ScriptProcessorNode, input: Float32Array): Float32Array {
  const inBuf = {
    numberOfChannels: 2,
    getChannelData: () => input,
  };
  const outL = new Float32Array(BLOCK);
  const outR = new Float32Array(BLOCK);
  const outBuf = {
    length: BLOCK,
    numberOfChannels: 2,
    getChannelData: (c: number) => (c === 0 ? outL : outR),
  };
  (node as unknown as { onaudioprocess: (e: unknown) => void }).onaudioprocess({
    inputBuffer: inBuf,
    outputBuffer: outBuf,
  });
  void block;
  return outL;
}

function signal(seed: number): Float32Array[] {
  const blocks: Float32Array[] = [];
  let s = seed;
  for (let b = 0; b < 12; b++) {
    const x = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const noise = s / 0x7fffffff - 0.5;
      x[i] = 0.4 * Math.sin((2 * Math.PI * 220 * (b * BLOCK + i)) / SR) + 0.1 * noise;
    }
    blocks.push(x);
  }
  return blocks;
}

const EFFECTS: VocalEffectsConfig = {
  ...GRAND_HALL_VOCAL_DEFAULTS,
  reverb: { ...GRAND_HALL_VOCAL_DEFAULTS.reverb, enabled: true, wet: 60 },
} as VocalEffectsConfig;

describe('ScriptProcessor fallback isolation', () => {
  it('a clip renders the same whether or not another clip plays alongside it', async () => {
    const aBlocks = signal(7);
    const bBlocks = signal(99);

    const soloCtx = fakeContext();
    const solo = await createLiveEffectsNode(soloCtx, { effects: EFFECTS, decorrelate: false });
    expect(solo?.kind).toBe('script');
    const soloOut = aBlocks.map((x) => run(solo!.node as ScriptProcessorNode, x));

    const ctx = fakeContext();
    const a = await createLiveEffectsNode(ctx, { effects: EFFECTS, decorrelate: false });
    const b = await createLiveEffectsNode(ctx, { effects: EFFECTS, decorrelate: false });
    const mixedOut: Float32Array[] = [];
    for (let i = 0; i < aBlocks.length; i++) {
      mixedOut.push(run(a!.node as ScriptProcessorNode, aBlocks[i]));
      run(b!.node as ScriptProcessorNode, bBlocks[i]);
    }

    let maxDiff = 0;
    for (let i = 0; i < soloOut.length; i++) {
      for (let j = 0; j < BLOCK; j++) {
        maxDiff = Math.max(maxDiff, Math.abs(soloOut[i][j] - mixedOut[i][j]));
      }
    }
    expect(maxDiff).toBeLessThan(1e-6);
  });
});
