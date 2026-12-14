import { describe, it, expect } from 'vitest';
import { findMusicBounds, measureEnvelope, removeDcOffset, spliceLoop } from './trimLoop';

const SR = 16000;

/** A tone that starts at `startSec`, runs to `endSec`, then decays. */
function padded(startSec: number, endSec: number, totalSec: number, hz = 220, amp = 0.3): Float32Array {
  const d = new Float32Array(Math.round(totalSec * SR));
  for (let i = 0; i < d.length; i++) {
    const t = i / SR;
    if (t < startSec || t > endSec) continue;
    // 10 ms fade in/out so the tone itself is not a step.
    const ramp = Math.min(1, (t - startSec) / 0.01, (endSec - t) / 0.01);
    d[i] = amp * Math.max(0, ramp) * Math.sin(2 * Math.PI * hz * t);
  }
  return d;
}

describe('findMusicBounds', () => {
  it('finds a tone surrounded by silence', () => {
    const d = padded(1, 3, 5);
    const b = findMusicBounds([d], SR);
    expect(b.leadingSec).toBeGreaterThan(0.95);
    expect(b.leadingSec).toBeLessThan(1.05);
    expect(b.trailingSec).toBeGreaterThan(1.95);
    expect(b.trailingSec).toBeLessThan(2.05);
  });

  it('rejects a short blip before the music starts', () => {
    // The real failure this guards: a 60 ms blip at 0.6 s is louder than the
    // threshold, but the music does not start until 1.1 s. Trimming to the blip
    // would put half a second of near-silence at the head of the loop.
    const d = padded(1.1, 3, 5);
    for (let i = Math.round(0.6 * SR); i < Math.round(0.66 * SR); i++) {
      d[i] += 0.05 * Math.sin((2 * Math.PI * 300 * i) / SR);
    }
    const b = findMusicBounds([d], SR);
    expect(b.leadingSec).toBeGreaterThan(1.05);
  });

  it('reports the whole file when there is no sound at all', () => {
    const d = new Float32Array(SR * 2);
    const b = findMusicBounds([d], SR);
    expect(b.startSample).toBe(0);
    expect(b.endSample).toBe(d.length);
  });

  it('is not fooled by a quiet recording: the threshold is relative', () => {
    const quiet = padded(1, 3, 5, 220, 0.01);
    const loud = padded(1, 3, 5, 220, 0.9);
    const bq = findMusicBounds([quiet], SR);
    const bl = findMusicBounds([loud], SR);
    expect(Math.abs(bq.leadingSec - bl.leadingSec)).toBeLessThan(0.05);
    expect(Math.abs(bq.trailingSec - bl.trailingSec)).toBeLessThan(0.05);
  });

  it('measures an envelope whose peak matches the signal', () => {
    const d = padded(0, 1, 1, 220, 0.5);
    const env = measureEnvelope([d], SR);
    // RMS of a sine at amplitude A is A/sqrt(2).
    expect(env.peakRms).toBeGreaterThan(0.3);
    expect(env.peakRms).toBeLessThan(0.4);
    expect(env.fps).toBeCloseTo(100, 5);
  });
});

describe('spliceLoop', () => {
  it('never returns material outside what it was given, and never pads', () => {
    const d = padded(1, 3, 5);
    const b = findMusicBounds([d], SR);
    const s = spliceLoop([d], b.startSample, b.endSample, SR, 0.01);
    expect(s.length).toBe(s.channels[0].length);
    // Shorter than the raw span, because the fade consumes its part.
    expect(s.length).toBeLessThanOrEqual(b.endSample - b.startSample);
    // The tail must not be zeros: that would be re-introducing silence.
    const tail = s.channels[0].subarray(s.length - 50, s.length);
    let energy = 0;
    for (const v of tail) energy += v * v;
    expect(energy).toBeGreaterThan(0);
  });

  it('makes the ends meet: the seam is no larger than an ordinary step', () => {
    const d = padded(1, 3, 5);
    const b = findMusicBounds([d], SR);
    const s = spliceLoop([d], b.startSample, b.endSample, SR, 0.012);
    const x = s.channels[0];
    const seam = Math.abs(x[0] - x[x.length - 1]);
    let biggest = 0;
    for (let i = 1; i < x.length; i++) biggest = Math.max(biggest, Math.abs(x[i] - x[i - 1]));
    expect(seam).toBeLessThanOrEqual(biggest);
  });

  it('shortens the fade when there is no room after the end', () => {
    const d = padded(0, 1, 1);
    const s = spliceLoop([d], 0, d.length, SR, 0.05);
    // Nothing past the end to fade with; a longer fade would need zero padding.
    expect(s.crossfadeSec).toBe(0);
    expect(s.length).toBe(d.length);
  });

  it('handles every channel independently but keeps the same length', () => {
    const a = padded(1, 3, 5, 220);
    const b = padded(1, 3, 5, 330);
    const s = spliceLoop([a, b], 0, a.length, SR, 0.01);
    expect(s.channels).toHaveLength(2);
    expect(s.channels[0].length).toBe(s.channels[1].length);
  });

  it('is a straight copy when no crossfade is asked for and there is no tail', () => {
    const d = padded(0, 1, 1);
    const s = spliceLoop([d], 0, d.length, SR, 0);
    expect(s.length).toBe(d.length);
    for (let i = 0; i < d.length; i += 101) expect(s.channels[0][i]).toBe(d[i]);
  });
});

describe('removeDcOffset', () => {
  it('removes a constant bias and reports it', () => {
    const d = new Float32Array(SR);
    for (let i = 0; i < d.length; i++) d[i] = 0.25 + 0.1 * Math.sin((2 * Math.PI * 220 * i) / SR);
    const worst = removeDcOffset([d]);
    expect(worst).toBeCloseTo(0.25, 3);
    let sum = 0;
    for (const v of d) sum += v;
    expect(Math.abs(sum / d.length)).toBeLessThan(1e-6);
  });
});
