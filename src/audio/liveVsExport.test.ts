import { describe, it, expect } from 'vitest';
import { prepareClipData } from './mixdown';
import { RealtimeVocalChain } from './realtimeChain';
import { needsWidenerDecorrelation } from './vocalAutomation';
import { GRAND_HALL_VOCAL_DEFAULTS } from './grandHallVocal';
import { createAutomationRegion } from './automationPresets';
import { audioData } from './dsp';
import { trackFullyLive } from './realtimeEligibility';
import { defaultVocalState } from '../types';
import type { AutomationRegion, Clip, Track, VocalEffectsConfig } from '../types';

const SR = 44100;

function noise(n: number, seed = 1): Float32Array {
  const ch = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    ch[i] = (s / 0x7fffffff - 0.5) * 0.5;
  }
  return ch;
}

/**
 * The clip-level promise of R19: for a track the player decides to run live,
 *
 *     prepareClipData(bakeAutomation: false)  +  RealtimeVocalChain
 *         ===  prepareClipData(bakeAutomation: true)     [what export writes]
 *
 * The kernel tests prove the DSP matches; this proves the INTEGRATION matches:
 * that skipping the bake and inserting the live chain is equivalent to the
 * export path, with nothing applied twice and nothing missing.
 *
 * One deliberate difference is handled explicitly: the EXPORT bake reserves the
 * reverb tail and returns a buffer longer than the clip (5 s for a 1 s clip with
 * the grand hall), because an exported file must contain the decay. Live
 * playback instead lets the same network keep ringing through the still-open
 * node, so its output is the dry length. The comparison is therefore made over
 * the clip's own samples; the tail is covered by `realtimeWorklet.test.ts`.
 */
function buildTrack(regions: AutomationRegion[]): { track: Track; clip: Clip } {
  const clip: Clip = {
    id: 'clip-1',
    name: 'Take',
    assetId: 'asset-1',
    start: 0,
    duration: 1,
    sourceStart: 0,
    gain: 1,
    fadeIn: 0,
    fadeOut: 0,
    effects: [],
  } as unknown as Clip;
  const track: Track = {
    id: 'track-1',
    name: 'Lead Vocal',
    kind: 'vocal',
    volume: 0.8,
    muted: false,
    solo: false,
    pitchSemis: 0,
    pitchFineCents: 0,
    clips: [clip],
    vocal: defaultVocalState(),
    automationRegions: regions,
  } as unknown as Track;
  return { track, clip };
}

async function renderLive(prepared: ReturnType<typeof audioData>, effects: VocalEffectsConfig) {
  const L = Float32Array.from(prepared.channels[0]);
  const R = Float32Array.from(prepared.channels[1] ?? prepared.channels[0]);
  const chain = new RealtimeVocalChain();
  chain.configure(effects, SR, { decorrelate: needsWidenerDecorrelation(L, R, L.length) });
  for (let off = 0; off < L.length; off += 128) {
    const len = Math.min(128, L.length - off);
    chain.process(L.subarray(off, off + len), R.subarray(off, off + len), len);
  }
  return { L, R };
}

/**
 * Largest absolute difference over the samples BOTH arrays have.
 *
 * The bound matters: the export buffer carries the reserved reverb tail and is
 * longer than the live output, so iterating to `b.length` compares the tail
 * against silence and reports a false mismatch.
 */
function maxDiff(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let m = 0;
  for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

const source = () => audioData([noise(SR, 7), noise(SR, 11)], SR);

describe('a live clip sounds exactly like the exported clip', () => {
  it('grand hall chain: unbaked + live chain equals the baked export', async () => {
    const region = {
      ...createAutomationRegion({ name: 'Whole Track Vocal Chain', scope: 'whole-track', start: 0, end: 1 }),
      effects: JSON.parse(JSON.stringify(GRAND_HALL_VOCAL_DEFAULTS)) as VocalEffectsConfig,
    } as AutomationRegion;
    const { track, clip } = buildTrack([region]);
    // The player only takes the live path when this says yes.
    expect(trackFullyLive(track)).toBe(true);

    const exported = await prepareClipData(track, clip, { load: async () => source() });
    const unbaked = await prepareClipData(track, clip, { load: async () => source(), bakeAutomation: false });

    // Nothing was baked into the live path: it is still the dry clip.
    expect(maxDiff(unbaked.channels[0], source().channels[0])).toBe(0);

    // Export reserves the reverb tail into the buffer; live rings out instead.
    expect(exported.length).toBeGreaterThan(unbaked.length);

    const live = await renderLive(unbaked, region.effects);
    expect(maxDiff(live.L, exported.channels[0])).toBeLessThan(1e-6);
    expect(maxDiff(live.R, exported.channels[1])).toBeLessThan(1e-6);

    // And the reserved tail really is the reverb decaying, not silence or noise.
    const clipLength = unbaked.length;
    const tailRms = (a: Float32Array) => {
      const part = a.subarray(clipLength);
      return Math.sqrt(part.reduce((s, v) => s + v * v, 0) / Math.max(1, part.length));
    };
    expect(tailRms(exported.channels[0])).toBeGreaterThan(0);
    expect(tailRms(exported.channels[0])).toBeLessThan(
      Math.sqrt(exported.channels[0].subarray(0, clipLength).reduce((s, v) => s + v * v, 0) / clipLength),
    );
  });

  it('a chain with the doubler stays on the baked path, so it cannot drift', async () => {
    const effects = {
      ...JSON.parse(JSON.stringify(GRAND_HALL_VOCAL_DEFAULTS)),
      doubler: { ...GRAND_HALL_VOCAL_DEFAULTS.doubler, enabled: true },
    } as VocalEffectsConfig;
    const region = {
      ...createAutomationRegion({ name: 'With Doubler', scope: 'whole-track', start: 0, end: 1 }),
      effects,
    } as AutomationRegion;
    const { track } = buildTrack([region]);
    // Not live-capable, so the player bakes it - and the bake still contains it.
    expect(trackFullyLive(track)).toBe(false);
  });

  it('does not double-apply gain or effects when the bake is skipped', async () => {
    // Two runs of the same live chain must be identical: a chain that mutated
    // shared state would drift on the second pass, and one that re-applied a
    // stage would show up as extra energy.
    const region = {
      ...createAutomationRegion({ name: 'Chain', scope: 'whole-track', start: 0, end: 1 }),
      effects: JSON.parse(JSON.stringify(GRAND_HALL_VOCAL_DEFAULTS)) as VocalEffectsConfig,
    } as AutomationRegion;
    const { track, clip } = buildTrack([region]);
    const unbaked = await prepareClipData(track, clip, { load: async () => source(), bakeAutomation: false });
    const first = await renderLive(unbaked, region.effects);
    const second = await renderLive(unbaked, region.effects);
    expect(maxDiff(first.L, second.L)).toBe(0);

    // And the level is in the same range as the export, not louder. Compared
    // over the clip's own samples: the export buffer also holds the reverb tail,
    // which would make a whole-buffer ratio meaningless.
    const exported = await prepareClipData(track, clip, { load: async () => source() });
    const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
    const clipOnly = exported.channels[0].subarray(0, unbaked.length);
    const ratio = rms(first.L) / Math.max(1e-9, rms(clipOnly));
    expect(ratio).toBeGreaterThan(0.95);
    expect(ratio).toBeLessThan(1.05);
  });
});
