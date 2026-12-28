/**
 * Playback lifecycle defects, reproduced before they were fixed:
 *
 *  1. Overlapping play() calls (a fast double skip) let the older call keep
 *     scheduling sources and start a second, orphaned timer.
 *  2. Live effects were created AFTER the schedule time was fixed, so a slow
 *     worklet start made the clip begin late, out of step with the clock.
 *  3. A seek or skip stopped every source with no fade, which clicks.
 *  4. The ScriptProcessor fallback handle has no MessagePort; updating a live
 *     slider during playback then threw.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PlaybackEngine, type ScheduledClip } from './engine';
import { createLiveEffectsNode, type LiveEffectsHandle } from './realtimeVocalNode';
import type { VocalEffectsConfig } from '../types';

vi.mock('./realtimeVocalNode', () => ({
  createLiveEffectsNode: vi.fn(),
}));

interface FakeParam {
  value: number;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  cancelScheduledValues: ReturnType<typeof vi.fn>;
}

function param(value = 1): FakeParam {
  return {
    value,
    setTargetAtTime: vi.fn(),
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  };
}

class FakeGain {
  gain = param(1);
  connect = vi.fn();
  disconnect = vi.fn();
}

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  startWhen: number | null = null;
  stopAt: number | null | 'immediate' = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn((when: number) => {
    this.startWhen = when;
    this.startedAt = clock.now;
  });
  stop = vi.fn((when?: number) => {
    this.stopAt = when === undefined ? 'immediate' : when;
  });
}

const clock = { now: 0 };
let gains: FakeGain[] = [];
let sources: FakeSource[] = [];

function makeContext() {
  const ctx = {
    get currentTime() { return clock.now; },
    state: 'running' as AudioContextState,
    sampleRate: 44100,
    destination: {},
    close: async () => undefined,
    createGain: () => {
      const g = new FakeGain();
      gains.push(g);
      return g as unknown as GainNode;
    },
    createDynamicsCompressor: () => ({
      threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
      connect: vi.fn(), disconnect: vi.fn(),
    }) as unknown as DynamicsCompressorNode,
    createBufferSource: () => {
      const s = new FakeSource();
      sources.push(s);
      return s as unknown as AudioBufferSourceNode;
    },
    resume: async () => undefined,
  };
  return ctx as unknown as AudioContext;
}

function liveHandle(opts: { withPort?: boolean } = {}): LiveEffectsHandle & { configure: ReturnType<typeof vi.fn> } {
  const port = opts.withPort === false ? undefined : { postMessage: vi.fn() };
  return {
    node: { port, connect: vi.fn(), disconnect: vi.fn() } as unknown as AudioWorkletNode,
    kind: opts.withPort === false ? 'script' : 'worklet',
    channels: 2,
    configure: vi.fn(),
    reset: vi.fn(),
  } as unknown as LiveEffectsHandle & { configure: ReturnType<typeof vi.fn> };
}

const EFFECTS = { eq: { enabled: false } } as unknown as VocalEffectsConfig;
const buffer = { duration: 10 } as unknown as AudioBuffer;

function clip(id: string, live?: boolean): ScheduledClip {
  return {
    id, buffer, start: 0, sourceStart: 0, duration: 10, gain: 1,
    live: live ? { effects: EFFECTS, decorrelate: false, key: id } : undefined,
  };
}

beforeEach(() => {
  clock.now = 0;
  gains = [];
  sources = [];
  vi.useFakeTimers();
  vi.mocked(createLiveEffectsNode).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('playback lifecycle', () => {
  // The engine builds the master bus first, so the clip gains start at index 1.
  it('an overlapping play() leaves exactly the newest sources and ONE clock', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    // Each live node is released by hand, so both calls are in flight at once.
    const release: Array<() => void> = [];
    vi.mocked(createLiveEffectsNode).mockImplementation(
      () => new Promise((resolve) => release.push(() => resolve(liveHandle()))),
    );
    const first = engine.play([clip('a', true)], 0, 10, {});
    const second = engine.play([clip('b', true)], 3, 10, {});
    while (release.length) release.shift()!();
    await Promise.all([first, second]);
    // Only the second call's source may still be scheduled.
    const alive = sources.filter((s) => s.stopAt === null);
    expect(alive).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    await engine.dispose();
  });

  it('a clip starts no earlier than the moment it is scheduled, even when its worklet is slow', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    vi.mocked(createLiveEffectsNode).mockImplementation(async () => {
      clock.now += 0.2; // the worklet takes 200 ms to come up
      return liveHandle();
    });
    await engine.play([clip('a', true), clip('b')], 0, 10, {});
    for (const s of sources) {
      expect(s.startWhen).not.toBeNull();
      expect(s.startWhen!).toBeGreaterThanOrEqual(clock.now);
    }
    await engine.dispose();
  });

  it('a seek fades the old audio out before it stops, so there is no click', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    await engine.play([clip('a')], 0, 10, {});
    clock.now = 1;
    await engine.seek(5);
    const old = sources[0];
    expect(old.stop).toHaveBeenCalled();
    expect(old.stopAt).not.toBe('immediate');
    expect(old.stopAt as number).toBeGreaterThan(clock.now);
    expect(gains[1].gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    await engine.dispose();
  });

  it('a new clip fades in from silence rather than starting at full level', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    await engine.play([clip('a')], 2, 10, {});
    // gains[0] is the master bus; gains[1] is this clip's gain.
    const g = gains[1];
    expect(g.gain.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    expect(g.gain.linearRampToValueAtTime).toHaveBeenCalled();
    await engine.dispose();
  });

  it('a live slider moves a playing ScriptProcessor-fallback clip without throwing', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    const handle = liveHandle({ withPort: false });
    vi.mocked(createLiveEffectsNode).mockResolvedValue(handle);
    await engine.play([clip('a', true)], 0, 10, {});
    expect(engine.liveClipKeys()).toEqual(['a']);
    expect(() => engine.updateLiveEffects('a', EFFECTS, false)).not.toThrow();
    expect(handle.configure).toHaveBeenCalledWith(EFFECTS, false);
    await engine.dispose();
  });

  it('two quick skips land two skips away, not one', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    await engine.play([clip('a')], 0, 10, {});
    clock.now = 1;
    const before = engine.getPosition();
    // The second skip must count from where the first one landed, not from the
    // stale playhead the first one started from.
    await engine.skip(2);
    await engine.skip(2);
    expect(engine.getPosition()).toBeCloseTo(before + 4, 3);
    await engine.dispose();
  });

  it('stop fades the chain out, and the chain is released only after the fade (no cut tail)', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    const handle = liveHandle();
    vi.mocked(createLiveEffectsNode).mockResolvedValue(handle);
    await engine.play([clip('a', true)], 0, 10, {});
    const out = (handle.node.connect as ReturnType<typeof vi.fn>).mock.calls[0][0] as FakeGain;
    engine.stop();
    expect(out.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    // Not disconnected at once: the reverb tail is still ringing out.
    expect(handle.node.disconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(handle.node.disconnect).toHaveBeenCalled();
    await engine.dispose();
  });

  it('pause keeps the reverb tail: the chain is not reset while it fades', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    const handle = liveHandle();
    vi.mocked(createLiveEffectsNode).mockResolvedValue(handle);
    await engine.play([clip('a', true)], 0, 10, {});
    const resetsAfterPlay = vi.mocked(handle.reset).mock.calls.length;
    engine.pause();
    // Resetting at pause would zero the tail mid-ring: a click. Only play() resets.
    expect(vi.mocked(handle.reset).mock.calls.length).toBe(resetsAfterPlay);
    await engine.dispose();
  });

  it('a clip that ends naturally leaves its chain connected, so its reverb rings out', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    const handle = liveHandle();
    vi.mocked(createLiveEffectsNode).mockResolvedValue(handle);
    await engine.play([clip('a', true)], 0, 10, {});
    sources[0].onended?.();
    expect(handle.node.disconnect).not.toHaveBeenCalled();
    await engine.dispose();
  });

  it('a restart ramps the chain back in from silence', async () => {
    const ctx = makeContext();
    const engine = new PlaybackEngine(() => ctx);
    const handle = liveHandle();
    vi.mocked(createLiveEffectsNode).mockResolvedValue(handle);
    await engine.play([clip('a', true)], 0, 10, {});
    const out = (handle.node.connect as ReturnType<typeof vi.fn>).mock.calls[0][0] as FakeGain;
    vi.mocked(out.gain.setValueAtTime).mockClear();
    await engine.seek(4);
    expect(out.gain.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    expect(out.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, expect.any(Number));
    await engine.dispose();
  });
});
