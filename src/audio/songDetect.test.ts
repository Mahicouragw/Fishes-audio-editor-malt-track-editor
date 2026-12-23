import { describe, it, expect } from 'vitest';
import { estimateBpm, detectSongKey, makeTestSignal } from './songDetect';

/** A click every beat — the cleanest possible tempo signal. */
function clickTrack(bpm: number, seconds = 8, sr = 44100) {
  const beat = 60 / bpm;
  return makeTestSignal(seconds, sr, (t) => {
    const phase = t % beat;
    // 5ms click with a little body so the envelope tracker sees it.
    return phase < 0.005 ? Math.sin(2 * Math.PI * 1000 * phase) * Math.exp(-phase * 300) : 0;
  });
}

/** Sustained triads following a progression — a clear chroma signal. */
function progression(
  roots: number[][],
  chordSeconds: number,
  seconds: number,
  sr = 44100,
) {
  return makeTestSignal(seconds, sr, (t) => {
    const idx = Math.floor(t / chordSeconds) % roots.length;
    const chord = roots[idx];
    const local = t % chordSeconds;
    // Soft attack/decay so chords blur together like a song.
    const env = Math.min(1, local * 20) * Math.exp(-local * 0.8);
    let s = 0;
    for (const midi of chord) {
      const f = 440 * Math.pow(2, (midi - 69) / 12);
      s += Math.sin(2 * Math.PI * f * t) * 0.3;
    }
    return s * env;
  });
}

describe('estimateBpm — honest tempo detection', () => {
  it('finds 120 BPM in a 120 BPM click track', () => {
    const est = estimateBpm(clickTrack(120));
    expect(est).not.toBeNull();
    expect(Math.abs(est!.bpm - 120)).toBeLessThanOrEqual(2);
    expect(est!.confidence).toBeGreaterThan(0);
  });

  it('finds 92 BPM in a 92 BPM click track', () => {
    const est = estimateBpm(clickTrack(92));
    expect(est).not.toBeNull();
    expect(Math.abs(est!.bpm - 92)).toBeLessThanOrEqual(2);
  });

  it('finds 150 BPM in a 150 BPM click track', () => {
    const est = estimateBpm(clickTrack(150));
    expect(est).not.toBeNull();
    expect(Math.abs(est!.bpm - 150)).toBeLessThanOrEqual(3);
  });

  it('returns null for silence — never invents a tempo', () => {
    expect(estimateBpm(makeTestSignal(6, 44100, () => 0))).toBeNull();
  });

  it('returns null when the audio is too short to measure', () => {
    expect(estimateBpm(makeTestSignal(0.4, 44100, () => 0.5))).toBeNull();
  });
});

describe('detectSongKey — honest key + scale detection for whole songs', () => {
  // C major: C-E-G, F-A-C, G-B-D (I-IV-V in C, mid register).
  const cMajor = progression(
    [[60, 64, 67], [65, 69, 72], [67, 71, 74]],
    1.2,
    9,
  );

  // A minor: A-C-E, D-F-A, E-G-B (i-iv-v in A minor).
  const aMinor = progression(
    [[57, 60, 64], [62, 65, 69], [64, 67, 71]],
    1.2,
    9,
  );

  it('detects C major in a C-major progression', () => {
    const est = detectSongKey(cMajor);
    expect(est).not.toBeNull();
    expect(est!.key).toBe('C');
    expect(est!.scale).toBe('major');
  });

  it('detects A minor in an A-minor progression', () => {
    const est = detectSongKey(aMinor);
    expect(est).not.toBeNull();
    expect(est!.key).toBe('A');
    expect(est!.scale).toBe('minor');
  });

  it('returns null for silence — never guesses a key', () => {
    expect(detectSongKey(makeTestSignal(6, 44100, () => 0))).toBeNull();
  });

  it('returns null for audio too short to analyse', () => {
    expect(detectSongKey(makeTestSignal(0.5, 44100, () => 0.4))).toBeNull();
  });
});
