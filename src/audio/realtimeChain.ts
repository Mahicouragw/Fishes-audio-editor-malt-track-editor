import { clamp, type VocalEffectsConfig } from '../types';
import {
  BiquadKernel,
  CompressorKernel,
  DeEsserKernel,
  ReverbKernel,
  WidenerKernel,
  highpassCoefficients,
  lowpassCoefficients,
  shelfPeakCoefficients,
} from './realtimeDsp';

/**
 * The live vocal chain, in exactly the order `applyVocalEffects` uses:
 *
 *   EQ -> De-Esser -> Compressor -> Chorus -> Doubler -> Widener -> Reverb
 *
 * Each stage is the block-streaming port of the offline function, so a
 * parameter change takes effect on the next audio block instead of needing a
 * whole-clip re-render. This is what makes a slider audible while the timeline
 * is playing.
 *
 * Two stages are deliberately NOT here:
 *
 *   - Doubler, because it is built on `pitchShiftVocal` + fractional delay.
 *     Running a pitch shifter block-by-block is a different algorithm, and a
 *     different algorithm would make live vocals disagree with the export.
 *   - Chorus IS here (it carries its own delay line state), because it only
 *     needs delay memory, not pitch tracking.
 *
 * The player therefore only puts this chain in the signal path when the clip's
 * processing is something this chain can reproduce exactly. Everything else
 * stays on the baked path. See `realtimeEligibility.ts`.
 */
/**
 * Linear-interpolated read from a ring buffer at a delay of `delaySamples`
 * behind the current write cursor. Returns 0 when that would read before the
 * start of the stream.
 */
function readDelayed(buf: Float32Array, readPos: number, n: number): number {
  if (readPos < 0) return 0;
  const i0 = Math.floor(readPos);
  const frac = readPos - i0;
  const a = ((i0 % n) + n) % n;
  const b = (((i0 + 1) % n) + n) % n;
  return buf[a] * (1 - frac) + buf[b] * frac;
}
export class RealtimeVocalChain {
  readonly eqHighpass = new BiquadKernel();
  /** Lowshelf, mid, presence and high shelf, in that order - matching applyVocalEq. */
  readonly eqLow = new BiquadKernel();
  readonly eqMid = new BiquadKernel();
  readonly eqPresence = new BiquadKernel();
  readonly eqHigh = new BiquadKernel();
  readonly deEsser = new DeEsserKernel();
  readonly compressor = new CompressorKernel();
  readonly widener = new WidenerKernel();
  readonly reverb = new ReverbKernel();

  private eqEnabled = false;
  private lowActive = false;
  private midActive = false;
  private presenceActive = false;
  private highActive = false;
  private deEsserEnabled = false;
  private compressorEnabled = false;
  private widenerEnabled = false;
  private reverbEnabled = false;
  private sampleRate = 44100;

  // Chorus state: one delay line per channel plus a write cursor per channel,
  // so the two channels cannot drift apart the way the reverb's shared cursor
  // once did.
  private chorusEnabled = false;
  private chorusBufL = new Float32Array(0);
  private chorusBufR = new Float32Array(0);
  /** Absolute samples written since the chorus was configured or reset. */
  private chorusWritten = 0;
  private chorusRate = 1;
  private chorusDepth = 1;
  private chorusBase = 1;
  private chorusWet = 0;
  private chorusDry = 1;
  private chorusPhase = 0;

  /** True when at least one stage would change the signal at all. */
  get active(): boolean {
    return (
      this.eqEnabled || this.deEsserEnabled || this.compressorEnabled
      || this.chorusEnabled || this.widenerEnabled || this.reverbEnabled
    );
  }

  configure(
    effects: VocalEffectsConfig,
    sampleRate: number,
    options: { decorrelate: boolean },
  ): void {
    this.sampleRate = sampleRate;

    // --- EQ ---------------------------------------------------------------
    this.eqEnabled = effects.eq.enabled;
    const lowCut = effects.eq.lowCutHz ?? 0;
    this.eqHighpass.setCoefficients(
      lowCut > 25 ? highpassCoefficients(clamp(lowCut, 25, 400), Math.SQRT1_2, sampleRate) : null,
    );
    this.lowActive = Math.abs(effects.eq.lowDb) > 0.05;
    this.eqLow.setCoefficients(
      this.lowActive ? shelfPeakCoefficients('lowshelf', 180, 0.7, clamp(effects.eq.lowDb, -12, 12), sampleRate) : null,
    );
    this.midActive = Math.abs(effects.eq.midDb) > 0.05;
    this.eqMid.setCoefficients(
      this.midActive ? shelfPeakCoefficients('peaking', 1000, 0.9, clamp(effects.eq.midDb, -12, 12), sampleRate) : null,
    );
    this.presenceActive = Math.abs(effects.eq.presenceDb) > 0.05;
    this.eqPresence.setCoefficients(
      this.presenceActive
        ? shelfPeakCoefficients('peaking', 3200, 1.1, clamp(effects.eq.presenceDb, -12, 12), sampleRate)
        : null,
    );
    this.highActive = Math.abs(effects.eq.highDb) > 0.05;
    this.eqHigh.setCoefficients(
      this.highActive ? shelfPeakCoefficients('highshelf', 8000, 0.7, clamp(effects.eq.highDb, -12, 12), sampleRate) : null,
    );

    // --- De-esser / compressor -------------------------------------------
    this.deEsserEnabled = effects.deEsser.enabled;
    this.deEsser.configure(effects.deEsser, sampleRate);
    this.compressorEnabled = effects.compressor.enabled;
    this.compressor.configure(effects.compressor, sampleRate);

    // --- Chorus ------------------------------------------------------------
    this.chorusEnabled = effects.chorus.enabled && effects.chorus.wet > 0.1;
    if (this.chorusEnabled) {
      const rate = clamp(effects.chorus.rateHz, 0.1, 6);
      // +2 samples of headroom for the interpolating read.
      this.chorusDepth = (clamp(effects.chorus.depthMs, 0.5, 18) / 1000) * sampleRate;
      this.chorusBase = Math.max(this.chorusDepth + 2, 0.012 * sampleRate);
      this.chorusWet = clamp(effects.chorus.wet, 0, 100) / 100;
      this.chorusDry = 1 - this.chorusWet * 0.35;
      this.chorusRate = rate;
      const need = Math.ceil(this.chorusBase + this.chorusDepth) + 2;
      if (this.chorusBufL.length < need) {
        this.chorusBufL = new Float32Array(need);
        this.chorusBufR = new Float32Array(need);
        this.chorusWritten = 0;
      }
    }

    // --- Widener / reverb --------------------------------------------------
    this.widenerEnabled = effects.stereoWidener.enabled;
    this.widener.configure(effects.stereoWidener, sampleRate, options.decorrelate);
    this.reverbEnabled = effects.reverb.enabled;
    this.reverb.configure(effects.reverb, sampleRate);
  }

  /** Clears tails and delay memory. Used on seek, track switch and stop. */
  reset(): void {
    this.eqHighpass.reset();
    this.eqLow.reset();
    this.eqMid.reset();
    this.eqPresence.reset();
    this.eqHigh.reset();
    this.deEsser.reset();
    this.compressor.reset();
    this.chorusBufL.fill(0);
    this.chorusBufR.fill(0);
    this.chorusWritten = 0;
    this.chorusPhase = 0;
    this.widener.reset();
    this.reverb.reset();
  }

  /**
   * The soft limiter that ends the offline chain (`softLimit` in dsp.ts).
   *
   * `processRegionSlice` always finishes with it, and it is memoryless
   * (`|x| > 1 ? tanh(x) : x`), so it can be applied per block and is exact.
   * Without it the live chain is louder than the export - measured at 2.2x RMS
   * on a hot signal, because every sample above unity is passed through instead
   * of being folded back.
   *
   * The offline side only CALLS it when the clip peak exceeds 0.96, which is a
   * no-op unless a sample is above 1, so applying it unconditionally here is
   * the same thing.
   */
  private softLimit(left: Float32Array, right: Float32Array, length: number): void {
    for (let i = 0; i < length; i++) {
      const l = left[i];
      if (l > 1 || l < -1) left[i] = Math.tanh(l);
      const r = right[i];
      if (r > 1 || r < -1) right[i] = Math.tanh(r);
    }
  }

  /** Processes one block in place, in the same order as `applyVocalEffects`. */
  process(left: Float32Array, right: Float32Array, length: number): void {
    const eq = this.eqEnabled;
    if (eq) {
      if (!this.eqHighpass.isPassthrough) {
        this.eqHighpass.process(left, length, 0);
        this.eqHighpass.process(right, length, 1);
      }
      if (this.lowActive) {
        this.eqLow.process(left, length, 0);
        this.eqLow.process(right, length, 1);
      }
      if (this.midActive) {
        this.eqMid.process(left, length, 0);
        this.eqMid.process(right, length, 1);
      }
      if (this.presenceActive) {
        this.eqPresence.process(left, length, 0);
        this.eqPresence.process(right, length, 1);
      }
      if (this.highActive) {
        this.eqHigh.process(left, length, 0);
        this.eqHigh.process(right, length, 1);
      }
    }
    if (this.deEsserEnabled) this.deEsser.process(left, right, length);
    if (this.compressorEnabled) this.compressor.process(left, right, length);
    if (this.chorusEnabled) this.processChorus(left, right, length);
    if (this.widenerEnabled) this.widener.process(left, right, length);
    if (this.reverbEnabled) this.reverb.process(left, right, length);
    // Last stage, always: matches the offline chain's transparent clipping guard.
    if (this.active) this.softLimit(left, right, length);
  }

  private processChorus(left: Float32Array, right: Float32Array, length: number): void {
    const bufL = this.chorusBufL;
    const bufR = this.chorusBufR;
    const n = bufL.length;
    let written = this.chorusWritten;
    let phase = this.chorusPhase;
    const step = (2 * Math.PI * this.chorusRate) / this.sampleRate;
    const depth = this.chorusDepth;
    const base = this.chorusBase;
    const wet = this.chorusWet;
    const dry = this.chorusDry;
    for (let j = 0; j < length; j++) {
      const xL = left[j];
      const xR = right[j];
      // Write position and every read position derive from one ABSOLUTE sample
      // counter. A wrapped cursor alone cannot distinguish "the stream has not
      // started yet" from "the cursor has wrapped past zero", so a read near the
      // start of the ring would be silenced once per buffer length instead of
      // only during the first few samples.
      const write = written % n;
      bufL[write] = xL;
      bufR[write] = xR;
      const dL = base + Math.sin(phase) * depth;
      const dR = base + Math.cos(phase) * depth;
      const wL = readDelayed(bufL, written - dL, n);
      const wR = readDelayed(bufR, written - dR, n);
      left[j] = xL * dry + wL * wet;
      right[j] = xR * dry + wR * wet;
      written += 1;
      phase += step;
    }
    this.chorusWritten = written;
    this.chorusPhase = phase;
  }}
