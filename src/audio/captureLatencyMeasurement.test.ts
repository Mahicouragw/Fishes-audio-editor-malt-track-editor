import { describe, it, expect, vi, afterEach } from 'vitest';
import { PcmRecorder } from '../audio/recorder';

/**
 * The app measures the real speaker -> air -> microphone -> browser round trip
 * before a take, because that delay (not `baseLatency`) is what makes a voice
 * arrive late relative to the backing track the singer followed.
 *
 * These tests drive a simulated device: the analyser only reports sound a fixed
 * time after the calibration click, exactly like a real room would.
 */

function makeDevice(roundTripMs: number) {
  let clickAt = 0;
  const analyser = {
    fftSize: 1024,
    connect: vi.fn(),
    disconnect: vi.fn(),
    // Reports a peak only once `roundTripMs` has elapsed since the click.
    getFloatTimeDomainData: (buffer: Float32Array) => {
      buffer.fill(0);
      if (!clickAt) return;
      if (performance.now() - clickAt >= roundTripMs) buffer[400] = 0.5;
    },
  };
  const context = {
    state: 'running' as AudioContextState,
    currentTime: 100,
    sampleRate: 44100,
    baseLatency: 0,
    destination: {} as AudioNode,
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: (channels: number, length: number, sampleRate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels, length, sampleRate, duration: length / sampleRate,
        getChannelData: (c: number) => data[c], copyToChannel: (src: Float32Array, c: number) => data[c].set(src),
      } as unknown as AudioBuffer;
    },
    createBufferSource: vi.fn(() => ({
      buffer: null, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null,
    })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
      connect: vi.fn(), disconnect: vi.fn(),
    })),
    createMediaStreamSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createAnalyser: () => analyser,
    audioWorklet: { addModule: vi.fn(async () => {}) },
    createGain: vi.fn(() => ({
      gain: { value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createOscillator: vi.fn(() => ({
      frequency: { value: 440 },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    })),
  } as unknown as AudioContext;

  (context.createOscillator as unknown as { mockImplementation: (fn: () => unknown) => void }).mockImplementation(() => ({
    frequency: { value: 440 },
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: () => { clickAt = performance.now(); },
    stop: vi.fn(),
  }));
  return { context, analyser, clickAt: () => clickAt };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as unknown as { AudioWorkletNode?: unknown }).AudioWorkletNode;
});

async function prepareRecorder(device: ReturnType<typeof makeDevice>) {
  class FakeAudioWorkletNode {
    port = { postMessage: vi.fn(), onmessage: null as ((e: { data: unknown }) => void) | null };
    connect = vi.fn();
    disconnect = vi.fn();
  }
  (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeAudioWorkletNode;
  vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue({
    getAudioTracks: () => [{ getSettings: () => ({ channelCount: 1 }), stop: vi.fn() }],
    getTracks: () => [{ stop: vi.fn() }],
  } as unknown as MediaStream);
  const recorder = new PcmRecorder();
  await recorder.start({ context: device.context, deferCapture: true });
  // The recorder created its own analyser during start(); swap in the simulated one.
  (recorder as unknown as { analyser: unknown }).analyser = device.analyser;
  return recorder;
}

describe('capture latency measurement', () => {
  it('measures the real round trip of the device instead of assuming a constant', async () => {
    const device = makeDevice(60);
    const recorder = await prepareRecorder(device);
    const measured = await recorder.measureCaptureLatency(1200);
    expect(measured).not.toBeNull();
    expect(measured!).toBeGreaterThanOrEqual(0.05);
    expect(measured!).toBeLessThan(0.4);
    // Calibration is tracked separately from the take and can never leak in.
    expect(recorder.measurementFrameCount).toBe(0);
    await expect(recorder.stop()).rejects.toThrow(/No microphone audio/i);
  }, 20_000);

  it('reports null when the click never reaches the microphone (headphones)', async () => {
    const device = makeDevice(Number.POSITIVE_INFINITY);
    const recorder = await prepareRecorder(device);
    const measured = await recorder.measureCaptureLatency(250);
    expect(measured).toBeNull();
    await expect(recorder.stop()).rejects.toThrow(/No microphone audio/i);
  }, 20_000);

  it('never lets calibration frames into the take', async () => {
    const device = makeDevice(40);
    const recorder = await prepareRecorder(device);
    await recorder.measureCaptureLatency(800);
    // Nothing was armed yet, so the take holds no frames even though the mic
    // heard the calibration click; recording without singing is reported
    // honestly instead of saving a silent take.
    expect(recorder.elapsed).toBe(0);
    await expect(recorder.stop()).rejects.toThrow(/No microphone audio/i);
  }, 20_000);
});

describe('calibration never overlaps the performance', () => {
  it('keeps measurement frames out of the take even if the measurement is still running', async () => {
    // Device that only answers after 80 ms.
    const device = makeDevice(80);
    const recorder = await prepareRecorder(device);
    // A slow analyser means we arm capture while measurement is still in flight.
    const measurement = recorder.measureCaptureLatency(1200);
    class FakeAudioWorkletNode {
      port = { postMessage: vi.fn(), onmessage: null as ((e: { data: unknown }) => void) | null };
      connect = vi.fn();
      disconnect = vi.fn();
    }
    // The recorder already built its node; drive PCM while measuring.
    const node = (recorder as unknown as { node: FakeAudioWorkletNode }).node;
    recorder.begin();
    node.port.onmessage?.({ data: { type: 'pcm', channels: [new Float32Array(128).fill(0.9)], time: 100 } });
    expect(recorder.measurementFrameCount).toBe(128);
    // The click frames were held aside, so the take has no frames of them.
    expect(recorder.elapsed).toBe(0);
    await measurement;
    await expect(recorder.stop()).rejects.toThrow(/No microphone audio/i);
  }, 20_000);
});
