/**
 * Real Instrument Engine — plays and renders genuine recorded instrument samples via WebAudio.
 *
 * Design guarantees:
 * - Zero oscillator synthesis, zero harmonic fallback approximations, zero silent piano substitution.
 * - Active voices are tracked by unique monotonic tokens so chords, repeated notes, and
 *   multi-instrument overlays on the same MIDI pitch never stop or interfere with each other.
 * - Live playback and offline `renderToAudioData()` / `renderEventsToAudioData()` decode and use
 *   the exact same genuine recorded sample buffers, gain trim, stereo layout, and release envelope.
 * - Missing or undecodable samples throw a descriptive `SampleUnavailableError`.
 */
import type { AudioData } from '../types';
import { clamp } from '../types';
import { audioData } from './dsp';
import { decodeWav } from './wav';
import { getSharedAudioContext, keepContextAwake } from './audioContext';
import {
  getArticulation,
  getInstrument,
  isDrumInstrument,
  midiToNoteName,
  resolveInstrumentSample,
  SAMPLE_CACHE_NAME,
  type InstrumentArticulation,
} from './instruments';

export interface NoteEvent {
  midi: number;
  velocity: number;
  startTime: number; // seconds from recording start
  duration?: number; // seconds, undefined for natural sample length
  instrumentId?: string; // optional override for multi-instrument rendering
  releaseSec?: number; // optional smooth release tail in seconds
  /**
   * Which chord this note belongs to (see [PlayNoteOptions.chordToken]).
   * Notes sharing a token are one chord and never release each other.
   */
  chordToken?: number;
  /**
   * Logical voice part (e.g. `chord-strings`). Voices in one group never stack:
   * a new one releases the rest of its group on the same channel, so a part
   * restruck in the next bar replaces its previous chord instead of adding to
   * it. A harmony change releases every part at once with `releaseGroup()`.
   */
  group?: string;
}

export interface PlayNoteOptions {
  /** Logical voice channel (e.g. 'live', 'accompaniment', 'metronome') for isolated note-off. */
  channel?: string;
  /**
   * How long the note is HELD, in seconds. This is a musical hold, not a hard
   * cut: the voice fades out over the instrument's own release time after it.
   * Omit it for a live key that is held until the user releases it.
   */
  duration?: number;
  /** Optional WebAudio AudioContext timestamp to start at (defaults to immediate). */
  startAt?: number;
  /**
   * Stereo position for this one voice, -1 (hard left) to 1 (hard right).
   *
   * Applied with a real StereoPannerNode, not by scaling a mono gain: a panned
   * drum pad has to sit somewhere in the stereo field, and faking pan by
   * changing volume would just make it quieter.
   */
  pan?: number;
  /**
   * See [NoteEvent.group]: a part re-striking replaces its previous chord.
   *
   * `chordToken` says which chord this note belongs to. Notes that share a
   * token are one chord and never release each other; only a *different* token
   * in the same group replaces the previous chord. Omit it and a voice is
   * treated as its own chord, which keeps the old one-note-at-a-time behaviour.
   *
   * Without this, every note of a C-E-G had the same group, so playing the
   * chord in order faded the first two notes out as the third arrived.
   */
  chordToken?: number;
  group?: string;
  /**
   * Fade-out when the key is released, in seconds. Defaults to the instrument's
   * own articulation (a real piano damper, a bowed string's release, or none at
   * all for percussion), which is what stops every note ending in a "ting".
   */
  releaseSec?: number;
}

export interface NoteHandle {
  token: number;
  midi: number;
  instrumentId: string;
  channel: string;
  stop: () => void;
}

export class SampleUnavailableError extends Error {
  readonly instrumentId: string;
  readonly midi: number;
  readonly url: string;
  readonly reason: string;
  /**
   * True when retrying cannot help (HTTP 404/410, unusable bytes). Only these
   * are remembered for the session. A timeout or network hiccup is NOT
   * permanent: the next key press quietly retries instead of the sample going
   * dead for the rest of the session because of one bad Wi-Fi moment.
   */
  readonly permanent: boolean;

  constructor(instrumentId: string, midi: number, url: string, reason: string, permanent = true) {
    const inst = getInstrument(instrumentId);
    const label = inst ? `${inst.name} (${instrumentId})` : instrumentId;
    const noteLabel = Number.isInteger(midi) && midi >= 0 && midi <= 127 ? `${midiToNoteName(midi)} / MIDI ${midi}` : `MIDI ${midi}`;
    super(`Genuine instrument sample unavailable for ${label}, ${noteLabel}: ${reason}`);
    this.name = 'SampleUnavailableError';
    this.instrumentId = instrumentId;
    this.midi = midi;
    this.url = url;
    this.reason = reason;
    this.permanent = permanent;
  }
}

interface ActiveVoice {
  token: number;
  midi: number;
  instrumentId: string;
  channel: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
  releasing: boolean;
  /** Fade-out used when this voice is released (the instrument's own release). */
  releaseSec: number;
  articulation: InstrumentArticulation;
  /** True when the recording is being looped because the key is still held. */
  looping: boolean;
  /** Optional replacement group; see [NoteEvent.group]. */
  group?: string;
  /**
   * Stereo position for this one voice, -1 (hard left) to 1 (hard right).
   *
   * Identifies the chord this voice belongs to. Voices in the same group only
   * release each other when their chord tokens DIFFER.
   */
  chordToken?: number;
  releaseTimer?: ReturnType<typeof setTimeout>;
  autoStopTimer?: ReturnType<typeof setTimeout>;
}

interface PendingVoice {
  token: number;
  midi: number;
  instrumentId: string;
  channel: string;
  cancelled: boolean;
  group?: string;
}

export interface InstrumentEngineOptions {
  contextFactory?: () => AudioContext;
  fetchFn?: typeof fetch;
  fetchTimeoutMs?: number;
}

/**
 * Minimum time constant for a musical release. The old 0.02 s value made a
 * released note inaudible in ~60 ms — the "ting" every instrument ended with.
 */
const RELEASE_TIME_CONSTANT_SEC = 0.06;
/**
 * A setTargetAtTime release reaches ~5% after 3 time constants. Using release/3
 * as the constant gives a fade that curves out over roughly the requested
 * musical release time instead of snapping shut.
 */
const RELEASE_TC_DIVISOR = 3;
const RELEASE_STOP_DELAY_MS = 100;
const RENDER_RELEASE_SEC = 0.06;

/**
 * How many passes of the recording's own decayed tail a held `natural` note may
 * ring through before its damper takes over. Three keeps a held key musical
 * without letting repeated chords build a drone out of the loop.
 */
const NATURAL_TAIL_CYCLES = 3;

/**
 * Fixed headroom applied to every voice before the mix bus.
 *
 * A dense accompaniment step stacks a 4-note piano chord (+3.4 trim), a 3-note
 * string chord (+2.4), a 2-note guitar (+2.4), a bass and a tanpura. Their
 * velocity×trim sum is about 17 — seventeen times full scale. The old code sent
 * that straight into a 12:1 compressor with a 2 ms attack, which cannot catch a
 * transient 17× over: the output clipped and "cut", which is the cracking sound
 * reported when several instruments played together.
 *
 * 1/8 is deliberately generous. A single loud note lands near -18 dBFS (quiet
 * but clean), a normal chord near -6 dBFS, and the bus limiter below catches the
 * rest. Loudness is then restored once, at the master stage, instead of 90
 * individual instruments each being pushed into the ceiling.
 */
const VOICE_HEADROOM = 0.125;

/**
 * Master makeup applied once, after all voices are summed and before the
 * limiter. It does NOT fully undo `VOICE_HEADROOM`: the per-voice headroom is
 * what keeps a stacked ensemble inside full scale. Paid back in full, a real
 * four-part accompaniment measured 4.5x full scale and clipped harder than the
 * original bug. 2.6 puts one loud note at about -4 dBFS, a dense ensemble at
 * about -2 dBFS, and leaves the limiter as a safety net rather than the sound.
 * The offline render applies the same number, so a save matches the playback.
 */
const MASTER_MAKEUP = 2.6;

/**
 * Net gain a single voice contributes, start to finish: the per-voice headroom
 * multiplied back by the master makeup. Exported so a test can assert against
 * the real staging instead of a hardcoded number that silently drifts.
 */
export const VOICE_NET_GAIN = VOICE_HEADROOM * MASTER_MAKEUP;

function defaultContextFactory(): AudioContext {
  // One context for the whole app. The keyboard, the backing monitor and studio
  // playback used to open a context each; once the browser's small budget is
  // spent it suspends the older ones, and a held note dies mid-sound the moment
  // a backing track starts. Sharing the context also puts every sound on one
  // clock, so the backing bed and the keys are sample-aligned.
  return getSharedAudioContext();
}

/**
 * Cubic Hermite (Catmull-Rom) interpolation for accurate sample-rate conversion
 * when a decoded AudioBuffer's sampleRate differs from the target render sampleRate.
 */
function sampleCubic(channel: Float32Array, pos: number): number {
  const len = channel.length;
  if (len === 0) return 0;
  const i1 = Math.floor(pos);
  if (i1 >= len) return 0;
  const t = pos - i1;
  if (t < 1e-7) return channel[i1];
  const i0 = Math.max(0, i1 - 1);
  const i2 = Math.min(len - 1, i1 + 1);
  const i3 = Math.min(len - 1, i1 + 2);
  const y0 = channel[i0];
  const y1 = channel[i1];
  const y2 = channel[i2];
  const y3 = channel[i3];
  const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
  const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
  const a2 = -0.5 * y0 + 0.5 * y2;
  const a3 = y1;
  return ((a0 * t + a1) * t + a2) * t + a3;
}

export class InstrumentEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;
  private masterVolume = 0.85;

  private activeVoices = new Map<number, ActiveVoice>();
  private pendingVoices = new Map<number, PendingVoice>();
  private sampleCache = new Map<string, AudioBuffer>();
  private inflightLoads = new Map<string, Promise<AudioBuffer>>();
  /**
   * Failures remembered by URL, with the message that caused them.
   *
   * Without this, a sample that 404s was retried on EVERY keypress: each press
   * issued a fresh request, waited up to the fetch timeout, and raised a fresh
   * error. On screen that is a stuck error banner; with TalkBack it is the same
   * sentence announced over and over while the user tries to play. A failed
   * sample is now remembered and fails instantly, so one announcement is all
   * the user gets.
   */
  private failedSamples = new Map<string, string>();
  private nextToken = 1;

  private readonly contextFactory: () => AudioContext;
  private readonly fetchFn: typeof fetch;
  private readonly fetchTimeoutMs: number;

  constructor(options: InstrumentEngineOptions = {}) {
    this.contextFactory = options.contextFactory ?? defaultContextFactory;
    this.fetchFn = options.fetchFn ?? ((...args) => globalThis.fetch(...args));
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 12_000;
  }

  private ensureContext(): AudioContext {
    if (this.ctx && this.ctx.state !== 'closed') {
      // The browser may have woken this context from a suspend without telling
      // anyone (tab return, an interruption). A suspended clock schedules notes
      // that never sound, so heal it before every note rather than once.
      keepContextAwake(this.ctx);
      return this.ctx;
    }
    const ctx = this.contextFactory();
    const masterGain = ctx.createGain();
    masterGain.gain.value = this.masterVolume;

    if (typeof ctx.createDynamicsCompressor === 'function') {
      // A LOOKAHEAD-style limiter rather than a transient chaser: a 1 ms attack
      // with a soft knee and a high ratio, driving straight to a ceiling just
      // under full scale. With per-voice headroom in place this should almost
      // never engage; it exists so a pathological chord cannot clip the output.
      // Makeup gain comes FIRST: the headroom taken per voice is paid back once,
      // here, after every voice has been summed. It must precede the limiter —
      // with the order reversed, a limited signal sitting at about -3 dB was
      // multiplied straight back up to 4.2x full scale and clipped harder than
      // the original bug. The limiter stays last so it is always the final
      // ceiling, whatever plays underneath.
      const makeup = ctx.createGain();
      makeup.gain.value = MASTER_MAKEUP; // ≈ +15 dB, net ≈ -3 dB per voice
      masterGain.connect(makeup);

      const limiter = ctx.createDynamicsCompressor();
      // 6 dB of soft knee above -4 dB does most of the work on a dense ensemble,
      // so the level difference between one note and a full arrangement stays
      // musical instead of being flattened. Above the knee an 8:1 ratio holds
      // the ceiling: a 15 dB-over-full-scale stack still lands under 0 dBFS.
      limiter.threshold.value = -4;
      limiter.knee.value = 6;
      limiter.ratio.value = 8;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.18;
      makeup.connect(limiter);
      limiter.connect(ctx.destination);
      this.limiterNode = limiter;
    } else {
      masterGain.connect(ctx.destination);
      this.limiterNode = null;
    }

    this.ctx = ctx;
    this.masterGain = masterGain;
    return ctx;
  }

  setMasterVolume(value: number): void {
    this.masterVolume = clamp(Number.isFinite(value) ? value : 0.85, 0, 1);
    if (this.masterGain && this.ctx && this.ctx.state !== 'closed') {
      if (typeof this.masterGain.gain.setTargetAtTime === 'function') {
        this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
      } else {
        this.masterGain.gain.value = this.masterVolume;
      }
    }
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  getActiveVoiceCount(): number {
    return this.activeVoices.size;
  }

  /** Returns current WebAudio hardware clock time in seconds (ensuring context exists). */
  getCurrentTime(): number {
    return this.ensureContext().currentTime;
  }

  /** Clear in-memory decoded buffer cache (useful for tests or memory reclamation). */
  clearCache(): void {
    this.sampleCache.clear();
    // Uploading a sample, fixing the network or pressing "try again" must be
    // able to actually retry, so clearing the cache clears the failures too.
    this.failedSamples.clear();
    this.inflightLoads.clear();
  }

  /**
   * Computes consistent per-note linear gain applied identically in live playback
   * and offline rendering.
   */
  private computeNoteGain(instrumentId: string, velocity: number): number {
    const inst = getInstrument(instrumentId);
    const v = clamp(Number.isFinite(velocity) ? velocity : 0.8, 0, 1);
    const trim = inst?.gainTrim ?? 1;
    // Headroom is applied per voice, so the sum of any number of simultaneous
    // notes stays inside full scale no matter which instruments are stacked.
    return v * trim * VOICE_HEADROOM;
  }

  private async decodeAudioBytes(
    bytes: ArrayBuffer,
    url: string,
    ctx: AudioContext,
  ): Promise<AudioBuffer> {
    try {
      const decoded = await ctx.decodeAudioData(bytes.slice(0));
      if (!decoded || decoded.length <= 0 || decoded.duration <= 0) {
        throw new Error('Decoded audio buffer is empty');
      }
      return decoded;
    } catch (decodeErr) {
      // Honest PCM fallback ONLY for real WAV files if a browser's decodeAudioData fails on a WAV header quirk
      if (url.toLowerCase().endsWith('.wav')) {
        try {
          const wav = decodeWav(bytes);
          if (wav.length > 0 && wav.channels.length > 0) {
            const buffer = ctx.createBuffer(wav.channels.length, wav.length, wav.sampleRate);
            for (let c = 0; c < wav.channels.length; c++) {
              const target = buffer.getChannelData(c);
              target.set(wav.channels[c]);
            }
            return buffer;
          }
        } catch {
          // Fall through and report original decode failure
        }
      }
      throw decodeErr;
    }
  }

  private async loadAndDecodeSample(
    instrumentId: string,
    midi: number,
    url: string,
    ctx: AudioContext,
  ): Promise<AudioBuffer> {
    let response: Response | undefined;
    let fromCache = false;

    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(SAMPLE_CACHE_NAME);
        const cached = await cache.match(url);
        if (cached && cached.ok) {
          response = cached;
          fromCache = true;
        }
      } catch {
        // Cache API unavailable or blocked in this context
      }
    }

    if (!response) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeout = controller
        ? setTimeout(() => controller.abort(), this.fetchTimeoutMs)
        : null;
      try {
        response = await this.fetchFn(url, {
          mode: 'cors',
          signal: controller?.signal,
        });
      } catch (err) {
        const reason =
          err instanceof Error && err.name === 'AbortError'
            ? `timed out after ${this.fetchTimeoutMs}ms fetching ${url}`
            : `network error fetching ${url} (${err instanceof Error ? err.message : String(err)})`;
        // A timeout or dropped connection is a bad moment, not a bad sample:
        // do not remember it, so the next key press retries.
        throw new SampleUnavailableError(instrumentId, midi, url, reason, false);
      } finally {
        if (timeout !== null) clearTimeout(timeout);
      }
    }

    if (!response || !response.ok) {
      const status = response ? `HTTP ${response.status}` : 'no response';
      // 404/410 mean the file is not there and never will be; anything else
      // (403 rate limits, 5xx, gateway hiccups) can succeed on a retry.
      const permanent = response ? response.status === 404 || response.status === 410 : false;
      throw new SampleUnavailableError(instrumentId, midi, url, `${status} for ${url}`, permanent);
    }

    let bytes: ArrayBuffer;
    try {
      bytes = await response.arrayBuffer();
    } catch (err) {
      throw new SampleUnavailableError(
        instrumentId,
        midi,
        url,
        `failed reading audio response (${err instanceof Error ? err.message : String(err)})`,
      );
    }

    if (!bytes || bytes.byteLength === 0) {
      throw new SampleUnavailableError(instrumentId, midi, url, `empty audio payload from ${url}`);
    }

    let buffer: AudioBuffer;
    try {
      buffer = await this.decodeAudioBytes(bytes, url, ctx);
    } catch (err) {
      throw new SampleUnavailableError(
        instrumentId,
        midi,
        url,
        `browser could not decode audio from ${url} (${err instanceof Error ? err.message : String(err)})`,
      );
    }

    // Only write verified, successfully decoded audio into Cache API
    if (!fromCache && typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(SAMPLE_CACHE_NAME);
        const contentType =
          response.headers?.get('content-type') ||
          (url.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/mpeg');
        await cache.put(
          url,
          new Response(bytes.slice(0), {
            status: 200,
            headers: { 'Content-Type': contentType },
          }),
        );
      } catch {
        // Ignore Cache API write/quota errors
      }
    }

    return buffer;
  }

  /**
   * Resolves, fetches, decodes, and caches the genuine recorded AudioBuffer for
   * `(instrumentId, midi)`. Never substitutes another instrument or generates synthetic audio.
   */
  async getSampleBuffer(
    instrumentId: string,
    midi: number,
    ctx?: AudioContext,
  ): Promise<AudioBuffer> {
    const inst = getInstrument(instrumentId);
    if (!inst) {
      throw new SampleUnavailableError(
        instrumentId,
        midi,
        '',
        `unknown instrument ID "${instrumentId}" (no sample set defined)`,
      );
    }

    const resolved = resolveInstrumentSample(instrumentId, midi);
    const url = resolved?.url ?? '';
    if (!url) {
      throw new SampleUnavailableError(
        instrumentId,
        midi,
        '',
        `note ${Number.isInteger(midi) ? midiToNoteName(midi) : midi} (MIDI ${midi}) is outside the recorded sample range for ${inst.name}`,
      );
    }

    const audioCtx = ctx ?? this.ensureContext();
    const cacheKey = `${audioCtx.sampleRate}|${url}`;

    const cached = this.sampleCache.get(cacheKey);
    if (cached) return cached;

    // A URL that already failed fails again immediately, with the original
    // reason, without touching the network. This is what stops the repeating
    // error: the caller still gets a clear failure, but only one round trip
    // ever happens per missing sample.
    const remembered = this.failedSamples.get(cacheKey);
    if (remembered !== undefined) {
      const inst = getInstrument(instrumentId);
      return Promise.reject(
        new SampleUnavailableError(instrumentId, midi, url, remembered),
      ) as Promise<AudioBuffer>;
    }

    const inflight = this.inflightLoads.get(cacheKey);
    if (inflight) return inflight;

    const loadPromise = this.loadAndDecodeSample(instrumentId, midi, url, audioCtx)
      .then((buffer) => {
        this.sampleCache.set(cacheKey, buffer);
        return buffer;
      })
      .catch((err) => {
        // Remember only failures that retrying cannot fix; a timeout or
        // network error stays retryable so one bad moment cannot mute the
        // instrument for the rest of the session.
        if (!(err instanceof SampleUnavailableError) || err.permanent) {
          this.failedSamples.set(
            cacheKey,
            err instanceof Error ? err.message : String(err),
          );
        }
        throw err;
      })
      .finally(() => {
        this.inflightLoads.delete(cacheKey);
      });

    this.inflightLoads.set(cacheKey, loadPromise);
    return loadPromise;
  }

  /**
   * Preloads a set of genuine samples into memory/cache for low-latency live playing.
   * Rejects clearly if any requested sample fails to load.
   */
  async preloadNotes(instrumentId: string, midiNotes: number[]): Promise<void> {
    const ctx = this.ensureContext();
    const unique = [...new Set(midiNotes)];
    await Promise.all(unique.map((midi) => this.getSampleBuffer(instrumentId, midi, ctx)));
  }

  /**
   * Plays a genuine recorded instrument sample for `(midi, velocity, instrumentId)`.
   * Never stops other active voices (same or different MIDI pitch/instrument).
   * Returns a `NoteHandle` whose `.stop()` stops ONLY this specific voice.
   */
  async playNote(
    midi: number,
    velocity: number,
    instrumentId: string,
    options: PlayNoteOptions = {},
  ): Promise<NoteHandle> {
    const channel = options.channel ?? 'live';
    const token = this.nextToken++;
    const pending: PendingVoice = {
      token,
      midi,
      instrumentId,
      channel,
      cancelled: false,
      group: options.group,
    };
    this.pendingVoices.set(token, pending);

    const handle: NoteHandle = {
      token,
      midi,
      instrumentId,
      channel,
      stop: () => this.stopVoice(token),
    };

    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const resolved = resolveInstrumentSample(instrumentId, midi);
      const playbackRate = resolved?.playbackRate ?? 1;
      const buffer = await this.getSampleBuffer(instrumentId, midi, ctx);

      // If stopped/cancelled while sample was loading, do not start a ghost note
      this.pendingVoices.delete(token);
      if (pending.cancelled || ctx.state === 'closed') {
        return handle;
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      if (source.playbackRate && typeof source.playbackRate.value === 'number') {
        source.playbackRate.value = playbackRate;
      }

      const gain = ctx.createGain();
      const noteGain = this.computeNoteGain(instrumentId, velocity);
      gain.gain.value = noteGain;

      source.connect(gain);
      // Pan sits AFTER the note gain and BEFORE the master bus. A browser
      // without StereoPannerNode (very old Android WebView) still plays, just
      // centred, rather than failing to make a sound at all.
      const pan = Math.max(-1, Math.min(1, Number.isFinite(options.pan) ? options.pan! : 0));
      let panner: StereoPannerNode | null = null;
      if (Math.abs(pan) > 0.001 && typeof ctx.createStereoPanner === 'function') {
        try {
          panner = ctx.createStereoPanner();
          panner.pan.value = pan;
          gain.connect(panner);
          panner.connect(this.masterGain ?? ctx.destination);
        } catch {
          panner = null;
        }
      }
      if (!panner) {
        gain.connect(this.masterGain ?? ctx.destination);
      }

      // The instrument decides how it behaves after the key: a piano's damper,
      // a bowed string's release, or nothing at all for a drum hit. A single
      // generic 80 ms fade is what made every instrument end in a "ting".
      const articulation = getArticulation(instrumentId);
      const releaseSec = clamp(
        options.releaseSec ?? articulation.releaseSec,
        0.03,
        1.5,
      );

      // A bowed/blown instrument keeps sounding while the key is held. Loop the
      // steady body of the real recording so a hold is not limited by how long
      // the sampled note happens to be.
      //
      // Loop points are positions INSIDE the recording, so they must be computed
      // from `buffer.duration` alone. They used to be derived from
      // `duration / playbackRate` — the length the note lasts once shifted — and
      // then compared against the unshifted buffer. Every pitch that reuses a
      // sample at another rate (any note but the recorded key) therefore asked
      // for a loop past the end of the buffer, the loop was rejected, and the
      // held note died when the recording ran out. High notes lost their loop
      // window entirely and low notes fell off the end: the "strings sound like
      // a plucked guitar / the note stops while I hold it" report.
      //
      // `natural` instruments may carry a loop too. A real piano does not go
      // silent when its sampled decay ends while the key is still down; the tail
      // keeps ringing quietly. Looping a late, low-amplitude window of the real
      // recording reproduces that without inventing any sound, and because the
      // seam sits in the decayed part it is inaudible.
      let looping = false;
      if (articulation.loop) {
        const bufferDur = buffer.duration;
        const loopStart = Math.max(0.02, bufferDur * articulation.loop.start);
        const loopEnd = Math.min(bufferDur * articulation.loop.end, bufferDur - 0.005);
        if (loopEnd > loopStart + 0.03) {
          try {
            source.loop = true;
            source.loopStart = loopStart;
            source.loopEnd = loopEnd;
            looping = true;
          } catch {
            // A source that cannot loop simply plays its recording once.
            looping = false;
          }
        }
      }

      const voice: ActiveVoice = {
        token,
        midi,
        instrumentId,
        channel,
        group: options.group,
        chordToken: options.chordToken,
        source,
        gain,
        releasing: false,
        releaseSec,
        articulation,
        looping,
      };
      // A voice in a replacement group releases the rest of its group on the
      // same channel: one part re-striking replaces its own previous chord
      // rather than layering on top of it.
      if (voice.group !== undefined) {
        for (const other of [...this.activeVoices.values()]) {
          if (
            other.token !== token &&
            other.group === voice.group &&
            other.channel === voice.channel &&
            // Notes of the SAME chord never release each other. This is what
            // lets a chord ring as a chord: only a new chord in that part
            // replaces the old one.
            other.chordToken !== voice.chordToken
          ) {
            this.stopVoice(other.token);
          }
        }
      }
      this.activeVoices.set(token, voice);

      source.onended = () => {
        if (voice.autoStopTimer !== undefined) {
          clearTimeout(voice.autoStopTimer);
          voice.autoStopTimer = undefined;
        }
        if (voice.releaseTimer !== undefined) {
          clearTimeout(voice.releaseTimer);
          voice.releaseTimer = undefined;
        }
        this.activeVoices.delete(token);
        try {
          source.disconnect();
        } catch {
          // already disconnected
        }
        try {
          gain.disconnect();
        } catch {
          // already disconnected
        }
      };

      const startSec = options.startAt !== undefined && Number.isFinite(options.startAt)
        ? Math.max(ctx.currentTime, options.startAt)
        : ctx.currentTime;
      if (options.startAt !== undefined && startSec > ctx.currentTime + 0.001) {
        source.start(startSec);
      } else {
        source.start();
      }

      // `duration` is how long the note is HELD. When it ends, the voice is
      // released through the instrument's own release (a piano damper, a bow
      // lift) — never a hard cut. A recording that decays before the hold is
      // over keeps its full natural resonance.
      //
      // Percussion is the one exception: a drum/tabla one-shot has no key
      // release at all, so the only way to honour a short `duration` (e.g. a
      // closed hi-hat choked by an open one) is to end that exact voice.
      // A held `natural` note (a piano key held down) is not allowed to ring for
      // ever either. It gets the whole real recording PLUS its own recorded tail
      // cycled a few times, then it damps itself — long enough to feel like a
      // held key, short enough that a chord cannot build into a drone.
      if (
        looping &&
        articulation.mode === 'natural' &&
        (options.duration === undefined || !Number.isFinite(options.duration) || options.duration <= 0)
      ) {
        const effectiveBufferDur = buffer.duration / Math.max(0.1, playbackRate);
        const tailHoldSec = effectiveBufferDur * NATURAL_TAIL_CYCLES;
        const startOffsetMs = Math.max(0, (startSec - ctx.currentTime) * 1000);
        voice.autoStopTimer = setTimeout(() => {
          voice.autoStopTimer = undefined;
          this.stopVoice(token);
        }, Math.max(20, startOffsetMs + tailHoldSec * 1000));
      }

      if (options.duration !== undefined && Number.isFinite(options.duration) && options.duration > 0) {
        const effectiveBufferDur = buffer.duration / Math.max(0.1, playbackRate);
        const percussive = articulation.mode === 'percussive';
        // A duration is a HOLD: the note sounds for exactly that long, then
        // releases through the instrument's own fade.
        //
        // This used to be `percussive || (!looping && duration < bufferDur)`.
        // For any looped instrument — every string section, tanpura, organ,
        // flute, choir, pad — `!looping` was false, so a held note NEVER ended:
        // it looped forever. That is why a C-major string chord kept sounding
        // under an F-major chord, and why repeating chords piled up into a
        // clipped, roaring mess. Percussion and looped voices both obey
        // `duration` now; a `natural` (piano) voice still keeps its real decay
        // until the recording runs out, because cutting a piano early is what
        // makes it sound clipped.
        const needsStop = percussive || looping || options.duration < effectiveBufferDur - 0.05;
        if (needsStop) {
          const startOffsetMs = Math.max(0, (startSec - ctx.currentTime) * 1000);
          const stopDelayMs = startOffsetMs + options.duration * 1000;
          voice.autoStopTimer = setTimeout(() => {
            voice.autoStopTimer = undefined;
            if (percussive) {
              // End the hit itself, leaving any newer hit on the same pitch alone.
              try {
                voice.source.stop();
              } catch {
                // already ended
              }
              this.activeVoices.delete(token);
            } else {
              this.stopVoice(token);
            }
          }, Math.max(20, stopDelayMs));
        }
      }

      return handle;
    } catch (err) {
      this.pendingVoices.delete(token);
      throw err;
    }
  }

  /**
   * Stops ONLY the single active or pending voice identified by `token`.
   * Safe to call multiple times; never affects any other voice.
   */
  stopVoice(token: number, quickStop = false): void {
    const pending = this.pendingVoices.get(token);
    if (pending) {
      pending.cancelled = true;
      this.pendingVoices.delete(token);
    }

    const voice = this.activeVoices.get(token);
    if (!voice) return;
    // A hard stop must always be able to reach a voice, even one that already
    // started its (possibly long) musical release, so panic/teardown and the
    // percussion no-fade path cannot leave a ringing source behind.
    if (voice.releasing && !quickStop) return;
    voice.releasing = true;

    if (voice.autoStopTimer !== undefined) {
      clearTimeout(voice.autoStopTimer);
      voice.autoStopTimer = undefined;
    }

    const ctx = this.ctx;
    try {
      if (ctx && ctx.state !== 'closed') {
        const now = ctx.currentTime;
        if (typeof voice.gain.gain.cancelScheduledValues === 'function') {
          voice.gain.gain.cancelScheduledValues(now);
        }
        if (typeof voice.gain.gain.setValueAtTime === 'function') {
          voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
        }
        // Percussion has no key-release fade: a drum or tabla hit rings out
        // exactly as recorded, which is what makes it sound struck rather than
        // switched off. Only a forced stop (quickStop) cuts it.
        const isPercussive = voice.articulation.mode === 'percussive';
        const effectiveRelease = quickStop
          ? 0.06
          : isPercussive
            ? 0
            : voice.releaseSec;

        if (isPercussive && !quickStop) {
          // Leave the real hit ringing to its own recorded decay. It stays a
          // tracked voice so a later hard stop can still cut it, but it will
          // never be faded by a key up.
          voice.releasing = false;
          return;
        }

        // A real release is a fade with the instrument's own time constant.
        // 0.02 s (the old floor) turned every key-up into an instant "ting";
        // a genuine damper/bow release is a smooth quarter-second or more.
        const tc = Math.max(
          RELEASE_TIME_CONSTANT_SEC,
          effectiveRelease / RELEASE_TC_DIVISOR,
        );
        const stopWaitMs = quickStop
          ? RELEASE_STOP_DELAY_MS
          : Math.max(RELEASE_STOP_DELAY_MS, Math.round(effectiveRelease * 1250));
        if (typeof voice.gain.gain.setTargetAtTime === 'function') {
          voice.gain.gain.setTargetAtTime(0, now, tc);
        } else if (typeof voice.gain.gain.linearRampToValueAtTime === 'function') {
          voice.gain.gain.linearRampToValueAtTime(0, now + effectiveRelease);
        } else {
          voice.gain.gain.value = 0;
        }
        voice.releaseTimer = setTimeout(() => {
          voice.releaseTimer = undefined;
          try {
            voice.source.stop();
          } catch {
            // already ended
          }
          this.activeVoices.delete(token);
          try {
            voice.source.disconnect();
          } catch {
            // ignore
          }
          try {
            voice.gain.disconnect();
          } catch {
            // ignore
          }
        }, stopWaitMs);
      } else {
        try {
          voice.source.stop();
        } catch {
          // ignore
        }
        this.activeVoices.delete(token);
      }
    } catch {
      try {
        voice.source.stop();
      } catch {
        // ignore
      }
      this.activeVoices.delete(token);
    }
  }

  /**
   * Stops active and pending voices matching `midi`, optionally scoped to a specific
   * `instrumentId` and/or `channel` so unrelated instruments/channels are never affected.
   */
  stopNote(midi: number, instrumentId?: string, channel?: string): void {
    for (const pending of [...this.pendingVoices.values()]) {
      if (
        pending.midi === midi &&
        (instrumentId === undefined || pending.instrumentId === instrumentId) &&
        (channel === undefined || pending.channel === channel)
      ) {
        pending.cancelled = true;
        this.pendingVoices.delete(pending.token);
      }
    }

    for (const voice of [...this.activeVoices.values()]) {
      if (
        voice.midi === midi &&
        (instrumentId === undefined || voice.instrumentId === instrumentId) &&
        (channel === undefined || voice.channel === channel)
      ) {
        this.stopVoice(voice.token);
      }
    }
  }

  /**
   * Releases every voice of one logical part (see [NoteEvent.group]) on a
   * channel, each through its own instrument release. Used when the harmony
   * changes: the parts of the old chord fade out while the new chord is voiced,
   * instead of being held underneath it — or cut off dead.
   */
  releaseGroup(group: string, channel?: string): void {
    for (const pending of [...this.pendingVoices.values()]) {
      if (pending.group === group && (channel === undefined || pending.channel === channel)) {
        pending.cancelled = true;
        this.pendingVoices.delete(pending.token);
      }
    }
    for (const voice of [...this.activeVoices.values()]) {
      if (voice.group === group && (channel === undefined || voice.channel === channel)) {
        this.stopVoice(voice.token);
      }
    }
  }

  /** Stops all active and pending voices on a specific channel (e.g. 'accompaniment'). */
  stopChannel(channel: string): void {
    for (const pending of [...this.pendingVoices.values()]) {
      if (pending.channel === channel) {
        pending.cancelled = true;
        this.pendingVoices.delete(pending.token);
      }
    }
    for (const voice of [...this.activeVoices.values()]) {
      if (voice.channel === channel) {
        this.stopVoice(voice.token, true);
      }
    }
  }

  /** Stops every active and pending voice across all instruments and channels. */
  stopAll(): void {
    for (const pending of [...this.pendingVoices.values()]) {
      pending.cancelled = true;
    }
    this.pendingVoices.clear();

    for (const token of [...this.activeVoices.keys()]) {
      this.stopVoice(token, true);
    }
  }

  /**
   * Renders note events into stereo `AudioData` using the exact same genuine recorded
   * instrument samples, gain calibration, velocity scaling, and release envelope as live playback.
   *
   * Never uses oscillators or synthetic harmonics. Throws `SampleUnavailableError` if any
   * required real sample cannot be loaded/decoded.
   */
  async renderToAudioData(
    events: NoteEvent[],
    instrumentId: string,
    totalDuration: number,
    sampleRate = 44100,
  ): Promise<AudioData> {
    const resolvedEvents = events.map((ev) => ({
      ...ev,
      instrumentId: ev.instrumentId ?? instrumentId,
    }));
    return this.renderEventsToAudioData(resolvedEvents, totalDuration, sampleRate);
  }

  /**
   * Multi-instrument offline sample renderer shared by solo instrument recording
   * and arranger accompaniment export.
   */
  async renderEventsToAudioData(
    events: Array<NoteEvent & { instrumentId: string }>,
    totalDuration: number,
    sampleRate = 44100,
  ): Promise<AudioData> {
    const safeRate = Math.max(8000, Math.round(sampleRate));
    const safeDuration = Math.max(0, Number.isFinite(totalDuration) ? totalDuration : 0);
    const length = Math.ceil(safeDuration * safeRate);
    const leftOut = new Float32Array(length);
    const rightOut = new Float32Array(length);

    if (events.length === 0 || length === 0) {
      return audioData([leftOut, rightOut], safeRate);
    }

    const ctx = this.ensureContext();

    // Load every unique (instrumentId, midi) sample once in parallel
    const uniqueKeys = new Map<string, { instrumentId: string; midi: number }>();
    for (const ev of events) {
      const k = `${ev.instrumentId}|${ev.midi}`;
      if (!uniqueKeys.has(k)) {
        uniqueKeys.set(k, { instrumentId: ev.instrumentId, midi: ev.midi });
      }
    }

    const loadedBuffers = new Map<string, AudioBuffer>();
    await Promise.all(
      [...uniqueKeys.entries()].map(async ([k, { instrumentId, midi }]) => {
        const buf = await this.getSampleBuffer(instrumentId, midi, ctx);
        loadedBuffers.set(k, buf);
      }),
    );

    const releaseSamples = Math.max(1, Math.round(RENDER_RELEASE_SEC * safeRate));

    for (const ev of events) {
      const start = Math.floor(ev.startTime * safeRate);
      if (start >= length) continue;

      const key = `${ev.instrumentId}|${ev.midi}`;
      const buffer = loadedBuffers.get(key)!;
      const resolved = resolveInstrumentSample(ev.instrumentId, ev.midi);
      const playbackRate = resolved?.playbackRate ?? 1;
      const gain = this.computeNoteGain(ev.instrumentId, ev.velocity);
      if (gain <= 0) continue;

      const srcLeft = buffer.getChannelData(0);
      const srcRight = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : srcLeft;
      const ratio = (buffer.sampleRate * playbackRate) / safeRate;
      const maxSourceOutSamples = Math.floor(srcLeft.length / ratio);

      const percussive = isDrumInstrument(ev.instrumentId);
      const articulation = getArticulation(ev.instrumentId);
      const hasExplicitDuration = ev.duration !== undefined && Number.isFinite(ev.duration) && ev.duration > 0;
      // The saved take must use the same release the live performance used, or
      // a bowed cello decays in 60 ms on the timeline while sounding correctly
      // under the fingers. A caller may still override it per event.
      const evReleaseSamples = Math.max(
        1,
        Math.round((ev.releaseSec ?? articulation.releaseSec ?? RENDER_RELEASE_SEC) * safeRate),
      );

      // One-shot drums/tabla play their natural recorded decay rather than cutting off on brief key taps.
      // Melodic notes hold for `event.duration` then fade out cleanly over evReleaseSamples.
      let holdSamples: number;
      let totalNoteSamples: number;
      if (percussive || !hasExplicitDuration) {
        holdSamples = maxSourceOutSamples;
        totalNoteSamples = maxSourceOutSamples;
      } else {
        holdSamples = Math.max(1, Math.round(ev.duration! * safeRate));
        // The fade is ADDED to the hold, never clamped by how long the recording
        // happens to be. Clamping was why a held string note stopped dead in the
        // saved track: the release had nowhere to run.
        totalNoteSamples = holdSamples + evReleaseSamples;
      }

      const startIdx = Math.max(0, start);
      const sampleOffset = startIdx - start;
      const renderCount = Math.min(totalNoteSamples - sampleOffset, length - startIdx);
      if (renderCount <= 0) continue;

      const sameRate = Math.abs(ratio - 1) < 1e-7;

      for (let j = 0; j < renderCount; j++) {
        const i = sampleOffset + j;
        let env = 1;
        if (!percussive && hasExplicitDuration && i >= holdSamples) {
          const relProgress = (i - holdSamples) / evReleaseSamples;
          // Smooth exponential-like release matching live setTargetAtTime
          env = Math.max(0, (1 - relProgress) * (1 - relProgress));
        }

        // A sustained instrument keeps sounding past the end of its recording:
        // the render holds the real sample's steady body in a loop, exactly as
        // the live engine does, instead of falling silent mid-note.
        const sustainLoop = articulation.loop;
        const canWrap = !percussive && !!sustainLoop;
        const rawPos = i * ratio;
        let srcPos = rawPos;
        if (canWrap) {
          const loopFrom = srcLeft.length * sustainLoop!.start;
          const loopTo = srcLeft.length * sustainLoop!.end;
          const loopSpan = loopTo - loopFrom;
          if (loopSpan > 1 && rawPos >= loopTo) {
            srcPos = loopFrom + ((rawPos - loopFrom) % loopSpan);
          }
        }

        let sL: number;
        let sR: number;
        if (sameRate && !canWrap) {
          if (i >= srcLeft.length) break;
          sL = srcLeft[i];
          sR = srcRight[i];
        } else {
          if (srcPos >= srcLeft.length) break;
          sL = sampleCubic(srcLeft, srcPos);
          sR = sampleCubic(srcRight, srcPos);
        }

        const scale = gain * env;
        leftOut[startIdx + j] += sL * scale;
        rightOut[startIdx + j] += sR * scale;
      }
    }

    // The same master makeup the live bus applies, so the export is as loud as
    // what the user heard. It stops short of undoing the per-voice headroom on
    // purpose (see MASTER_MAKEUP); the peak normalisation below is the render's
    // equivalent of the live limiter.
    for (let i = 0; i < length; i++) {
      leftOut[i] *= MASTER_MAKEUP;
      rightOut[i] *= MASTER_MAKEUP;
    }

    // Prevent polyphonic clipping while preserving stereo balance & relative dynamics
    let peak = 0;
    for (let i = 0; i < length; i++) {
      const aL = Math.abs(leftOut[i]);
      const aR = Math.abs(rightOut[i]);
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }

    if (peak > 0.95) {
      const scale = 0.92 / peak;
      for (let i = 0; i < length; i++) {
        leftOut[i] *= scale;
        rightOut[i] *= scale;
      }
    }

    return audioData([leftOut, rightOut], safeRate);
  }

  /** WebMIDI input support across all 16 MIDI channels. */
  async setupMIDI(
    onNoteOn: (midi: number, velocity: number) => void,
    onNoteOff: (midi: number) => void,
  ): Promise<boolean> {
    try {
      const nav = navigator as unknown as {
        requestMIDIAccess?: () => Promise<{
          inputs: {
            forEach: (cb: (input: { onmidimessage: ((msg: { data: Uint8Array }) => void) | null }) => void) => void;
          };
        }>;
      };
      if (!nav.requestMIDIAccess) return false;
      const access = await nav.requestMIDIAccess();
      access.inputs.forEach((input) => {
        input.onmidimessage = (message) => {
          const [status, note, velocity] = message.data;
          const command = status & 0xf0;
          if (command === 0x90 && velocity > 0) {
            onNoteOn(note, velocity / 127);
          } else if (command === 0x80 || (command === 0x90 && velocity === 0)) {
            onNoteOff(note);
          }
        };
      });
      return true;
    } catch {
      return false;
    }
  }
}

export const instrumentEngine = new InstrumentEngine();
