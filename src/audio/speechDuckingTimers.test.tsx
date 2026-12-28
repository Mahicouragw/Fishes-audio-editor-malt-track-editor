// Runs under jsdom (the *.test.ts audio suite runs under node, where there is
// no `window` and therefore no speechSynthesis to poll).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PlaybackEngine } from './engine';

class FakeGain {
  gain = { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
  connect() {}
  disconnect() {}
}
class FakeCompressor {
  threshold = { value: 0 };
  knee = { value: 0 };
  ratio = { value: 0 };
  attack = { value: 0 };
  release = { value: 0 };
  connect() {}
  disconnect() {}
}

function makeContext() {
  const ctx = {
    currentTime: 0,
    state: 'running' as AudioContextState,
    sampleRate: 44100,
    destination: {},
    createGain: () => new FakeGain() as unknown as GainNode,
    createDynamicsCompressor: () => new FakeCompressor() as unknown as DynamicsCompressorNode,
    createBufferSource: () => ({ buffer: null, onended: null, connect() {}, disconnect() {}, start() {}, stop() {} }),
    close: async () => { (ctx as unknown as { state: string }).state = 'closed'; },
    resume: async () => { (ctx as unknown as { state: string }).state = 'running'; },
  };
  return ctx;
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('speech-ducking poll lifecycle', () => {
  it('is released by stop() so a stopped engine keeps no timer running', async () => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'speechSynthesis', { value: { speaking: false }, configurable: true });
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx as unknown as AudioContext);
    await engine.play([], 0, 5);
    await vi.advanceTimersByTimeAsync(300);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    // BackgroundPlaybackMonitor.dispose() calls stop() for a borrowed context,
    // not dispose(): that path must still clear the poll.
    engine.stop();
    // stop() leaves one short timer that releases the audio chains once their
    // tails have faded. After that window nothing may still be scheduled: the
    // speech poll in particular must be gone for good.
    await vi.advanceTimersByTimeAsync(500);
    expect(vi.getTimerCount()).toBe(0);
    await engine.dispose();
  });

  it('stops reading the global speech synthesis once its AudioContext is closed', async () => {
    vi.useFakeTimers();
    // Count how often the poll touches the global: a leaked poll keeps reading it
    // after the page (or the test worker) is gone, which is the crash this guards.
    let reads = 0;
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { get speaking() { reads++; return false; } },
    });
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx as unknown as AudioContext);
    await engine.play([], 0, 5);
    await vi.advanceTimersByTimeAsync(300);
    expect(reads).toBeGreaterThan(0);

    (ctx as unknown as { state: string }).state = 'closed';
    const before = reads;
    await vi.advanceTimersByTimeAsync(1000);
    expect(reads).toBe(before); // poll released itself
    await engine.dispose();
  });
});
