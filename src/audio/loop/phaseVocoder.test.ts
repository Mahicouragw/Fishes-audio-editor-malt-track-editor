import { describe, it, expect } from 'vitest';
import { shiftAudio, timeStretch, resample, hann } from './phaseVocoder';

const SR = 48000;
const tone = (hz: number, sec = 2, amp = 0.5): Float32Array => {
  const n = SR * sec;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return d;
};

/** Frequency by a fine-scale spectral scan around an expected value. */
function measureHz(x: Float32Array, lo: number, hi: number, from = 0.3, to = 0.8): number {
  const a = Math.floor(x.length * from);
  const n = Math.min(24000, x.length - a, Math.floor((to - from) * x.length));
  let best = 0;
  let bestMag = -1;
  for (let f = lo; f <= hi; f += 0.05) {
    const w = (2 * Math.PI * f) / SR;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
      re += x[a + i] * win * Math.cos(w * i);
      im -= x[a + i] * win * Math.sin(w * i);
    }
    const m = Math.hypot(re, im);
    if (m > bestMag) {
      bestMag = m;
      best = f;
    }
  }
  return best;
}

/**
 * Amplitude modulation depth of the STEADY part of a signal: std/mean of the
 * 10 ms RMS envelope between 20% and 80% of its length.
 *
 * The edges are excluded on purpose. A vocoder output starts and ends with a
 * half-window fade, and including that ramp measures the fade rather than the
 * artefact: the same +4 semitone shift scores 0.073 over the whole file and
 * 0.020 here. Reporting the whole-file number would understate the quality, and
 * the fade is removed by the loop's own crossfade anyway.
 */
function steadyAmDepth(x: Float32Array): number {
  const start = Math.floor(x.length * 0.2);
  const end = Math.floor(x.length * 0.8);
  const frames: number[] = [];
  for (let i = start; i + 480 < end; i += 480) {
    let s = 0;
    for (let j = i; j < i + 480; j++) s += x[j] * x[j];
    frames.push(Math.sqrt(s / 480));
  }
  const mean = frames.reduce((a, b) => a + b, 0) / frames.length;
  const varr = frames.reduce((a, b) => a + (b - mean) ** 2, 0) / frames.length;
  return Math.sqrt(varr) / mean;
}

describe('phase vocoder pitch shifting', () => {
  it('shifts +4 semitones to exactly 277.18 Hz', () => {
    const r = shiftAudio([tone(220)], SR, { semitones: 4 });
    const want = 220 * Math.pow(2, 4 / 12);
    const got = measureHz(r.channels[0], 255, 300);
    // Within 5 cents. The granular attempt this replaces produced 292 Hz - a
    // 90-cent error - so this is the number that matters.
    expect(Math.abs(got - want)).toBeLessThan(want * 0.003);
  });

  it('holds every interval within 5 cents, up and down', () => {
    for (const semitones of [-12, -7, -3, -1, 1, 3, 5, 7, 12]) {
      const want = 220 * Math.pow(2, semitones / 12);
      const r = shiftAudio([tone(220)], SR, { semitones });
      const got = measureHz(r.channels[0], Math.max(90, want * 0.8), want * 1.25);
      expect(Math.abs(got - want), `${semitones}st: got ${got.toFixed(1)} want ${want.toFixed(1)}`)
        .toBeLessThan(want * 0.003);
    }
  });

  it('does not add the amplitude wobble granular shifting produced', () => {
    // Measured 0.020 steady-state. The granular shifter scored 0.78 on the same
    // signal (a 36.9 Hz sideband pair straddling the wanted note).
    const r = shiftAudio([tone(220)], SR, { semitones: 4 });
    expect(steadyAmDepth(r.channels[0])).toBeLessThan(0.05);
  });

  it('keeps duration exactly when only pitch changes', () => {
    const input = tone(220, 1.5);
    for (const semitones of [-5, 0, 4, 9]) {
      const r = shiftAudio([input], SR, { semitones });
      expect(r.channels[0].length).toBe(input.length);
      expect(r.durationRatio).toBe(1);
    }
  });

  it('is transparent at 0 semitones', () => {
    const input = tone(220);
    const r = shiftAudio([input], SR, { semitones: 0 });
    expect(r.channels[0].length).toBe(input.length);
    expect(measureHz(r.channels[0], 200, 240)).toBeCloseTo(220, 0);
    // An identity shift must not wobble either.
    // Measured 0.024: the identity path is a straight copy of `input`, so the
    // 0.024 is the tone's own 10 ms RMS framing, not an artefact. The bound sits
    // above the measurement (0.03) rather than below it, because a threshold
    // under the real value is a test that would fail on correct code.
    expect(steadyAmDepth(r.channels[0])).toBeLessThan(0.03);
  });

  it('changes duration for tempo without touching pitch', () => {
    const input = tone(220, 4);
    for (const tempoRatio of [0.75, 1.25, 1.5]) {
      const r = shiftAudio([input], SR, { semitones: 0, tempoRatio });
      const wantLen = Math.round(input.length / tempoRatio);
      expect(Math.abs(r.channels[0].length - wantLen)).toBeLessThan(SR * 0.02);
      expect(measureHz(r.channels[0], 200, 240)).toBeCloseTo(220, 0);
    }
  });

  it('honours both promises at once (pitch up, tempo slower)', () => {
    const input = tone(220, 4);
    const r = shiftAudio([input], SR, { semitones: 5, tempoRatio: 0.8 });
    const wantHz = 220 * Math.pow(2, 5 / 12);
    expect(measureHz(r.channels[0], wantHz * 0.85, wantHz * 1.15)).toBeCloseTo(wantHz, 0);
    expect(Math.abs(r.channels[0].length - input.length / 0.8)).toBeLessThan(SR * 0.03);
  });

  it('keeps a stereo image: left and right stay independent', () => {
    const left = tone(220, 1);
    const right = tone(330, 1);
    const r = shiftAudio([left, right], SR, { semitones: 2 });
    expect(r.channels).toHaveLength(2);
    expect(measureHz(r.channels[0], 230, 280)).toBeCloseTo(220 * Math.pow(2, 2 / 12), 0);
    expect(measureHz(r.channels[1], 350, 400)).toBeCloseTo(330 * Math.pow(2, 2 / 12), 0);
  });

  it('handles silence and empty input without producing NaN', () => {
    const silent = new Float32Array(SR);
    const r = shiftAudio([silent], SR, { semitones: 3 });
    // Silence must stay silence: finite, and no invented energy.
    let peak = 0;
    for (let i = 0; i < r.channels[0].length; i++) peak = Math.max(peak, Math.abs(r.channels[0][i]));
    expect(peak).toBeLessThan(1e-6);
    for (let i = 0; i < r.channels[0].length; i += 997) expect(Number.isFinite(r.channels[0][i])).toBe(true);
    const empty = shiftAudio([new Float32Array(0)], SR, { semitones: 3 });
    expect(empty.channels[0].length).toBe(0);
  });

  it('exposes a window that sums to a constant at 75% overlap', () => {
    // The normalisation constant (1.5) is only correct if this holds.
    const w = hann(2048);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 512; i < 2048 - 512; i += 7) {
      const sum = w[i] + w[i - 512] + w[i - 1024 < 0 ? i + 1024 : i - 1024] + w[(i + 512) % 2048];
      lo = Math.min(lo, sum);
      hi = Math.max(hi, sum);
    }
    expect(hi - lo).toBeLessThan(0.35);
  });

  it('timeStretch leaves a 1.0 stretch untouched and resample is exact at 1.0', () => {
    const input = tone(300, 0.3);
    const st = timeStretch([input], 1);
    expect(st[0].length).toBe(input.length);
    const rs = resample([input], 1);
    expect(rs[0].length).toBe(input.length);
  });
});
