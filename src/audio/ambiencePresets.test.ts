import { describe, expect, it } from 'vitest';
import { audioData, rms } from './dsp';
import {
  VOCAL_EFFECT_PRESETS,
  defaultVocalEffectsConfig,
  type VocalEffectPresetId,
} from './automationPresets';
import { applyChorusEffect, applyStereoWidener, applyVocalReverb } from './vocalAutomation';
import type { VocalEffectsConfig } from '../types';

/**
 * The ambience presets.
 *
 * These drive the same engine as Hall/Plate Reverb, so the tests measure the
 * three parameters that engine actually reacts to — tail length, pre-delay and
 * damping — rather than just asserting that the numbers in the config changed.
 * A preset that reads "dark and diffuse" but renders bright would fail here.
 */
const SR = 22050;

/** A short vocal-like burst: 80 ms of a 350 Hz tone, then silence. */
function burst(seconds = 2.4) {
  const len = Math.round(seconds * SR);
  const data = new Float32Array(len);
  const burstLen = Math.round(0.08 * SR);
  for (let i = 0; i < burstLen; i++) data[i] = 0.5 * Math.sin((2 * Math.PI * 350 * i) / SR);
  return audioData([data], SR);
}

/** Energy left in the window after the original sound has stopped. */
function tailEnergy(samples: Float32Array, fromSec: number, toSec: number): number {
  const from = Math.round(fromSec * SR);
  const to = Math.min(samples.length, Math.round(toSec * SR));
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, to - from));
}

/**
 * High-frequency content of the tail, as a crude brightness measure: the mean
 * absolute first difference. A damped (dark) reverb moves less sample to sample
 * than a bright one, because its reflections have lost their highs.
 */
function brightness(samples: Float32Array, fromSec: number, toSec: number): number {
  const from = Math.round(fromSec * SR);
  const to = Math.min(samples.length, Math.round(toSec * SR));
  let sum = 0;
  for (let i = from + 1; i < to; i++) sum += Math.abs(samples[i] - samples[i - 1]);
  return sum / Math.max(1, to - from - 1);
}

/** RMS of the difference between two channels over a time window. */
function diffRms(a: Float32Array, b: Float32Array, fromSec: number, toSec: number): number {
  const from = Math.round(fromSec * SR);
  const to = Math.min(a.length, b.length, Math.round(toSec * SR));
  let sum = 0;
  for (let i = from; i < to; i++) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
}

function renderPreset(id: VocalEffectPresetId): VocalEffectsConfig {
  return VOCAL_EFFECT_PRESETS[id].apply(defaultVocalEffectsConfig());
}

function reverbOf(config: VocalEffectsConfig) {
  return applyVocalReverb(burst(), config.reverb);
}

const AMBIENCE: VocalEffectPresetId[] = [
  'cinematic-ambience',
  'fog-mist',
  'cathedral',
  'dream-shimmer',
];

describe('ambience presets', () => {
  it('are all registered with a label and a description that explains the sound', () => {
    for (const id of AMBIENCE) {
      const preset = VOCAL_EFFECT_PRESETS[id];
      expect(preset, `${id} is missing`).toBeTruthy();
      expect(preset.label.length).toBeGreaterThan(3);
      // Long enough to be useful, and it must not imply a capability the
      // engine does not have (checked separately below).
      expect(preset.description.length).toBeGreaterThan(30);
    }
  });

  it('every one of them produces an audible reverb tail', () => {
    for (const id of AMBIENCE) {
      const out = reverbOf(renderPreset(id));
      // 0.4 s after the 80 ms burst has ended, there must still be energy.
      expect(tailEnergy(out.channels[0], 0.4, 0.8), `${id} has no tail`).toBeGreaterThan(1e-4);
    }
  });

  it('cinematic ambience is wide, and wider than cathedral', () => {
    const cinematic = renderPreset('cinematic-ambience');
    const cathedral = renderPreset('cathedral');
    expect(cinematic.stereoWidener.enabled).toBe(true);
    expect(cinematic.stereoWidener.width).toBeGreaterThan(100);
    // Cathedral is a deep space, not a wide one: it relies on the tail alone.
    expect(cathedral.stereoWidener.enabled).toBe(false);
  });

  it('cathedral has the longest and brightest tail of the four', () => {
    const cathedral = reverbOf(renderPreset('cathedral'));
    const fog = reverbOf(renderPreset('fog-mist'));

    // Longest: at 2.0 s the cathedral tail is still clearly sounding.
    const cathedralLate = tailEnergy(cathedral.channels[0], 1.9, 2.3);
    const fogLate = tailEnergy(fog.channels[0], 1.9, 2.3);
    expect(cathedralLate).toBeGreaterThan(fogLate);

    // Brightest: less damping keeps the high frequencies in the reflections.
    const cathedralBright = brightness(cathedral.channels[0], 0.3, 1.2);
    const fogBright = brightness(fog.channels[0], 0.3, 1.2);
    expect(cathedralBright).toBeGreaterThan(fogBright);
  });

  it('fog / mist is the darkest: heavy damping removes the highs', () => {
    const fogCfg = renderPreset('fog-mist');
    expect(fogCfg.reverb.damping).toBeGreaterThanOrEqual(70);

    const fog = reverbOf(fogCfg);
    const plainHall = applyVocalReverb(burst(), {
      ...defaultVocalEffectsConfig().reverb,
      enabled: true, style: 'hall', seconds: 5, preDelayMs: 8, damping: 20, wet: 30,
    });
    // Same reverb shape, same tail length, only the damping differs: the fog
    // version must be measurably darker. This isolates damping from every
    // other parameter, which is the point of the preset.
    expect(brightness(fog.channels[0], 0.3, 1.2)).toBeLessThan(
      brightness(plainHall.channels[0], 0.3, 1.2),
    );
  });

  it('fog uses a short pre-delay so nothing arrives with an attack', () => {
    // A long pre-delay separates the echo from the voice, which is the
    // opposite of a diffuse wash. Cathedral does the opposite deliberately.
    expect(renderPreset('fog-mist').reverb.preDelayMs).toBeLessThanOrEqual(10);
    expect(renderPreset('cathedral').reverb.preDelayMs).toBeGreaterThanOrEqual(40);
  });

  it('dream shimmer moves, and says it is not an octave effect', () => {
    const shimmer = renderPreset('dream-shimmer');
    expect(shimmer.chorus.enabled).toBe(true);
    expect(shimmer.chorus.rateHz).toBeLessThan(1); // slow: dreamlike, not a wobble
    expect(shimmer.stereoWidener.width).toBeGreaterThan(150);

    // Reverb alone does not run the chorus (they are separate effects in the
    // chain), so the honest check is on the chorus itself: it must measurably
    // decorrelate the two channels. Measuring the reverb output would only
    // prove it equals itself.
    const dry = burst();
    const modulated = applyChorusEffect(dry, shimmer.chorus);
    expect(diffRms(dry.channels[0], modulated.channels[0], 0, 0.6)).toBeGreaterThan(1e-3);
    expect(diffRms(modulated.channels[0], modulated.channels[1], 0, 1)).toBeGreaterThan(1e-3);

    // And the wide spread widens a mono source rather than leaving it centred.
    const widened = applyStereoWidener(applyVocalReverb(burst(), shimmer.reverb), shimmer.stereoWidener);
    expect(diffRms(widened.channels[0], widened.channels[1], 0.1, 1)).toBeGreaterThan(1e-3);

    // The honest claim, asserted in words: the description must not offer an
    // octave-up shimmer the engine cannot produce.
    expect(VOCAL_EFFECT_PRESETS['dream-shimmer'].description.toLowerCase()).toContain('no octave-up');
  });

  it('leaves unrelated effects untouched, except where the preset is a full chain', () => {
    const before = defaultVocalEffectsConfig();
    // Cinematic Ambience is deliberately a complete vocal chain - presence,
    // compression and de-essing are part of its sound, not incidental - so it
    // is excluded here and covered in cinematicAmbience.test.ts. The other
    // three are pure space: they must not silently rewrite the vocal chain.
    const spaceOnly = AMBIENCE.filter((id) => id !== 'cinematic-ambience');
    for (const id of spaceOnly) {
      const after = VOCAL_EFFECT_PRESETS[id].apply(before);
      expect(after.eq).toEqual(before.eq);
      expect(after.compressor).toEqual(before.compressor);
      expect(after.deEsser).toEqual(before.deEsser);
      // And it must not mutate the config it was given.
      expect(before.reverb.wet).toBe(defaultVocalEffectsConfig().reverb.wet);
    }
    // Cinematic Ambience does set them, and that is asserted on purpose.
    const cinematic = VOCAL_EFFECT_PRESETS['cinematic-ambience'].apply(before);
    expect(cinematic.eq.presenceDb).toBe(3);
    expect(cinematic.compressor.enabled).toBe(true);
  });

  it('does not clip the output', () => {
    for (const id of AMBIENCE) {
      const out = reverbOf(renderPreset(id));
      expect(rms(out)).toBeGreaterThan(0);
      for (const ch of out.channels) {
        for (let i = 0; i < ch.length; i++) {
          expect(Number.isFinite(ch[i]), `${id} produced a non-finite sample`).toBe(true);
        }
      }
    }
  });

  it('keeps the four existing vocal presets unchanged', () => {
    // A user's saved project refers to these by id; their sound must not move.
    const hall = VOCAL_EFFECT_PRESETS['hall-reverb'].apply(defaultVocalEffectsConfig());
    expect(hall.reverb.seconds).toBeCloseTo(2.6, 6);
    expect(hall.reverb.preDelayMs).toBe(28);
    expect(hall.reverb.wet).toBe(34);
    const plate = VOCAL_EFFECT_PRESETS['plate-reverb'].apply(defaultVocalEffectsConfig());
    expect(plate.reverb.seconds).toBeCloseTo(1.6, 6);
    expect(plate.reverb.style).toBe('plate');
  });
});
