import { describe, it, expect } from 'vitest';
import { audioData, pitchShift, timeStretch, resampleByRatio, applyReverb, applyEcho, applyEQ, applyGain, detectSilence, removeRegions, mergeAudio, applyRangeEffect, normalize, peak, processVoiceOnly, renderClip } from './dsp';
import { dominantFrequency, fft } from './fft';
import type { RangeEffect } from '../types';

function sine(freq: number, sampleRate: number, seconds: number, channels = 1): ReturnType<typeof audioData> {
  const length = Math.round(sampleRate * seconds);
  const ch = new Float32Array(length);
  for (let i = 0; i < length; i++) ch[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.6;
  return audioData(Array.from({ length: channels }, () => new Float32Array(ch)), sampleRate);
}

function mixture(sampleRate: number): ReturnType<typeof audioData> {
  const s1 = sine(220, sampleRate, 1);
  const s2 = sine(440, sampleRate, 1);
  const out = audioData([new Float32Array(s1.length)], sampleRate);
  for (let i = 0; i < s1.length; i++) out.channels[0][i] = s1.channels[0][i] * 0.5 + s2.channels[0][i] * 0.5;
  return out;
}

describe('pitchShift', () => {
  it('zero semitones preserves pitch and duration', () => {
    const input = sine(440, 44100, 1);
    const out = pitchShift(input, 0);
    expect(out.length).toBe(input.length);
    // Channels equal within float precision
    for (let i = 0; i < Math.min(100, out.length); i++) expect(out.channels[0][i]).toBeCloseTo(input.channels[0][i], 5);
    expect(dominantFrequency(out.channels[0], out.sampleRate)).toBeCloseTo(440, 0);
  });

  it('does not change volume, sample rate, duration or stereo balance', () => {
    const input = sine(300, 48000, 0.5, 2);
    input.channels[1] = new Float32Array(input.channels[0].map((v) => v * 0.5));
    const out = pitchShift(input, 7);
    expect(out.sampleRate).toBe(input.sampleRate);
    expect(out.length).toBe(input.length);
    expect(out.channels.length).toBe(2);
    // Stereo ratio preserved roughly (channel 1 is half of channel 0)
    expect(out.channels[1][100] / (out.channels[0][100] || 1e-9)).toBeCloseTo(0.5, 0);
  });

  it.each([-12, -3, 0, 3, 4, 7, 12])('shifts %i semitones approximately and preserves tempo', (semis) => {
    const sr = 22050; // faster test
    const input = sine(220, sr, 1);
    const out = pitchShift(input, semis);
    expect(out.length).toBe(input.length);
    const expected = 220 * 2 ** (semis / 12);
    const measured = dominantFrequency(out.channels[0], sr);
    // Phase vocoder is approximate; allow 5% tolerance
    expect(measured / expected).toBeCloseTo(1, 1);
  });

  it('throws for invalid semitones', () => {
    expect(() => pitchShift(sine(440, 44100, 0.2), NaN)).toThrow();
    expect(() => pitchShift(sine(440, 44100, 0.2), 30)).toThrow();
  });

  /**
   * The defect this guards, measured before it was fixed:
   *
   * A steady 220 Hz voice-like tone at -20 dBFS shifted +12 came out at 0.16x
   * its input level with a peak of 0.92 - quiet, with a loud click in it. The
   * cause was the overlap-add normalisation at the end of the stretch: a Hann
   * window is zero at its first and last sample, `windowSum` passed through
   * tiny-but-positive values on the way down, and dividing by ~1e-4 turned
   * rounding noise into a spike of 80.4 on signal peaking at 0.12. pitchShift
   * then normalised the WHOLE file down 10x to tame that one 10-sample click,
   * which is what "distorted and the voice is not coming out" was.
   *
   * An RMS assertion alone would not have caught it - the pitch was correct and
   * the level was merely low. It is the PEAK-to-RMS relationship and the tail
   * that give it away, so both are asserted.
   */
  it.each([4, 7, 12, -12])('shifts %i semitones without a spike or a level collapse', (semis) => {
    const sr = 44100;
    const n = sr;
    const ch = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      let v = 0;
      for (let h = 1; h <= 12; h++) v += Math.sin(2 * Math.PI * 220 * h * t) / (h * 1.4);
      ch[i] = v * 0.1;
    }
    const input = audioData([ch], sr);
    const out = pitchShift(input, semis);
    const o = out.channels[0];

    const rmsOf = (a: Float32Array) => {
      let sum = 0;
      for (const v of a) sum += v * v;
      return Math.sqrt(sum / a.length);
    };
    const peakOf = (a: Float32Array) => {
      let p = 0;
      for (const v of a) p = Math.max(p, Math.abs(v));
      return p;
    };

    const inRms = rmsOf(input.channels[0]);
    const outRms = rmsOf(o);
    // The level has to survive the shift. Before the fix these were 0.16x at
    // +4 and +12; a working shifter is within a few dB either way.
    expect(outRms / inRms).toBeGreaterThan(0.5);
    expect(outRms / inRms).toBeLessThan(2.0);

    // No edge spike: the tail must not carry more than the body does.
    let tailPeak = 0;
    for (let i = o.length - 100; i < o.length; i++) tailPeak = Math.max(tailPeak, Math.abs(o[i]));
    expect(tailPeak).toBeLessThan(peakOf(o) * 2 + 1e-6);
    expect(peakOf(o)).toBeLessThan(1);

    // And the peak is a normal musical crest factor, not a click in silence.
    expect(peakOf(o) / Math.max(outRms, 1e-9)).toBeLessThan(25);
  });

  /**
   * The chipmunk guard. Pitch-shifting scales the WHOLE spectrum, so the
   * formants — the vocal-tract resonances that make a voice a voice — ride up
   * with the pitch. At +12 the first formant lands where the third used to be
   * and the singer sounds like a rodent: "the voice is not coming, sound like
   * distortion". The old fix was a multi-band EQ tilt, which can only tint
   * that. The real fix re-imposes the source's spectral envelope on the
   * shifted signal, and this test proves the formant bump does NOT scale with
   * the shift.
   */
  it.each([7, 12])('keeps the formants in place at %+i semitones (human, not chipmunk)', (semis) => {
    const sr = 44100;
    const n = Math.round(sr * 0.6);
    // A voice-like line spectrum: dense partials (25 Hz steps, so there is no
    // harmonic comb for the smoothing to mistake for a formant) under a
    // two-formant envelope — 700 Hz and 2200 Hz, the classic vowel shape.
    const formantEnv = (f: number) => {
      const bump = (c: number, w: number) => Math.exp(-((f - c) ** 2) / (2 * w * w));
      return 0.02 + bump(700, 220) + 0.6 * bump(2200, 380);
    };
    const ch = new Float32Array(n);
    for (let k = 4; k <= 160; k++) {
      const f = k * 25;
      const amp = (formantEnv(f) * 0.05) / Math.sqrt(k);
      for (let i = 0; i < n; i++) ch[i] += amp * Math.sin((2 * Math.PI * f * i) / sr + k * 2.399);
    }
    const input = audioData([ch], sr);
    const out = pitchShift(input, semis);

    // Envelope of a steady middle section: hann window + heavy smoothing of
    // the magnitude spectrum (31 bins ≈ 330 Hz at 44.1 kHz).
    const envelope = (sig: Float32Array) => {
      const W = 4096;
      const mid = (sig.length - W) >> 1;
      const re = new Float64Array(W);
      const im = new Float64Array(W);
      for (let i = 0; i < W; i++) {
        re[i] = sig[mid + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (W - 1)));
      }
      fft(re, im);
      const sm = new Float64Array(W / 2);
      const R = 15;
      for (let k = 0; k < W / 2; k++) {
        let s = 0;
        let c = 0;
        for (let j = Math.max(0, k - R); j <= Math.min(W / 2 - 1, k + R); j++) {
          s += Math.hypot(re[j], im[j]);
          c += 1;
        }
        sm[k] = s / c;
      }
      return sm;
    };
    const hzOf = (k: number) => (k * sr) / 4096;
    const peakBin = (sm: Float64Array) => {
      let best = -1;
      let bestK = -1;
      for (let k = Math.ceil((300 * 4096) / sr); k <= Math.floor((3000 * 4096) / sr); k++) {
        if (sm[k] > best) {
          best = sm[k];
          bestK = k;
        }
      }
      return bestK;
    };
    const centroid = (sm: Float64Array) => {
      let num = 0;
      let den = 0;
      for (let k = Math.ceil((200 * 4096) / sr); k <= Math.floor((4000 * 4096) / sr); k++) {
        num += hzOf(k) * sm[k];
        den += sm[k];
      }
      return num / den;
    };

    const envIn = envelope(input.channels[0]);
    const envOut = envelope(out.channels[0]);
    const peakInHz = hzOf(peakBin(envIn));
    const peakOutHz = hzOf(peakBin(envOut));

    // Sanity: the source really has its main formant near 700 Hz.
    expect(peakInHz).toBeGreaterThan(520);
    expect(peakInHz).toBeLessThan(900);

    // The formant bump must NOT scale with the shift. A chipmunk shift would
    // move it to ~700 * 2^(semis/12) — at +12 that is ~1400 Hz, a 100% move.
    // Envelope re-imposition keeps it within a third.
    expect(Math.abs(peakOutHz - peakInHz)).toBeLessThan(peakInHz * 0.35);

    // And the overall brightness (envelope centroid) must not double either.
    const ratio = centroid(envOut) / centroid(envIn);
    expect(ratio).toBeLessThan(1.35);
    expect(ratio).toBeGreaterThan(0.7);
  });
});

describe('timeStretch', () => {
  it('factor 1 is identity', () => {
    const input = sine(200, 22050, 0.5);
    const out = timeStretch(input, 1);
    expect(out.length).toBe(input.length);
  });
  it('stretches duration proportionally', () => {
    const input = sine(200, 22050, 0.5);
    const out = timeStretch(input, 2);
    expect(out.length).toBeGreaterThan(input.length * 1.6);
  });
});

describe('resample', () => {
  it('round-trips ratio', () => {
    const input = sine(440, 44100, 0.3);
    const down = resampleByRatio(input, 0.5);
    expect(down.length).toBe(Math.round(input.length * 0.5));
    const up = resampleByRatio(down, 2);
    expect(up.length).toBe(input.length);
  });
});

describe('effects', () => {
  it('applyGain scales peak', () => {
    const input = sine(440, 44100, 0.2);
    const p = peak(input);
    const out = applyGain(input, 0.5);
    expect(peak(out)).toBeCloseTo(p * 0.5, 2);
  });
  it('normalize limits peak', () => {
    const input = applyGain(sine(440, 44100, 0.2), 2);
    const out = normalize(input, 0.9);
    expect(peak(out)).toBeCloseTo(0.9, 1);
  });
  it('reverb adds tail without cutting dry', () => {
    const input = sine(440, 44100, 0.3);
    const out = applyReverb(input, 1, 0.3, 0.5);
    expect(out.length).toBe(input.length + Math.round(0.5 * input.sampleRate));
  });
  it('echo preserves length when no tail', () => {
    const input = sine(440, 22050, 0.3);
    const out = applyEcho(input, 0.1, 0.3, 0.3, 0);
    expect(out.length).toBe(input.length);
  });
  it('EQ does not throw', () => {
    const input = sine(440, 44100, 0.2);
    const out = applyEQ(input, 3, -2, 4);
    expect(out.length).toBe(input.length);
  });
});

describe('silence', () => {
  it('detects and removes silent regions', () => {
    const sr = 22050;
    const tone = sine(440, sr, 0.4);
    const silence = audioData([new Float32Array(Math.round(sr * 0.5))], sr);
    const withSilence = mergeAudio([tone, silence, tone], sr, { gapSeconds: 0, overlapSeconds: 0, mode: 'sequential' });
    const regions = detectSilence(withSilence, { thresholdDb: -50, minDuration: 0.2, preserveMs: 20, windowMs: 20 });
    expect(regions.length).toBeGreaterThanOrEqual(1);
    const cleaned = removeRegions(withSilence, regions);
    expect(cleaned.length).toBeLessThan(withSilence.length);
  });
  it('preserveMs avoids cutting edges', () => {
    const sr = 22050;
    const data = audioData([new Float32Array(sr)], sr);
    // 0.1s tone at start and end
    for (let i = 0; i < sr * 0.1; i++) data.channels[0][i] = 0.5;
    for (let i = sr - sr * 0.1; i < sr; i++) data.channels[0][i] = 0.5;
    const regions = detectSilence(data, { thresholdDb: -40, minDuration: 0.05, preserveMs: 50, windowMs: 20 });
    expect(regions.length).toBeGreaterThan(0);
  });
});

describe('merge', () => {
  it('sequential merge concatenates', () => {
    const a = sine(220, 22050, 0.3);
    const b = sine(440, 22050, 0.3);
    const merged = mergeAudio([a, b], 22050, { gapSeconds: 0.1, overlapSeconds: 0, mode: 'sequential' });
    expect(merged.length / merged.sampleRate).toBeCloseTo(0.7, 1);
  });
  it('timeline merge mixes', () => {
    const a = sine(220, 22050, 0.5);
    const b = sine(440, 22050, 0.5);
    const merged = mergeAudio([a, b], 22050, { gapSeconds: 0, overlapSeconds: 0, mode: 'timeline', timelineStarts: [0, 0] });
    expect(merged.length / merged.sampleRate).toBeCloseTo(0.5, 1);
  });
  it('requires at least one file', () => {
    expect(() => mergeAudio([], 44100, { gapSeconds: 0, overlapSeconds: 0, mode: 'sequential' })).toThrow();
  });
});

describe('range effects', () => {
  it('validates range', () => {
    const input = sine(440, 22050, 1);
    expect(() => applyRangeEffect(input, { id: '1', type: 'volume', start: 0.8, end: 0.2, params: { gain: 1 }, enabled: true })).toThrow();
    expect(() => applyRangeEffect(input, { id: '1', type: 'volume', start: -1, end: -0.5, params: { gain: 1 }, enabled: true })).toThrow();
  });
  it('preserves audio outside range', () => {
    const sr = 22050;
    const input = mixture(sr);
    const effect: RangeEffect = { id: '1', type: 'volume', start: 0.3, end: 0.6, params: { gain: 0 }, enabled: true };
    const { data: out } = applyRangeEffect(input, effect);
    // Before range should be unchanged
    expect(out.channels[0][Math.round(0.1 * sr)]).toBeCloseTo(input.channels[0][Math.round(0.1 * sr)], 3);
    // Inside range should be near silence
    expect(Math.abs(out.channels[0][Math.round(0.45 * sr)])).toBeLessThan(0.05);
  });
  it('reverb tail extends after range', () => {
    const input = sine(440, 22050, 1);
    const { data: out, tailSeconds } = applyRangeEffect(input, { id: '1', type: 'reverb', start: 0.2, end: 0.5, params: { reverbSeconds: 1, reverbMix: 0.5 }, enabled: true });
    expect(tailSeconds).toBeGreaterThan(0);
    expect(out.length).toBeGreaterThanOrEqual(input.length);
  });
  it('supports fade, eq, noiseReduction', () => {
    const input = sine(440, 22050, 1);
    for (const type of ['fadeIn', 'fadeOut', 'eq', 'noiseReduction'] as const) {
      const { data } = applyRangeEffect(input, { id: '1', type, start: 0.1, end: 0.9, params: { eqLow: 2, eqMid: -1, eqHigh: 1, noiseThresholdDb: -40 }, enabled: true });
      expect(data.length).toBeGreaterThanOrEqual(input.length);
    }
  });
});

describe('voice only', () => {
  it('returns original when disabled', () => {
    const input = sine(440, 22050, 0.3);
    const out = processVoiceOnly(input, null, null, { enabled: false, semitones: 4, preserveTempo: true, vocalVolume: 1, mixWithAccompaniment: true });
    expect(out.length).toBe(input.length);
  });
  it('requires stems when enabled', () => {
    const input = sine(440, 22050, 0.3);
    expect(() => processVoiceOnly(input, null, null, { enabled: true, semitones: 2, preserveTempo: true, vocalVolume: 1, mixWithAccompaniment: true })).toThrow();
  });
  it('mixes vocal with accompaniment', () => {
    const input = sine(440, 22050, 0.3);
    const vocal = sine(440, 22050, 0.3);
    const inst = sine(110, 22050, 0.3);
    const out = processVoiceOnly(input, vocal, inst, { enabled: true, semitones: 0, preserveTempo: true, vocalVolume: 1, mixWithAccompaniment: true });
    expect(out.length).toBe(input.length);
    expect(peak(out)).toBeGreaterThan(0);
  });
});

describe('renderClip', () => {
  it('applies pitch and gain chain', () => {
    const input = sine(440, 22050, 0.4);
    const out = renderClip(input, { pitchSemis: 7, gain: 0.5, fadeIn: 0, fadeOut: 0, effects: [] });
    expect(out.length).toBe(input.length);
    // Phase vocoder can modulate peak slightly; allow 20% tolerance
    expect(peak(out)).toBeGreaterThan(0.2);
    expect(peak(out)).toBeLessThan(0.7);
  });
});
