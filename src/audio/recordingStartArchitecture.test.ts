import { describe, it, expect, vi, afterEach } from 'vitest';
import { PcmRecorder } from '../audio/recorder';
import { PcmFrameAssembler } from '../audio/pcmAssembler';
import { PlaybackEngine, type ScheduledClip } from '../audio/engine';
import { computeRecordingAlignment } from '../audio/recordingSync';

/**
 * These tests pin the *architecture* of a recording start, which is what makes
 * a take land on the same musical moment the singer heard:
 *
 *   1. Build the microphone graph (no capture yet).
 *   2. Decode the backing audio on that same AudioContext.
 *   3. Arm capture and playback at ONE AudioContext timestamp.
 *
 * Previously the microphone was started, and only then did background playback
 * begin decoding its clips, so a slower device shifted the take relative to the
 * pictures the singer was following.
 */

interface FakeNode {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  gain?: {
    value: number;
    setTargetAtTime: ReturnType<typeof vi.fn>;
    setValueAtTime?: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime?: ReturnType<typeof vi.fn>;
  };
  port?: { postMessage: ReturnType<typeof vi.fn>; onmessage: ((event: { data: unknown }) => void) | null };
  start?: ReturnType<typeof vi.fn>;
  stop?: ReturnType<typeof vi.fn>;
  buffer?: AudioBuffer | null;
  onended?: (() => void) | null;
  frequency?: { value: number };
}

function makeFakeContext(options: { withWorklet?: boolean } = {}) {
  const created: FakeNode[] = [];
  const node = (extra: Partial<FakeNode> = {}): FakeNode => {
    const base: FakeNode = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      ...extra,
    };
    created.push(base);
    return base;
  };
  const context = {
    state: 'running' as AudioContextState,
    currentTime: 10,
    sampleRate: 44100,
    baseLatency: 0,
    destination: {} as AudioNode,
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
    createMediaStreamSource: vi.fn(() => node()),
    createAnalyser: vi.fn(() => node({ fftSize: 1024 } as unknown as Partial<FakeNode>)),
    createGain: vi.fn(() => node({
      gain: {
        value: 1,
        setTargetAtTime: vi.fn(),
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
    })),
    createOscillator: vi.fn(() => node({ frequency: { value: 440 }, start: vi.fn(), stop: vi.fn() })),
    createBufferSource: vi.fn(() => node({ start: vi.fn(), stop: vi.fn() })),
    createDynamicsCompressor: vi.fn(() => node({
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
    } as unknown as Partial<FakeNode>)),
    createBuffer: (channels: number, length: number, sampleRate: number) => {
      const chs = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (c: number) => chs[c],
        copyToChannel: (src: Float32Array, c: number) => chs[c].set(src),
      } as unknown as AudioBuffer;
    },
    audioWorklet: {
      addModule: vi.fn(async () => {
        if (!options.withWorklet) throw new Error('no worklet');
      }),
    },
  };
  // Expose the worklet node so tests can drive PCM messages.
  const OriginalWorklet = global.AudioWorkletNode;
  return { context: context as unknown as AudioContext, created, restoreWorklet: () => { global.AudioWorkletNode = OriginalWorklet; } };
}

function installFakeWorklet(): { nodes: FakeNode[] } {
  const nodes: FakeNode[] = [];
  class FakeAudioWorkletNode {
    port = { postMessage: vi.fn(), onmessage: null as ((event: { data: unknown }) => void) | null };
    connect = vi.fn();
    disconnect = vi.fn();
    constructor() {
      nodes.push(this as unknown as FakeNode);
    }
  }
  (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeAudioWorkletNode;
  return { nodes };
}

afterEach(() => {
  vi.restoreAllMocks();
  // Remove the fake worklet so other suites see the plain jsdom gap.
  delete (globalThis as unknown as { AudioWorkletNode?: unknown }).AudioWorkletNode;
});

describe('recording start ordering', () => {
  it('opens the microphone graph but captures nothing until begin() is called', async () => {
    const { context } = makeFakeContext({ withWorklet: true });
    const { nodes } = installFakeWorklet();
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue({
      getAudioTracks: () => [{ getSettings: () => ({ channelCount: 1 }), stop: vi.fn() }],
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream);

    const recorder = new PcmRecorder();
    await recorder.start({ context, deferCapture: true });

    // The graph exists, but the worklet was never told to capture.
    expect(nodes).toHaveLength(1);
    expect(nodes[0].port!.postMessage).not.toHaveBeenCalled();

    recorder.begin();
    expect(nodes[0].port!.postMessage).toHaveBeenCalledWith({ type: 'active', value: true });

    // Captured audio is timestamped: the first block defines the take origin.
    nodes[0].port!.onmessage?.({ data: { type: 'pcm', channels: [new Float32Array(128).fill(0.2)], time: 10.5 } });
    expect(recorder.elapsed).toBeCloseTo(128 / 44100, 6);

    const result = await recorder.stop();
    expect(result.captureStartContextTime).toBeCloseTo(10.5, 6);
  });

  it('arms capture before any backing playback can be scheduled, from one timestamp', async () => {
    const { context } = makeFakeContext({ withWorklet: true });
    const { nodes } = installFakeWorklet();
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue({
      getAudioTracks: () => [{ getSettings: () => ({ channelCount: 1 }), stop: vi.fn() }],
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream);

    const recorder = new PcmRecorder();
    await recorder.start({ context, deferCapture: true });
    const armAt = context.currentTime + recorder.armLeadTime;
    recorder.begin();

    // Backing playback is scheduled on exactly the same clock value.
    const engine = new PlaybackEngine(() => context);
    const buffer = context.createBuffer(1, 44100, 44100);
    const clip: ScheduledClip = { id: 'karaoke', buffer, start: 0, sourceStart: 0, duration: 1, gain: 1 };
    await engine.playAt([clip], 0, 1, {}, armAt);
    expect(engine.getOriginContextTime()).toBeCloseTo(armAt, 9);
    expect(engine.getOriginTimeline()).toBe(0);

    // The first captured frame is timestamped at/after that shared origin.
    nodes[0].port!.onmessage?.({ data: { type: 'pcm', channels: [new Float32Array(128)], time: armAt } });

    const result = await recorder.stop();
    const alignment = computeRecordingAlignment({
      timelineStart: 0,
      captureStartContextTime: result.captureStartContextTime ?? null,
      playbackOriginContextTime: engine.getOriginContextTime(),
      playbackTimelineStart: engine.getOriginTimeline(),
    });
    // Zero shift: capture and playback were armed together.
    expect(alignment.captureOffsetSeconds).toBeCloseTo(0, 6);
    expect(alignment.clipStart).toBeCloseTo(0, 6);
    expect(alignment.trimStartSeconds).toBe(0);
  });

  it('keeps a take aligned when the microphone graph takes a long time to open', async () => {
    const { context } = makeFakeContext({ withWorklet: true });
    const { nodes } = installFakeWorklet();
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockImplementation(async () => {
      // 400 ms of real-world device wake-up before the graph exists.
      await new Promise((r) => setTimeout(r, 20));
      return {
        getAudioTracks: () => [{ getSettings: () => ({ channelCount: 1 }), stop: vi.fn() }],
        getTracks: () => [{ stop: vi.fn() }],
      } as unknown as MediaStream;
    });

    const recorder = new PcmRecorder();
    await recorder.start({ context, deferCapture: true });
    // Only now is backing playback armed, and capture begins with it.
    const armAt = context.currentTime + recorder.armLeadTime;
    recorder.begin();
    expect(nodes[0].port!.postMessage).toHaveBeenLastCalledWith({ type: 'active', value: true });

    nodes[0].port!.onmessage?.({ data: { type: 'pcm', channels: [new Float32Array(128)], time: armAt } });
    const result = await recorder.stop();
    const alignment = computeRecordingAlignment({
      timelineStart: 12,
      captureStartContextTime: result.captureStartContextTime ?? null,
      playbackOriginContextTime: armAt,
      playbackTimelineStart: 12,
    });
    expect(alignment.clipStart).toBeCloseTo(12, 6);
    expect(alignment.trimStartSeconds).toBe(0);
  });

  it('never captures the count-in: clicks end exactly at the armed start', async () => {
    const { context } = makeFakeContext({ withWorklet: true });
    const { nodes } = installFakeWorklet();
    const onCountIn = vi.fn();
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue({
      getAudioTracks: () => [{ getSettings: () => ({ channelCount: 1 }), stop: vi.fn() }],
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream);

    const recorder = new PcmRecorder();
    await recorder.start({ context, deferCapture: true });
    // The caller arranges the count-in to end on the shared armed timestamp.
    const armAt = context.currentTime + recorder.armLeadTime + 2;
    recorder.startCountIn(2, armAt, onCountIn);
    expect(context.createOscillator).toHaveBeenCalled();
    // Capture is still off while the clicks play.
    expect(nodes[0].port!.postMessage).not.toHaveBeenCalled();

    recorder.begin();
    nodes[0].port!.onmessage?.({ data: { type: 'pcm', channels: [new Float32Array(64).fill(0.3)], time: armAt } });
    const result = await recorder.stop();
    // The take begins at the first real captured frame: after the count-in.
    expect(result.captureStartContextTime).toBeCloseTo(armAt, 6);
    expect(result.data.length).toBe(64);
  });
});

describe('PcmFrameAssembler under a real capture schedule', () => {
  it('loses and duplicates nothing across a 3-second 128-frame capture', () => {
    const sr = 48000;
    const assembler = new PcmFrameAssembler(sr);
    const frames = 128;
    const blocks = Math.round((3 * sr) / frames);
    for (let i = 0; i < blocks; i++) {
      assembler.push(20 + (i * frames) / sr, [new Float32Array(frames).fill((i % 7) / 7)]);
    }
    expect(assembler.insertedSilenceFrames).toBe(0);
    expect(assembler.frameCount).toBe(blocks * frames);
    expect(assembler.captureStartContextTime).toBeCloseTo(20, 9);
    // A contiguous take: the only difference from 3 s is one partial block.
    expect(assembler.duration).toBeCloseTo((blocks * frames) / sr, 9);
  });

  it('keeps an exact frame count through pause/resume (no gap, no duplication)', () => {
    const assembler = new PcmFrameAssembler(1000);
    assembler.push(0, [new Float32Array(10).fill(1)]);
    assembler.push(0.01, [new Float32Array(10).fill(1)]);
    // User paused for 30 s while background playback paused too.
    assembler.breakContinuity();
    assembler.push(30, [new Float32Array(10).fill(2)]);
    assembler.push(30.01, [new Float32Array(10).fill(2)]);
    expect(assembler.insertedSilenceFrames).toBe(0);
    expect(assembler.frameCount).toBe(40);
    expect(assembler.capturedFrameCount).toBe(40);
    const out = assembler.finish();
    expect(out.length).toBe(40);
    // Segments are joined contiguously: the take stays one continuous clip.
    expect(out.channels[0][19]).toBe(1);
    expect(out.channels[0][20]).toBe(2);
  });
});

/**
 * Regression for the reported bug: "I sing exactly on the beat, but when I play
 * the take with the original track the voice comes in late."
 *
 * The device below models an Android phone whose audio clock and microphone are
 * in perfect agreement — capture really does begin with the backing track — but
 * which reports 120 ms of `outputLatency`. Without using that value the take is
 * saved 120 ms late, which is the delay the user heard.
 */
describe('device output latency (the reported "voice is late" bug)', () => {
  it('removes exactly the device output latency instead of saving a late take', async () => {
    const { context } = makeFakeContext({ withWorklet: true });
    (context as unknown as { outputLatency: number }).outputLatency = 0.12;
    const { nodes } = installFakeWorklet();
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue({
      getAudioTracks: () => [{ getSettings: () => ({ channelCount: 1 }), stop: vi.fn() }],
      getTracks: () => [{ stop: vi.fn() }],
    } as unknown as MediaStream);

    const recorder = new PcmRecorder();
    await recorder.start({ context, deferCapture: true });
    const armAt = context.currentTime + recorder.armLeadTime;
    recorder.begin();

    // Capture and playback genuinely start together: the take itself is correct.
    nodes[0].port!.onmessage?.({
      data: { type: 'pcm', channels: [new Float32Array(44100 * 6).fill(0.2)], time: armAt },
    });
    const result = await recorder.stop();

    const alignment = computeRecordingAlignment({
      timelineStart: 0,
      captureStartContextTime: result.captureStartContextTime ?? null,
      playbackOriginContextTime: armAt,
      playbackTimelineStart: 0,
      outputLatencySeconds: (context as unknown as { outputLatency?: number }).outputLatency,
    });

    // The clip is not moved late; the inaudible 120 ms head room is dropped so
    // the first sung syllable sits on the beat the singer actually heard.
    expect(alignment.clipStart).toBe(0);
    expect(alignment.trimStartSeconds).toBeCloseTo(0.12, 6);
    expect(alignment.latencyCompensationSeconds).toBeCloseTo(0.12, 6);

    // Trimming keeps the whole performance: only the pre-audible span goes.
    const trimmed = computeRecordingAlignment({
      timelineStart: 0,
      captureStartContextTime: result.captureStartContextTime ?? null,
      playbackOriginContextTime: armAt,
      playbackTimelineStart: 0,
      outputLatencySeconds: 0,
    });
    expect(trimmed.trimStartSeconds).toBe(0);
    expect(alignment.clipStart).toBe(trimmed.clipStart);
  });
});
