import type { AudioData } from '../types';
import { audioData } from './dsp';

export interface PcmFrameAssemblerOptions {
  /** Longest silence gap that will be filled automatically (default 30s). */
  maxSilenceSeconds?: number;
}

/**
 * Turns timestamped AudioWorklet PCM blocks into one continuous buffer.
 *
 * Each block carries the AudioContext time of its first frame. Using that
 * timestamp the assembler:
 *
 *  - detects a missing span (a capture stall while playback kept running) and
 *    fills it with silence, so the take stays aligned with the song timeline;
 *    a user pause instead breaks continuity, because background playback
 *    pauses with the microphone and the take must stay contiguous;
 *  - drops overlapping leading frames when a block repeats audio that was
 *    already captured, so no frames are duplicated;
 *  - remembers the context time of the very first captured frame, which is the
 *    value the timeline placement needs.
 *
 * Only real captured frames count towards `elapsed` (the timer the user sees);
 * inserted silence only counts towards the saved buffer length.
 */
export class PcmFrameAssembler {
  private chunks: Float32Array[][] = [];
  private frames = 0;
  private capturedFrames = 0;
  private silenceFrames = 0;
  private channels = 1;
  private firstTime: number | null = null;
  private segmentTime: number | null = null;
  private segmentFrames = 0;
  private pendingBreak = false;
  private readonly maxSilenceFrames: number;

  constructor(
    private readonly sampleRate: number,
    options: PcmFrameAssemblerOptions = {},
  ) {
    if (!(sampleRate > 0)) throw new Error('PcmFrameAssembler needs a positive sample rate');
    this.maxSilenceFrames = Math.round(Math.max(0, options.maxSilenceSeconds ?? 30) * sampleRate);
  }

  /** AudioContext time of the first captured frame, `null` until audio arrives. */
  get captureStartContextTime(): number | null {
    return this.firstTime;
  }

  /** Total frames held (captured + inserted silence). */
  get frameCount(): number {
    return this.frames;
  }

  /** Real captured frames only (inserted silence excluded). */
  get capturedFrameCount(): number {
    return this.capturedFrames;
  }

  get insertedSilenceFrames(): number {
    return this.silenceFrames;
  }

  /** Saved buffer duration, seconds. */
  get duration(): number {
    return this.frames / this.sampleRate;
  }

  /** Captured (non-silent) duration, seconds — what the recording timer shows. */
  get elapsed(): number {
    return this.capturedFrames / this.sampleRate;
  }

  /**
   * Marks the next block as the start of a new segment on the same clip.
   * Used when the user pauses recording: background playback pauses with it,
   * so the take stays in sync by continuing contiguously instead of inserting
   * silence for the paused span.
   */
  breakContinuity(): void {
    this.pendingBreak = true;
  }

  push(time: number, block: Float32Array[]): void {
    const usable = block.filter((channel): channel is Float32Array => Boolean(channel) && channel.length > 0);
    if (!usable.length || !Number.isFinite(time)) return;

    const blockLength = usable[0].length;
    // Half a block of tolerance absorbs rounding between the reported render
    // quantum time and our sample counter without hiding real gaps.
    const tolerance = Math.min(0.005, blockLength / this.sampleRate / 2);

    if (this.firstTime === null) {
      this.firstTime = time;
    }

    if (this.pendingBreak || this.segmentTime === null) {
      // First block, or resume after a pause: append directly, no gap and no
      // overlap handling, and re-base the continuity reference.
      this.pendingBreak = false;
      this.segmentTime = time;
      this.segmentFrames = this.frames;
      this.channels = Math.max(this.channels, usable.length);
      this.chunks.push(usable);
      this.frames += blockLength;
      this.capturedFrames += blockLength;
      return;
    }

    const expectedStart = this.segmentTime + (this.frames - this.segmentFrames) / this.sampleRate;
    const delta = time - expectedStart;

    if (delta > tolerance) {
      // A span of the timeline produced no PCM while playback kept running
      // (context stall, mic hiccup). Keep the take in sync with silence.
      // A user pause is handled by breakContinuity() instead.
      const silence = Math.min(Math.round(delta * this.sampleRate), this.maxSilenceFrames);
      if (silence > 0) this.pushSilence(silence);
    }

    let offset = 0;
    if (delta < -tolerance) {
      // Overlapping block: drop the frames we already have instead of storing
      // them twice.
      offset = Math.round(-delta * this.sampleRate);
      if (offset >= blockLength) return;
    }

    const kept: Float32Array[] = [];
    for (let c = 0; c < usable.length; c++) {
      kept.push(usable[c].subarray(offset, blockLength));
    }
    this.channels = Math.max(this.channels, kept.length);
    this.chunks.push(kept);
    this.frames += blockLength - offset;
    this.capturedFrames += blockLength - offset;
  }

  private pushSilence(frames: number): void {
    const block: Float32Array[] = [];
    for (let c = 0; c < this.channels; c++) block.push(new Float32Array(frames));
    this.chunks.push(block);
    this.frames += frames;
    this.silenceFrames += frames;
  }

  finish(): AudioData {
    const out = Array.from({ length: this.channels }, () => new Float32Array(this.frames));
    let offset = 0;
    for (const chunk of this.chunks) {
      const length = chunk[0]?.length ?? 0;
      if (!length) continue;
      const writable = Math.min(length, this.frames - offset);
      if (writable <= 0) break;
      for (let c = 0; c < this.channels; c++) {
        // Mono captures are duplicated into every output channel.
        const source = chunk[Math.min(c, chunk.length - 1)];
        if (source) out[c].set(source.subarray(0, writable), offset);
      }
      offset += length;
    }
    return audioData(out, this.sampleRate);
  }
}
