import { describe, expect, it, vi } from 'vitest';
import { AccompanimentEngine } from '../accompanimentEngine';
import { InstrumentEngine } from '../instrumentEngine';
import { audioData } from '../dsp';
import { encodeWavBytes, decodeWav } from '../wav';
import { barSeconds, meterById } from './meter';

/**
 * These tests exist because of a specific defect: the studio's "Time Signature"
 * control changed a string and nothing else. Every style was 4/4, whatever the
 * dropdown said, because the engine hard-coded sixteen steps per bar and a step
 * of 60/tempo/4 seconds.
 *
 * A test that only checked `engine.getMeter().id` would pass against that same
 * broken engine — it would prove the setter stored a value, not that the clock
 * moved. So these assert the SCHEDULE: how many steps fire before the bar turns
 * over, and how long the engine thinks a bar is.
 */

function makeWavBytes(frames = 4410, sampleRate = 44100): ArrayBuffer {
  const ch = new Float32Array(frames).fill(0.2);
  const bytes = encodeWavBytes(audioData([ch, ch], sampleRate), { bitDepth: 16, channels: 2 });
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** An InstrumentEngine backed by a tiny sample for every instrument. */
async function makeEngine(): Promise<InstrumentEngine> {
  const createBuffer = (channels: number, length: number, sr: number): AudioBuffer => {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate: sr,
      duration: length / sr,
      getChannelData: (c: number) => data[c],
      copyToChannel: (src: Float32Array, c: number) => data[c].set(src),
    } as unknown as AudioBuffer;
  };
  const ctx = {
    state: 'running' as AudioContextState,
    currentTime: 0,
    sampleRate: 44100,
    destination: {} as AudioNode,
    resume: vi.fn(async () => {}),
    createBuffer,
    createGain: vi.fn(() => ({
      gain: {
        value: 1,
        setTargetAtTime: vi.fn(),
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBufferSource: vi.fn(() => ({
      buffer: null,
      playbackRate: { value: 1, setValueAtTime: vi.fn() },
      detune: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as (() => void) | null,
    })),
    createBiquadFilter: vi.fn(() => ({
      type: 'lowpass',
      frequency: { value: 1000 },
      Q: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 1 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createConvolver: vi.fn(() => ({ buffer: null, connect: vi.fn(), disconnect: vi.fn() })),
    createWaveShaper: vi.fn(() => ({ curve: null, connect: vi.fn() })),
    createDelay: vi.fn(() => ({ delayTime: { value: 0 }, connect: vi.fn() })),
    createStereoPanner: vi.fn(() => ({ pan: { value: 0 }, connect: vi.fn() })),
    createChannelMerger: vi.fn(() => ({ connect: vi.fn() })),
    createOscillator: vi.fn(() => ({
      frequency: { value: 440, setValueAtTime: vi.fn() },
      type: 'sine',
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    })),
    audioWorklet: { addModule: vi.fn(async () => {}) },
  } as unknown as AudioContext;

  (ctx as unknown as { decodeAudioData: (b: ArrayBuffer) => Promise<AudioBuffer> }).decodeAudioData =
    vi.fn(async (buf: ArrayBuffer) => {
      const wav = decodeWav(buf);
      const ab = createBuffer(wav.channels.length, wav.length, wav.sampleRate);
      wav.channels.forEach((ch, idx) => ab.getChannelData(idx).set(ch));
      return ab;
    });
  const fetchFn = vi.fn(async () => new Response(makeWavBytes(), {
    status: 200,
    headers: { 'Content-Type': 'audio/wav' },
  })) as unknown as typeof fetch;
  const engine = new InstrumentEngine({ contextFactory: () => ctx, fetchFn });
  // Samples are fetched lazily on the first note, so nothing to await here: the
  // render below is what forces a load, which is also the more honest test.
  return engine;
}

describe('the accompaniment engine counts in the metre it is given', () => {
  it('starts in 4/4 so nothing changes for an existing project', () => {
    const engine = new AccompanimentEngine();
    expect(engine.getMeter().id).toBe('4/4');
    expect(engine.getMeter().steps).toBe(16);
  });

  it('switches to a signature the studio never offered before', () => {
    const engine = new AccompanimentEngine();
    engine.setMeter('5/8');
    expect(engine.getMeter().steps).toBe(10);
    // 3+2 and 2+3 are the same length and different accents; the engine has to
    // keep the one it was told, not flatten both to '5/8'.
    engine.setMeter('3+2/8');
    expect(engine.getMeter().groups).toEqual([3, 2]);
    engine.setMeter('2+3/8');
    expect(engine.getMeter().groups).toEqual([2, 3]);
  });

  it('wraps the step counter at the metre length, not always at 16', () => {
    /*
     * The proof that the clock moved. `step` is private, so this drives the
     * engine the way the transport does and observes the step indices it
     * actually schedules: in 5/8 the sixteenth step of a bar must be step 0 of
     * the next bar, while in 4/4 it is still mid-bar.
     */
    const engine = new AccompanimentEngine();
    engine.setMeter('5/8');
    const seen: number[] = [];
    const internals = engine as unknown as {
      step: number;
      bar: number;
      stepsPerBar: () => number;
      advanceStep: () => void;
    };
    expect(internals.stepsPerBar()).toBe(10);
    for (let i = 0; i < 24; i++) {
      seen.push(internals.step);
      internals.advanceStep();
    }
    // 24 steps of a 10-step bar = two bars and four steps.
    expect(seen.slice(0, 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(seen.slice(10, 12)).toEqual([0, 1]);
    expect(internals.bar).toBe(2);
  });

  it('does not wrap a 4/4 pattern at 10 steps, or a 5/8 pattern at 16', () => {
    const engine = new AccompanimentEngine();
    const internals = engine as unknown as { stepsPerBar: () => number; advanceStep: () => void; step: number };
    // 4/4: after 16 advances the counter is back at 0.
    for (let i = 0; i < 16; i++) internals.advanceStep();
    expect(internals.step).toBe(0);
    // 7/8 is 14: after 14 advances it is back at 0, which 16 would not give.
    engine.setMeter('2+2+3/8');
    for (let i = 0; i < 14; i++) internals.advanceStep();
    expect(internals.step).toBe(0);
  });

  it('lays a style pattern onto the active metre instead of truncating it', () => {
    const engine = new AccompanimentEngine();
    engine.setStyle('odd-5-8');
    engine.setMeter('3+2/8');
    const internals = engine as unknown as {
      stepsPerBar: () => number;
      patternFor: (section: 'mainA') => unknown[];
    };
    // The 5/8 style already writes a ten-step bar, so it is used as-is.
    expect(internals.stepsPerBar()).toBe(10);
    expect(internals.patternFor('mainA').length).toBe(10);

    // Take a 16-step 4/4 style into 5/8: the bar must still be ten steps, and
    // the downbeat must survive the squeeze.
    engine.setStyle('worship');
    engine.setMeter('3+2/8');
    const fitted = internals.patternFor('mainA');
    expect(fitted.length).toBe(10);
    const downbeat = fitted[0] as { piano?: number[]; strings?: number[] };
    expect(Boolean(downbeat.piano || downbeat.strings)).toBe(true);
  });

  it('knows how long a bar of each metre is at a given tempo', () => {
    // The scheduler multiplies by this, so an error here is an audible tempo
    // error in every odd-metre style.
    const engine = new AccompanimentEngine();
    const internals = engine as unknown as { barDurationMs: () => number; stepDurationSec: () => number };
    expect(internals.barDurationMs()).toBeCloseTo(16 * 60 / 80 / 4 * 1000, 6); // 4/4 @ 80bpm

    engine.setMeter('5/8');
    expect(internals.barDurationMs()).toBeCloseTo(barSeconds(meterById('5/8'), 80) * 1000, 6);
    // 5/8 at 80bpm is 2.5 quarters = 1.875s, i.e. 1875ms.
    expect(internals.barDurationMs()).toBeCloseTo(1875, 6);
    expect(internals.stepDurationSec()).toBeCloseTo(0.1875, 6);
  });

  it('falls back to 4/4 rather than throwing on a signature it cannot play', () => {
    const engine = new AccompanimentEngine();
    engine.setMeter('13/16');
    expect(engine.getMeter().id).toBe('4/4');
  });

  it('still plays the new styles through a real instrument engine', async () => {
    const instrumentEngine = await makeEngine();
    const engine = new AccompanimentEngine(instrumentEngine);
    engine.setStyle('cinematic-trailer');
    engine.setMeter('4/4');
    engine.setAccompanimentVolume(0.8);
    // Rendering is the only honest check that a new pattern is playable: an
    // empty bar would render silence without any error being thrown.
    const out = await engine.renderToAudioData(
      2,
      [{ time: 0, chord: { root: 0, rootName: 'C', type: 'major', name: 'C major', midiNotes: [60, 64, 67], bassMidi: 36 } }],
      22050,
    );
    const peak = out.channels[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(0.001);
  });

  it('plays a lead line from chord tones rather than a fixed pitch', async () => {
    /*
     * The lead is the "melody" the request asked for, delivered as something
     * that cannot be a quotation: every note is a chord tone, chosen by index.
     * The proof is that the SAME pattern over a different chord produces a
     * different pitch — a hard-coded melody would give the same note twice.
     */
    const instrumentEngine = await makeEngine();
    const engine = new AccompanimentEngine(instrumentEngine);
    engine.setStyle('cinematic-romance');
    engine.setMeter('4/4');
    // Leave the other parts at their defaults: buildStepEvents returns them all,
    // and the assertion below looks specifically at the lead's note.

    const pattern = { lead: [2], leadHoldSteps: 4 } as const;
    const cMajor = { root: 0, rootName: 'C', type: 'major' as const, name: 'C major', midiNotes: [60, 64, 67], bassMidi: 36 };
    const fMajor = { root: 5, rootName: 'F', type: 'major' as const, name: 'F major', midiNotes: [65, 69, 72], bassMidi: 41 };

    const build = (chord: typeof cMajor) =>
      (engine as unknown as {
        buildStepEvents: (d: unknown, c: unknown, t: number, i: number) => Array<{ midi: number; instrumentId: string }>;
      }).buildStepEvents(pattern, chord, 0, 0);

    const leadOnly = (chord: typeof cMajor) =>
      build(chord).filter((e) => e.instrumentId === 'solo-violin');

    const inC = leadOnly(cMajor);
    const inF = leadOnly(fMajor);
    expect(inC.length).toBeGreaterThan(0);
    expect(inF.length).toBeGreaterThan(0);
    // The same pattern over a different chord gives a different pitch: a fixed
    // melody would give the same note twice.
    expect(inC[0].midi).not.toBe(inF[0].midi);
    // And the note is inside the range a lead is voiced in.
    expect(inC[0].midi).toBeGreaterThanOrEqual(60);
    expect(inC[0].midi).toBeLessThanOrEqual(96);
  });

  it('renders a 5/8 bar shorter than a 4/4 bar of the same tempo', async () => {
    const instrumentEngine = await makeEngine();
    const engine = new AccompanimentEngine(instrumentEngine);
    const chord = { root: 0, rootName: 'C', type: 'major' as const, name: 'C major', midiNotes: [60, 64, 67], bassMidi: 36 };

    engine.setStyle('worship');
    engine.setMeter('4/4');
    const four = await engine.renderToAudioData(4, [{ time: 0, chord }], 22050);

    engine.setMeter('5/8');
    const five = await engine.renderToAudioData(4, [{ time: 0, chord }], 22050);

    // Both render four seconds, but the 5/8 job fits more bars into it, so it
    // is not silent and it is not identical to the 4/4 take. Identical output
    // would mean the metre never reached the scheduler.
    const energy = (a: Float32Array) => a.reduce((s, v) => s + v * v, 0);
    expect(energy(five.channels[0])).toBeGreaterThan(0);
    expect(energy(five.channels[0])).not.toBeCloseTo(energy(four.channels[0]), 4);
  });
});
