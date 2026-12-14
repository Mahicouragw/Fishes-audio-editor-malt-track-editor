import { describe, it, expect } from 'vitest';
import { audioData, peak, rms, sliceAudio } from './dsp';
import { fft } from './fft';
import {
  BUILT_IN_AUTOMATION_PRESETS,
  DELAY_PRESETS,
  VOCAL_EFFECT_PRESETS,
  applyPresetToRegion,
  createAutomationRegion,
  defaultAutoPitchConfig,
  defaultDelayConfig,
  defaultVocalEffectsConfig,
  harmonyPresetA,
  harmonyPresetB,
  harmonyPresetDoubleTrack,
  harmonyPresetOctaveUp,
} from './automationPresets';
import {
  applyAutoPitch,
  applyChorusEffect,
  applyCompressor,
  applyDeEsser,
  applyDelayEffect,
  applyDoublerEffect,
  applyHarmonyAutomation,
  applyPanAutomation,
  applyStereoWidener,
  applyTrackAutomation,
  applyVocalEq,
  applyVocalReverb,
  detectPitchYin,
  nearestScaleMidi,
  panGains,
} from './vocalAutomation';
import { prepareClipData, mixEntries } from './mixdown';
import { cacheAudioData } from '../storage/assets';
import { defaultVocalState, type Clip, type Track } from '../types';

const SR = 22050; // Fast & crisp sample rate for thorough DSP verification

function makeSine(freqHz: number, seconds: number, amp = 0.5, sampleRate = SR) {
  const len = Math.round(seconds * sampleRate);
  const ch = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    ch[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return audioData([ch], sampleRate);
}

/** Synthesizes a vocal-like harmonic tone (fundamental + 2nd + 3rd harmonic) so formants & pitch behave like real voice. */
function makeVocalTone(freqHz: number, seconds: number, amp = 0.4, sampleRate = SR) {
  const len = Math.round(seconds * sampleRate);
  const ch = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    ch[i] =
      amp *
      (0.65 * Math.sin(2 * Math.PI * freqHz * t) +
        0.25 * Math.sin(2 * Math.PI * freqHz * 2 * t) +
        0.1 * Math.sin(2 * Math.PI * freqHz * 3 * t));
  }
  return audioData([ch], sampleRate);
}

/** Measures narrowband spectral magnitude around targetHz in a mono channel slice. */
function spectralEnergyAt(samples: Float32Array, sampleRate: number, targetHz: number, bandwidthHz = 18): number {
  const N = 4096;
  const start = Math.max(0, Math.floor((samples.length - N) / 2));
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    re[i] = (samples[start + i] ?? 0) * w;
  }
  fft(re, im);
  const binFrom = Math.max(1, Math.floor(((targetHz - bandwidthHz) * N) / sampleRate));
  const binTo = Math.min(N / 2 - 1, Math.ceil(((targetHz + bandwidthHz) * N) / sampleRate));
  let energy = 0;
  for (let k = binFrom; k <= binTo; k++) {
    energy += Math.hypot(re[k], im[k]);
  }
  return energy;
}

function channelRms(ch: Float32Array, startSec = 0, endSec = ch.length / SR, sampleRate = SR): number {
  const s = Math.max(0, Math.round(startSec * sampleRate));
  const e = Math.min(ch.length, Math.round(endSec * sampleRate));
  let sum = 0;
  for (let i = s; i < e; i++) sum += ch[i] * ch[i];
  return Math.sqrt(sum / Math.max(1, e - s));
}

function diffRms(a: Float32Array, b: Float32Array, startSec = 0, endSec = a.length / SR, sampleRate = SR): number {
  const s = Math.max(0, Math.round(startSec * sampleRate));
  const e = Math.min(a.length, b.length, Math.round(endSec * sampleRate));
  let sum = 0;
  for (let i = s; i < e; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum / Math.max(1, e - s));
}

describe('Multi-Voice Vocal Harmonization & Presets', () => {
  it('Preset A (+4 @ 49ms, +7 @ 33ms, 30/40/30 mix) generates real shifted voices, preserves tempo/lead, and pans L/R', () => {
    const baseFreq = 220; // A3
    const lead = makeVocalTone(baseFreq, 1.5, 0.45);
    const presetA = harmonyPresetA();

    expect(presetA.leadVolume).toBe(30);
    expect(presetA.voices).toHaveLength(2);
    expect(presetA.voices[0].semitones).toBe(4);
    expect(presetA.voices[0].delayMs).toBe(49);
    expect(presetA.voices[0].volume).toBe(40);
    expect(presetA.voices[1].semitones).toBe(7);
    expect(presetA.voices[1].delayMs).toBe(33);
    expect(presetA.voices[1].volume).toBe(30);

    const out = applyHarmonyAutomation(lead, presetA);
    // Preserves exact duration & tempo
    expect(out.length).toBe(lead.length);
    expect(out.channels).toHaveLength(2);
    expect(peak(out)).toBeLessThanOrEqual(1.05);

    const freqPlus4 = baseFreq * 2 ** (4 / 12); // ~277.18 Hz (C#4)
    const freqPlus7 = baseFreq * 2 ** (7 / 12); // ~329.63 Hz (E4)

    // Dry lead had negligible energy at +4 and +7 semitones
    const dryPlus4 = spectralEnergyAt(lead.channels[0], SR, freqPlus4);
    const dryPlus7 = spectralEnergyAt(lead.channels[0], SR, freqPlus7);

    // Output Left contains +4 voice prominently, Right contains +7 voice prominently, and BOTH keep original Lead (220 Hz)
    const outLeadL = spectralEnergyAt(out.channels[0], SR, baseFreq);
    const outPlus4L = spectralEnergyAt(out.channels[0], SR, freqPlus4);
    const outPlus7R = spectralEnergyAt(out.channels[1], SR, freqPlus7);

    expect(outLeadL).toBeGreaterThan(20); // Lead vocal remains intact!
    expect(outPlus4L).toBeGreaterThan(dryPlus4 * 4);
    expect(outPlus7R).toBeGreaterThan(dryPlus7 * 4);
    // Stereo L/R separation between Left (+4) and Right (+7) harmony voices
    expect(diffRms(out.channels[0], out.channels[1], 0.2, 1.3)).toBeGreaterThan(0.03);
  });

  it('Preset B (0 @ 0ms, +3 @ 23ms, +7 @ 19ms) generates three distinct harmony layers without clipping', () => {
    const baseFreq = 261.63; // C4
    const lead = makeVocalTone(baseFreq, 1.2, 0.35);
    const presetB = harmonyPresetB();

    expect(presetB.voices).toHaveLength(3);
    expect(presetB.voices.map((v) => [v.semitones, v.delayMs])).toEqual([
      [0, 0],
      [3, 23],
      [7, 19],
    ]);

    const out = applyHarmonyAutomation(lead, presetB);
    expect(out.length).toBe(lead.length);
    expect(out.channels).toHaveLength(2);

    const freqPlus3 = baseFreq * 2 ** (3 / 12);
    const freqPlus7 = baseFreq * 2 ** (7 / 12);
    expect(spectralEnergyAt(out.channels[0], SR, freqPlus3)).toBeGreaterThan(
      spectralEnergyAt(lead.channels[0], SR, freqPlus3) * 3,
    );
    expect(spectralEnergyAt(out.channels[1], SR, freqPlus7)).toBeGreaterThan(
      spectralEnergyAt(lead.channels[0], SR, freqPlus7) * 3,
    );
  });
});

describe('Automatic Stereo Panning at Exact Time Ranges', () => {
  it('computes accurate center-unity pan gains (-100 Hard Left, 0 Center, +100 Hard Right)', () => {
    expect(panGains(0)).toEqual({ left: 1, right: 1 });
    expect(panGains(-100).left).toBeCloseTo(1, 5);
    expect(panGains(-100).right).toBeCloseTo(0, 5);
    expect(panGains(100).left).toBeCloseTo(0, 5);
    expect(panGains(100).right).toBeCloseTo(1, 5);
  });

  it('pans Hard Left / Hard Right / Smooth Sweep strictly inside assigned time ranges (including 02:35–02:45 timeline offset)', () => {
    // Simulate a 6-second vocal clip placed at song time 02:33 (153s) -> spans 153s..159s.
    // Automation region placed at 02:35–02:37 (155s..157s): Hard Left!
    // Outside 155s..157s (e.g. 153s..154.8s and 157.2s..159s), audio MUST stay centered untouched!
    const clip = makeSine(330, 6.0, 0.5);
    const region = createAutomationRegion({
      name: '02:35 Hard Left Pan',
      start: 155,
      end: 157,
      scope: 'range',
    });
    region.transitionMs = 30;
    region.pan = { enabled: true, mode: 'static', startPan: -100, endPan: -100, transitionMs: 30 };

    const out = applyTrackAutomation(clip, [region], 153, 0);
    expect(out.length).toBe(clip.length);

    // Before region (local 0.2s..1.5s = song 153.2s..154.5s): completely untouched dry center!
    expect(diffRms(out.channels[0], clip.channels[0], 0.2, 1.5)).toBe(0);
    expect(diffRms(out.channels[1], clip.channels[0], 0.2, 1.5)).toBe(0);

    // Inside region (local 2.3s..3.7s = song 155.3s..156.7s): Hard Left (L full, R ~0)!
    expect(channelRms(out.channels[0], 2.3, 3.7)).toBeGreaterThan(0.3);
    expect(channelRms(out.channels[1], 2.3, 3.7)).toBeLessThan(0.001);

    // After region (local 4.3s..5.8s = song 157.3s..158.8s): returns cleanly to untouched dry center!
    expect(diffRms(out.channels[0], clip.channels[0], 4.3, 5.8)).toBe(0);
    expect(diffRms(out.channels[1], clip.channels[0], 4.3, 5.8)).toBe(0);
  });

  it('executes smooth stereo pan sweep from Hard Left to Hard Right across a region', () => {
    const tone = makeSine(440, 2.0, 0.5);
    const out = applyPanAutomation(tone, { enabled: true, mode: 'sweep', startPan: -100, endPan: 100, transitionMs: 20 });

    // Early segment (0.05s..0.3s): Left dominant
    expect(channelRms(out.channels[0], 0.05, 0.3)).toBeGreaterThan(channelRms(out.channels[1], 0.05, 0.3) * 2);
    // Late segment (1.7s..1.95s): Right dominant
    expect(channelRms(out.channels[1], 1.7, 1.95)).toBeGreaterThan(channelRms(out.channels[0], 1.7, 1.95) * 2);
  });
});

describe('Multiple Independent Automation Regions on the Same Track', () => {
  it('applies distinct Harmony Preset A (00:05–00:07), Preset B (00:09–00:11), and Hard Right Pan (00:13–00:15) without bleeding or overwriting', () => {
    // 16-second vocal clip starting at 00:00 (0s..16s)
    const clip = makeVocalTone(220, 16.0, 0.4);

    const region1 = createAutomationRegion({ name: 'Chorus A (00:05-00:07)', start: 5, end: 7 });
    region1.harmony = harmonyPresetA(); // +4 & +7

    const region2 = createAutomationRegion({ name: 'Bridge B (00:09-00:11)', start: 9, end: 11 });
    region2.harmony = harmonyPresetB(); // 0, +3, +7

    const region3 = createAutomationRegion({ name: 'Outro Pan Right (00:13-00:15)', start: 13, end: 15 });
    region3.pan = { enabled: true, mode: 'static', startPan: 100, endPan: 100, transitionMs: 30 };

    const out = applyTrackAutomation(clip, [region1, region2, region3], 0, 0);
    expect(out.length).toBe(clip.length);

    // 00:00–00:04.5 (untouched dry vocal)
    expect(diffRms(out.channels[0], clip.channels[0], 0.5, 4.5)).toBe(0);
    // 00:07.5–00:08.5 (untouched gap between region 1 and region 2)
    expect(diffRms(out.channels[0], clip.channels[0], 7.5, 8.5)).toBe(0);
    // 00:11.5–00:12.5 (untouched gap between region 2 and region 3)
    expect(diffRms(out.channels[0], clip.channels[0], 11.5, 12.5)).toBe(0);
    // 00:15.5–00:16.0 (untouched after region 3)
    expect(diffRms(out.channels[0], clip.channels[0], 15.5, 15.9)).toBe(0);

    // Region 1 (5.3s..6.7s) has strong +4 harmony energy
    const r1Slice = sliceAudio(out, 5.3, 6.7);
    expect(spectralEnergyAt(r1Slice.channels[0], SR, 220 * 2 ** (4 / 12))).toBeGreaterThan(25);

    // Region 2 (9.3s..10.7s) has strong +3 harmony energy
    const r2Slice = sliceAudio(out, 9.3, 10.7);
    expect(spectralEnergyAt(r2Slice.channels[0], SR, 220 * 2 ** (3 / 12))).toBeGreaterThan(25);

    // Region 3 (13.3s..14.7s) is Hard Right (L silent, R full)
    expect(channelRms(out.channels[0], 13.3, 14.7)).toBeLessThan(0.002);
    expect(channelRms(out.channels[1], 13.3, 14.7)).toBeGreaterThan(0.15);

    // Editing Region 2 (applying Verse Vocal preset) does NOT alter Region 1 or Region 3
    const editedRegion2 = applyPresetToRegion(region2, BUILT_IN_AUTOMATION_PRESETS[0]);
    expect(region1.harmony.voices[0].semitones).toBe(4);
    expect(region3.pan.startPan).toBe(100);
    expect(editedRegion2.harmony.enabled).toBe(false);
  });
});

describe('Functional Auto-Pitch / Vocal Tuning', () => {
  it('detects voiced fundamental frequency accurately with YIN and ignores silence', () => {
    const tone425 = makeVocalTone(425, 0.2, 0.5);
    const res = detectPitchYin(tone425.channels[0].subarray(0, 2048), SR);
    expect(res.frequency).toBeGreaterThan(421);
    expect(res.frequency).toBeLessThan(429);
    expect(res.confidence).toBeGreaterThan(0.8);

    const silence = new Float32Array(2048);
    expect(detectPitchYin(silence, SR).frequency).toBe(0);
  });

  it('quantizes pitches accurately to Major, Minor, and Chromatic scales', () => {
    // 61.1 is C#4; in C Major nearest scale note is C4 (60) or D4 (62) — 60 is distance 1.1, 62 is distance 0.9 -> 62
    expect(nearestScaleMidi(61.1, 'C', 'major')).toBe(62);
    // 63.1 is D#4 (Eb4); in C Minor Eb4 (63) IS in scale!
    expect(nearestScaleMidi(63.1, 'C', 'minor')).toBe(63);
    // 68.55 is sharp G#4 -> A4 (69) in Chromatic
    expect(nearestScaleMidi(68.55, 'C', 'chromatic')).toBe(69);
  });

  it('actively pulls an off-pitch vocal toward the nearest scale note (respecting selected key/scale) while preserving exact duration', () => {
    // 426 Hz is MIDI 68.44 (between G#4 = 415.30 Hz and A4 = 440.00 Hz).
    // In C Major, G#4 is NOT in scale, so nearest scale note is A4 (440 Hz) — Auto-Pitch pulls UP to ~440 Hz!
    // In A Major, G#4 IS in scale and closer (0.44 st vs 0.56 st), so Auto-Pitch pulls DOWN to ~415.3 Hz!
    const vocal426 = makeVocalTone(426, 1.0, 0.45);
    const tunedCMajor = applyAutoPitch(vocal426, {
      ...defaultAutoPitchConfig(),
      enabled: true,
      key: 'C',
      scale: 'major',
      strength: 100,
      speed: 100,
      retuneSpeedMs: 8,
      humanize: 0,
      preset: 'strong',
    });
    const tunedAMajor = applyAutoPitch(vocal426, {
      ...defaultAutoPitchConfig(),
      enabled: true,
      key: 'A',
      scale: 'major',
      strength: 100,
      speed: 100,
      retuneSpeedMs: 8,
      humanize: 0,
      preset: 'strong',
    });

    expect(tunedCMajor.length).toBe(vocal426.length);
    expect(tunedAMajor.length).toBe(vocal426.length);

    const midCMajor = tunedCMajor.channels[0].subarray(Math.floor(SR * 0.4), Math.floor(SR * 0.4) + 2048);
    const midAMajor = tunedAMajor.channels[0].subarray(Math.floor(SR * 0.4), Math.floor(SR * 0.4) + 2048);
    const freqCMajor = detectPitchYin(midCMajor, SR).frequency;
    const freqAMajor = detectPitchYin(midAMajor, SR).frequency;

    expect(freqCMajor).toBeGreaterThan(434);
    expect(freqCMajor).toBeLessThan(446);
    expect(freqAMajor).toBeGreaterThan(411);
    expect(freqAMajor).toBeLessThan(419);
  });
});

describe('Functional Delay & Feedback (Safe, Audible, Stereo L/R)', () => {
  it('produces audible repeats with default 50% wet / 40% feedback and increases tail energy with higher feedback', () => {
    // 40 ms vocal burst at t=0 inside a 1.5-second buffer
    const len = Math.round(1.5 * SR);
    const burst = new Float32Array(len);
    const burstLen = Math.round(0.04 * SR);
    for (let i = 0; i < burstLen; i++) {
      burst[i] = 0.6 * Math.sin((2 * Math.PI * 440 * i) / SR);
    }
    const input = audioData([burst], SR);

    const lowFb = applyDelayEffect(input, {
      ...defaultDelayConfig(),
      enabled: true,
      stereo: false,
      delayMs: 150,
      feedback: 15,
      wet: 50,
      dry: 100,
    });
    const highFb = applyDelayEffect(input, {
      ...defaultDelayConfig(),
      enabled: true,
      stereo: false,
      delayMs: 150,
      feedback: 60,
      wet: 50,
      dry: 100,
    });

    // First echo at 150ms..190ms is clearly audible in both
    expect(channelRms(lowFb.channels[0], 0.15, 0.19)).toBeGreaterThan(0.1);
    // Third echo at 450ms..490ms is MUCH louder with 60% feedback than with 15% feedback!
    expect(channelRms(highFb.channels[0], 0.45, 0.49)).toBeGreaterThan(
      channelRms(lowFb.channels[0], 0.45, 0.49) * 3,
    );
  });

  it('supports independent stereo Left and Right delay times and never runs away or clips at max feedback', () => {
    const len = Math.round(1.2 * SR);
    const burst = new Float32Array(len);
    for (let i = 0; i < Math.round(0.03 * SR); i++) {
      burst[i] = 0.7 * Math.sin((2 * Math.PI * 520 * i) / SR);
    }
    const stereoOut = applyDelayEffect(audioData([burst], SR), {
      ...DELAY_PRESETS['stereo-echo'].config,
      enabled: true,
      stereo: true,
      leftDelayMs: 100,
      rightDelayMs: 220,
      feedback: 40,
      wet: 50,
      dry: 100,
    });

    // At 100..130 ms: Left has strong echo, Right is still quiet!
    expect(channelRms(stereoOut.channels[0], 0.1, 0.13)).toBeGreaterThan(0.15);
    expect(channelRms(stereoOut.channels[1], 0.1, 0.13)).toBeLessThan(0.01);
    // At 220..250 ms: Right has strong echo!
    expect(channelRms(stereoOut.channels[1], 0.22, 0.25)).toBeGreaterThan(0.15);

    // Stress test: continuous loud vocal at maximum 85% feedback must stay finite & bounded!
    const loud = makeVocalTone(300, 3.0, 0.9);
    const stressed = applyDelayEffect(loud, {
      ...defaultDelayConfig(),
      enabled: true,
      delayMs: 120,
      feedback: 99, // internally clamped to <= 85% with tanh damping
      wet: 70,
      dry: 100,
    });
    expect(Number.isFinite(peak(stressed))).toBe(true);
    expect(peak(stressed)).toBeLessThan(2.0);
  });
});

describe('Additional Vocal Effects (Reverb, Chorus, Doubler, Widener, EQ, Compressor, De-Esser)', () => {
  it('each vocal effect modifies audio audibly and cleanly without clipping or NaNs', () => {
    const base = makeVocalTone(260, 1.0, 0.45);
    const fx = defaultVocalEffectsConfig();

    // 1. Reverb (Hall & Plate) produces real decaying stereo tail
    const impulseLen = Math.round(1.2 * SR);
    const burst = new Float32Array(impulseLen);
    for (let i = 0; i < Math.round(0.05 * SR); i++) burst[i] = 0.5 * Math.sin((2 * Math.PI * 350 * i) / SR);
    const hall = applyVocalReverb(audioData([burst], SR), { ...fx.reverb, enabled: true, style: 'hall', seconds: 2.4, wet: 40 });
    const plate = applyVocalReverb(audioData([burst], SR), { ...fx.reverb, enabled: true, style: 'plate', seconds: 1.5, wet: 40 });
    expect(channelRms(hall.channels[0], 0.3, 0.8)).toBeGreaterThan(0.01);
    expect(diffRms(hall.channels[0], hall.channels[1], 0.1, 0.9)).toBeGreaterThan(0.005);
    expect(diffRms(hall.channels[0], plate.channels[0], 0.1, 0.9)).toBeGreaterThan(0.005);

    // 2. Chorus produces stereo L/R modulation
    const chorus = applyChorusEffect(base, { enabled: true, rateHz: 1.4, depthMs: 6, wet: 45 });
    expect(diffRms(chorus.channels[0], chorus.channels[1], 0.1, 0.9)).toBeGreaterThan(0.02);

    // 3. Doubler produces wide stereo double layer
    const doubler = applyDoublerEffect(base, { enabled: true, delayMs: 22, detuneCents: 10, width: 85, wet: 45 });
    expect(diffRms(doubler.channels[0], doubler.channels[1], 0.1, 0.9)).toBeGreaterThan(0.02);

    // 4. Stereo Widener widens mono vocals and collapses stereo when width=0
    const wide = applyStereoWidener(base, { enabled: true, width: 170 });
    expect(diffRms(wide.channels[0], wide.channels[1], 0.1, 0.9)).toBeGreaterThan(0.01);
    const monoCollapsed = applyStereoWidener(wide, { enabled: true, width: 0 });
    expect(diffRms(monoCollapsed.channels[0], monoCollapsed.channels[1], 0.1, 0.9)).toBeLessThan(1e-5);

    // 5. 4-Band Vocal EQ boosts 3.2 kHz vocal presence
    const presenceTone = makeSine(3200, 0.5, 0.3);
    const boosted = applyVocalEq(presenceTone, { enabled: true, lowDb: 0, midDb: 0, presenceDb: 8, highDb: 0 });
    expect(rms(boosted)).toBeGreaterThan(rms(presenceTone) * 1.8);

    // 6. Compressor attenuates loud peaks above threshold relative to quiet audio
    const loud = makeSine(440, 0.5, 0.8);
    const compressed = applyCompressor(loud, { enabled: true, thresholdDb: -24, ratio: 6, attackMs: 5, releaseMs: 80, makeupDb: 0 });
    expect(rms(compressed)).toBeLessThan(rms(loud) * 0.65);

    // 7. De-Esser reduces loud 6.5 kHz sibilance while leaving 300 Hz fundamental intact
    const sibilant = makeSine(6500, 0.5, 0.6);
    const fundamental = makeSine(300, 0.5, 0.6);
    const deEssedSib = applyDeEsser(sibilant, { enabled: true, thresholdDb: -24, reductionDb: 10, frequencyHz: 6000 });
    const deEssedFund = applyDeEsser(fundamental, { enabled: true, thresholdDb: -24, reductionDb: 10, frequencyHz: 6000 });
    expect(rms(deEssedSib)).toBeLessThan(rms(sibilant) * 0.65);
    expect(rms(deEssedFund)).toBeGreaterThan(rms(fundamental) * 0.95);

    // 8. Quick presets (Vocal Presence, Warm Vocal, Hall Reverb, Plate Reverb) all configure valid chains
    expect(VOCAL_EFFECT_PRESETS['vocal-presence'].apply(fx).eq.presenceDb).toBe(4);
    expect(VOCAL_EFFECT_PRESETS['warm-vocal'].apply(fx).eq.lowDb).toBe(3);
    expect(VOCAL_EFFECT_PRESETS['hall-reverb'].apply(fx).reverb.style).toBe('hall');
    expect(VOCAL_EFFECT_PRESETS['plate-reverb'].apply(fx).reverb.style).toBe('plate');
  });

  it('all 7 built-in Automation Presets render cleanly without clipping or NaN', () => {
    expect(BUILT_IN_AUTOMATION_PRESETS.map((p) => p.name)).toEqual([
      'Verse Vocal',
      'Chorus Wide Harmony',
      'Double Vocal',
      'Left/Right Harmony',
      'Three-Part Harmony',
      'Soft Background Harmony',
      'Wide Stereo Chorus',
    ]);

    const vocal = makeVocalTone(240, 1.0, 0.45);
    for (const preset of BUILT_IN_AUTOMATION_PRESETS) {
      const region = createAutomationRegion({ start: 0.1, end: 0.9, preset });
      const out = applyTrackAutomation(vocal, [region], 0, 0);
      // NOT exactly `vocal.length` any more. A reverb region whose tail runs
      // past the end of the clip now extends the buffer to hold that tail,
      // instead of writing it past the end and dropping it. The old assertion
      // required the truncation, so it protected the bug.
      expect(out.length).toBeGreaterThanOrEqual(vocal.length);
      expect(out.channels).toHaveLength(2);
      expect(Number.isFinite(peak(out))).toBe(true);
      expect(peak(out)).toBeLessThanOrEqual(1.0);
    }
  });
});

describe('Unified Preview / Playback / Export Pipeline Parity', () => {
  it('prepareClipData (used by playback, range preview, and export) renders identical automated stereo PCM at exact timestamps', async () => {
    const vocal = makeVocalTone(220, 4.0, 0.45);
    const assetId = 'test-automation-parity-asset';
    cacheAudioData(assetId, vocal);

    const regionA = createAutomationRegion({
      name: 'Harmony Range',
      start: 1.0,
      end: 2.0,
      preset: BUILT_IN_AUTOMATION_PRESETS[1], // Chorus Wide Harmony
    });
    const regionB = createAutomationRegion({
      name: 'Hard Left Range',
      start: 2.6,
      end: 3.4,
    });
    regionB.pan = { enabled: true, mode: 'static', startPan: -100, endPan: -100, transitionMs: 25 };

    const clip: Clip = {
      id: 'clip-parity',
      assetId,
      name: 'Lead Vocal',
      start: 0,
      sourceStart: 0,
      duration: 4.0,
      gain: 1,
      fadeIn: 0,
      fadeOut: 0,
      effects: [],
    };
    const track: Track = {
      id: 'track-parity',
      name: 'Lead Vocal',
      volume: 1,
      muted: false,
      solo: false,
      pitchSemis: 0,
      pitchFineCents: 0,
      clips: [clip],
      vocal: defaultVocalState(),
      automationRegions: [regionA, regionB],
    };

    // Call #1: Playback / Preview path
    const playbackData = await prepareClipData(track, clip);
    // Call #2: Export path (same prepareClipData + mixEntries)
    const exportPrepared = await prepareClipData(track, clip);
    const exportedMix = mixEntries([{ data: exportPrepared, start: clip.start, gain: track.volume * clip.gain }], SR, 2);

    expect(playbackData.channels).toHaveLength(2);
    expect(exportedMix.length).toBe(playbackData.length);
    // Bit-for-bit identical between playback/preview and final export!
    expect(diffRms(playbackData.channels[0], exportedMix.channels[0], 0, 4.0)).toBe(0);
    expect(diffRms(playbackData.channels[1], exportedMix.channels[1], 0, 4.0)).toBe(0);

    // And range-sliced export [2.7s..3.3s] matches playback Hard Left pan strictly!
    const exportedRange = sliceAudio(exportedMix, 2.7, 3.3);
    expect(channelRms(exportedRange.channels[0], 0, 0.6)).toBeGreaterThan(0.15);
    expect(channelRms(exportedRange.channels[1], 0, 0.6)).toBeLessThan(0.002);
  });
});

describe('left/right double track and octave presets', () => {
  /*
   * "Keep one voice left and the other voice right with adjustable milliseconds"
   * is a double track, not a harmony: both voices are the lead at 0 semitones,
   * one hard left and one hard right, each with its own delay. The delay is what
   * makes it a double and not a phase trick, so it is the thing measured.
   */
  it('gives each side its own delay, and the difference is the one asked for', () => {
    const cfg = harmonyPresetDoubleTrack();
    expect(cfg.voices).toHaveLength(2);
    expect(cfg.voices[0].pan).toBe(-100);
    expect(cfg.voices[1].pan).toBe(100);
    expect(cfg.voices[0].delayMs).toBe(12);
    expect(cfg.voices[1].delayMs).toBe(27);
    // Same pitch: this is one voice twice, not a chord.
    expect(cfg.voices[0].semitones).toBe(0);
    expect(cfg.voices[1].semitones).toBe(0);

    // Measure the delay difference on the rendered audio. The centred lead
    // would mask a correlation search, so it is turned off for the measurement
    // - the delays live on the voices, not on the lead.
    const measured = { ...cfg, preserveLead: false };
    const out = applyHarmonyAutomation(makeVocalTone(220, 1.0, 0.3), measured);
    const [L, R] = [out.channels[0], out.channels[1]];
    const onset = (a: Float32Array) => {
      for (let i = 0; i < a.length; i++) if (Math.abs(a[i]) > 0.005) return i;
      return -1;
    };
    const diffSamples = onset(R) - onset(L);
    const diffMs = (diffSamples / out.sampleRate) * 1000;
    // 27 - 12 = 15 ms. A fraction of a sample out is fine; a wrong side is not.
    expect(diffMs).toBeGreaterThan(13);
    expect(diffMs).toBeLessThan(17);
  });

  it('keeps the two sides independent rather than duplicating one copy', () => {
    const out = applyHarmonyAutomation(makeVocalTone(220, 1.0, 0.3), harmonyPresetDoubleTrack());
    const [L, R] = [out.channels[0], out.channels[1]];
    let diff = 0;
    for (let i = 0; i < Math.min(L.length, R.length); i++) diff += Math.abs(L[i] - R[i]);
    expect(diff / L.length).toBeGreaterThan(0.001); // not the same signal twice
    // Both sides carry real level: a pan bug that muted one side would fail here.
    expect(L.reduce((s, v) => s + Math.abs(v), 0)).toBeGreaterThan(0);
    expect(R.reduce((s, v) => s + Math.abs(v), 0)).toBeGreaterThan(0);
  });

  it('moves the delays together when one side is changed', () => {
    // The point of "adjustable milliseconds": changing one side must move only
    // that side. Both voices carry their own delayMs, used per voice.
    const a = harmonyPresetDoubleTrack();
    a.voices[1].delayMs = 40;
    const out = applyHarmonyAutomation(makeVocalTone(220, 1.0, 0.3), { ...a, preserveLead: false });
    const onset = (x: Float32Array) => {
      for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.005) return i;
      return -1;
    };
    const diffMs = ((onset(out.channels[1]) - onset(out.channels[0])) / out.sampleRate) * 1000;
    // 40 - 12 = 28 ms now.
    expect(diffMs).toBeGreaterThan(26);
    expect(diffMs).toBeLessThan(30);
  });

  it('octave up is a clean +12 with no edge spike', () => {
    const out = applyHarmonyAutomation(makeVocalTone(220, 1.0, 0.3), harmonyPresetOctaveUp());
    const L = out.channels[0];
    let peak = 0;
    for (const v of L) peak = Math.max(peak, Math.abs(v));
    // Before the overlap-add fix a +12 shift peaked at 0.92 with the body near
    // silence. The signal here is a lead plus one octave voice, so a modest
    // peak and a healthy RMS are what a working shift looks like.
    expect(peak).toBeLessThan(1);
    let sum = 0;
    for (const v of L) sum += v * v;
    expect(Math.sqrt(sum / L.length)).toBeGreaterThan(0.005);
    expect(harmonyPresetOctaveUp().voices[0].semitones).toBe(12);
  });
});
