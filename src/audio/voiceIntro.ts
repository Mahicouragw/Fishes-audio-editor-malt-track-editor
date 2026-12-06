/**
 * The recorded voice that opens the song.
 *
 * The user's own take ("voicecut…m4a") is shipped with the app and played
 * BEFORE the arrangement starts: the voice carries the opening, the song comes
 * in underneath it, and the two run into each other. It is a real recording,
 * never a synthesized or browser-generated tone.
 *
 * Measured structure of the source recording, which is what the trim points and
 * the arrangement's tempo were derived from:
 *   - 188 s total at 48 kHz
 *   - 0–35 s   opening passage, ~4 dB quieter than the body, darker
 *   - 36–143 s the main sung section, ~150 BPM, markedly brighter
 *   - 144–183 s closing passage, softer again
 *   - silence after 184 s
 *
 * `public/audio/voice-intro.mp3` is 2–36 s of that (the opening passage).
 * `public/audio/voice-middle.mp3` is 36–143 s of it, the section the cinematic
 * style was written from; it is kept as an asset so the style can be heard
 * against the take it came from.
 *
 * This module owns playback only. It shares the app's single AudioContext, so
 * the voice is sample-aligned with the accompaniment rather than merely close.
 */
import { getSharedAudioContext, keepContextAwake } from './audioContext';

/**
 * Paths are relative so they resolve identically at a domain root, under a
 * GitHub Pages project path, and inside the Android WebView, which serves the
 * bundle from https://appassets.androidplatform.net/.
 */
export const VOICE_INTRO_URL = './audio/voice-intro.mp3';
export const VOICE_MIDDLE_URL = './audio/voice-middle.mp3';

export interface VoiceIntroPlayback {
  /** Resolves when the clip has finished, or immediately when it is stopped. */
  finished: Promise<void>;
  /** Stops playback early and releases the buffer. Safe to call twice. */
  stop: () => void;
  /** Real duration of the clip in seconds, once it has been decoded. */
  duration: number;
}

interface VoiceIntroOptions {
  /** Overrides the asset URL (tests, or a future alternate take). */
  url?: string;
  /** Resolves the bytes; defaults to `fetch`. */
  fetchFn?: typeof fetch;
}

let cachedBuffer: AudioBuffer | null = null;
let cachedUrl: string | null = null;

/** Test hook: drop the decoded clip so the next play re-fetches. */
export function clearVoiceIntroCache(): void {
  cachedBuffer = null;
  cachedUrl = null;
}

async function loadVoiceIntro(url: string, fetchFn: typeof fetch): Promise<AudioBuffer> {
  if (cachedBuffer && cachedUrl === url) return cachedBuffer;
  const context = getSharedAudioContext();
  const response = await fetchFn(url);
  if (!response.ok) {
    throw new Error(`Voice intro could not be loaded (status ${response.status}).`);
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength === 0) throw new Error('Voice intro file is empty.');
  // decodeAudioData wants its own copy of the buffer; some WebView versions
  // detach the ArrayBuffer that is passed in.
  const decoded = await context.decodeAudioData(bytes.slice(0));
  if (!decoded || decoded.duration <= 0) {
    throw new Error('Voice intro could not be decoded.');
  }
  cachedBuffer = decoded;
  cachedUrl = url;
  return decoded;
}

/**
 * Starts the recorded voice immediately.
 *
 * `onEnded` is called once when the clip finishes naturally OR when `stop()` is
 * called, so a caller driving a transport off this can always rely on exactly
 * one completion signal.
 */
export async function playVoiceIntro(options: VoiceIntroOptions = {}): Promise<VoiceIntroPlayback> {
  const url = options.url ?? VOICE_INTRO_URL;
  const fetchFn = options.fetchFn ?? (globalThis.fetch as typeof fetch);
  const context = getSharedAudioContext();
  const buffer = await loadVoiceIntro(url, fetchFn);

  let stopped = false;
  const source = context.createBufferSource();
  source.buffer = buffer;
  const gain = context.createGain();
  gain.gain.value = 1;
  source.connect(gain);
  gain.connect(context.destination);

  let resolveFinished: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => {
    resolveFinished = resolve;
  });

  const cleanup = () => {
    try {
      source.disconnect();
      gain.disconnect();
    } catch {
      // Already disconnected; nothing to release.
    }
  };

  source.onended = () => {
    cleanup();
    resolveFinished();
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      source.stop();
    } catch {
      // Never started, or already stopped — the finish promise is resolved below.
    }
    cleanup();
    resolveFinished();
  };

  source.start();
  keepContextAwake(context);

  return { finished, stop, duration: buffer.duration };
}

/**
 * True when a clip is long enough to be worth playing before a song without
 * the listener losing interest — used to keep the UI honest about what it does.
 */
export function isUsableIntroLength(duration: number): boolean {
  return Number.isFinite(duration) && duration >= 3 && duration <= 60;
}
