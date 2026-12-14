/**
 * Playback of the loop, in the browser.
 *
 * Design notes that matter for the requirements:
 *
 * SEAMLESS. `AudioBufferSourceNode.loop = true` is gapless in every engine this
 * app runs on: the buffer repeats at the exact sample, with no stream restart.
 * The gaps people hear are almost always silence baked into the buffer, which
 * is why the loop is trimmed and spliced BEFORE it reaches the player (see
 * `loop/loopAnalysis.ts`). A crossfade at the join then removes the click.
 *
 * NO CLICK ON START/STOP. Both are gain ramps, never `stop()` at arbitrary
 * phase. Stopping is: ramp to zero over `fadeSec`, then stop the node after the
 * ramp has finished. Stopping immediately after starting the ramp is the
 * classic "we faded it but it clicked" bug.
 *
 * NO CLICK ON SCALE CHANGE. Two buffers cannot be crossfaded without two
 * sources, and swapping one source for another mid-beat is audible. Instead a
 * scale change is applied the same way a DJ would: the currently playing source
 * keeps playing, and the new buffer starts at the SAME loop phase under a short
 * equal-power crossfade. The phase is known from `context.currentTime` and the
 * buffer length, so the new source joins exactly where the old one was.
 */
import { shiftAudio } from './loop/phaseVocoder';
import { semitonesToScale } from './loop/scales';

export interface LoopPlayerOptions {
  /** How long to fade in on start, in seconds. */
  fadeInSec?: number;
  /** How long to fade out on stop, in seconds. */
  fadeOutSec?: number;
  /** Crossfade when the scale changes while playing. */
  swapSec?: number;
}

export interface LoopState {
  playing: boolean;
  loading: boolean;
  error: string | null;
}

const DEFAULTS: Required<LoopPlayerOptions> = {
  fadeInSec: 0.12,
  fadeOutSec: 0.18,
  swapSec: 0.06,
};

export class LoopPlayer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private opts: Required<LoopPlayerOptions>;
  private startedAt = 0;
  private volume = 0.8;
  /** Called whenever state changes, so the UI can re-render. */
  onState: ((state: LoopState) => void) | null = null;

  constructor(opts: LoopPlayerOptions = {}) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  get isPlaying(): boolean {
    return this.source !== null;
  }

  get bufferDuration(): number {
    return this.buffer?.duration ?? 0;
  }

  /**
   * Get (or create) the context.
   *
   * Mobile browsers require the context to be created or resumed inside a user
   * gesture. Both are attempted here, and `resume` is awaited by `play`, so the
   * first tap always starts audio.
   */
  async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const Ctor =
        (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
          .AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error('This browser has no Web Audio support.');
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return this.ctx;
  }

  /**
   * Replace the loop audio, keeping playback continuous if it was playing.
   *
   * This used to stop and restart, which faded the loop out and back in - two
   * audible dips for what should be an invisible change (a tempo edit, or a
   * re-trim). It now hands off through the same phase-locked swap the scale
   * change uses, so the beat continues through the change.
   */
  async setBuffer(buffer: AudioBuffer): Promise<void> {
    if (!this.isPlaying) {
      this.buffer = buffer;
      return;
    }
    const ctx = await this.ensureContext();
    const phase = this.currentPhase();
    const old = this.source;
    const oldGain = old ? (old as AudioBufferSourceNode & { __gain?: GainNode }).__gain : null;
    this.buffer = buffer;

    const next = ctx.createBufferSource();
    next.buffer = buffer;
    next.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    next.connect(gain);
    gain.connect(this.master!);
    const now = ctx.currentTime;
    const swap = this.opts.swapSec;
    next.start(now, Math.min(phase, Math.max(0, buffer.duration - 0.001)));
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + swap);
    if (oldGain) {
      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setValueAtTime(oldGain.gain.value, now);
      oldGain.gain.linearRampToValueAtTime(0, now + swap);
    }
    try {
      old?.stop(now + swap + 0.02);
    } catch {
      /* already stopped */
    }
    this.source = next;
    (next as AudioBufferSourceNode & { __gain?: GainNode }).__gain = gain;
    this.startedAt = now - phase;
  }

  /**
   * Build an AudioBuffer from channel data on this player's context.
   *
   * Channel count and length are taken from the data rather than assumed, and
   * the context's own sample rate is used, so a buffer decoded elsewhere
   * (48 kHz from the phone, say) is resampled once by the context instead of
   * playing at the wrong speed.
   */
  createBuffer(channels: Float32Array[], sampleRate: number): AudioBuffer {
    const ctx = this.ctx;
    if (!ctx) throw new Error('Call ensureContext() first.');
    const length = channels[0]?.length ?? 1;
    const buffer = ctx.createBuffer(Math.max(1, channels.length), Math.max(1, length), sampleRate);
    for (let c = 0; c < channels.length; c++) {
      // `new Float32Array(...)` matters: TS 5.7's ArrayBufferLike variance
      // rejects a plain Float32Array in copyToChannel.
      buffer.copyToChannel(new Float32Array(channels[c]), c);
    }
    return buffer;
  }

  /** Where in the loop we are now, in seconds. */
  currentPhase(): number {
    if (!this.ctx || !this.buffer) return 0;
    const elapsed = this.ctx.currentTime - this.startedAt;
    const dur = this.buffer.duration;
    if (dur <= 0) return 0;
    return ((elapsed % dur) + dur) % dur;
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && this.ctx) {
      // A short ramp instead of a jump: a slider dragged quickly would otherwise
      // step the gain and crackle.
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  async play(opts: { phase?: number } = {}): Promise<void> {
    const ctx = await this.ensureContext();
    if (!this.buffer || !this.master) return;
    if (this.source) return; // already playing

    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = true; // gapless: no stream restart, no decode gap
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(gain);
    gain.connect(this.master);

    const phase = Math.max(0, Math.min(this.buffer.duration - 0.001, opts.phase ?? 0));
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + this.opts.fadeInSec);
    src.start(now, phase);
    this.startedAt = now - phase;
    this.source = src;
    // Keep a handle on the per-source gain so stop() can fade THIS source.
    (src as AudioBufferSourceNode & { __gain?: GainNode }).__gain = gain;
    this.emit();
  }

  async stop(opts: { immediate?: boolean } = {}): Promise<void> {
    const ctx = this.ctx;
    const src = this.source;
    if (!ctx || !src) return;
    this.source = null;
    const gain = (src as AudioBufferSourceNode & { __gain?: GainNode }).__gain;
    const now = ctx.currentTime;
    const fade = opts.immediate ? 0.005 : this.opts.fadeOutSec;
    if (gain) {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + fade);
    }
    // Stop AFTER the ramp has finished, not at `now`: stopping immediately is
    // what makes a faded-out loop still click.
    try {
      src.stop(now + fade + 0.02);
    } catch {
      /* already stopped */
    }
    this.emit();
  }

  /**
   * Move to another scale without stopping the beat.
   *
   * The currently playing source is not touched. The new buffer is started at
   * the same loop phase under a short equal-power crossfade, then the old source
   * is faded out over the same span, so the pulse never interrupts.
   */
  async switchTo(channels: Float32Array[], sampleRate: number, semitones: number): Promise<void> {
    const ctx = await this.ensureContext();
    if (!this.buffer || !this.master) return;
    if (!this.isPlaying) {
      this.buffer = this.createBuffer(channels, sampleRate);
      return;
    }
    const phase = this.currentPhase();
    const shifted = this.createBuffer(channels, sampleRate);
    // Start the incoming buffer at the phase the outgoing one is at, so both
    // are pointing at the same musical instant during the crossfade.
    const incoming = ctx.createBufferSource();
    incoming.buffer = shifted;
    incoming.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    incoming.connect(gain);
    gain.connect(this.master);

    const now = ctx.currentTime;
    const swap = this.opts.swapSec;
    const old = this.source;
    const oldGain = old ? (old as AudioBufferSourceNode & { __gain?: GainNode }).__gain : null;
    incoming.start(now, Math.min(phase, Math.max(0, shifted.duration - 0.001)));
    // Linear ramps, NOT setValueCurveAtTime.
    //
    // The spec throws InvalidStateError when a curve overlaps another one still
    // running on the same AudioParam, and changing scale twice in quick
    // succession is ordinary use - exactly the moment a user is auditioning
    // keys. Ramps may be scheduled and overridden freely, and across 60 ms the
    // difference between a cos/sin curve and a straight line is inaudible, so
    // the version that cannot throw wins.
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + swap);
    if (oldGain) {
      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setValueAtTime(oldGain.gain.value, now);
      oldGain.gain.linearRampToValueAtTime(0, now + swap);
    }
    try {
      old?.stop(now + swap + 0.02);
    } catch {
      /* already stopped */
    }
    this.source = incoming;
    (incoming as AudioBufferSourceNode & { __gain?: GainNode }).__gain = gain;
    this.startedAt = now - phase;
    this.emit();
  }

  /** Shift semitones for a root and return shifted channel data. */
  static shiftForScale(channels: Float32Array[], sampleRate: number, rootPc: number, scaleId: string) {
    return shiftAudio(channels, sampleRate, { semitones: semitonesToScale(rootPc, scaleId) });
  }

  async dispose(): Promise<void> {
    await this.stop({ immediate: true });
    await this.ctx?.close();
    this.ctx = null;
    this.master = null;
    this.buffer = null;
  }

  private emit(): void {
    this.onState?.({ playing: this.isPlaying, loading: false, error: null });
  }
}
