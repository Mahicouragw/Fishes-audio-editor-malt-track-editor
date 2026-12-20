import { describe, expect, it } from 'vitest';
import { applyAutoPitch, detectPitchYin, detectVoiceKey, VoiceKeyAnalyzer } from './vocalAutomation';
import { AUTO_PITCH_PRESETS, AUTO_APPLY_PRESET_ID, autoPitchPresetPatch } from './automationPresets';
import { audioData } from './dsp';
import type { AudioData, AutoPitchConfig } from '../types';

/**
 * The player's hard rule: auto-pitch must DETECT the key of the voice, and
 * when it cannot, it must say so — never pretend, never guess. These tests
 * pin both halves: real singing in a clear key IS detected, and everything
 * else (noise, chromatic wandering, a too-short snippet) returns `no-key`
 * with an honest reason.
 */

const SR = 22050;

/**
 * A sung note: fundamental + a couple of harmonics + gentle vibrato (~±7 cents).
 * The vibrato is phase-INTEGRATED — modulating the frequency multiplier inside
 * `sin(2π·f·vib·t)` would add a growing chirp term and drift the pitch.
 */
function tone(midi: number, seconds: number, amplitude = 0.4, detuneCents = 0): Float32Array {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const f = 440 * Math.pow(2, (midi - 69) / 12) * Math.pow(2, detuneCents / 1200);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const fInst = f * (1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t));
    phase += (2 * Math.PI * fInst) / SR;
    const env = Math.min(1, i / (0.02 * SR), (n - i) / (0.03 * SR));
    out[i] =
      amplitude * env *
      (Math.sin(phase) + 0.45 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase));
  }
  return out;
}

function melody(midis: number[], secondsEach = 0.38, detuneCents = 0): AudioData {
  const parts = midis.map((m) => tone(m, secondsEach, 0.4, detuneCents));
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

describe('incremental detection — short chunks, never a full song', () => {
  it('a few short chunks fed one at a time find the same key as the whole take', () => {
    const whole = melody([60, 62, 64, 67, 64, 62, 60, 60, 67, 60]);
    const ch = whole.channels[0];
    const analyzer = new VoiceKeyAnalyzer();
    // Three small pieces, like a live buffer arriving — never a full song.
    analyzer.update(audioData([ch.slice(0, Math.floor(ch.length * 0.24))], SR));
    analyzer.update(audioData([ch.slice(Math.floor(ch.length * 0.24), Math.floor(ch.length * 0.62))], SR));
    analyzer.update(audioData([ch.slice(Math.floor(ch.length * 0.62))], SR));
    expect(analyzer.voiced).toBeGreaterThan(1.2);
    const result = analyzer.result();
    expect(result.status).toBe('detected');
    if (result.status === 'detected') expect(result.key).toBe('C');
  });

  it('still refuses honestly before enough singing has arrived', () => {
    const analyzer = new VoiceKeyAnalyzer();
    analyzer.update(melody([60, 64], 0.3));
    const r = analyzer.result();
    expect(r.status).toBe('no-key');
    if (r.status === 'no-key') expect(r.reason).toMatch(/singing|sustained|1\.2s/);
  });
});

/** Average f0 over the middle of a clip (skips attack/decay edges). */
function measureF0(data: AudioData): number {
  const sr = data.sampleRate;
  const ch = data.channels[0];
  const frame = 2048;
  const hop = 512;
  let sum = 0;
  let weight = 0;
  for (let start = Math.floor(ch.length * 0.25); start + frame < ch.length * 0.85; start += hop) {
    const { frequency, confidence } = detectPitchYin(ch.slice(start, start + frame), sr);
    if (frequency > 0 && confidence > 0.6) {
      sum += frequency * confidence;
      weight += confidence;
    }
  }
  return weight > 0 ? sum / weight : 0;
}

function centsBetween(a: number, b: number): number {
  return 1200 * Math.log2(a / b);
}

describe("cents offset — the singer's own center", () => {
  it('karaoke: intro music first, singing in the MIDDLE — finds the singing key', () => {
    // The real karaoke situation the user reported: the take starts with an
    // instrumental intro; the voice enters later. The intro must NOT decide
    // the key — the singing must.
    const analyzer = new VoiceKeyAnalyzer();
    analyzer.update(melody([45, 62, 70, 52, 62, 74], 0.18)); // intro: fast moving chords
    analyzer.update(melody([64, 68, 71, 76, 71, 68], 0.62)); // the singing (E major)
    const result = analyzer.result();
    expect(result.status).toBe('detected');
    if (result.status === 'detected') {
      expect(result.key).toBe('E');
      expect(result.scale).toBe('major');
    }
  });

  it('stable-run gating: noise frames and blips cannot flip the key', () => {
    // C-major singing preceded by non-melodic noise (drums/hiss). The gating
    // must drop the noise and keep C major — no chasing random frames.
    const analyzer = new VoiceKeyAnalyzer();
    analyzer.update(noise(1.6));
    analyzer.update(melody([60, 64, 67, 72, 67, 64], 0.6));
    const result = analyzer.result();
    expect(result.status).toBe('detected');
    if (result.status === 'detected') expect(result.key).toBe('C');
  });

  it('measures a singer who is naturally 25 cents flat', () => {
    const flat = melody([60, 62, 64, 67, 64, 62, 60, 60, 67, 60], 0.38, -25);
    const r = detectVoiceKey(flat);
    expect(r.status).toBe('detected');
    if (r.status === 'detected') {
      expect(r.key).toBe('C');
      expect(r.centsOffset).toBeLessThan(-10);
      expect(r.centsOffset).toBeGreaterThan(-45);
    }
  });

  it('auto-pitch lands on the natural center WITH the offset — and snaps to the grid without it', () => {
    // One sustained C4 sung 25 cents flat.
    const flat = audioData([tone(60, 2, 0.4, -25)], SR);
    const base: AutoPitchConfig = {
      enabled: true,
      key: 'C',
      scale: 'major',
      strength: 100,
      speed: 100,
      retuneSpeedMs: 5,
      humanize: 0,
      preserveFormants: true,
    };
    const snapped = applyAutoPitch(flat, { ...base, centsOffset: 0 });
    const natural = applyAutoPitch(flat, { ...base, centsOffset: -25 });
    const fFlat = measureF0(flat);
    const fSnapped = measureF0(snapped);
    const fNatural = measureF0(natural);
    // Without the offset the singer is pulled UP onto the A440 grid…
    expect(centsBetween(fSnapped, fFlat)).toBeGreaterThan(12);
    // …with the offset, their natural center survives untouched.
    expect(Math.abs(centsBetween(fNatural, fFlat))).toBeLessThan(8);
  });
});

describe('Krumhansl-Schmuckler tonic choice + studio preset set', () => {
  it('relative-minor ambiguity: a melody built on A harmonic minor is reported A minor, not C major', () => {
    // C major and A minor share every white key — only the TONIC profile can
    // tell them apart. This melody leans on A and its leading tone G#.
    const analyzer = new VoiceKeyAnalyzer();
    analyzer.update(melody([57, 60, 64, 69, 68, 64, 60, 57], 0.5));
    analyzer.update(melody([57, 64, 68, 69, 64, 60, 57], 0.5));
    const result = analyzer.result();
    expect(result.status).toBe('detected');
    if (result.status === 'detected') {
      expect(result.key).toBe('A');
      expect(result.scale).toBe('minor');
    }
  });

  it('the four studio presets exist and the auto-applied one preserves formants', () => {
    for (const id of ['natural-warm', 'smooth-retune', 'radio-crisp', 'hall-harmony'] as const) {
      expect(AUTO_PITCH_PRESETS[id]).toBeTruthy();
      expect(AUTO_PITCH_PRESETS[id].label.length).toBeGreaterThan(3);
    }
    expect(AUTO_APPLY_PRESET_ID).toBe('natural-warm');
    const patch = autoPitchPresetPatch();
    expect(patch.preset).toBe('natural-warm');
    expect(patch.preserveFormants).toBe(true);
    expect(patch.strength).toBeGreaterThan(0);
    expect(patch.retuneSpeedMs).toBeGreaterThan(0);
    // Natural Warm is gentle and human — never a hard robotic snap.
    expect(patch.humanize).toBeGreaterThan(50);
  });

  it('studio presets keep the legacy five working (old projects unchanged)', () => {
    for (const id of ['natural', 'soft', 'moderate', 'strong', 'chocolate'] as const) {
      expect(AUTO_PITCH_PRESETS[id].strength).toBeGreaterThan(0);
    }
  });
});
