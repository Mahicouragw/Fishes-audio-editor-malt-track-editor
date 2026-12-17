import { describe, expect, it } from 'vitest';
import { detectVoiceKey } from './vocalAutomation';
import { AUTO_PITCH_PRESETS } from './automationPresets';
import { audioData } from './dsp';
import type { AudioData } from '../types';

/**
 * The player's hard rule: auto-pitch must DETECT the key of the voice, and
 * when it cannot, it must say so — never pretend, never guess. These tests
 * pin both halves: real singing in a clear key IS detected, and everything
 * else (noise, chromatic wandering, a too-short snippet) returns `no-key`
 * with an honest reason.
 */

const SR = 22050;

/** A sung note: fundamental + a couple of harmonics + gentle vibrato. */
function tone(midi: number, seconds: number, amplitude = 0.4): Float32Array {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t); // ~±7 cents vibrato
    const env = Math.min(1, i / (0.02 * SR), (n - i) / (0.03 * SR));
    out[i] =
      amplitude * env *
      (Math.sin(2 * Math.PI * f * vib * t) +
        0.45 * Math.sin(2 * Math.PI * 2 * f * vib * t) +
        0.2 * Math.sin(2 * Math.PI * 3 * f * vib * t));
  }
  return out;
}

function melody(midis: number[], secondsEach = 0.38): AudioData {
  const parts = midis.map((m) => tone(m, secondsEach));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const joined = new Float32Array(total);
  let off = 0;
  for (const p of parts) {
    joined.set(p, off);
    off += p.length;
  }
  return audioData([joined], SR);
}

function noise(seconds: number): AudioData {
  const n = Math.round(seconds * SR);
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) ch[i] = (Math.random() * 2 - 1) * 0.25;
  return audioData([ch], SR);
}

describe('key detection of the singer\'s voice', () => {
  it('detects C major when the voice sings in C', () => {
    // C major material, tonic-heavy, ending on C.
    const result = detectVoiceKey(melody([60, 62, 64, 67, 64, 62, 60, 60, 67, 60]));
    expect(result.status).toBe('detected');
    if (result.status === 'detected') {
      expect(result.key).toBe('C');
      expect(result.scale).toBe('major');
      expect(result.confidence).toBeGreaterThan(0.4);
      expect(result.voicedSeconds).toBeGreaterThan(1.2);
    }
  });

  it('detects A minor when the voice sings in A minor', () => {
    // A minor material: tonic A, minor third C, sixth F, second B.
    const result = detectVoiceKey(melody([57, 59, 60, 64, 65, 64, 60, 57, 57]));
    expect(result.status).toBe('detected');
    if (result.status === 'detected') {
      expect(result.key).toBe('A');
      expect(result.scale).toBe('minor');
    }
  });

  it('REFUSES to claim a key from noise — no pretending', () => {
    const result = detectVoiceKey(noise(4));
    expect(result.status).toBe('no-key');
    if (result.status === 'no-key') {
      expect(result.reason.length).toBeGreaterThan(10);
    }
  });

  it('REFUSES when the singing wanders across every key (chromatic run)', () => {
    const result = detectVoiceKey(melody([60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71], 0.3));
    expect(result.status).toBe('no-key');
    if (result.status === 'no-key') {
      expect(result.reason).toMatch(/wander|key/i);
    }
  });

  it('REFUSES a snippet that is too short to prove a key', () => {
    const result = detectVoiceKey(melody([60, 64], 0.3));
    expect(result.status).toBe('no-key');
    if (result.status === 'no-key') {
      expect(result.reason).toMatch(/singing|sustained|1\.2s/);
    }
  });

  it('can be fed several clips (a whole track) and still finds the key', () => {
    const result = detectVoiceKey([
      melody([60, 64, 67]),
      melody([62, 64, 60, 60]),
      melody([67, 60]),
    ]);
    expect(result.status).toBe('detected');
    if (result.status === 'detected') expect(result.key).toBe('C');
  });
});

describe('auto-pitch presets the player asked for', () => {
  it('has Natural, Moderate, Strong and Chocolate', () => {
    expect(AUTO_PITCH_PRESETS.natural).toBeTruthy();
    expect(AUTO_PITCH_PRESETS.moderate).toBeTruthy();
    expect(AUTO_PITCH_PRESETS.strong).toBeTruthy();
    expect(AUTO_PITCH_PRESETS.chocolate).toBeTruthy();
  });

  it('Chocolate is strong but velvety — tuned fully in key, yet it glides there', () => {
    const choco = AUTO_PITCH_PRESETS.chocolate;
    const moderate = AUTO_PITCH_PRESETS.moderate;
    const strong = AUTO_PITCH_PRESETS.strong;
    // Intensity between Moderate and Strong...
    expect(choco.strength).toBeGreaterThan(moderate.strength);
    expect(choco.strength).toBeLessThan(strong.strength);
    // ...but it keeps the human: slower glide and more vibrato survival than Strong.
    expect(choco.retuneSpeedMs).toBeGreaterThan(strong.retuneSpeedMs);
    expect(choco.humanize).toBeGreaterThan(strong.humanize);
  });
});
