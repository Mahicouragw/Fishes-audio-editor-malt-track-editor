import { clamp, type VocalEffectsConfig } from '../types';
import { getSharedAudioContext } from './audioContext';
import { createLiveEffectsNode, type LiveEffectsHandle } from './realtimeVocalNode';

/**
 * Every start and stop is faded over this many seconds. A source cut at a
 * non-zero sample is a click; a few milliseconds of ramp removes it on seek,
 * skip, pause and the start of a new position.
 */
export const PLAYBACK_FADE_SECONDS = 0.008;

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
  /**
   * Live vocal effects for this clip.
   *
   * When present, the clip's buffer must NOT already contain those effects:
   * this chain is inserted into the graph, after the clip gain and before the
   * master, and applies them once. Setting both would double the reverb and the
   * level, which is exactly what "no duplicate effects, no double
   * amplification" forbids. `StudioPage` is responsible for choosing one path
   * or the other, never both - see `realtimeEligibility.ts`.
   */
  live?: {
    effects: VocalEffectsConfig;
    /** Whether the source is mono and so needs synthesised stereo width. */
    decorrelate: boolean;
    /** Per-clip id so a settings change can be routed to the right nodes. */
    key: string;
  };
}

export interface EngineCallbacks {
  onPosition?: (position: number) => void;
  onEnded?: () => void;
}

interface ActiveSource {
  source: AudioBufferSourceNode;
  gain: GainNode;
  /** Clip id, so a mixer change can be routed to this clip's gain live. */
  id: string;
  /** Present only for a clip that is running through the live effects chain. */
  live?: { key: string; handle: LiveEffectsHandle; out: GainNode };
}

/**
 * Structural comparison for effect settings, so an unchanged panel render does
 * not post a message to the audio thread. JSON is adequate here: the config is
 * plain numbers, booleans and strings, and it is small.
 */
function sameEffects(a: VocalEffectsConfig, b: VocalEffectsConfig): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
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
  /**
   * Live effect handles by clip key. A handle is created once per clip and kept
   * across seeks and skips, so moving the playhead never tears down and rebuilds
   * the worklet (that rebuild was a gap, then a cold start with no tails).
   */
  private livePool = new Map<string, LiveEffectsHandle>();
  /**
   * Per-chain output gain, between the effect node and the master. A chain is
   * faded here on stop and seek, so a ringing reverb tail goes out smoothly
   * instead of being cut (a cut is a click). The chain is never disconnected
   * while its tail may still be audible.
   */
  private liveOut = new Map<string, GainNode>();
  /** The last settings applied to each live clip, so a redundant update is skipped. */
  private liveSettings = new Map<string, { effects: VocalEffectsConfig; decorrelate: boolean }>();
  /**
   * Bumped by every start and stop. A play() that is still waiting for its live
   * nodes checks it before scheduling, so an older call can never schedule
   * sources after a newer call or a stop.
   */
  private generation = 0;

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
    // Chains belong to the context that built them; a new context starts fresh.
    this.livePool.clear();
    this.liveOut.clear();
    this.liveSettings.clear();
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

  /**
   * Fades every active source out over a few milliseconds, then stops it. The
   * live handles stay in the pool; only their input is removed.
   */
  private clearSources(): void {
    this.token++;
    const now = this.context?.currentTime ?? 0;
    for (const { source, gain, live } of this.active) {
      source.onended = null;
      if (live) this.fadeOut(live.out, now);
      try {
        const level = gain.gain.value;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(level, now);
        gain.gain.linearRampToValueAtTime(0, now + PLAYBACK_FADE_SECONDS);
        source.stop(now + PLAYBACK_FADE_SECONDS + 0.002);
      } catch {
        try { source.stop(); } catch { /* already ended */ }
      }
      // Detach after the fade has finished, never while it is still audible.
      setTimeout(() => {
        try { source.disconnect(); gain.disconnect(); } catch { /* already gone */ }
      }, (PLAYBACK_FADE_SECONDS + 0.05) * 1000);
    }
    this.active = [];
  }

  private fadeOut(node: GainNode, now: number): void {
    try {
      const level = node.gain.value;
      node.gain.cancelScheduledValues(now);
      node.gain.setValueAtTime(level, now);
      node.gain.linearRampToValueAtTime(0, now + PLAYBACK_FADE_SECONDS);
    } catch { /* a test double or a closed context: nothing to fade */ }
  }

  /** Destroys every pooled live handle. Called on stop and dispose only. */
  private releaseLivePool(): void {
    for (const handle of this.livePool.values()) {
      try { handle.node.disconnect(); } catch { /* already gone */ }
    }
    for (const out of this.liveOut.values()) {
      try { out.disconnect(); } catch { /* already gone */ }
    }
    this.livePool.clear();
    this.liveOut.clear();
    this.liveSettings.clear();
  }

  /** Drops pooled handles whose clip is no longer part of the playlist. */
  private pruneLivePool(clips: ScheduledClip[]): void {
    const keep = new Set(clips.flatMap((c) => (c.live ? [c.live.key] : [])));
    for (const [key, handle] of this.livePool) {
      if (keep.has(key)) continue;
      try { handle.node.disconnect(); } catch { /* already gone */ }
      try { this.liveOut.get(key)?.disconnect(); } catch { /* already gone */ }
      this.livePool.delete(key);
      this.liveOut.delete(key);
      this.liveSettings.delete(key);
    }
  }

  /**
   * Push a new gain onto every playing instance of a clip — the mixer's volume
   * slider works DURING playback, all the way down to a true zero (the "0% but
   * still loud" bug: gain used to be baked at schedule time and could not move).
   */
  updateClipGain(clipId: string, gain: number): void {
    const value = clamp(gain, 0, 4);
    for (const entry of this.active) {
      if (entry.id !== clipId) continue;
      entry.gain.gain.setTargetAtTime(value, this.context?.currentTime ?? 0, 0.015);
    }
  }

  /**
   * Pushes new vocal-effect settings to a clip that is already playing.
   *
   * This is what makes a slider audible during playback: it posts new
   * coefficients to the running node, so nothing is re-rendered, nothing is
   * re-scheduled and no sample is dropped. Returns true when that clip is
   * currently playing through its live chain.
   */
  updateLiveEffects(key: string, effects: VocalEffectsConfig, decorrelate: boolean): boolean {
    const handle = this.livePool.get(key);
    if (!handle || !this.active.some((a) => a.live?.key === key)) return false;
    const previous = this.liveSettings.get(key);
    // Skip a message that would only re-apply identical settings, which would
    // otherwise arrive on every render of the panel.
    if (previous && previous.decorrelate === decorrelate && sameEffects(previous.effects, effects)) return true;
    handle.configure(effects, decorrelate);
    this.liveSettings.set(key, { effects, decorrelate });
    return true;
  }

  /** Clears every live chain's tails. Used on seek, stop and track switch. */
  resetLiveEffects(): void {
    for (const handle of this.livePool.values()) handle.reset();
  }

  /** Keys of the clips currently running through a live effects chain. */
  liveClipKeys(): string[] {
    const keys = new Set<string>();
    for (const entry of this.active) if (entry.live) keys.add(entry.live.key);
    return [...keys];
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
      // Before the scheduled origin the audio has not started, so the playhead
    // holds at the origin timeline rather than counting backwards. Counting
    // backwards is what made two quick skips land 0.1 s short.
    const elapsed = Math.max(0, this.context.currentTime - this.originContextTime);
    return clamp(this.originTimeline + elapsed, 0, this.duration);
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
    return this.play(clips, from, duration, callbacks, { scheduleAtContextTime: originContextTime });
  }

  /**
   * Starts (or restarts) synchronized playback of all scheduled clips.
   *
   * Two rules keep the clock honest:
   *   - Live effect nodes are prepared BEFORE anything is scheduled, so a slow
   *     worklet start can no longer push a clip late against the playhead.
   *   - Only the newest call schedules. An older call still waiting for its nodes
   *     sees a new generation and returns without touching the graph.
   *
   * `scheduleLeadSeconds` is the gap left between `currentTime` and the first
   * rendered frame; `scheduleAtContextTime` pins the origin exactly (recording).
   */
  async play(
    clips: ScheduledClip[],
    from: number,
    duration: number,
    callbacks: EngineCallbacks = {},
    options: { scheduleLeadSeconds?: number; scheduleAtContextTime?: number } = {},
  ): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'suspended') await context.resume();
    const generation = ++this.generation;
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
    // The clock already reads the new target while the live nodes come up, so a
    // skip pressed during that wait counts from where the user is going.
    this.playing = true;
    this.originTimeline = startAt;
    this.originContextTime = context.currentTime;
    const currentToken = this.token;

    // 1. Live nodes first. This is the only await, and nothing is scheduled yet.
    this.pruneLivePool(clips);
    const liveHandles = new Map<string, LiveEffectsHandle | null>();
    for (const clip of clips) {
      if (!clip.live || liveHandles.has(clip.live.key)) continue;
      let handle: LiveEffectsHandle | null = this.livePool.get(clip.live.key) ?? null;
      if (!handle) {
        handle = await createLiveEffectsNode(context, {
          effects: clip.live.effects,
          decorrelate: clip.live.decorrelate,
        }).catch(() => null);
        if (handle) {
          // A new handle has never been configured. Apply its settings now, so
          // it starts with the same chain the panel shows.
          handle.configure(clip.live.effects, clip.live.decorrelate);
          this.livePool.set(clip.live.key, handle);
          this.liveSettings.set(clip.live.key, { effects: clip.live.effects, decorrelate: clip.live.decorrelate });
        }
      }
      liveHandles.set(clip.live.key, handle);
      if (generation !== this.generation) return; // a newer call or a stop took over
    }
    if (generation !== this.generation) return;

    // 2. Schedule everything in one synchronous pass against ONE origin.
    const lead = Number.isFinite(options.scheduleLeadSeconds)
      ? Math.max(0, options.scheduleLeadSeconds!)
      : 0.045;
    const pinned = options.scheduleAtContextTime;
    const now = pinned !== undefined && Number.isFinite(pinned)
      ? Math.max(pinned, context.currentTime)
      : context.currentTime + lead;
    this.originContextTime = now;
    this.originTimeline = startAt;
    for (const clip of clips) {
      if (!clip.buffer || clip.duration <= 0 || clip.gain === 0) continue;
      const relativeStart = clip.start - startAt;
      const localOffset = clip.sourceStart + Math.max(0, -relativeStart);
      const maxFromSource = Math.max(0, clip.buffer.duration - localOffset);
      const playable = Math.min(clip.duration - Math.max(0, -relativeStart), maxFromSource);
      if (playable <= 0.0005 || relativeStart >= (this.duration - startAt)) continue;
      const when = now + Math.max(0, relativeStart);
      const source = context.createBufferSource();
      source.buffer = clip.buffer;
      const gain = context.createGain();
      // Fade in from silence: a clip that begins at a seek point never clicks.
      const level = clamp(clip.gain, 0, 4);
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(level, when + PLAYBACK_FADE_SECONDS);
      source.connect(gain);
      // The live chain sits AFTER the clip gain and BEFORE the master, so track
      // volume, mute/solo and automation still do what they always did and the
      // effects run at unity - they cannot re-amplify the clip.
      const handle = clip.live ? liveHandles.get(clip.live.key) ?? null : null;
      let live: ActiveSource['live'];
      if (clip.live && handle) {
        // Clear the previous position's tails and apply settings only if they changed.
        handle.reset();
        const previous = this.liveSettings.get(clip.live.key);
        if (!previous || previous.decorrelate !== clip.live.decorrelate || !sameEffects(previous.effects, clip.live.effects)) {
          handle.configure(clip.live.effects, clip.live.decorrelate);
          this.liveSettings.set(clip.live.key, { effects: clip.live.effects, decorrelate: clip.live.decorrelate });
        }
        // One output gain per chain, created once: effect node -> chain out -> master.
        let out = this.liveOut.get(clip.live.key);
        if (!out) {
          out = context.createGain();
          out.gain.value = 1;
          out.connect(this.master ?? context.destination);
          (handle.node as unknown as AudioNode).connect(out);
          this.liveOut.set(clip.live.key, out);
        }
        // Ramp the chain in from silence, so a restart never opens on a step.
        out.gain.cancelScheduledValues(now);
        out.gain.setValueAtTime(0, now);
        out.gain.linearRampToValueAtTime(1, now + PLAYBACK_FADE_SECONDS);
        gain.connect(handle.node as unknown as AudioNode);
        live = { key: clip.live.key, handle, out };
      } else {
        // No worklet and no ScriptProcessor: the clip's own baked audio is used
        // rather than playing it dry and pretending otherwise.
        gain.connect(this.master ?? context.destination);
      }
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
        // The chain is NOT disconnected here: its reverb tail is still ringing
        // out after the clip's last sample, and cutting it is a click.
      };
      this.active.push({ source, gain, id: clip.id, live });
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
    this.generation++;
    this.clearSources();
    this.clearTimer();
    this.playing = false;
    this.paused = keepPaused;
  }

  pause(): number {
    if (!this.playing) return this.position;
    const position = this.getPosition();
    this.stopInternal(true);
    // The tail is NOT reset here: resetting now would cut it. play() clears it
    // before the next start, when the chain is silent anyway.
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
    // Release the chains once their tails have faded, unless playback has
    // started again in the meantime (then the pool is still in use).
    const generation = this.generation;
    setTimeout(() => {
      if (this.generation === generation && !this.playing) this.releaseLivePool();
    }, (PLAYBACK_FADE_SECONDS + 0.12) * 1000);
    this.position = 0;
    this.callbacks.onPosition?.(0);
    // A stopped engine holds no resources. BackgroundPlaybackMonitor.dispose()
    // calls stop() for a borrowed AudioContext instead of dispose(), so without
    // this the speech poll kept running for the life of the page.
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
    this.releaseLivePool();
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

