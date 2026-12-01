import { describe, it, expect } from 'vitest';
import { PcmFrameAssembler } from './pcmAssembler';

const block = (frames: number, value: number, channels = 1): Float32Array[] =>
  Array.from({ length: channels }, () => new Float32Array(frames).fill(value));

describe('PcmFrameAssembler', () => {
  it('records the AudioContext time of the first captured frame', () => {
    const a = new PcmFrameAssembler(1000);
    expect(a.captureStartContextTime).toBeNull();
    a.push(12.5, block(10, 0.5));
    expect(a.captureStartContextTime).toBe(12.5);
    // Later blocks never move the origin.
    a.push(12.51, block(10, 0.5));
    expect(a.captureStartContextTime).toBe(12.5);
  });

  it('appends contiguous blocks without dropping or duplicating frames', () => {
    const a = new PcmFrameAssembler(1000);
    for (let i = 0; i < 5; i++) a.push(i * 0.01, block(10, i + 1));
    expect(a.frameCount).toBe(50);
    expect(a.capturedFrameCount).toBe(50);
    expect(a.insertedSilenceFrames).toBe(0);
    const out = a.finish();
    expect(out.length).toBe(50);
    expect(out.channels[0][0]).toBe(1);
    expect(out.channels[0][49]).toBe(5);
    // Every block survived in order.
    expect(out.channels[0][10]).toBe(2);
    expect(out.channels[0][20]).toBe(3);
  });

  it('fills a capture stall with silence so the timeline stays aligned', () => {
    const a = new PcmFrameAssembler(1000);
    a.push(0, block(10, 1));
    // Captured again 40 ms later while playback kept running.
    a.push(0.05, block(10, 1));
    expect(a.insertedSilenceFrames).toBe(40);
    expect(a.frameCount).toBe(60);
    // The visible timer only counts real captured audio.
    expect(a.elapsed).toBeCloseTo(0.02, 6);
    expect(a.duration).toBeCloseTo(0.06, 6);
    const out = a.finish();
    expect(out.length).toBe(60);
    expect(out.channels[0][0]).toBe(1);
    expect(out.channels[0][10]).toBe(0);
    expect(out.channels[0][49]).toBe(0);
    expect(out.channels[0][50]).toBe(1);
  });

  it('continues contiguously after an explicit pause (no silence inserted)', () => {
    const a = new PcmFrameAssembler(1000);
    a.push(0, block(10, 1));
    a.breakContinuity(); // user paused; background playback paused too
    a.push(30, block(10, 2));
    a.push(30.01, block(10, 2));
    expect(a.insertedSilenceFrames).toBe(0);
    expect(a.frameCount).toBe(30);
    expect(a.elapsed).toBeCloseTo(0.03, 6);
    // The take stays a single continuous clip.
    const out = a.finish();
    expect(out.channels[0][9]).toBe(1);
    expect(out.channels[0][10]).toBe(2);
  });

  it('drops overlapping head frames instead of duplicating audio', () => {
    const a = new PcmFrameAssembler(1000);
    a.push(0, block(10, 1));
    // The next block starts 7 ms too early: its first 7 frames repeat audio we have.
    a.push(0.003, block(10, 2));
    expect(a.frameCount).toBe(13);
    expect(a.capturedFrameCount).toBe(13);
    const out = a.finish();
    expect(Array.from(out.channels[0])).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2]);
  });

  it('ignores sub-millisecond timestamp jitter', () => {
    const a = new PcmFrameAssembler(1000);
    a.push(0, block(10, 1));
    a.push(0.0102, block(10, 1));
    expect(a.insertedSilenceFrames).toBe(0);
    expect(a.frameCount).toBe(20);
  });

  it('caps absurd silence gaps and keeps the frames that follow', () => {
    const a = new PcmFrameAssembler(1000, { maxSilenceSeconds: 0.1 });
    a.push(0, block(10, 1));
    a.push(50, block(10, 1));
    expect(a.insertedSilenceFrames).toBe(100);
    expect(a.frameCount).toBe(120);
    expect(a.finish().length).toBe(120);
  });

  it('expands mono captures into stereo output', () => {
    const a = new PcmFrameAssembler(1000);
    a.push(0, block(10, 0.25, 1));
    a.push(0.01, block(10, 0.5, 2));
    const out = a.finish();
    expect(out.channels.length).toBe(2);
    expect(out.channels[0][0]).toBeCloseTo(0.25, 6);
    expect(out.channels[1][0]).toBeCloseTo(0.25, 6);
    expect(out.channels[1][15]).toBeCloseTo(0.5, 6);
  });

  it('produces the exact saved duration for a full take', () => {
    const a = new PcmFrameAssembler(48000);
    const frames = 128;
    for (let i = 0; i < 48000 / frames; i++) a.push(i * frames / 48000, block(frames, 0.1));
    expect(a.frameCount).toBe(48000);
    expect(a.finish().length).toBe(48000);
    expect(a.elapsed).toBeCloseTo(1, 6);
  });

  it('ignores empty or non-finite blocks', () => {
    const a = new PcmFrameAssembler(1000);
    a.push(0, []);
    a.push(Number.NaN, block(10, 1));
    expect(a.frameCount).toBe(0);
    expect(a.captureStartContextTime).toBeNull();
  });
});
