/**
 * Non-destructive Background Playback Monitor with Automatic Recording Ducking.
 *
 * Used during Voice Recording (`RecordPanel`) and Instrument Recording (`InstrumentStudio`)
 * so previously recorded tracks play automatically in sync at ~38% ducked monitoring volume
 * (live-adjustable by the user) without EVER modifying `track.volume` in the project.
 * When recording stops, monitoring stops cleanly and every track keeps its original volume.
 */
import type { AudioData, Clip, Project, Track } from '../types';
import { clamp } from '../types';
import { prepareClipData, harmonyClipFactor } from './mixdown';
import { audioDataToAudioBuffer } from './decode';
import { PlaybackEngine, type ScheduledClip } from './engine';
import { getSharedAudioContext } from './audioContext';

/** Default background ducking level during recording (38%, right inside the 35–40% target). */
export const DEFAULT_RECORDING_DUCK_LEVEL = 0.38;

export interface BackgroundMonitorOptions {
  /** Timeline offset (seconds) where recording begins. Default 0. */
  startAt?: number;
  /** Ducking monitor gain multiplier (0..1). Defaults to 0.38 (38%). */
  duckLevel?: number;
  /** Optional track ID to exclude from background monitoring (e.g., if replacing a take). */
  excludeTrackId?: string;
  /**
   * Clip IDs to leave out of background monitoring — the singer's earlier
   * vocal takes. Imported audio (the song itself) is never in this set, so a
   * song that lives on the recording track is still heard while recording.
   */
  excludeClipIds?: Set<string>;
  /** Optional override for clip renderer (defaults to `prepareClipData`). */
  prepareClip?: (track: Track, clip: Clip) => Promise<AudioData>;
  /** Optional AudioContext factory (for tests). */
  contextFactory?: () => AudioContext;
  /** Optional PlaybackEngine factory (for tests). */
  engineFactory?: () => PlaybackEngine;
  /**
   * AudioContext to run monitoring on. Pass the microphone recorder's context
   * so capture and background playback share one clock; the take can then be
   * placed on the timeline from measured timestamps alone.
   */
  context?: AudioContext;
  /**
   * Exact AudioContext timestamp at which the timeline reference
   * (`startAt`) must begin. Recording passes one timestamp that is also used
   * to arm the microphone, so the music cannot start before or after capture.
   */
  startAtContextTime?: number;
}

export interface BackgroundMonitorStartResult {
  started: boolean;
  trackCount: number;
  clipCount: number;
  duration: number;
  /** Snapshot of original track volumes BEFORE monitoring began (proves zero mutation). */
  originalTrackVolumes: Record<string, number>;
  /** Effective monitor gain currently applied during recording. */
  appliedMonitorGain: number;
  /**
   * AudioContext time at which the background timeline reached `timelineStart`.
   * Null when nothing was scheduled. Together with the recorder's capture-start
   * timestamp this defines the exact timeline offset of the take.
   */
  playbackOriginContextTime?: number | null;
  /** Timeline position (seconds) the monitoring started from. */
  timelineStart?: number;
}

/**
 * Pure helper: computes which tracks and clips should play in the background
 * (respecting mute/solo, non-empty clips, and optional excluded track).
 */
export function collectAudibleBackgroundClips(
  project: Project,
  excludeTrackId?: string,
  excludeClipIds?: Set<string>,
): Array<{ track: Track; clip: Clip; effectiveGain: number }> {
  const hasSolo = project.tracks.some((t) => t.solo);
  const items: Array<{ track: Track; clip: Clip; effectiveGain: number }> = [];
  for (const track of project.tracks) {
    if (excludeTrackId && track.id === excludeTrackId) continue;
    if (track.muted) continue;
    if (hasSolo && !track.solo) continue;
    if (!track.clips.length) continue;
    for (const clip of track.clips) {
      if (excludeClipIds?.has(clip.id)) continue;
      const effectiveGain = track.volume * clip.gain * harmonyClipFactor(track, clip, project.harmonies);
      if (effectiveGain <= 0) continue;
      items.push({ track, clip, effectiveGain });
    }
  }
  return items;
}

export class BackgroundPlaybackMonitor {
  // ---- Preview/export audio-focus guard ----
  // While a preview or an export render holds a suspension, ducking callbacks
  // never fire and a resume request is DEFERRED — so no ducking, volume or
  // resumed background sound can disturb what the user is listening to or
  // the deterministic export render.
  private static suspendCount = 0;
  private static pendingResume: BackgroundPlaybackMonitor | null = null;

  /** Suspend auto-ducking callbacks; call the returned function to release. */
  static suspendAutoDucking(): () => void {
    BackgroundPlaybackMonitor.suspendCount += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      BackgroundPlaybackMonitor.suspendCount = Math.max(0, BackgroundPlaybackMonitor.suspendCount - 1);
      if (BackgroundPlaybackMonitor.suspendCount === 0 && BackgroundPlaybackMonitor.pendingResume) {
        const m = BackgroundPlaybackMonitor.pendingResume;
        BackgroundPlaybackMonitor.pendingResume = null;
        void m.resume();
      }
    };
  }

  /** True while preview/export owns the audio (ducking callbacks disabled). */
  static isAutoDuckingSuspended(): boolean {
    return BackgroundPlaybackMonitor.suspendCount > 0;
  }

  private engine: PlaybackEngine | null = null;
  private decodeCtx: AudioContext | null = null;
  /** Clip audio decoded ahead of the recording window (one file load, no gap). */
  private preparedKey: string | null = null;
  private preparedBuffers: { audio: AudioData }[] = [];
  private preparing: Promise<void> | null = null;
  private preparedContext: AudioContext | null = null;
  private active = false;
  private monitorLevel = DEFAULT_RECORDING_DUCK_LEVEL;
  private originalVolumes: Record<string, number> = {};
  private ownsContext = true;
  private readonly contextFactory: () => AudioContext;
  private readonly engineFactory: () => PlaybackEngine;
  private readonly prepareClipFn: (track: Track, clip: Clip) => Promise<AudioData>;

  constructor(options: Pick<BackgroundMonitorOptions, 'contextFactory' | 'engineFactory' | 'prepareClip'> = {}) {
    this.contextFactory = options.contextFactory ?? getSharedAudioContext;
    // Resolve the context lazily so a context handed to start() is picked up.
    this.engineFactory = options.engineFactory ?? (() => new PlaybackEngine(() => this.decodeCtx ?? this.contextFactory()));
    this.prepareClipFn = options.prepareClip ?? ((track, clip) => prepareClipData(track, clip));
  }

  /** AudioContext backing monitoring (useful to verify capture/playback share a clock). */
  getContext(): AudioContext | null {
    return this.decodeCtx;
  }

  /** Returns the current live monitoring level (0..1, default 0.38 = 38%). */
  getMonitorLevel(): number {
    return this.monitorLevel;
  }

  /** Live-adjusts background playback volume during recording without touching project tracks. */
  setMonitorLevel(level: number): void {
    this.monitorLevel = clamp(level, 0, 1);
    if (this.engine) {
      this.engine.setVolume(this.monitorLevel);
    }
  }

  isActive(): boolean {
    return this.active;
  }

  /** Snapshot of original track volumes recorded when monitoring started. */
  getOriginalTrackVolumes(): Record<string, number> {
    return { ...this.originalVolumes };
  }

  /**
   * Decodes every audible backing clip ahead of time, on the recording clock.
   *
   * This is the fix for "the microphone opened, but the song only came up a
   * moment later": files are read and decoded *here*, while nothing is being
   * captured, instead of inside the timed start. `start()` then reuses these
   * buffers, so the first backing sample lands on the armed timestamp.
   */
  async prepare(project: Project, options: Pick<BackgroundMonitorOptions, 'excludeTrackId' | 'excludeClipIds' | 'context'> = {}): Promise<number> {
    const audible = collectAudibleBackgroundClips(project, options.excludeTrackId, options.excludeClipIds);
    const context = options.context;
    if (!context || context.state === 'closed' || audible.length === 0) {
      return 0;
    }
    const key = `${audible.map((i) => i.clip.id).join(',')}|${audible.map((i) => i.track.id).join(',')}`;
    if (this.preparedKey === key && this.preparedContext === context) return audible.length;
    if (this.preparing) await this.preparing.catch(() => undefined);
    const audio: { audio: AudioData }[] = [];
    this.preparing = (async () => {
      for (const item of audible) {
        try {
          audio.push({ audio: await this.prepareClipFn(item.track, item.clip) });
        } catch {
          // An unreadable clip must not abort the whole backing bed; it is
          // skipped again by start(), which reports nothing false to the user.
          audio.push({ audio: { channels: [], sampleRate: context.sampleRate, length: 0 } });
        }
      }
    })();
    try {
      await this.preparing;
    } finally {
      this.preparing = null;
    }
    if (audio.length !== audible.length) return 0;
    this.preparedKey = key;
    this.preparedBuffers = audio;
    this.preparedContext = context;
    return audible.length;
  }

  /** Consume pre-decoded audio only when it matches this clock and clip set. */
  private takePrepared(context: AudioContext | null, count: number): { audio: AudioData }[] | null {
    if (!context || this.preparedContext !== context || this.preparedBuffers.length !== count) return null;
    return this.preparedBuffers;
  }

  /** Drops cached preparation (called when a recording ends or the project changes). */
  clearPrepared(): void {
    this.preparedKey = null;
    this.preparedBuffers = [];
    this.preparedContext = null;
  }

  /**
   * Starts synchronized, ducked background playback of all audible existing tracks.
   * Never mutates `project` or any `track.volume`.
   */
  async start(
    project: Project,
    options: Pick<BackgroundMonitorOptions, 'startAt' | 'duckLevel' | 'excludeTrackId' | 'excludeClipIds' | 'context' | 'startAtContextTime'> = {},
  ): Promise<BackgroundMonitorStartResult> {
    this.stop();

    const startAt = Math.max(0, options.startAt ?? 0);
    const duckLevel = clamp(options.duckLevel ?? this.monitorLevel, 0, 1);
    this.monitorLevel = duckLevel;

    // Record immutable snapshot of original track volumes
    const originalTrackVolumes: Record<string, number> = {};
    for (const t of project.tracks) {
      originalTrackVolumes[t.id] = t.volume;
    }
    this.originalVolumes = originalTrackVolumes;

    const audible = collectAudibleBackgroundClips(project, options.excludeTrackId);
    if (audible.length === 0) {
      return {
        started: false,
        trackCount: 0,
        clipCount: 0,
        duration: 0,
        originalTrackVolumes,
        appliedMonitorGain: duckLevel,
        playbackOriginContextTime: null,
        timelineStart: startAt,
      };
    }

    if (options.context && options.context.state !== 'closed') {
      // Share the microphone's clock: one AudioContext, one timeline origin.
      if (this.decodeCtx !== options.context) {
        this.decodeCtx = options.context;
        this.ownsContext = false;
        // A new clock invalidates the previous engine's graph.
        if (this.engine) {
          const previous = this.engine;
          this.engine = null;
          void previous.dispose().catch(() => undefined);
        }
      }
    } else if (!this.decodeCtx || this.decodeCtx.state === 'closed') {
      this.decodeCtx = this.contextFactory();
      this.ownsContext = true;
    }

    const scheduled: ScheduledClip[] = [];
    const trackIds = new Set<string>();
    let maxEnd = 0;

    // Reuse audio decoded by prepare() for this exact clock; otherwise build it now.
    const prepared = this.takePrepared(this.decodeCtx, audible.length);

    for (let index = 0; index < audible.length; index++) {
      const item = audible[index];
      try {
        const data = prepared && prepared[index]
          ? prepared[index].audio
          : await this.prepareClipFn(item.track, item.clip);
        const buffer = await audioDataToAudioBuffer(this.decodeCtx, data);
        const playable = Math.max(0, Math.min(item.clip.duration, buffer.duration - item.clip.sourceStart));
        if (playable <= 0.001) continue;
        scheduled.push({
          id: item.clip.id,
          buffer,
          start: item.clip.start,
          sourceStart: item.clip.sourceStart,
          duration: playable,
          // Keep per-clip gain proportional to original track volume; ducking is applied non-destructively at monitor master!
          gain: item.effectiveGain,
        });
        trackIds.add(item.track.id);
        maxEnd = Math.max(maxEnd, item.clip.start + playable);
      } catch {
        // Skip unreadable clip cleanly rather than crashing recording
      }
    }

    if (scheduled.length === 0 || maxEnd <= startAt + 0.005) {
      return {
        started: false,
        trackCount: 0,
        clipCount: 0,
        duration: maxEnd,
        originalTrackVolumes,
        appliedMonitorGain: duckLevel,
        playbackOriginContextTime: null,
        timelineStart: startAt,
      };
    }

    if (!this.engine) {
      this.engine = this.engineFactory();
    }
    // Apply 38% (or user-adjusted) ducking exclusively on the monitor master bus
    this.engine.setVolume(duckLevel);
    await this.engine.playAt(scheduled, startAt, maxEnd, {
      onEnded: () => {
        this.active = false;
      },
    }, options.startAtContextTime);
    this.active = true;

    return {
      started: true,
      trackCount: trackIds.size,
      clipCount: scheduled.length,
      duration: maxEnd,
      originalTrackVolumes,
      appliedMonitorGain: duckLevel,
      playbackOriginContextTime: this.engine.getOriginContextTime(),
      timelineStart: this.engine.getOriginTimeline(),
    };
  }

  /** Pauses background monitor playback cleanly at the current synchronized position. */
  pause(): void {
    // A newer pause supersedes any deferred resume for this monitor.
    if (BackgroundPlaybackMonitor.pendingResume === this) BackgroundPlaybackMonitor.pendingResume = null;
    if (this.engine && this.active) {
      this.engine.pause();
      this.active = false;
    }
  }

  /** Resumes paused background monitor playback at the exact synchronized position. */
  async resume(): Promise<void> {
    if (BackgroundPlaybackMonitor.suspendCount > 0) {
      // Preview/export owns the audio right now — never start sound under it.
      BackgroundPlaybackMonitor.pendingResume = this;
      return;
    }
    if (this.engine && this.engine.isPaused()) {
      this.engine.setVolume(this.monitorLevel);
      await this.engine.resume();
      this.active = true;
    }
  }

  /** Stops background monitor playback cleanly. Project track volumes remain untouched at their originals. */
  stop(): void {
    if (BackgroundPlaybackMonitor.pendingResume === this) BackgroundPlaybackMonitor.pendingResume = null;
    if (this.engine) {
      this.engine.stop();
    }
    this.active = false;
  }

  /** Full cleanup on component unmount. */
  async dispose(): Promise<void> {
    this.stop();
    const eng = this.engine;
    const owned = this.ownsContext;
    this.engine = null;
    if (eng) {
      // A borrowed AudioContext (shared with the microphone recorder) belongs
      // to the recorder; dispose() would close it underneath the recording.
      if (owned) await eng.dispose().catch(() => undefined);
      else eng.stop();
    }
    const ctx = this.decodeCtx;
    this.decodeCtx = null;
    if (ctx && owned && ctx.state !== 'closed') {
      await ctx.close().catch(() => undefined);
    }
  }
}
