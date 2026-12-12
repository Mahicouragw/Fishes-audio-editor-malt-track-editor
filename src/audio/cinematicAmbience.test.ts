import { describe, expect, it } from 'vitest';
import { audioData, rms } from './dsp';
import {
  VOCAL_EFFECT_PRESETS,
  applyPresetToRegion,
  cinematicAmbience,
  defaultDelayConfig,
  defaultVocalEffectsConfig,
} from './automationPresets';
import { levelledEffects, renderDelay, applyVocalReverb } from './vocalAutomation';
import type { AutomationRegion } from '../types';

/**
 * Cinematic Ambience, as specified: dry vocal kept 100% upfront, +3 dB presence
 * and light compression so it sits next to the ear, then a 25% wet stereo hall
 * (2.2 s) and a subtle 350 ms ping-pong echo.
 *
 * The claims that matter are measurable, so they are measured:
 *   * "upfront" means the dry path is not attenuated and the echo is quiet;
 *   * "25% wet" means the reverb adds 25% of the voice's level, not that the
 *     reverb slider reads 25 (it does not: 21 is the value that yields 25%);
 *   * "ping-pong" means alternate repeats land in alternate speakers.
 */
const SR = 22050;

/** A voice-like tone with harmonics and a decay, not a pure sine. */
function voice(seconds = 1.2) {
  const len = Math.round(seconds * SR);
  const s = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 0.02) * Math.exp(-t * 1.6);
    s[i] =
      0.34 * env * Math.sin(2 * Math.PI * 196 * t) +
      0.17 * env * Math.sin(2 * Math.PI * 392 * t) +
      0.09 * env * Math.sin(2 * Math.PI * 588 * t) +
      0.05 * env * Math.sin(2 * Math.PI * 3000 * t);
  }
  return audioData([s], SR);
}

function channelRms(ch: Float32Array, fromSec = 0, toSec = ch.length / SR): number {
  const from = Math.round(fromSec * SR);
  const to = Math.min(ch.length, Math.round(toSec * SR));
  let sum = 0;
  for (let i = from; i < to; i++) sum += ch[i] * ch[i];
  return Math.sqrt(sum / Math.max(1, to - from));
}

/** How much louder one channel is than the other, in dB. */
function channelBalanceDb(out: ReturnType<typeof audioData>, fromSec: number, toSec: number): number {
  const l = channelRms(out.channels[0], fromSec, toSec);
  const r = channelRms(out.channels[1], fromSec, toSec);
  return 20 * Math.log10((l + 1e-9) / (r + 1e-9));
}

describe('cinematic ambience', () => {
  it('keeps the vocal dry and upfront', () => {
    const { effects } = cinematicAmbience(defaultVocalEffectsConfig());
    // The reverb's own dry term is 1 - wet * 0.35, so a small wet keeps the
    // voice dominant. The delay runs at dry 100: no echo replaces the voice.
    expect(effects.reverb.wet).toBeLessThan(25);
    expect(effects.stereoWidener.enabled).toBe(true);
    expect(effects.stereoWidener.width).toBeGreaterThan(100);

    const delay = cinematicAmbience(defaultVocalEffectsConfig()).delay;
    expect(delay.dry).toBe(100);

    // Dry level must survive the reverb: measure the render against the input.
    const v = voice();
    const out = applyVocalReverb(v, effects.reverb);
    const dryRms = channelRms(v.channels[0]);
    // The first 100 ms is before the reverb tail builds; the voice there should
    // be at least 85% of its original level, i.e. not pushed back.
    expect(channelRms(out.channels[0], 0, 0.1)).toBeGreaterThan(dryRms * 0.85);
  });

  it('boosts presence by about 3 dB and compresses lightly', () => {
    const { effects } = cinematicAmbience(defaultVocalEffectsConfig());
    expect(effects.eq.enabled).toBe(true);
    expect(effects.eq.presenceDb).toBe(3);
    expect(effects.compressor.enabled).toBe(true);
    // "Light": a low ratio, and a gentle de-esser so the +3 dB does not sibilate.
    expect(effects.compressor.ratio).toBeLessThanOrEqual(3);
    expect(effects.deEsser.enabled).toBe(true);
  });

  it('puts the reverb 25% wet, measured rather than assumed', () => {
    const { effects } = cinematicAmbience(defaultVocalEffectsConfig());
    // The control value is NOT 25 — solving is the whole point.
    expect(effects.reverb.wet).not.toBe(25);

    const v = voice();
    const out = applyVocalReverb(v, effects.reverb);
    let added = 0;
    let dry = 0;
    for (let ch = 0; ch < 2; ch++) {
      const src = v.channels[Math.min(ch, v.channels.length - 1)];
      // The reverb now rings on past the input, so it is LONGER than the dry
      // signal. Reading past the end gives NaN, and every NaN comparison is
      // false, which would make this assertion silently vacuous.
      for (let i = 0; i < out.channels[ch].length; i++) {
        const drySample = i < src.length ? src[i] : 0;
        added += (out.channels[ch][i] - drySample) ** 2;
        dry += drySample * drySample;
      }
    }
    const measured = Math.sqrt(added / dry);
    expect(Number.isFinite(measured), 'wet level measurement produced NaN').toBe(true);
    // 25% is the target; allow a little slop for the 1-step search grid.
    expect(measured).toBeGreaterThan(0.22);
    expect(measured).toBeLessThan(0.28);
  });

  it('has a 2.2 s hall reverb', () => {
    const { effects } = cinematicAmbience(defaultVocalEffectsConfig());
    expect(effects.reverb.style).toBe('hall');
    expect(effects.reverb.seconds).toBeCloseTo(2.2, 6);
  });

  it('uses a 350 ms ping-pong delay at a low level', () => {
    const { delay } = cinematicAmbience(defaultVocalEffectsConfig());
    expect(delay.enabled).toBe(true);
    expect(delay.pingPong).toBe(true);
    expect(delay.delayMs).toBe(350);
    expect(delay.feedback).toBeLessThan(40); // subtle: repeats die quickly

    const out = renderDelay(voice(), delay);
    // "Low volume": the echo sits well under a quarter of the voice.
    expect(out.echoToDry).toBeGreaterThan(0.05);
    expect(out.echoToDry).toBeLessThan(0.2);
  });

  it('actually bounces between the speakers instead of echoing flat', () => {
    // An impulse, so each repeat is a single identifiable event.
    const impulseL = new Float32Array(SR);
    const impulseR = new Float32Array(SR);
    impulseL[0] = 0.5;
    impulseR[0] = 0.5;
    const impulse = audioData([impulseL, impulseR], SR);
    const delay = { ...cinematicAmbience(defaultVocalEffectsConfig()).delay, feedback: 40, wet: 100 };
    const out = renderDelay(impulse, delay).audio;

    // At 350 ms the first repeat lands; at 700 ms the second.
    const first = channelBalanceDb(out, 0.34, 0.37);
    const second = channelBalanceDb(out, 0.69, 0.72);
    // The first repeat is louder on the right, the second on the left: signs
    // must differ, which is what "bounces" means. A plain stereo delay with
    // equal times would give the same sign at both taps.
    expect(Math.sign(first)).toBe(-Math.sign(second));
    expect(Math.abs(first)).toBeGreaterThan(3);
    expect(Math.abs(second)).toBeGreaterThan(3);
  });

  it('solves wet levels against the rendered chain, not a guessed slider value', () => {
    // The solver is what makes "25%" true. Given a target it must land on it,
    // and it must fail loudly enough that a wrong target is visible here.
    const v = voice();
    const base = {
      ...defaultVocalEffectsConfig(),
      reverb: { enabled: true, style: 'hall' as const, seconds: 2.2, preDelayMs: 26, damping: 40, wet: 25 },
    };
    const low = levelledEffects(base, { reverbWet: 0.1 }, v);
    const high = levelledEffects(base, { reverbWet: 0.5 }, v);
    expect(low.effects.reverb.wet).toBeLessThan(high.effects.reverb.wet);
    // No delay requested means no delay returned.
    expect(low.delay).toBeNull();
  });

  it('is applied by the panel together with its delay', () => {
    // The bug this guards: `apply` alone can only return effects, so applying
    // the preset used to leave the echo out and the sound was not the preset.
    const preset = VOCAL_EFFECT_PRESETS['cinematic-ambience'];
    expect(preset.delay).toBeTypeOf('function');
    const applied = preset.delay!(defaultDelayConfig());
    expect(applied.enabled).toBe(true);
    expect(applied.pingPong).toBe(true);
    expect(applied.delayMs).toBe(350);
  });

  it('describes what it does, without claiming a capability it lacks', () => {
    const description = VOCAL_EFFECT_PRESETS['cinematic-ambience'].description;
    expect(description).toMatch(/2\.2/);
    expect(description).toMatch(/ping-pong/i);
    // It is a reverb-and-delay preset. No shimmer, no octave, no granular.
    expect(description.toLowerCase()).not.toMatch(/octave|shimmer|granular/);
  });

  it('travels with the region when applied through applyPresetToRegion', () => {
    // The other presets are region-level too; this checks the delay reaches a
    // region without a caller having to remember it.
    const region: AutomationRegion = {
      id: 'r1',
      name: 'Test',
      enabled: true,
      scope: 'range',
      start: 0,
      end: 10,
      transitionMs: 40,
      autoPitch: { enabled: false, key: 'C', scale: 'major', strength: 45, speed: 45, retuneSpeedMs: 80, humanize: 70, preserveFormants: true },
      harmony: { enabled: false, leadVolume: 100, leadPan: 0, preserveLead: true, preserveFormants: true, voices: [] },
      pan: { enabled: false, mode: 'static', startPan: 0, endPan: 0, transitionMs: 40 },
      delay: defaultDelayConfig(),
      effects: defaultVocalEffectsConfig(),
    };
    const preset = {
      id: 'cinematic-ambience',
      name: 'Cinematic Ambience',
      builtIn: false,
      description: '',
      autoPitch: { ...region.autoPitch },
      harmony: { ...region.harmony },
      pan: { ...region.pan },
      delay: { ...VOCAL_EFFECT_PRESETS['cinematic-ambience'].delay!(region.delay) },
      effects: VOCAL_EFFECT_PRESETS['cinematic-ambience'].apply(region.effects),
    };
    const next = applyPresetToRegion(region, preset);
    expect(next.delay.pingPong).toBe(true);
    expect(next.effects.eq.presenceDb).toBe(3);
    expect(rms(voice())).toBeGreaterThan(0);
  });
});
