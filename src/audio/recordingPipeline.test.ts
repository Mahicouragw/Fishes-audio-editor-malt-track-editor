import { describe, it, expect } from 'vitest';
import { BackgroundPlaybackMonitor } from './backgroundMonitor';
import { PlaybackEngine } from './engine';
import { computeRecordingAlignment, trimAudioHead } from './recordingSync';
import { PcmFrameAssembler } from './pcmAssembler';
import { audioData } from './dsp';
import { defaultExportSettings, defaultVocalState, type Clip, type Project, type Track } from '../types';

/**
 * A deterministic AudioContext stand-in: `currentTime` is moved by the test (and
 * by the simulated decode work) and every scheduled source is recorded with the
 * exact when/offset/duration it was started with.
 */
function makeClock(startTime = 100, sampleRate = 44100) {
  const scheduled: Array<{ id: string; when: number; offset: number; duration: number }> = [];
  const ctx = {
    state: 'running' as AudioContextState,
    sampleRate,
    destination: {} as AudioNode,
    currentTime: startTime,
    resume: async () => {},
    close: async () => { (ctx as unknown as { state: string }).state = 'closed'; },
    createBuffer: (channels: number, length: number, sr: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (c: number) => data[c],
        copyToChannel: (src: Float32Array, c: number) => data[c].set(src),
      } as unknown as AudioBuffer;
    },
    createGain: () => ({
      gain: { value: 1, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      disconnect() {},
    }),
    createDynamicsCompressor: () => ({
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
      connect() {}, disconnect() {},
    }),
    createBufferSource: () => {
      const node = {
        id: '',
        buffer: null as AudioBuffer | null,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        stop() {},
        start(when: number, offset: number, duration: number) {
          scheduled.push({ id: node.id, when, offset, duration });
        },
      };
      return node as unknown as AudioBufferSourceNode;
    },
  };
  return {
    ctx: ctx as unknown as AudioContext,
    scheduled,
    advance: (seconds: number) => { (ctx as unknown as { currentTime: number }).currentTime += seconds; },
    now: () => (ctx as unknown as { currentTime: number }).currentTime,
  };
}

function clip(id: string, start: number, duration: number, sourceStart = 0): Clip {
  return { id, assetId: `asset-${id}`, name: id, start, sourceStart, duration, gain: 1, fadeIn: 0, fadeOut: 0, effects: [] };
}

function track(id: string, name: string, clips: Clip[]): Track {
  return { id, name, volume: 1, muted: false, solo: false, pitchSemis: 0, pitchFineCents: 0, clips, vocal: defaultVocalState() };
}

function project(tracks: Track[]): Project {
  return {
    id: 'p', title: 'Karaoke', createdAt: 1, updatedAt: 1, tracks,
    harmonies: [], selection: null, selectedTrackId: tracks[tracks.length - 1]?.id ?? null,
    selectedClipId: null, zoom: 1, recordings: [], media: [], exportSettings: defaultExportSettings(),
  };
}

describe('recording pipeline: the backing timeline reference is a real, scheduled audio-clock time', () => {
  it('places the playback origin at the future time the engine actually renders from', async () => {
    const clock = makeClock(100);
    const p = project([
      track('t-v1', 'Voice 1', []),
      track('t-v2', 'Karaoke', [clip('c-karaoke', 0, 30)]),
      track('t-v3', 'Voice 3', []),
    ]);
    const monitor = new BackgroundPlaybackMonitor({
      contextFactory: () => clock.ctx,
      prepareClip: async (_track, c) => {
        // Simulated decode/DSP work: the microphone is already capturing.
        clock.advance(2.4);
        return audioData([new Float32Array(Math.round(c.duration * 44100))], 44100);
      },
    });

    const result = await monitor.start(p, { startAt: 0, context: clock.ctx, excludeTrackId: 't-v3' });

    expect(result.started).toBe(true);
    expect(result.clipCount).toBe(1);
    // Origin is when the engine began rendering timeline position `timelineStart`.
    expect(result.timelineStart).toBe(0);
    expect(result.playbackOriginContextTime).toBeCloseTo(102.4 + 0.045, 6);
    expect(result.playbackOriginContextTime!).toBeGreaterThan(clock.now() - 0.001);
    // The karaoke clip really starts at the origin (not "as soon as possible").
    expect(clock.scheduled).toHaveLength(1);
    expect(clock.scheduled[0].when).toBeCloseTo(result.playbackOriginContextTime!, 9);
    expect(clock.scheduled[0].offset).toBe(0);
    expect(clock.scheduled[0].duration).toBeCloseTo(30, 6);

    await monitor.dispose();
  });

  it('trims the whole silent capture window that the decode delay adds (slow prepareClip)', async () => {
    const clock = makeClock(100);
    const captureStart = clock.now(); // first captured PCM frame, before decode
    const p = project([
      track('t-v2', 'Karaoke', [clip('c-karaoke', 0, 30)]),
      track('t-v3', 'Voice 3', []),
    ]);
    const monitor = new BackgroundPlaybackMonitor({
      contextFactory: () => clock.ctx,
      prepareClip: async (_track, c) => {
        clock.advance(3.5); // a slow first decode must not desync the take
        return audioData([new Float32Array(Math.round(c.duration * 44100))], 44100);
      },
    });
    const result = await monitor.start(p, { startAt: 0, context: clock.ctx, excludeTrackId: 't-v3' });
    await monitor.dispose();

    const alignment = computeRecordingAlignment({
      timelineStart: 0,
      captureStartContextTime: captureStart,
      playbackOriginContextTime: result.playbackOriginContextTime ?? null,
      playbackTimelineStart: result.timelineStart ?? 0,
    });
    expect(alignment.clipStart).toBe(0);
    expect(alignment.trimStartSeconds).toBeCloseTo(3.545, 6);

    // The saved take starts on the music, not 3.5 s of room noise before it.
    const take = audioData([new Float32Array(10 * 44100)], 44100);
    const trimmed = trimAudioHead(take, alignment.trimStartSeconds);
    expect(trimmed.length).toBe(10 * 44100 - Math.round(3.545 * 44100));
  });

  it('keeps every clip on the same timeline when clips start before the record position, have a trimmed source, or overlap', async () => {
    const clock = makeClock(50);
    const p = project([
      track('t-a', 'Backing A', [clip('c-long', 0, 20, 1.5), clip('c-late', 4, 3)]),
      track('t-b', 'Backing B', [clip('c-overlap', 1, 12)]),
      track('t-target', 'Voice 3', []),
    ]);
    const monitor = new BackgroundPlaybackMonitor({
      contextFactory: () => clock.ctx,
      prepareClip: async (_track, c) => audioData([new Float32Array(Math.round((c.sourceStart + c.duration) * 44100))], 44100),
    });

    const result = await monitor.start(p, { startAt: 2, context: clock.ctx, excludeTrackId: 't-target' });
    await monitor.dispose();

    expect(result.started).toBe(true);
    expect(result.clipCount).toBe(3);
    const origin = result.playbackOriginContextTime!;
    // Scheduling order follows project/clip order: c-long, c-late, c-overlap.
    const [long, late, overlap] = clock.scheduled;

    // c-long started at 0 but recording begins at 2 → it is scheduled NOW, 2 s into its source.
    expect(long.when).toBeCloseTo(origin, 9);
    expect(long.offset).toBeCloseTo(3.5, 6);
    expect(long.duration).toBeCloseTo(18, 6);

    // c-late keeps its 2 s offset from the record position.
    expect(late.when).toBeCloseTo(origin + 2, 9);
    expect(late.offset).toBeCloseTo(0, 6);

    // The overlapping clip on the second track is never rescheduled relative to the others.
    expect(overlap.when).toBeCloseTo(origin, 9);
    expect(overlap.offset).toBeCloseTo(1, 6);
    expect(overlap.duration).toBeCloseTo(11, 6);
  });

  it('does not shift the take when one backing clip fails to prepare', async () => {
    const clock = makeClock(10);
    const p = project([
      track('t-a', 'Good', [clip('c-good', 0, 8)]),
      track('t-b', 'Broken', [clip('c-broken', 0, 8)]),
      track('t-target', 'Voice 3', []),
    ]);
    let calls = 0;
    const monitor = new BackgroundPlaybackMonitor({
      contextFactory: () => clock.ctx,
      prepareClip: async (_track, c) => {
        calls++;
        clock.advance(1.25);
        if (c.id === 'c-broken') throw new Error('asset missing');
        return audioData([new Float32Array(Math.round(c.duration * 44100))], 44100);
      },
    });
    const result = await monitor.start(p, { startAt: 0, context: clock.ctx, excludeTrackId: 't-target' });
    await monitor.dispose();

    expect(calls).toBe(2);
    expect(result.started).toBe(true);
    expect(result.clipCount).toBe(1);
    expect(clock.scheduled).toHaveLength(1);
    // Both decode attempts happened before the origin, so the whole window is pre-roll.
    expect(result.playbackOriginContextTime).toBeCloseTo(10 + 2.5 + 0.045, 6);
  });
});

describe('recording pipeline: pause/resume keeps capture and backing on one timeline', () => {
  it('resumes backing playback at the resume instant instead of 45 ms later', async () => {
    const clock = makeClock(10);
    const engine = new PlaybackEngine(() => clock.ctx);
    await engine.play([{ id: 'a', buffer: { duration: 30 } as AudioBuffer, start: 0, sourceStart: 0, duration: 30, gain: 1 }], 0, 30);
    expect(engine.getOriginContextTime()).toBeCloseTo(10.045, 6);

    clock.advance(4);
    const paused = engine.pause();
    // The 45 ms scheduling lead means 45 ms of the timeline has not rendered yet.
    expect(paused).toBeCloseTo(4 - 0.045, 3);

    // The user stays paused for a while; capture produced nothing in that span.
    clock.advance(6);
    await engine.resume();
    expect(engine.getOriginContextTime()).toBeCloseTo(clock.now(), 6);
    expect(engine.getOriginTimeline()).toBeCloseTo(4 - 0.045, 3);
    expect(clock.scheduled[clock.scheduled.length - 1].when).toBeCloseTo(clock.now(), 6);
    await engine.dispose();
  });
});

describe('recording pipeline: PCM capture stays continuous and correctly stamped', () => {
  it('never duplicates or drops frames across a whole take, and keeps the first-frame timestamp', () => {
    const assembler = new PcmFrameAssembler(48000);
    const frames = 128;
    let written = 0;
    for (let i = 0; i < 200; i++) {
      assembler.push(100 + (i * frames) / 48000, [new Float32Array(frames).fill(i)]);
      written += frames;
    }
    expect(assembler.frameCount).toBe(written);
    expect(assembler.capturedFrameCount).toBe(written);
    expect(assembler.insertedSilenceFrames).toBe(0);
    expect(assembler.captureStartContextTime).toBe(100);
    const out = assembler.finish();
    expect(out.length).toBe(written);
    // Frame 0 is from block 0 and the last frame is from the last block: nothing was lost.
    expect(out.channels[0][0]).toBe(0);
    expect(out.channels[0][written - 1]).toBe(199);
  });

  it('keeps pause/resume contiguous so the take stays on the backing timeline', () => {
    const assembler = new PcmFrameAssembler(1000);
    assembler.push(1, [new Float32Array(10).fill(1)]);
    assembler.breakContinuity();
    // Background playback was paused with the microphone: 30 s later capture resumes.
    assembler.push(31, [new Float32Array(10).fill(2)]);
    assembler.push(31.01, [new Float32Array(10).fill(3)]);
    expect(assembler.insertedSilenceFrames).toBe(0);
    expect(assembler.frameCount).toBe(30);
    const out = assembler.finish();
    expect(out.channels[0][10]).toBe(2);
    expect(out.channels[0][20]).toBe(3);
  });
});
