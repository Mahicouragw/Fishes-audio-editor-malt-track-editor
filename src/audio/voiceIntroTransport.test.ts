import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccompanimentEngine } from './accompanimentEngine';
import { InstrumentEngine } from './instrumentEngine';
import { resetSharedAudioContextForTests } from './audioContext';
import { clearVoiceIntroCache } from './voiceIntro';

function installFakeContext() {
  const started: Array<{ onended: (() => void) | null }> = [];
  const context = {
    state: 'running',
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => undefined),
    createBufferSource: vi.fn(() => {
      const source = {
        buffer: null,
        onended: null as (() => void) | null,
        start: vi.fn(),
        stop: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      started.push(source);
      return source;
    }),
    createGain: vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() })),
    decodeAudioData: vi.fn(async () => ({ duration: 12 }) as unknown as AudioBuffer),
  };
  vi.stubGlobal('AudioContext', vi.fn(() => context));
  resetSharedAudioContextForTests();
  return { started, context };
}

function fakeEngine() {
  const playNote = vi.fn(async () => ({ stop: () => undefined }));
  const engine = {
    playNote,
    preloadNotes: vi.fn(async () => undefined),
    stopChannel: vi.fn(),
    stopAll: vi.fn(),
    releaseGroup: vi.fn(),
    getCurrentTime: () => 0,
  } as unknown as InstrumentEngine;
  return { engine, playNote };
}

const okFetch = () =>
  vi.fn(async () => new Response(new Uint8Array([0xff, 0xfb, 0x50, 0x64]).buffer, { status: 200 })) as unknown as typeof fetch;

beforeEach(() => {
  vi.stubGlobal('fetch', okFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearVoiceIntroCache();
});

describe('voice intro leads into the song', () => {
  it('plays the voice first and does not start the arrangement until it ends', async () => {
    const { started } = installFakeContext();
    const { engine, playNote } = fakeEngine();
    const accomp = new AccompanimentEngine(engine);
    accomp.setSong('jingle-bells');
    accomp.setVoiceIntroEnabled(true);
    accomp.start();

    // The voice is loading/playing; no arrangement notes yet.
    await vi.waitFor(() => expect(started.length).toBe(1));
    expect(playNote).not.toHaveBeenCalled();

    // The voice finishes -> the song's own bar 0 arrives.
    started[0].onended?.();
    await vi.waitFor(() => expect(playNote).toHaveBeenCalled());
    accomp.stop();
  });

  it('Stop during the voice cancels the start instead of playing the song later', async () => {
    const { started } = installFakeContext();
    const { engine, playNote } = fakeEngine();
    const accomp = new AccompanimentEngine(engine);
    accomp.setSong('silent-night');
    accomp.setVoiceIntroEnabled(true);
    accomp.start();

    await vi.waitFor(() => expect(started.length).toBe(1));
    accomp.stop();
    await new Promise((r) => setTimeout(r, 120));

    expect(playNote).not.toHaveBeenCalled();
    expect(accomp.isActive()).toBe(false);
  });

  it('still plays the song when the voice cannot load', async () => {
    installFakeContext();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    const { engine, playNote } = fakeEngine();
    const accomp = new AccompanimentEngine(engine);
    const errors: Error[] = [];
    accomp.setErrorHandler((e) => errors.push(e));
    accomp.setSong('joy-to-the-world');
    accomp.setVoiceIntroEnabled(true);
    accomp.start();

    // A missing clip is reported, never a blocker.
    await vi.waitFor(() => expect(playNote).toHaveBeenCalled());
    expect(errors.length).toBe(1);
    accomp.stop();
  });

  it('does not delay a style pattern that has no voice to lead with', async () => {
    installFakeContext();
    const { engine, playNote } = fakeEngine();
    const accomp = new AccompanimentEngine(engine);
    accomp.setStyle('telugu-dholak');
    accomp.setVoiceIntroEnabled(true); // enabled, but there is no song
    accomp.setChord({ root: 0, rootName: 'C', type: 'major', name: 'C Major', midiNotes: [60], bassMidi: 48 });
    accomp.start();

    await vi.waitFor(() => expect(playNote).toHaveBeenCalled());
    accomp.stop();
  });
});
