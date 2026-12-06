import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VOICE_INTRO_URL,
  VOICE_MIDDLE_URL,
  clearVoiceIntroCache,
  isUsableIntroLength,
  playVoiceIntro,
} from './voiceIntro';
import { resetSharedAudioContextForTests } from './audioContext';

interface FakeSource {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

function installFakeContext(duration = 34) {
  const sources: FakeSource[] = [];
  const context = {
    state: 'running',
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => undefined),
    createBufferSource: vi.fn(() => {
      const source: FakeSource = {
        buffer: null,
        onended: null,
        start: vi.fn(),
        stop: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      sources.push(source);
      return source;
    }),
    createGain: vi.fn(() => ({
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    decodeAudioData: vi.fn(async () => ({ duration, length: duration * 44100, sampleRate: 44100 }) as unknown as AudioBuffer),
  };
  vi.stubGlobal('AudioContext', vi.fn(() => context));
  resetSharedAudioContextForTests();
  return { sources, context };
}

/** Real MP3 frame bytes, so nothing here depends on a fake audio format. */
function mp3Bytes(frames = 4): ArrayBuffer {
  const out: number[] = [];
  for (let i = 0; i < frames; i++) out.push(0xff, 0xfb, 0x50, 0x64, ...new Array(200).fill(i));
  return new Uint8Array(out).buffer;
}

const okFetch = () =>
  vi.fn(async () => new Response(mp3Bytes(), { status: 200 })) as unknown as typeof fetch;

afterEach(() => {
  vi.unstubAllGlobals();
  clearVoiceIntroCache();
});

describe('voice intro playback', () => {
  it('loads the real clip and plays it', async () => {
    const { sources, context } = installFakeContext(34);
    const playback = await playVoiceIntro({ fetchFn: okFetch() });

    expect(context.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(sources).toHaveLength(1);
    expect(sources[0].start).toHaveBeenCalled();
    expect(sources[0].buffer).toBeTruthy();
    expect(playback.duration).toBeCloseTo(34, 5);
    expect(isUsableIntroLength(playback.duration)).toBe(true);
  });

  it('signals completion exactly once when the clip ends', async () => {
    const { sources } = installFakeContext();
    const onFinished = vi.fn();
    const playback = await playVoiceIntro({ fetchFn: okFetch() });
    void playback.finished.then(onFinished);

    sources[0].onended?.();
    await playback.finished;
    expect(onFinished).toHaveBeenCalledTimes(1);

    // A late stop() after natural completion must not fire it again.
    playback.stop();
    await Promise.resolve();
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('can be stopped early, and stopping twice is safe', async () => {
    const { sources } = installFakeContext();
    const playback = await playVoiceIntro({ fetchFn: okFetch() });
    playback.stop();
    playback.stop();

    expect(sources[0].stop).toHaveBeenCalledTimes(1);
    await expect(playback.finished).resolves.toBeUndefined();
    expect(sources[0].disconnect).toHaveBeenCalled();
  });

  it('reuses the decoded clip instead of downloading it again', async () => {
    installFakeContext();
    const fetchFn = okFetch();
    await playVoiceIntro({ fetchFn });
    await playVoiceIntro({ fetchFn });
    // The second play must not hit the network again: the intro can be replayed
    // many times while writing a song, and a re-download would delay playback.
    expect((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it('reports a clear error when the clip is missing, instead of failing silently', async () => {
    installFakeContext();
    const notFound = vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    await expect(playVoiceIntro({ fetchFn: notFound })).rejects.toThrow(/could not be loaded/i);
  });

  it('points at shipped assets under the app bundle, not a network host', () => {
    // The Android WebView serves the bundle from its own origin; an absolute
    // https URL would work on the web but break the packaged app.
    for (const url of [VOICE_INTRO_URL, VOICE_MIDDLE_URL]) {
      expect(url.startsWith('./')).toBe(true);
      expect(url).toMatch(/^\.\/audio\/voice-(intro|middle)\.mp3$/);
    }
  });
});
