import { clamp } from '../types';
import { getSharedAudioContext } from './audioContext';

export interface ScheduledClip {
  id: string;
  buffer: AudioBuffer;
  /** Timeline start, seconds. */
  start: number;
  /** Offset into the AudioBuffer, seconds. */
  sourceStart: number;
  /** Playable length, seconds. */
  duration: number;
  /** Linear gain for this clip (track volume, mute/solo and clip gain already applied). */
  gain: number;
}

export interface EngineCallbacks {
  onPosition?: (position: number) => void;
  onEnded?: () => void;
}

interface ActiveSource {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/**
 * One playback clock for every track. All sources are scheduled against the
 * same AudioContext.currentTime, so tracks cannot drift relative to each other.
 */
export class PlaybackEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;
  private active: ActiveSource[] = [];
  private clips: ScheduledClip[] = [];
  private callbacks: EngineCallbacks = {};
  private timer: ReturnType<typeof setInterval> | null = null;
  private speechPoll: ReturnType<typeof setInterval> | null = null;
  private originContextTime = 0;
  private originTimeline = 0;
  private position = 0;
  private duration = 0;
  private playing = false;
  private paused = false;
  private token = 0;
  private volume = 0.85;
  private ducked = false;
  /**
   * True only when this engine created its own context. The shared app context
   * outlives any one engine, and closing it here would silence the keyboard (or
   * the backing bed) mid-note.
   */
  private ownsContext = false;

  constructor(
    private readonly contextFactory: () => AudioContext = getSharedAudioContext,
    /**
     * Declares whether `contextFactory` hands back a context this engine owns.
     * Defaults to "own it" for an injected factory so tests keep their teardown;
     * the shared app context is explicitly not owned.
     */
    private readonly factoryOwnsContext: boolean = true,
  ) {}

  private ensureContext(): AudioContext {
    if (this.context && this.context.state !== 'closed') return this.context;
    const context = this.contextFactory();
    this.ownsContext = this.factoryOwnsContext;
    const master = context.createGain();
    master.gain.value = this.volume;
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;
    master.connect(limiter);
    limiter.connect(context.destination);
    this.context = context;
    this.master = master;
    this.limiterNode = limiter;
    this.startSpeechDucking();
    return context;
  }

  private startSpeechDucking(): void {
    if (this.speechPoll || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    // Screen reader / speech synthesis output should not distort or rapidly gate
    // music. The synthesis object is captured once: a poll that resolves `window`
    // again on every tick throws as soon as the page (or a test worker) goes
    // away, and that used to leak one timer per engine for the life of the tab.
    const synthesis = window.speechSynthesis;
    const poll = () => {
      // Nothing left to duck (closed context, or never opened one): release the
      // timer rather than polling forever.
      if (!this.context || this.context.state === 'closed') {
        stop();
        return;
      }
      const speaking = Boolean(synthesis?.speaking);
      if (speaking === this.ducked) return;
      this.ducked = speaking;
      if (this.master && this.context) {
        this.master.gain.setTargetAtTime(this.volume * (speaking ? 0.28 : 1), this.context.currentTime, 0.08);
      }
    };
    const stop = () => {
      if (this.speechPoll) clearInterval(this.speechPoll);
      this.speechPoll = null;
    };
    this.speechPoll = setInterval(poll, 220);
  }

  private clearSources(): void {
    this.token++;
    for (const { source, gain } of this.active) {
      source.onended = null;
      try { source.stop(); } catch { /* already ended */ }
      source.disconnect();
      gain.disconnect();
    }
    this.active = [];
  }

  private clearTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setVolume(value: number): void {
    this.volume = clamp(value, 0, 1);
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(this.volume * (this.ducked ? 0.28 : 1), this.context.currentTime, 0.02);
    }
  }

  getPosition(): number {
    if (this.playing && this.context) {
      return clamp(this.originTimeline + (this.context.currentTime - this.originContextTime), 0, this.duration);
    }
    return this.position;
  }

  /**
   * AudioContext time at which `getOriginTimeline()` occurs. Exposed so a
   * microphone capture on the same AudioContext can be aligned sample-exactly
   * with playback instead of guessing a latency.
   */
  getOriginContextTime(): number {
    return this.originContextTime;
  }

  /** Timeline position (seconds) that corresponds to `getOriginContextTime()`. */
  getOriginTimeline(): number {
    return this.originTimeline;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  isPaused(): boolean {
    return this.paused;
  }

  /**
   * Stops any previous playback engine first — only one clock can own the graph.
   *
   * `scheduleLeadSeconds` is the gap left between `currentTime` and the first
   * rendered frame. A fresh start leaves a small lead so sources are always
   * scheduled in the future; a resume after a pause must use 0, because the
   * microphone has already resumed capturing and any lead would make the music
   * start that much later than the vocal.
   */
  /**
   * Playback starting at an explicit AudioContext timestamp.
   *
   * Recording uses this so the backing track begins on exactly the same clock
   * value the microphone is armed at; the value is clamped to "now" only when
   * the caller's timestamp has already passed. `getOriginContextTime()` then
   * reports the real scheduled origin, which is what the take is placed against.
   */
  async playAt(
    clips: ScheduledClip[],
    from: number,
    duration: number,
    callbacks: EngineCallbacks = {},
    originContextTime?: number,
  ): Promise<void> {
    if (originContextTime === undefined || !Number.isFinite(originContextTime)) {
      return this.play(clips, from, duration, callbacks);
    }
    const context = this.ensureContext();
    // `interrupted` is iOS's way of saying suspended; both would schedule
    // sources on a clock that never advances, i.e. total silence.
    if (context.state === 'suspended' || context.state === 'interrupted') {
      await context.resume().catch(() => undefined);
    }
    const lead = Math.max(0, originContextTime - context.currentTime);
    return this.play(clips, from, duration, callbacks, { scheduleLeadSeconds: lead });
  }

  /**
   * Starts (or restarts) synchronized playback of all scheduled clips.
   *
   * `scheduleLeadSeconds` exists for the recording path: a fresh start leaves a
   * lead so sources are always scheduled in the future, at the exact timestamp
   * that is reported back as the origin — never the moment the scheduler ran.
   */
  async play(
    clips: ScheduledClip[],
    from: number,
    duration: number,
    callbacks: EngineCallbacks = {},
    options: { scheduleLeadSeconds?: number } = {},
  ): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'suspended') await context.resume();
    this.clearSources();
    this.clearTimer();
    this.clips = clips;
    this.duration = Math.max(0, duration);
    this.callbacks = callbacks;
    const startAt = clamp(from, 0, this.duration);
    this.position = startAt;
    this.paused = false;
    if (this.duration <= 0 || startAt >= this.duration) {
      this.playing = false;
      callbacks.onEnded?.();
      return;
    }
    const lead = Number.isFinite(options.scheduleLeadSeconds)
      ? Math.max(0, options.scheduleLeadSeconds!)
      : 0.045;
    const now = context.currentTime + lead;
    this.originContextTime = now;
    this.originTimeline = startAt;
    const currentToken = this.token;
    for (const clip of clips) {
      if (!clip.buffer || clip.duration <= 0 || clip.gain === 0) continue;
      const relativeStart = clip.start - startAt;
      const localOffset = clip.sourceStart + Math.max(0, -relativeStart);
      const maxFromSource = Math.max(0, clip.buffer.duration - localOffset);
      const playable = Math.min(clip.duration - Math.max(0, -relativeStart), maxFromSource);
      if (playable <= 0.0005 || relativeStart >= (this.duration - startAt)) continue;
      const source = context.createBufferSource();
      source.buffer = clip.buffer;
      const gain = context.createGain();
      gain.gain.value = clamp(clip.gain, 0, 4);
      source.connect(gain);
      gain.connect(this.master ?? context.destination);
      const when = now + Math.max(0, relativeStart);
      try {
        source.start(when, Math.max(0, localOffset), playable);
      } catch (error) {
        source.disconnect();
        gain.disconnect();
        throw new Error(`Could not start audio: ${(error as Error).message}`);
      }
      source.onended = () => {
        if (currentToken !== this.token) return;
        source.disconnect();
        gain.disconnect();
      };
      this.active.push({ source, gain });
    }
    this.playing = true;
    this.timer = setInterval(() => {
      if (currentToken !== this.token || !this.playing) return;
      const position = this.getPosition();
      this.callbacks.onPosition?.(position);
      if (position >= this.duration - 0.005) {
        const ended = this.callbacks.onEnded;
        this.stopInternal(true);
        this.position = this.duration;
        this.callbacks.onPosition?.(this.duration);
        ended?.();
      }
    }, 40);
  }

  private stopInternal(keepPaused: boolean): void {
    this.clearSources();
    this.clearTimer();
    this.playing = false;
    this.paused = keepPaused;
  }

  pause(): number {
    if (!this.playing) return this.position;
    const position = this.getPosition();
    this.stopInternal(true);
    this.position = position;
    return position;
  }

  async resume(): Promise<void> {
    if (this.playing) return;
    if (!this.clips.length) {
      this.paused = false;
      return;
    }
    // A resume after a pause is still the first gesture some users give the
    // page, so the clock may be asleep. Resuming it is what makes sound.
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      await ctx.resume().catch(() => undefined);
    }
    // No lead-in: capture resumed at the same instant, so the backing must resume now.
    await this.play(this.clips, this.position, this.duration, this.callbacks, { scheduleLeadSeconds: 0 });
  }

  stop(): void {
    this.stopInternal(false);
    this.position = 0;
    this.callbacks.onPosition?.(0);
    // A stopped engine holds no resources. BackgroundPlaybackMonitor.dispose()
    // calls stop() for a borrowed AudioContext instead of dispose(), so without
    // this the speech poll kept running for the life of the page (and touched
    // `window` after a test worker had torn its environment down).
    this.stopSpeechDucking();
  }

  private stopSpeechDucking(): void {
    if (this.speechPoll) clearInterval(this.speechPoll);
    this.speechPoll = null;
    this.ducked = false;
  }

  async seek(seconds: number): Promise<void> {
    const target = clamp(seconds, 0, this.duration);
    if (this.playing) {
      await this.play(this.clips, target, this.duration, this.callbacks);
    } else {
      // Idle or paused: just move the cursor. Not marked paused so Play
      // always starts a fresh, correctly scheduled pass.
      this.position = target;
      this.paused = false;
      this.callbacks.onPosition?.(target);
    }
  }

  async skip(seconds: number, fallbackSkip = 5): Promise<number> {
    const delta = Number.isFinite(seconds) ? seconds : fallbackSkip;
    const target = clamp(this.getPosition() + delta, 0, this.duration);
    await this.seek(target);
    return target;
  }

  async restart(): Promise<void> {
    await this.play(this.clips, 0, this.duration, this.callbacks);
  }

  /** Called when a project is closed, media changes, or the editor unmounts. */
  async dispose(): Promise<void> {
    this.stopInternal(false);
    this.stopSpeechDucking();
    this.active = [];
    this.clips = [];
    this.callbacks = {};
    const context = this.context;
    this.context = null;
    this.master = null;
    this.limiterNode = null;
    if (this.ownsContext && context && context.state !== 'closed') {
      await context.close().catch(() => undefined);
    }
    this.ownsContext = false;
  }
}

