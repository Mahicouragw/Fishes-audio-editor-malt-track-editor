import { describe, expect, it, vi } from 'vitest';
import { applyPan, prepareClipData } from './mixdown';
import { audioData } from './dsp';
import { PlaybackEngine } from './engine';
import type { AudioData, Clip, Track } from '../types';

/**
 * The mixer controls the player asked for: volume that really reaches zero
 * DURING playback, per-track delay, and stereo placement (duplicate L/R).
 * Pan and delay are baked inside `prepareClipData` — the one render live
 * playback and export share — so these tests double as proof that the heard
 * mix and the exported file cannot disagree.
 */

function impulseTrain(seconds: number, sampleRate: number, gap: number): AudioData {
  const ch = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < ch.length; i += Math.round(gap * sampleRate)) ch[i] = 1;
  return audioData([ch, Float32Array.from(ch)], sampleRate);
}

function plainTrack(overrides: Partial<Track>): Track {
  return {
    id: 't1',
    name: 'Test',
    volume: 1,
    pan: 0,
    delayMs: 0,
    delayFeedback: 0.5,
    delayMix: 0,
    muted: false,
    solo: false,
    pitchSemis: 0,
    pitchFineCents: 0,
    clips: [],
    vocal: { enabled: false } as Track['vocal'],
    ...overrides,
  } as Track;
}

function plainClip(overrides: Partial<Clip> = {}): Clip {
  return {
    id: 'c1',
    assetId: 'a1',
    name: 'clip',
    start: 0,
    sourceStart: 0,
    duration: 2,
    gain: 1,
    fadeIn: 0,
    fadeOut: 0,
    effects: [],
    ...overrides,
  } as Clip;
}

describe('track pan', () => {
  it('hard left silences the right channel and keeps the left', () => {
    const src = impulseTrain(0.2, 1000, 0.1);
    const out = applyPan(src, -1);
    expect(out.channels.length).toBe(2);
    expect(out.channels[0][0]).toBeCloseTo(1, 6);
    expect(out.channels[1][0]).toBeCloseTo(0, 6);
  });

  it('hard right silences the left channel', () => {
    const src = impulseTrain(0.2, 1000, 0.1);
    const out = applyPan(src, 1);
    expect(out.channels[0][0]).toBeCloseTo(0, 6);
    expect(out.channels[1][0]).toBeCloseTo(1, 6);
  });

  it('centre leaves the audio untouched', () => {
    const src = impulseTrain(0.2, 1000, 0.1);
    expect(applyPan(src, 0)).toBe(src);
  });

  it('a mono track becomes stereo when panned', () => {
    const mono = audioData([new Float32Array([0.5, 0.5])], 1000);
    const out = applyPan(mono, -1);
    expect(out.channels.length).toBe(2);
    expect(out.channels[0][0]).toBeCloseTo(0.5, 6);
    expect(out.channels[1][0]).toBeCloseTo(0, 6);
  });

  it('is baked into prepareClipData — playback and export share it', async () => {
    const src = impulseTrain(0.2, 1000, 0.1);
    const out = await prepareClipData(plainTrack({ pan: 1 }), plainClip(), {
      load: async () => src,
    });
    expect(out.channels[0][0]).toBeCloseTo(0, 6);
    expect(out.channels[1][0]).toBeCloseTo(1, 6);
  });
});

describe('track delay', () => {
  it('echoes repeat at the delay time and decay by the feedback', async () => {
    const sampleRate = 44100;
    const src = audioData([new Float32Array(sampleRate)], sampleRate); // impulse at 0
    src.channels[0][0] = 1;
    const out = await prepareClipData(
      plainTrack({ delayMs: 100, delayFeedback: 0.5, delayMix: 1 }),
      plainClip(),
      { load: async () => src },
    );
    const ch = out.channels[0];
    const tap1 = Math.round(0.1 * sampleRate);
    const tap2 = Math.round(0.2 * sampleRate);
    expect(ch[0]).toBeCloseTo(1, 2); // the hit itself
    expect(ch[tap1]).toBeCloseTo(0.5, 2); // first echo
    expect(ch[tap2]).toBeCloseTo(0.25, 2); // second echo
  });

  it('mix at 0% leaves the audio untouched — no delay is applied', async () => {
    const src = impulseTrain(0.5, 4000, 0.25);
    const out = await prepareClipData(
      plainTrack({ delayMs: 100, delayFeedback: 0.5, delayMix: 0 }),
      plainClip(),
      { load: async () => src },
    );
    for (let i = 0; i < src.length; i++) expect(out.channels[0][i]).toBeCloseTo(src.channels[0][i], 6);
  });

  it('a track with no delay fields (old project) renders unchanged', async () => {
    const src = impulseTrain(0.5, 4000, 0.25);
    const out = await prepareClipData(plainTrack({ pan: undefined, delayMs: undefined, delayMix: undefined }), plainClip(), {
      load: async () => src,
    });
    for (let i = 0; i < src.length; i++) expect(out.channels[0][i]).toBeCloseTo(src.channels[0][i], 6);
  });
});

describe('live volume during playback', () => {
  class FakeGain {
    gain = { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
    connect() {}
    disconnect() {}
  }
  class FakeCompressor {
    threshold = { value: 0 }; knee = { value: 0 }; ratio = { value: 0 }; attack = { value: 0 }; release = { value: 0 };
    connect() {}
    disconnect() {}
  }
  class FakeSource {
    buffer: AudioBuffer | null = null;
    onended: (() => void) | null = null;
    connect() {}
    disconnect() {}
    start() {}
    stop() {}
  }
  function makeContext() {
    const gains: FakeGain[] = [];
    const ctx = {
      currentTime: 0,
      state: 'running',
      sampleRate: 44100,
      destination: {},
      createGain: () => { const g = new FakeGain(); gains.push(g); return g; },
      createDynamicsCompressor: () => new FakeCompressor(),
      createBufferSource: () => new FakeSource(),
      close: async () => {},
      resume: async () => {},
    };
    return { ctx: ctx as unknown as AudioContext, gains };
  }

  it('updateClipGain pushes a new gain onto the RUNNING clip — including true zero', async () => {
    const { ctx, gains } = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    const buffer = { duration: 5 } as AudioBuffer;
    await engine.play([{ id: 'clip-1', buffer, start: 0, sourceStart: 0, duration: 5, gain: 1 }], 0, 5, {});
    const clipGains = gains.filter((g) => g.gain.setTargetAtTime.mock.calls.length === 0 || true);
    // The clip's own gain node is the second one made (first is master).
    const clipGain = clipGains[clipGains.length - 1];
    expect(clipGain.gain.value).toBe(1);

    // The "0% but still loud" bug: the slider reaches the running clip now.
    engine.updateClipGain('clip-1', 0);
    expect(clipGain.gain.setTargetAtTime).toHaveBeenCalledWith(0, expect.anything(), expect.anything());

    engine.updateClipGain('clip-1', 0.4);
    expect(clipGain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.4, expect.anything(), expect.anything());
  });
});
