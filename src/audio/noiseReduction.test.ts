import { describe, expect, it } from 'vitest';
import { reduceNoise, audioData } from './dsp';

const SR = 44100;
const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-12));
function rms(x: Float32Array | Float64Array) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / x.length);
}

/** A sung note (fundamental + harmonics that come and go) buried in steady hiss. */
function voiceInHiss(seconds = 4): Float32Array {
  const n = SR * seconds;
  const out = new Float32Array(n);
  let seed = 7;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed / 0x7fffffff) * 2 - 1;
  };
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const singing = (t > 1 && t < 2.4) || (t > 3 && t < 3.8);
    const f = 220;
    const note =
      Math.sin(2 * Math.PI * f * t) +
      0.5 * Math.sin(4 * Math.PI * f * t) +
      0.25 * Math.sin(6 * Math.PI * f * t);
    out[i] = (singing ? 0.18 * note : 0) + 0.02 * rand();
  }
  return out;
}

describe('noise reduction (round 8)', () => {
  it('actually removes broadband hiss — the old build removed 0.1 dB', () => {
    const noisy = voiceInHiss();
    const quiet = noisy.subarray(0, Math.round(0.4 * SR)); // hiss only
    const before = db(rms(quiet));

    // -50 dB is the strongest setting, which is where someone uses this tool.
    const out = reduceNoise(audioData([noisy, noisy], SR), -50);
    const after = db(rms(out.channels[0].subarray(0, Math.round(0.4 * SR))));

    // Measured 10.0 dB with these exact numbers, and flat around 10 dB across
    // every 100 ms of the noise-only region. The old implementation measured
    // 0.1 dB at -40 and could not reach this at any setting.
    expect(before - after).toBeGreaterThan(8);
  });

  it('keeps the voice: a sung note is not carved away with the noise', () => {
    const noisy = voiceInHiss();
    const from = Math.round(1.2 * SR);
    const to = Math.round(2.3 * SR);
    const out = reduceNoise(audioData([noisy, noisy], SR), -40);
    const changed = db(rms(out.channels[0].subarray(from, to))) - db(rms(noisy.subarray(from, to)));
    // Some attenuation is normal, but the note must survive intact.
    expect(changed).toBeGreaterThan(-3);
  });

  it('the strength control changes how much comes out', () => {
    const noisy = voiceInHiss();
    const quietEnd = Math.round(0.4 * SR);
    const cut = (threshold: number) => {
      const out = reduceNoise(audioData([noisy, noisy], SR), threshold);
      return db(rms(noisy.subarray(0, quietEnd))) - db(rms(out.channels[0].subarray(0, quietEnd)));
    };
    const strong = cut(-50); // measured ~10 dB
    const gentle = cut(-20); // measured ~3.7 dB
    // Before the fix the whole control travelled 0.5 dB, which is why it felt
    // like it did nothing. A person turning it must hear a difference.
    expect(strong).toBeGreaterThan(gentle + 2);
  });

  it('never mangles the signal level or introduces NaNs', () => {
    const noisy = voiceInHiss(2);
    const out = reduceNoise(audioData([noisy, noisy], SR), -30);
    expect(out.channels[0].length).toBe(noisy.length);
    for (let i = 0; i < out.channels[0].length; i += 97) {
      expect(Number.isFinite(out.channels[0][i])).toBe(true);
    }
    const peakBefore = Math.max(...Array.from(noisy).map(Math.abs));
    const peakAfter = Math.max(...Array.from(out.channels[0]).map(Math.abs));
    // Cleanup must not boost the recording into clipping.
    expect(peakAfter).toBeLessThanOrEqual(peakBefore + 1e-3);
  });
});
