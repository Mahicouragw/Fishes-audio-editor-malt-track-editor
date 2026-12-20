import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { REALTIME_PITCH_SOURCE } from './realtimePitchWorklet';
import { detectPitchYin, nearestScaleMidi, VoiceKeyAnalyzer } from './vocalAutomation';
import { audioData } from './dsp';
import { scalePitchClasses, LIVE_PITCH_LATENCY_SAMPLES } from './livePitchMonitor';

const SR = 48000;

interface Harness {
  process(x: Float32Array): Float32Array;
  configure(value: Record<string, unknown>): void;
  messages: { type: string; samples?: Float32Array; sampleRate?: number; f0?: number; confidence?: number }[];
  reset(): void;
}

/**
 * Loads the SHIPPED worklet source into a sandbox with the minimum AudioWorklet
 * globals, so the test exercises the same string that goes to the browser.
 */
function loadWorklet(): Harness {
  let registered: {
    process(i: Float32Array[][], o: Float32Array[][]): boolean;
    port: { onmessage: (e: { data: unknown }) => void; postMessage: (m: unknown) => void };
  } | null = null;
  const messages: Harness['messages'] = [];
  const sandbox = {
    AudioWorkletProcessor: class {
      port = {
        onmessage: (_e: { data: unknown }) => {},
        postMessage: (m: unknown) => {
          messages.push(m as Harness['messages'][number]);
        },
      };
    },
    sampleRate: SR,
    registerProcessor: (_name: string, cls: unknown) => {
      registered = new (cls as new () => typeof registered)();
    },
    Float32Array,
    Math,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(REALTIME_PITCH_SOURCE, sandbox);
  if (!registered) throw new Error('pitch worklet did not register a processor');
  const proc = registered as unknown as {
    process(i: Float32Array[][], o: Float32Array[][]): boolean;
    port: { onmessage: (e: { data: unknown }) => void; postMessage: (m: unknown) => void };
  };
  return {
    messages,
    process(x: Float32Array) {
      const out = new Float32Array(x.length);
      proc.process([[x]], [[out]]);
      return out;
    },
    configure(value: Record<string, unknown>) {
      proc.port.onmessage({ data: { type: 'configure', value } });
    },
    reset() {
      proc.port.onmessage({ data: { type: 'reset' } });
    },
  };
}

/** A steady sung tone: fundamental + harmonics, phase-integrated so the pitch never drifts. */
function sine(f: number, seconds: number, amplitude = 0.4, sr = SR): Float32Array {
  const n = Math.round(seconds * sr);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    phase += (2 * Math.PI * f) / sr;
    out[i] = amplitude * (Math.sin(phase) + 0.45 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase));
  }
  return out;
}

function concat(parts: Float32Array[]): Float32Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function feed(h: Harness, x: Float32Array, block = 128): Float32Array {
  const out = new Float32Array(x.length);
  for (let off = 0; off < x.length; off += block) {
    const n = Math.min(block, x.length - off);
    const y = h.process(x.subarray(off, off + n));
    out.set(y, off);
  }
  return out;
}

function measureF0(y: Float32Array, fromSeconds = 0.35): number {
  const from = Math.round(fromSeconds * SR);
  const frame = y.subarray(from, Math.min(y.length, from + 16384));
  return detectPitchYin(frame, SR).frequency;
}

describe('real-time auto-pitch worklet (BandLab-style live monitoring)', () => {
  it('shifts the voice to the target pitch accurately (220 -> 275 Hz)', () => {
    const h = loadWorklet();
    h.configure({ intensity: 1, manualMode: true, manualRatio: 275 / 220, glideMs: 40 });
    const y = feed(h, sine(220, 1.2));
    const f = measureF0(y);
    expect(f).toBeGreaterThan(275 * 0.97);
    expect(f).toBeLessThan(275 * 1.03);
  });

  it('intensity 0 is exactly the dry voice — 0% means NO effect at all', () => {
    const h = loadWorklet();
    h.configure({ intensity: 0, manualMode: true, manualRatio: 1.25 });
    const x = sine(220, 0.8);
    const y = feed(h, x);
    let maxDiff = 0;
    for (let i = 0; i < x.length; i++) maxDiff = Math.max(maxDiff, Math.abs(x[i] - y[i]));
    expect(maxDiff).toBeLessThan(1e-6);
  });

  it('auto mode snaps to the scale — 150 Hz (D) toward E major lands on the E-major grid', () => {
    const h = loadWorklet();
    const pitchClasses = [4, 6, 8, 9, 11, 1, 3]; // E major
    h.configure({ intensity: 1, pitchClasses, centsOffset: 0, glideMs: 40 });
    const y = feed(h, sine(150, 1.2));
    const midi = 69 + 12 * Math.log2(150 / 440);
    const targetMidi = nearestScaleMidi(midi, 'E', 'major');
    const expected = 150 * Math.pow(2, (targetMidi - midi) / 12);
    const f = measureF0(y);
    expect(f).toBeGreaterThan(expected * 0.97);
    expect(f).toBeLessThan(expected * 1.03);
  });

  it('a voice already IN the key is left alone', () => {
    const h = loadWorklet();
    h.configure({ intensity: 1, pitchClasses: [4, 6, 8, 9, 11, 1, 3], glideMs: 40 });
    const y = feed(h, sine(220, 1.0)); // A3 = midi 57, in E major
    const f = measureF0(y);
    expect(f).toBeGreaterThan(220 * 0.97);
    expect(f).toBeLessThan(220 * 1.03);
  });

  it('keeps the stream 1:1 with no NaN, and survives noise (unvoiced path)', () => {
    const h = loadWorklet();
    h.configure({ intensity: 1, manualMode: true, manualRatio: 1.12 });
    const n = Math.round(1.5 * SR);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = (Math.random() * 2 - 1) * 0.25;
    const y = feed(h, x);
    expect(y.length).toBe(x.length);
    let hasNan = false;
    let peak = 0;
    for (let i = 0; i < y.length; i++) {
      if (Number.isNaN(y[i])) hasNan = true;
      peak = Math.max(peak, Math.abs(y[i]));
    }
    expect(hasNan).toBe(false);
    expect(peak).toBeLessThan(1.5);
  });

  it('intensity ramps and ratio changes never click (smooth sample-to-sample)', () => {
    const h = loadWorklet();
    h.configure({ intensity: 0, manualMode: true, manualRatio: 1, glideMs: 60 });
    const part1 = sine(220, 0.4);
    const y1 = feed(h, part1);
    h.configure({ intensity: 1, manualRatio: 1.125 });
    const y2 = feed(h, sine(220, 0.6));
    const y = concat([y1, y2]);
    let maxStep = 0;
    for (let i = 1; i < y.length; i++) maxStep = Math.max(maxStep, Math.abs(y[i] - y[i - 1]));
    // A220 Hz sine at 0.4 amplitude moves ~0.012 per sample; a click would jump far more.
    expect(maxStep).toBeLessThan(0.1);
  });

  it('posts analysis chunks that carry the pitch of the singing', () => {
    const h = loadWorklet();
    h.configure({ intensity: 1, manualMode: true, manualRatio: 1 });
    feed(h, sine(220, 1.5));
    const withSamples = h.messages.filter((m) => m.type === 'analysis' && m.samples);
    expect(withSamples.length).toBeGreaterThan(2);
    const last = withSamples[withSamples.length - 1];
    expect(last.sampleRate).toBe(SR);
    expect(last.samples!.length).toBeGreaterThan(1000);
    expect(last.f0!).toBeGreaterThan(215);
    expect(last.f0!).toBeLessThan(225);
  });

  it('the posted chunk stream is enough for the full key analyzer to find the key', () => {
    // E-major melody, fed through the live worklet; only the posted analysis
    // chunks go to the key analyzer — exactly the production signal path.
    const h = loadWorklet();
    h.configure({ intensity: 1, manualMode: true, manualRatio: 1 });
    const notes = [64, 68, 71, 76, 71, 68]; // E G# B E B G#
    const mel = concat(notes.map((m) => sine(440 * Math.pow(2, (m - 69) / 12), 0.62, 0.4)));
    feed(h, mel);
    const analyzer = new VoiceKeyAnalyzer();
    for (const m of h.messages) {
      if (m.type === 'analysis' && m.samples) analyzer.update(audioData([m.samples], SR));
    }
    const result = analyzer.result();
    expect(result.status).toBe('detected');
    if (result.status === 'detected') {
      expect(result.key).toBe('E');
      expect(result.scale).toBe('major');
    }
  });

  it('reset keeps the configured key and intensity', () => {
    const h = loadWorklet();
    h.configure({ intensity: 1, manualMode: true, manualRatio: 1.25, glideMs: 30 });
    feed(h, sine(220, 0.5));
    h.reset();
    const y = feed(h, sine(220, 1.0));
    const f = measureF0(y);
    expect(f).toBeGreaterThan(275 * 0.95);
    expect(f).toBeLessThan(275 * 1.05);
  });
});

describe('live auto-pitch key mapping', () => {
  it('maps keys and scales to the right pitch classes (E major, A minor)', () => {
    expect(scalePitchClasses('E', 'major')).toEqual([4, 6, 8, 9, 11, 1, 3]);
    expect(scalePitchClasses('A', 'minor')).toEqual([9, 11, 0, 2, 4, 5, 7]);
  });

  it('chromatic means no snapping — every pitch class is allowed', () => {
    expect(scalePitchClasses('C', 'chromatic')).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('reports an honest fixed latency inside the 10-20 ms budget (never claims zero)', () => {
    expect(LIVE_PITCH_LATENCY_SAMPLES).toBeGreaterThan(500);
    expect(LIVE_PITCH_LATENCY_SAMPLES / 48000).toBeLessThan(0.02);
    expect(LIVE_PITCH_LATENCY_SAMPLES / 44100).toBeLessThan(0.023);
  });
});

describe('real-time auto-pitch quality hardening', () => {
  it('humanize keeps the singer’s natural center — a sustained 30-cent-flat voice stays flat', () => {
    const h = loadWorklet();
    const pitchClasses = [4, 6, 8, 9, 11, 1, 3]; // E major
    h.configure({ intensity: 1, pitchClasses, glideMs: 40, humanize: 1 });
    const y = feed(h, sine(150, 1.6)); // ~0.6 semitone off the grid, sustained
    const f = measureF0(y, 1.0); // measured AFTER the drift curve has settled
    // With humanize=1 the slow center is preserved: the voice stays ~150 Hz.
    expect(f).toBeGreaterThan(150 * 0.96);
    expect(f).toBeLessThan(150 * 1.04);
  });

  it('humanize 0 snaps the same note fully onto the scale grid', () => {
    const h = loadWorklet();
    const pitchClasses = [4, 6, 8, 9, 11, 1, 3];
    h.configure({ intensity: 1, pitchClasses, glideMs: 40, humanize: 0 });
    const y = feed(h, sine(150, 1.6));
    const midi = 69 + 12 * Math.log2(150 / 440);
    const targetMidi = nearestScaleMidi(midi, 'E', 'major');
    const expected = 150 * Math.pow(2, (targetMidi - midi) / 12);
    const f = measureF0(y, 1.0);
    expect(f).toBeGreaterThan(expected * 0.97);
    expect(f).toBeLessThan(expected * 1.03);
  });

  it('never stutters to silence when the voice changes register mid-stream', () => {
    const h = loadWorklet();
    h.configure({ intensity: 1, manualMode: true, manualRatio: 1.1, glideMs: 60 });
    const x = concat([sine(220, 0.8), sine(110, 0.8), sine(330, 0.8)]);
    const y = feed(h, x);
    // After the warmup there must be NO window of silence — the voice flows.
    for (let w = 2048; w < y.length - 1024; w += 1024) {
      let energy = 0;
      for (let i = w; i < w + 1024; i++) energy += y[i] * y[i];
      const rms = Math.sqrt(energy / 1024);
      expect(rms).toBeGreaterThan(0.01);
    }
  });
});
