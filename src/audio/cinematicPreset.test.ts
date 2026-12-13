import { describe, expect, it } from 'vitest';
import { audioData } from './dsp';
import {
  CINEMATIC_DEFAULTS,
  CINEMATIC_PRESET_VERSION,
  applyCinematicPreset,
  cinematicBuiltIns,
  createCinematicPreset,
  deserializeCinematicPreset,
  serializeCinematicPreset,
  toArticulationOverrides,
  toVocalEffects,
} from './cinematicPreset';
import { applyTrackAutomation, applyVocalEq, applyVocalReverb } from './vocalAutomation';
import {
  defaultAutoPitchConfig,
  defaultDelayConfig,
  defaultHarmonyConfig,
  defaultPanConfig,
  defaultVocalEffectsConfig,
} from './automationPresets';
import type { AutomationRegion } from '../types';
import { getArticulation } from './instruments';
import type { CinematicTarget } from './cinematicPreset';

const SR = 22050;
const TARGETS: CinematicTarget[] = ['spoken', 'singing', 'instrument'];

/** Energy at a frequency, via a one-bin DFT: enough to compare bands. */
function energyAt(samples: Float32Array, hz: number): number {
  let re = 0;
  let im = 0;
  for (let i = 0; i < samples.length; i++) {
    const angle = (2 * Math.PI * hz * i) / SR;
    re += samples[i] * Math.cos(angle);
    im += samples[i] * Math.sin(angle);
  }
  return Math.sqrt(re * re + im * im) / samples.length;
}

/** A tone at one frequency, for measuring what a filter does to it. */
function tone(hz: number, seconds = 0.4): ReturnType<typeof audioData> {
  const len = Math.round(seconds * SR);
  const s = new Float32Array(len);
  for (let i = 0; i < len; i++) s[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / SR);
  return audioData([s], SR);
}

describe('cinematic ambience preset', () => {
  it('ships three defaults that actually differ', () => {
    // One preset relabelled three times would be a lie about "sensible
    // defaults"; each use must have its own numbers.
    const values = TARGETS.map((t) => JSON.stringify(CINEMATIC_DEFAULTS[t]));
    expect(new Set(values).size).toBe(3);
  });

  it('keeps spoken cues clearer than singing', () => {
    // Speech needs the least wash and the longest pre-delay, or words blur.
    expect(CINEMATIC_DEFAULTS.spoken.dryWet).toBeLessThan(CINEMATIC_DEFAULTS.singing.dryWet);
    expect(CINEMATIC_DEFAULTS.spoken.preDelayMs).toBeGreaterThan(
      CINEMATIC_DEFAULTS.singing.preDelayMs,
    );
    expect(CINEMATIC_DEFAULTS.spoken.hallSizeSec).toBeLessThan(
      CINEMATIC_DEFAULTS.singing.hallSizeSec,
    );
    // No modulation on speech: a chorus on a single word is inaudible at best.
    expect(CINEMATIC_DEFAULTS.spoken.atmosphere).toBe('bloom');
    expect(CINEMATIC_DEFAULTS.singing.atmosphere).toBe('shimmer');
  });

  it('never pitches anything', () => {
    // The whole module is a space. If a pitch control ever appears, this fails.
    for (const target of TARGETS) {
      const effects = toVocalEffects(CINEMATIC_DEFAULTS[target]);
      expect(effects).not.toHaveProperty('autoPitch');
      expect(effects).not.toHaveProperty('harmony');
      expect(JSON.stringify(effects).toLowerCase()).not.toMatch(/octave|pitchshift|autotune/);
    }
  });

  it('rolls off the highs more for speech than for instruments', () => {
    // Warm, not metallic: damping is a percentage of roll-off.
    expect(CINEMATIC_DEFAULTS.spoken.damping).toBeGreaterThan(
      CINEMATIC_DEFAULTS.instrument.damping,
    );
  });

  it('gives a long hall with a real pre-delay and a wide field', () => {
    for (const target of TARGETS) {
      const s = CINEMATIC_DEFAULTS[target];
      expect(s.hallSizeSec).toBeGreaterThanOrEqual(2);
      expect(s.preDelayMs).toBeGreaterThanOrEqual(20);
      expect(s.width).toBeGreaterThan(100);
    }
  });

  it('maps the wet fraction onto a control value that renders near it', () => {
    // `wet` is a mix against dry = 1 - wet*0.35, so the number on the control is
    // not the wet fraction. Confirm the conversion lands in the right band.
    const effects = toVocalEffects({ ...CINEMATIC_DEFAULTS.singing, dryWet: 0.3 });
    expect(effects.reverb.wet).toBeGreaterThan(30);
    expect(effects.reverb.wet).toBeLessThan(60);
  });
});

describe('cinematic ambience: tone shaping', () => {
  it('the low-cut actually removes low end', () => {
    // A high-pass that does nothing would still "look" right in the config.
    const low = tone(60);
    const high = tone(3000);
    const eq = toVocalEffects(CINEMATIC_DEFAULTS.spoken).eq;
    expect(eq.lowCutHz).toBeGreaterThan(80);

    const lowOut = applyVocalEq(low, eq);
    const highOut = applyVocalEq(high, eq);

    const lowRatio = energyAt(lowOut.channels[0], 60) / energyAt(low.channels[0], 60);
    const highRatio = energyAt(highOut.channels[0], 3000) / energyAt(high.channels[0], 3000);

    // 60 Hz is below the cut and 3 kHz is far above it: the low tone must lose
    // a lot more of itself than the high tone does.
    expect(lowRatio).toBeLessThan(0.5);
    expect(highRatio).toBeGreaterThan(lowRatio * 2);
  });

  it('leaves the signal alone when no low-cut is set', () => {
    // Projects saved before this control existed have no lowCutHz; they must
    // keep their exact sound.
    //
    // The EQ as a whole is not flat - it carries a presence boost - so the
    // comparison is against the same EQ with the cut disabled, not against the
    // raw input. Comparing to the input would test the presence band, not the
    // high-pass.
    const withCut = { ...toVocalEffects(CINEMATIC_DEFAULTS.spoken).eq, lowCutHz: undefined };
    const withoutCut = { ...withCut, lowCutHz: 0 };
    const input = tone(60);
    const a = applyVocalEq(input, withCut).channels[0];
    const b = applyVocalEq(input, withoutCut).channels[0];
    // Identical, not merely close: no cut means no extra filter stage at all.
    for (let i = 0; i < a.length; i++) expect(a[i]).toBe(b[i]);
  });

  it('applies soft leveling rather than hard limiting', () => {
    for (const target of TARGETS) {
      const c = toVocalEffects(CINEMATIC_DEFAULTS[target]).compressor;
      expect(c.enabled).toBe(true);
      expect(c.ratio).toBeLessThanOrEqual(3); // soft, not a brick wall
      expect(c.attackMs).toBeGreaterThanOrEqual(5); // lets transients through
      expect(c.releaseMs).toBeGreaterThanOrEqual(100); // smooth, not pumping
    }
  });
});

describe('cinematic ambience: the rendered space', () => {
  it('produces a tail that outlives the note, and keeps the transient in front', () => {
    const note = tone(440, 0.3);
    const out = applyVocalReverb(note, toVocalEffects(CINEMATIC_DEFAULTS.singing).reverb);

    const rms = (from: number, to: number) => {
      const a = Math.round(from * SR);
      const b = Math.min(out.channels[0].length, Math.round(to * SR));
      let sum = 0;
      for (let i = a; i < b; i++) sum += out.channels[0][i] * out.channels[0][i];
      return Math.sqrt(sum / Math.max(1, b - a));
    };

    // The note itself stops at 0.3 s, so this window is pure reverb. Before the
    // tail was allowed to outlive the input, this measured exactly zero.
    expect(rms(0.35, 0.5)).toBeGreaterThan(1e-4);
    // The wash decays rather than ringing forever.
    expect(rms(1.2, 1.4)).toBeLessThan(rms(0.35, 0.5));
    // The wash builds as the comb network fills, so the wet field swells behind
    // the note rather than only appearing after it. Measured: 0.30 in the first
    // 20 ms, rising to 0.48 just before the note ends.
    //
    // The window here is 0.2-0.3 s, NOT 0.3-0.35 s. The old assertion compared
    // the first 20 ms against the moment the note STOPPED, by which point the
    // dry signal has gone and the tail is already decaying - so it accidentally
    // demanded that the decay be louder than the attack, which it never is.
    expect(rms(0.2, 0.3)).toBeGreaterThan(rms(0, 0.02));
  });
});

describe('cinematic ambience: the tail survives a region boundary', () => {
  it('keeps ringing after the automation region ends', () => {
    // The regression this guards: the reverb output is now longer than its
    // input, and the region mixer used to drop everything past the region's end
    // timestamp. A wet region would have stopped dead on the beat.
    //
    // The source sounds ONLY inside the region, so any energy after it is tail.
    const len = Math.round(3 * SR);
    const ch = new Float32Array(len);
    for (let i = Math.round(0.5 * SR); i < Math.round(1.5 * SR); i++) {
      ch[i] = 0.4 * Math.sin((2 * Math.PI * 300 * i) / SR);
    }
    const source = audioData([new Float32Array(ch), new Float32Array(ch)], SR);

    const region: AutomationRegion = {
      id: 'tail-test',
      name: 'Cinematic',
      enabled: true,
      scope: 'range',
      start: 0.5,
      end: 1.5,
      transitionMs: 40,
      autoPitch: defaultAutoPitchConfig(),
      harmony: defaultHarmonyConfig(),
      pan: defaultPanConfig(),
      delay: { ...defaultDelayConfig(), enabled: false },
      effects: {
        ...defaultVocalEffectsConfig(),
        reverb: { enabled: true, style: 'hall', seconds: 4, preDelayMs: 20, damping: 40, wet: 45 },
      },
    };

    const out = applyTrackAutomation(source, [region], 0, 0);
    const window = (a: number, b: number) => {
      const from = Math.round(a * SR);
      const to = Math.min(out.channels[0].length, Math.round(b * SR));
      let sum = 0;
      for (let i = from; i < to; i++) sum += out.channels[0][i] * out.channels[0][i];
      return Math.sqrt(sum / Math.max(1, to - from));
    };

    expect(window(0.1, 0.45)).toBeLessThan(1e-6); // silence before the region
    expect(window(0.6, 1.4)).toBeGreaterThan(0.1); // the region itself
    expect(window(1.55, 1.9)).toBeGreaterThan(0.005); // the tail, source is silent here
  });
});

describe('cinematic ambience: presets and state', () => {
  it('round-trips through serialization unchanged', () => {
    for (const target of TARGETS) {
      const preset = createCinematicPreset(target);
      const restored = deserializeCinematicPreset(serializeCinematicPreset(preset));
      expect(restored).not.toBeNull();
      expect(restored!.settings).toEqual(preset.settings);
      expect(restored!.delay).toEqual(preset.delay);
      expect(restored!.target).toBe(target);
      expect(restored!.version).toBe(CINEMATIC_PRESET_VERSION);
    }
  });

  it('survives a tweak, because that is the point of saving one', () => {
    const preset = createCinematicPreset('singing');
    preset.settings.dryWet = 0.42;
    preset.settings.hallSizeSec = 5;
    preset.name = 'My Big Hall';
    const restored = deserializeCinematicPreset(serializeCinematicPreset(preset))!;
    expect(restored.settings.dryWet).toBe(0.42);
    expect(restored.settings.hallSizeSec).toBe(5);
    expect(restored.name).toBe('My Big Hall');
  });

  it('refuses corrupt input instead of breaking a project', () => {
    expect(deserializeCinematicPreset('not json')).toBeNull();
    expect(deserializeCinematicPreset('{"schema":"other"}')).toBeNull();
    expect(deserializeCinematicPreset('{"schema":"cinematic-ambience"}')).toBeNull();
    // A NaN in a DSP value would silence the chain, so it is rejected.
    expect(
      deserializeCinematicPreset(
        '{"schema":"cinematic-ambience","settings":{"hallSizeSec":null}}',
      ),
    ).not.toBeNull(); // null is not a finite number, so it falls back to the default
    expect(
      deserializeCinematicPreset('{"schema":"cinematic-ambience","settings":{"width":"wide"}}'),
    ).not.toBeNull();
  });

  it('carries clean metadata for the UI', () => {
    for (const preset of cinematicBuiltIns()) {
      expect(preset.name).toBe('Cinematic Ambience');
      expect(preset.description).toMatch(/hall/i);
      expect(preset.description).toMatch(/no pitch/i);
      expect(preset.id).toMatch(/^cinematic-ambience@\d+$/);
      expect(preset.builtIn).toBe(true);
    }
  });

  it('applies to a chain without touching pitch', () => {
    const { effects, delay } = applyCinematicPreset(createCinematicPreset('instrument'));
    expect(effects.reverb.enabled).toBe(true);
    expect(effects.compressor.enabled).toBe(true);
    expect(delay.enabled).toBe(true);
    expect(delay.pingPong).toBe(true);
  });

  it('gives instruments a longer release, and never reshapes a drum', () => {
    const overrides = toArticulationOverrides(CINEMATIC_DEFAULTS.instrument);
    // A pad/string swell is the one thing this preset can do for instruments.
    expect(getArticulation('string-ensemble', overrides).releaseSec).toBeGreaterThan(
      getArticulation('string-ensemble').releaseSec,
    );
    // Percussion is a one-shot; a longer release would smear it, so untouched.
    const kickBase = getArticulation('kick');
    const kickWithPreset = getArticulation('kick', overrides);
    expect(kickWithPreset).toEqual(kickBase);
    expect(kickWithPreset.mode).toBe('percussive');
  });
});
