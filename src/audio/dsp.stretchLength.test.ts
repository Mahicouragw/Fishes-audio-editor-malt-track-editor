/**
 * A tempo-preserving stretch must not drift with length.
 *
 * The synthesis hop used to be rounded to whole samples, so the realised ratio
 * was off by a fixed fraction (0.04% at 1.1x, about 0.1 s on a five-minute clip).
 * A fixed tail is expected; a ratio error is not. The test therefore compares
 * how much output a longer input adds: it must be exactly `factor` per sample.
 */
import { describe, it, expect } from 'vitest';
import { audioData, timeStretch } from './dsp';

const N = 2048;
const HOP = N / 4;

function sine(samples: number, sr = 44100) {
  const x = new Float32Array(samples);
  for (let i = 0; i < samples; i++) x[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / sr);
  return audioData([x], sr);
}

describe('time stretch length', () => {
  it.each([0.9, 1.1])('stretch %s adds exactly factor x input per extra sample', (factor) => {
    // Lengths chosen so that every frame is full: no partial-window tail term.
    const shortLen = N + HOP * 860;
    const longLen = N + HOP * 3440;
    const short = timeStretch(sine(shortLen), factor);
    const long = timeStretch(sine(longLen), factor);
    const addedOutput = long.length - short.length;
    const addedInput = longLen - shortLen;
    expect(Math.abs(addedOutput - addedInput * factor)).toBeLessThanOrEqual(2);
  });
});
