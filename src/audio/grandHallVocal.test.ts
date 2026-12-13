import { describe, it, expect } from 'vitest';
import { audioData } from './dsp';
import { applyVocalReverb, applyVocalEffects, applyDeEsser } from './vocalAutomation';
import {
  createGrandHallVocalPreset,
  normalizeGrandHallPreset,
  GRAND_HALL_VOCAL_DEFAULTS,
} from './grandHallVocal';
import type { VocalEffectsConfig } from '../types';

const SR = 44100;

/** A short broadband burst: the acoustic equivalent of a hand clap. */
function burst(seconds = 0.05): ReturnType<typeof audioData> {
  const n = Math.round(seconds * SR);
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // Deterministic pseudo-noise so the test is repeatable.
    ch[i] = Math.sin(i * 12.9898) * 43758.5453 % 1 * 0.5;
  }
  return audioData([ch, ch.slice()], SR);
}

/** RMS of a channel over a time window that may run past the input (into the tail). */
function rmsBetween(d: ReturnType<typeof audioData>, fromSec: number, toSec: number, ch = 0): number {
  const a = Math.max(0, Math.round(fromSec * SR));
  const b = Math.min(d.channels[ch].length, Math.round(toSec * SR));
  if (b <= a) return 0;
  let sum = 0;
  for (let i = a; i < b; i++) sum += d.channels[ch][i] * d.channels[ch][i];
  return Math.sqrt(sum / (b - a));
}

const baseReverb: VocalEffectsConfig['reverb'] = {
  enabled: true, style: 'hall', seconds: 4.6, preDelayMs: 40,
  damping: 58, wet: 26, size: 88, lowCutHz: 130,
};

describe('Grand Hall Vocal chain', () => {
  it('is a large, dry-forward hall rather than a wet room', () => {
    const p = createGrandHallVocalPreset();
    // The wet mix stays in the 20-30% band the user asked for: enough space,
    // still an upfront lead.
    expect(p.effects.reverb.wet).toBeGreaterThanOrEqual(20);
    expect(p.effects.reverb.wet).toBeLessThanOrEqual(30);
    // A long decay and a genuinely large size, not just a longer small room.
    expect(p.effects.reverb.seconds).toBeGreaterThanOrEqual(4);
    expect(p.effects.reverb.size).toBeGreaterThanOrEqual(80);
    // Pre-delay in the requested 35-45 ms window.
    expect(p.effects.reverb.preDelayMs).toBeGreaterThanOrEqual(35);
    expect(p.effects.reverb.preDelayMs).toBeLessThanOrEqual(45);
    // Every stage of the requested chain is switched on.
    expect(p.effects.compressor.enabled).toBe(true);
    expect(p.effects.deEsser.enabled).toBe(true);
    expect(p.effects.reverb.enabled).toBe(true);
    expect(p.effects.eq.enabled).toBe(true);
  });

  it('puts sibilance control in the sibilance band', () => {
    // 6-8 kHz is where "s" lives. A setting outside that band would either do
    // nothing or dull the vowel body.
    const p = createGrandHallVocalPreset();
    expect(p.effects.deEsser.frequencyHz).toBeGreaterThanOrEqual(6000);
    expect(p.effects.deEsser.frequencyHz).toBeLessThanOrEqual(8000);
  });

  it('cuts the low end before the tail, not after it', () => {
    const p = createGrandHallVocalPreset();
    expect(p.effects.reverb.lowCutHz).toBeGreaterThanOrEqual(100);
  });

  it('copies the defaults, so applying it cannot corrupt them', () => {
    const a = createGrandHallVocalPreset();
    a.effects.reverb.wet = 99;
    a.effects.compressor.ratio = 20;
    const b = createGrandHallVocalPreset();
    expect(b.effects.reverb.wet).toBe(GRAND_HALL_VOCAL_DEFAULTS.reverb.wet);
    expect(b.effects.compressor.ratio).toBe(GRAND_HALL_VOCAL_DEFAULTS.compressor.ratio);
  });
});

describe('reverb SIZE actually changes the space', () => {
  it('a large size sends first reflections much later than a small one', () => {
    // This is the whole point of the size parameter. If size only changed the
    // decay, a hall would still sound like a small room ringing for longer.
    const src = burst();
    const small = applyVocalReverb(src, { ...baseReverb, size: 10, seconds: 1.2, wet: 100, preDelayMs: 0 });
    const large = applyVocalReverb(src, { ...baseReverb, size: 90, seconds: 1.2, wet: 100, preDelayMs: 0 });

    // Look at the first 60 ms after the burst. A small room is already
    // reflecting; a hall has not sent its first reflection back yet.
    const smallEarly = rmsBetween(small, 0.05, 0.11);
    const largeEarly = rmsBetween(large, 0.05, 0.11);
    expect(smallEarly).toBeGreaterThan(0);
    expect(largeEarly).toBeLessThan(smallEarly);
  });

  it('a large size keeps ringing far longer after the input stops', () => {
    const src = burst();
    const small = applyVocalReverb(src, { ...baseReverb, size: 10, seconds: 1.2, wet: 100 });
    const large = applyVocalReverb(src, { ...baseReverb, size: 90, seconds: 1.2, wet: 100 });
    // 400 ms after the clap: the small room is nearly gone, the hall is not.
    expect(rmsBetween(large, 0.45, 0.55)).toBeGreaterThan(rmsBetween(small, 0.45, 0.55));
  });

  it('decorrelates left and right so the space is wide, not mono', () => {
    const src = burst();
    const wet = applyVocalReverb(src, { ...baseReverb, wet: 100 });
    const l = wet.channels[0];
    const r = wet.channels[1];
    let diff = 0;
    let total = 0;
    for (let i = 0; i < l.length; i++) {
      diff += (l[i] - r[i]) * (l[i] - r[i]);
      total += l[i] * l[i] + r[i] * r[i];
    }
    // Identical channels would give a difference of exactly zero.
    expect(diff / Math.max(1e-9, total)).toBeGreaterThan(0.02);
  });

  it('tails beyond the input, so a short word has a real hall after it', () => {
    const src = burst(0.3);
    const wet = applyVocalReverb(src, baseReverb);
    expect(wet.length).toBeGreaterThan(src.length);
    // The tail decays: loud just after the word, quieter two seconds later.
    const early = rmsBetween(wet, 0.35, 0.5);
    const late = rmsBetween(wet, 2.3, 2.5);
    expect(early).toBeGreaterThan(0);
    expect(late).toBeLessThan(early);
  });

  it('an absent size keeps an older project in a room that suits its decay', () => {
    // A project saved before `size` existed must not suddenly sound like a
    // booth. An absent size is inferred from the decay time, so a long reverb
    // stays a big space. A 4.6 s preset infers a large hall.
    const src = burst();
    const absent = applyVocalReverb(src, { ...baseReverb, size: undefined });
    const inferred = 22 + (baseReverb.seconds / 4) * 56; // 86.4 for 4.6 s
    const explicit = applyVocalReverb(src, { ...baseReverb, size: inferred });
    let maxDiff = 0;
    for (let i = 0; i < absent.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(absent.channels[0][i] - explicit.channels[0][i]));
    }
    expect(maxDiff).toBeLessThan(1e-6);
    // And that inferred space really is large, not a small room.
    expect(inferred).toBeGreaterThan(70);
  });

  it('a short reverb without a size stays a small room', () => {
    // The inference has to work in both directions, or every old one-second
    // room would turn into a hall.
    const src = burst();
    const short = applyVocalReverb(src, { ...baseReverb, size: undefined, seconds: 0.6, wet: 100, preDelayMs: 0 });
    const hall = applyVocalReverb(src, { ...baseReverb, size: 90, seconds: 0.6, wet: 100, preDelayMs: 0 });
    const rms = (d: ReturnType<typeof audioData>, a: number, b: number) => {
      const i0 = Math.round(a * SR);
      const i1 = Math.min(d.channels[0].length, Math.round(b * SR));
      let sum = 0;
      for (let i = i0; i < i1; i++) sum += d.channels[0][i] ** 2;
      return Math.sqrt(sum / Math.max(1, i1 - i0));
    };
    expect(rms(short, 0.05, 0.11)).toBeGreaterThan(rms(hall, 0.05, 0.11));
  });
});

describe('de-esser targets sibilance, not the body', () => {
  /** A tone at `hz`, loud enough to cross the threshold. */
  function tone(hz: number): ReturnType<typeof audioData> {
    const n = SR;
    const ch = new Float32Array(n);
    for (let i = 0; i < n; i++) ch[i] = Math.sin((2 * Math.PI * hz * i) / SR) * 0.5;
    return audioData([ch, ch.slice()], SR);
  }

  const cfg = { enabled: true, thresholdDb: -30, reductionDb: 8, frequencyHz: 7000 };

  it('reduces a 7 kHz hiss', () => {
    const before = tone(7000);
    const after = applyDeEsser(before, cfg);
    expect(rmsBetween(after, 0.2, 0.8)).toBeLessThan(rmsBetween(before, 0.2, 0.8) * 0.95);
  });

  it('leaves a 1 kHz vowel note alone', () => {
    const before = tone(1000);
    const after = applyDeEsser(before, cfg);
    const ratio = rmsBetween(after, 0.2, 0.8) / rmsBetween(before, 0.2, 0.8);
    expect(ratio).toBeGreaterThan(0.99);
  });

  it('does not duck vowel brightness just below the sibilance band', () => {
    // This is what "makes the voice dull" actually means. The old mapping split
    // at 0.72x the requested frequency - 5.0 kHz for a 7 kHz setting - so
    // energy at 4.5 kHz, which carries vowel brightness and consonant detail,
    // was compressed along with the "s". A 1 kHz tone was too far below the
    // split to notice, which is why this test uses 4.5 kHz.
    const before = tone(4500);
    const after = applyDeEsser(before, cfg);
    const ratio = rmsBetween(after, 0.2, 0.8) / rmsBetween(before, 0.2, 0.8);
    expect(ratio).toBeGreaterThan(0.9);
  });
});

describe('the whole chain runs', () => {
  it('produces finite, non-silent audio through every stage at once', () => {
    const p = createGrandHallVocalPreset();
    const src = burst(0.4);
    const out = applyVocalEffects(src, p.effects);
    expect(out.length).toBeGreaterThan(0);
    expect(out.channels).toHaveLength(2);
    for (const ch of out.channels) {
      for (let i = 0; i < ch.length; i += 97) {
        expect(Number.isFinite(ch[i])).toBe(true);
      }
    }
    expect(rmsBetween(out, 0.05, 0.3)).toBeGreaterThan(0);
  });

  it('keeps the dry vocal dominant, so it stays upfront', () => {
    // 26% wet means the dry signal must be the larger share. If the wet ever
    // dominated, the lead would sit behind its own reverb.
    const p = createGrandHallVocalPreset();
    const src = burst(0.4);
    const dryOnly = applyVocalEffects(src, { ...p.effects, reverb: { ...p.effects.reverb, enabled: false } });
    const withReverb = applyVocalEffects(src, p.effects);
    // Adding a 26% hall must not swamp the dry path.
    const dryEnergy = rmsBetween(dryOnly, 0, 0.3);
    const wetEnergy = rmsBetween(withReverb, 0, 0.3);
    expect(wetEnergy).toBeLessThan(dryEnergy * 1.35);
  });
});

describe('loading an older saved preset', () => {
  it('fills in missing fields from the defaults instead of zeroing them', () => {
    // A project saved before `size` existed has no size key. Loading it must
    // give a grand hall, not a zeroed one.
    const loaded = normalizeGrandHallPreset({ reverb: { enabled: true, style: 'hall', seconds: 2, preDelayMs: 0, damping: 10, wet: 40 } as never });
    expect(loaded.reverb.size).toBe(GRAND_HALL_VOCAL_DEFAULTS.reverb.size);
    expect(loaded.reverb.lowCutHz).toBe(GRAND_HALL_VOCAL_DEFAULTS.reverb.lowCutHz);
    // Values that WERE saved are respected.
    expect(loaded.reverb.seconds).toBe(2);
    expect(loaded.reverb.wet).toBe(40);
  });
});

describe('the preset survives the real export path', () => {
  it('renders through prepareClipData, the path the mixdown actually uses', async () => {
    // Testing applyVocalEffects alone is not proof that an EXPORT gets the hall:
    // exports go through prepareClipData, which reads the track's automation
    // regions. This asserts the region carrying the preset is actually found
    // and processed there.
    const { prepareClipData } = await import('./mixdown');
    const { isRegionActive } = await import('./vocalAutomation');
    const preset = createGrandHallVocalPreset();

    const { createAutomationRegion } = await import('./automationPresets');
    // Built by the app's own factory so the region is shaped exactly as the UI
    // creates it, rather than a hand-made object that could pass by accident.
    // NB: options object, not positional args. Passing (name, start, end) type
    // errors, but passing (name) silently leaves the default 5-20 s range,
    // which is why the first version of this test proved nothing.
    const region = createAutomationRegion({ name: 'Grand Hall Vocal', start: 0, end: 2 });
    region.enabled = true;
    region.scope = 'range';
    region.effects = preset.effects;

    // The region must count as active, or the mixdown would skip it silently.
    expect(isRegionActive(region)).toBe(true);

    const src = burst(0.3);
    const track = {
      id: 't1',
      automationRegions: [region],
      effects: [],
      // Voice separation off, so the mixdown goes straight to the effect chain.
      vocal: { enabled: false },
      pitchSemis: 0,
      pitchFineCents: 0,
    };
    const clip = {
      id: 'c1',
      assetId: 'asset-1',
      effects: [],
      start: 0,
      sourceStart: 0,
      duration: 0.3,
      fadeIn: 0,
      fadeOut: 0,
    } as never;

    // Clips load their audio by asset id; provide the burst instead of hitting
    // IndexedDB.
    const out = await prepareClipData(track as never, clip, {
      load: async () => src,
    } as never);
    // The hall tail makes the exported clip longer than the source...
    expect(out.length).toBeGreaterThan(src.length);
    // ...and it is not silence.
    expect(rmsBetween(out, 0.05, 0.2)).toBeGreaterThan(0);
  });
});
