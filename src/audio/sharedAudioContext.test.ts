/**
 * The keyboard must keep sounding while backing tracks play.
 *
 * Root cause: every subsystem opened its own AudioContext. Browsers keep a small
 * number of contexts per page; past that they suspend or interrupt the older
 * ones, and the instrument engine's context was among them. A key held down went
 * silent the instant playback started in another context — the reported
 * "notes cut off mid-hold when backing tracks are playing".
 *
 * One context fixes it, but only if nothing closes it underneath the keyboard.
 */
import { describe, expect, it } from 'vitest';
import { PlaybackEngine } from './engine';
import { BackgroundPlaybackMonitor } from './backgroundMonitor';
import { InstrumentEngine } from './instrumentEngine';
import { getSharedAudioContext, resetSharedAudioContextForTests } from './audioContext';

function fakeContext() {
  let state: AudioContextState = 'running';
  const ctx: any = {
    get state() {
      return state;
    },
    set state(v: AudioContextState) {
      state = v;
    },
    currentTime: 0,
    sampleRate: 44100,
    destination: {},
    createGain: () => ({
      gain: {
        value: 1,
        setTargetAtTime() {},
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        cancelScheduledValues() {},
      },
      connect() {},
      disconnect() {},
    }),
    createDynamicsCompressor: () => ({
      threshold: {},
      knee: {},
      ratio: {},
      attack: {},
      release: {},
      connect() {},
      disconnect() {},
    }),
    createBufferSource: () => ({
      buffer: null,
      playbackRate: { value: 1 },
      loop: false,
      loopStart: 0,
      loopEnd: 0,
      onended: null,
      connect() {},
      disconnect() {},
      start() {},
      stop() {},
    }),
    resume: async () => {
      state = 'running';
    },
    suspend: async () => {
      state = 'suspended';
    },
    close: async () => {
      state = 'closed';
    },
  };
  return ctx as AudioContext & { state: AudioContextState };
}

describe('one AudioContext for the whole app', () => {
  it('hands every subsystem the same context', () => {
    resetSharedAudioContextForTests();
    const a = getSharedAudioContext();
    const b = getSharedAudioContext();
    expect(a).toBe(b);
  });

  it('replaces a context the browser closed', () => {
    resetSharedAudioContextForTests();
    const first = getSharedAudioContext();
    (first as unknown as { state: AudioContextState }).state = 'closed';
    const second = getSharedAudioContext();
    expect(second).not.toBe(first);
    expect(second.state).not.toBe('closed');
  });

  it('wakes a suspended context instead of scheduling notes that never sound', async () => {
    const ctx = fakeContext();
    ctx.state = 'suspended';
    const engine = new PlaybackEngine(() => ctx, false);
    // getPosition() touches no context; playing does, and must heal it first.
    await engine.play([{ id: 'a', buffer: { duration: 5 } as AudioBuffer, start: 0, sourceStart: 0, duration: 5, gain: 1 }], 0, 5, {});
    expect(ctx.state).toBe('running');
    await engine.dispose();
  });

  it('a playback engine never closes a context it does not own', async () => {
    const ctx = fakeContext();
    const engine = new PlaybackEngine(() => ctx, false);
    await engine.play([{ id: 'a', buffer: { duration: 5 } as AudioBuffer, start: 0, sourceStart: 0, duration: 5, gain: 1 }], 0, 5, {});
    await engine.dispose();
    // Closing this would silence the keyboard mid-note.
    expect(ctx.state).toBe('running');
  });

  it('the instrument engine and the backing monitor share the app clock', () => {
    resetSharedAudioContextForTests();
    const shared = getSharedAudioContext();
    const instruments = new InstrumentEngine();
    const monitor = new BackgroundPlaybackMonitor();
    // Both default to the shared context rather than opening their own.
    expect((instruments as unknown as { contextFactory: () => AudioContext }).contextFactory()).toBe(shared);
    expect((monitor as unknown as { contextFactory: () => AudioContext }).contextFactory()).toBe(shared);
  });
});
