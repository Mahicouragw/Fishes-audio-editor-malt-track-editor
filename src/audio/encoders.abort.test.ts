import { describe, it, expect, afterEach } from 'vitest';
import { encodeAacBlob } from './encoders';
import { audioData } from './dsp';

/**
 * Fake browser audio. The source never reports that it ended, which is what a
 * real-time render looks like while it is still playing. The test checks that
 * Cancel does not have to wait for that end.
 */
function installFakes() {
  const originals = {
    AudioContext: (globalThis as { AudioContext?: unknown }).AudioContext,
    MediaRecorder: (globalThis as { MediaRecorder?: unknown }).MediaRecorder,
  };
  const sources: Array<{ stopped: boolean; onended: (() => void) | null; stop: () => void }> = [];
  class FakeRecorder {
    static isTypeSupported() { return true; }
    state: 'inactive' | 'recording' = 'inactive';
    ondataavailable: ((e: { data: { size: number } }) => void) | null = null;
    onerror: (() => void) | null = null;
    onstop: (() => void) | null = null;
    constructor(_stream: unknown, _opts: unknown) {}
    start() { this.state = 'recording'; }
    stop() {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      this.onstop?.();
    }
  }
  class FakeContext {
    currentTime = 0;
    constructor(_opts: unknown) {}
    createBuffer(channels: number, length: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { copyToChannel: (src: Float32Array, c: number) => data[c].set(src.subarray(0, data[c].length)) };
    }
    createBufferSource() {
      const src = {
        buffer: null as unknown,
        stopped: false,
        onended: null as (() => void) | null,
        connect: () => {},
        start: () => {},
        stop: () => { src.stopped = true; },
      };
      sources.push(src);
      return src;
    }
    createMediaStreamDestination() { return { stream: {} }; }
    async close() {}
  }
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeContext;
  (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeRecorder;
  return {
    sources,
    restore() {
      (globalThis as { AudioContext?: unknown }).AudioContext = originals.AudioContext;
      (globalThis as { MediaRecorder?: unknown }).MediaRecorder = originals.MediaRecorder;
    },
  };
}

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe('AAC export cancel', () => {
  it('Cancel stops a real-time AAC export at once, not when the track ends', async () => {
    const fakes = installFakes();
    restore = fakes.restore;
    const sr = 8000;
    // A 60-second track. Playing it in real time would take a minute.
    const input = audioData([new Float32Array(sr * 60).fill(0.1)], sr);
    const controller = new AbortController();
    const started = encodeAacBlob(input, 128, 1, { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    const outcome = await Promise.race([
      started.then(() => 'resolved', (e: Error) => e.name),
      new Promise((r) => setTimeout(() => r('still running'), 500)),
    ]);
    expect(outcome).toBe('AbortError');
    expect(fakes.sources[0].stopped).toBe(true);
  });

  it('a cancel that arrives before the export starts is honoured', async () => {
    const fakes = installFakes();
    restore = fakes.restore;
    const sr = 8000;
    const input = audioData([new Float32Array(sr).fill(0.1)], sr);
    const controller = new AbortController();
    controller.abort();
    await expect(encodeAacBlob(input, 128, 1, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
