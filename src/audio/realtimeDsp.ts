/**
 * Block-based DSP kernels for real-time playback.
 *
 * Every kernel here is a faithful port of the offline function of the same name
 * in `vocalAutomation.ts`, restructured to process fixed-size blocks and carry
 * its state between calls. The streaming maths is the SAME maths: the biquads,
 * the compressor envelope, the de-esser split, the comb network and the widener
 * all use identical coefficients and identical update rules.
 *
 * Why port rather than use native Web Audio nodes:
 *
 *   - A native ConvolverNode would produce a completely different reverb from
 *     the Schroeder network that export uses, so a preview would stop being a
 *     preview of anything.
 *   - Native BiquadFilters do not match the hand-rolled biquads in the offline
 *     path exactly (different coefficient derivation at the edges), so a
 *     compressor feeding off them would gain-reduce differently.
 *
 * The parameters are all `set*` methods that only assign fields, which is what
 * makes them safe to call while audio is running: no allocation, no state
 * reset, so a slider move cannot click.
 */

import type { VocalEffectsConfig } from '../types';
import { biquad } from './dsp';

export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Direct-form-1 biquad with per-instance history, so it can run block by block.
 *
 * History is kept PER CHANNEL. A single shared set looks harmless when only one
 * channel is passed, and is wrong the moment a stereo pair is: the right
 * channel then starts from the left channel's last samples, which is an echo
 * of the left channel baked into the right. The offline EQ filters each channel
 * from zero, so sharing state made live EQ differ from export by 0.16.
 */
export class BiquadKernel {
  private state = [
    { x1: 0, x2: 0, y1: 0, y2: 0 },
    { x1: 0, x2: 0, y1: 0, y2: 0 },
  ];
  private c: BiquadCoefficients = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

  setCoefficients(c: BiquadCoefficients | null): void {
    // Null means "bypass this stage" without deallocating its history.
    this.c = c ?? { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  }

  get isPassthrough(): boolean {
    return this.c.b0 === 1 && this.c.b1 === 0 && this.c.b2 === 0 && this.c.a1 === 0 && this.c.a2 === 0;
  }

  /** Clears filter history, so a seek cannot ring with audio from before it. */
  reset(): void {
    for (const st of this.state) {
      st.x1 = 0;
      st.x2 = 0;
      st.y1 = 0;
      st.y2 = 0;
    }
  }

  /**
   * Processes one channel in place. `channel` selects which history to use;
   * left and right must never share it.
   */
  process(buf: Float32Array, length: number, channel: 0 | 1 = 0): void {
    const { b0, b1, b2, a1, a2 } = this.c;
    const st = this.state[channel];
    let { x1, x2, y1, y2 } = st;
    for (let i = 0; i < length; i++) {
      const x0 = buf[i];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      buf[i] = y0;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
    }
    st.x1 = x1;
    st.x2 = x2;
    st.y1 = y1;
    st.y2 = y2;
  }
}

// --- coefficient factories -------------------------------------------------

export const EMPTY_COEFFICIENTS: BiquadCoefficients = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

export function highpassCoefficients(frequency: number, q: number, sampleRate: number): BiquadCoefficients {
  const w0 = (2 * Math.PI * clamp(frequency, 20, sampleRate / 2 - 200)) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cos) / 2 / a0,
    b1: -(1 + cos) / a0,
    b2: (1 + cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

export function lowpassCoefficients(frequency: number, q: number, sampleRate: number): BiquadCoefficients {
  const w0 = (2 * Math.PI * clamp(frequency, 20, sampleRate / 2 - 200)) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cos) / 2 / a0,
    b1: (1 - cos) / a0,
    b2: (1 - cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * RBJ shelving and peaking coefficients.
 *
 * Delegates to `biquad()` in `dsp.ts` rather than re-deriving the formulas.
 * The first version of this file had its own shelf maths, which looked right
 * and was not: the live EQ then differed from export by up to 0.16, audible as
 * a different tone colour on the same vocal. Sharing one implementation makes
 * that class of bug impossible.
 */
export function shelfPeakCoefficients(
  type: 'lowshelf' | 'peaking' | 'highshelf',
  frequency: number,
  q: number,
  gainDb: number,
  sampleRate: number,
): BiquadCoefficients {
  return biquad(type, frequency, q, gainDb, sampleRate);
}


/**
 * Simple one-pole/one-zero low-pass used inside the reverb feedback loop.
 *
 * Offline this is `lp = d*(1-k) + lp*k`, which is exactly this filter. Keeping
 * it as a named state value (rather than a biquad) preserves the bit-for-bit
 * behaviour of the tail's damping.
 */
export interface DampingState {
  lp: number;
}

/**
 * Stereo-linked compressor, identical maths to `applyCompressor`.
 *
 * The envelope is in dB and the same soft knee is applied, so a given input and
 * the same settings produce the same gain reduction offline and live.
 */
export class CompressorKernel {
  private envDb = -96;
  private atk = 0;
  private rel = 0;
  private makeup = 1;
  private threshDb = 0;
  private ratio = 1;

  configure(cfg: VocalEffectsConfig['compressor'], sampleRate: number): void {
    this.threshDb = clamp(cfg.thresholdDb, -40, 0);
    this.ratio = clamp(cfg.ratio, 1, 12);
    this.atk = Math.exp(-1 / Math.max(1, (clamp(cfg.attackMs, 1, 80) / 1000) * sampleRate));
    this.rel = Math.exp(-1 / Math.max(1, (clamp(cfg.releaseMs, 20, 500) / 1000) * sampleRate));
    this.makeup = 10 ** (clamp(cfg.makeupDb, 0, 18) / 20);
  }

  /** Resets the envelope. Only for a seek or a bypass change, never for a knob. */
  reset(): void {
    this.envDb = -96;
  }

  process(left: Float32Array, right: Float32Array, length: number): void {
    const knee = 4;
    let envDb = this.envDb;
    for (let i = 0; i < length; i++) {
      const level = Math.max(Math.abs(left[i]), Math.abs(right[i]), 1e-6);
      const levelDb = 20 * Math.log10(level);
      envDb = levelDb > envDb ? this.atk * envDb + (1 - this.atk) * levelDb : this.rel * envDb + (1 - this.rel) * levelDb;
      let reductionDb = 0;
      const over = envDb - this.threshDb;
      if (over > knee / 2) {
        reductionDb = over * (1 - 1 / this.ratio);
      } else if (over > -knee / 2) {
        const x = over + knee / 2;
        reductionDb = ((1 - 1 / this.ratio) * x * x) / (2 * knee);
      }
      const gain = 10 ** (-reductionDb / 20) * this.makeup;
      left[i] *= gain;
      right[i] *= gain;
    }
    this.envDb = envDb;
  }
}

/**
 * Split-band de-esser, identical to `applyDeEsser`.
 *
 * State is four biquads (two cascaded low-pass, two cascaded high-pass) plus the
 * envelope, all carried across blocks.
 */
export class DeEsserKernel {
  /**
   * Per-channel state.
   *
   * The offline de-esser runs each channel through its own envelope detector
   * (`data.channels.map(...)` with `let env = 0` inside the loop). Sharing one
   * envelope would duck the right whenever the left hisses, which export never
   * does - so the state is duplicated rather than shared.
   */
  private channels = [0, 1].map(() => ({
    lp1: new BiquadKernel(),
    lp2: new BiquadKernel(),
    hp1: new BiquadKernel(),
    hp2: new BiquadKernel(),
    env: 0,
    low: new Float32Array(0),
    high: new Float32Array(0),
  }));
  private atk = 0;
  private rel = 0;
  private threshLin = 1;
  private maxReductionLin = 1;

  configure(cfg: VocalEffectsConfig['deEsser'], sampleRate: number): void {
    const crossover = clamp(cfg.frequencyHz, 4000, Math.min(10000, sampleRate / 2 - 400));
    const q = Math.SQRT1_2;
    const lp = lowpassCoefficients(crossover, q, sampleRate);
    const hp = highpassCoefficients(crossover, q, sampleRate);
    for (const ch of this.channels) {
      ch.lp1.setCoefficients(lp);
      ch.lp2.setCoefficients(lp);
      ch.hp1.setCoefficients(hp);
      ch.hp2.setCoefficients(hp);
    }
    this.threshLin = 10 ** (clamp(cfg.thresholdDb, -40, -2) / 20);
    this.maxReductionLin = 10 ** (-clamp(cfg.reductionDb, 0, 18) / 20);
    this.atk = Math.exp(-1 / Math.max(1, 0.002 * sampleRate));
    this.rel = Math.exp(-1 / Math.max(1, 0.04 * sampleRate));
  }

  reset(): void {
    for (const ch of this.channels) ch.env = 0;
  }

  process(left: Float32Array, right: Float32Array, length: number): void {
    this.processChannel(left, length, 0);
    this.processChannel(right, length, 1);
  }

  private processChannel(buf: Float32Array, length: number, chIdx: number): void {
    const ch = this.channels[chIdx];
    if (ch.low.length < length) {
      ch.low = new Float32Array(length);
      ch.high = new Float32Array(length);
    }
    const low = ch.low.subarray(0, length);
    const high = ch.high.subarray(0, length);
    for (let i = 0; i < length; i++) {
      low[i] = buf[i];
      high[i] = buf[i];
    }
    ch.lp1.process(low, length);
    ch.lp2.process(low, length);
    ch.hp1.process(high, length);
    ch.hp2.process(high, length);

    let env = ch.env;
    for (let i = 0; i < length; i++) {
      const s = high[i];
      const absS = Math.abs(s);
      env = absS > env ? this.atk * env + (1 - this.atk) * absS : this.rel * env + (1 - this.rel) * absS;
      let highGain = 1;
      if (env > this.threshLin) {
        highGain = Math.max(this.maxReductionLin, 1 / Math.pow(env / this.threshLin, 0.95));
      }
      buf[i] = low[i] + s * highGain;
    }
    ch.env = env;
  }
}

/**
 * Mid/side stereo widener, identical to `applyStereoWidener`.
 *
 * The offline widener decides ONCE for the whole clip whether the source is
 * mono and therefore needs synthesised side energy. A block kernel cannot make
 * that decision from a block, so `configure` takes the answer. If the caller
 * never measures the clip, `decorrelate` should be false and the kernel falls
 * back to plain width scaling - the same result export gives for a genuinely
 * stereo source.
 */
export class WidenerKernel {
  private width = 1;
  private decorrelate = false;
  private apBuf = new Float32Array(0);
  private apIdx = 0;
  private sampleRate = 44100;

  configure(cfg: VocalEffectsConfig['stereoWidener'], sampleRate: number, decorrelate: boolean): void {
    this.width = cfg.enabled ? clamp(cfg.width, 0, 200) / 100 : 1;
    this.sampleRate = sampleRate;
    // `applyStereoWidener` only synthesises a side above 101% with a mono source.
    this.decorrelate = decorrelate && this.width > 1.01;
    const apLen = Math.max(8, Math.round(0.007 * sampleRate));
    if (this.apBuf.length !== apLen) {
      this.apBuf = new Float32Array(apLen);
      this.apIdx = 0;
    }
  }

  /** Clears the allpass tail so a seek cannot replay a stale 7 ms of history. */
  reset(): void {
    this.apBuf.fill(0);
    this.apIdx = 0;
  }

  process(left: Float32Array, right: Float32Array, length: number): void {
    const w = this.width;
    if (Math.abs(w - 1) < 0.01) return;
    const apLn = this.apBuf.length;
    let apIdx = this.apIdx;
    for (let i = 0; i < length; i++) {
      const mid = 0.5 * (left[i] + right[i]);
      let side: number;
      if (this.decorrelate) {
        const delayed = this.apBuf[apIdx];
        const apOut = -0.6 * mid + delayed;
        this.apBuf[apIdx] = mid + 0.6 * delayed;
        apIdx = (apIdx + 1) % apLn;
        side = (apOut - mid) * 0.45 * (this.width - 1);
      } else {
        side = 0.5 * (left[i] - right[i]) * w;
      }
      left[i] = mid + side;
      right[i] = mid - side;
    }
    this.apIdx = apIdx;
  }
}

export class ReverbKernel {
  private combBuffers: Float32Array[][] = [];
  private combIdx: number[][] = [];
  private combLp: number[][] = [];
  private apBuffers: Float32Array[][] = [];
  private apIdx: number[][] = [];
  private feedbacks: number[] = [];
  private dampCoeff = 0.3;
  private wet = 0;
  private dry = 1;
  private preDelaySamples = 0;
  private preBufL = new Float32Array(1);
  private preBufR = new Float32Array(1);
  // One write cursor PER channel. A single shared cursor advanced inside each
  // channel's loop drifts by a full block every block, which misaligns L and R
  // and quietly changes the pre-delay the longer playback runs.
  private preIdxL = 0;
  private preIdxR = 0;
  // The offline feed filter is TWO cascaded biquads (4th order). One stage
  // would leave noticeably more low end in the tail than an export has.
  private hpL = new BiquadKernel();
  private hpL2 = new BiquadKernel();
  private hpR = new BiquadKernel();
  private hpR2 = new BiquadKernel();
  private feedHighPassHz = 0;
  private enabled = false;
  /** Per-channel scratch for the filtered feed, reused to avoid allocation. */
  private feedL = new Float32Array(2048);
  private feedR = new Float32Array(2048);
  private sampleRate = 44100;

  /**
   * Rebuilds the network. Called only when the shape of the space changes
   * (size, decay, style, sample rate), not when the wet mix moves - so dragging
   * a wet slider does not reallocate buffers or cut the tail.
   */
  configure(cfg: VocalEffectsConfig['reverb'], sampleRate: number): void {
    this.sampleRate = sampleRate;
    this.enabled = cfg.enabled && cfg.wet > 0.1;
    this.wet = clamp(cfg.wet, 0, 100) / 100;
    this.dry = 1 - this.wet * 0.35;

    const damp = clamp(cfg.damping, 0, 100) / 100;
    this.dampCoeff = clamp(0.15 + damp * 0.65, 0.1, 0.85);

    const baseCombMs = cfg.style === 'plate'
      ? [23.1, 27.9, 31.3, 35.7]
      : cfg.style === 'room'
        ? [19.4, 24.7, 28.9, 33.1]
        : [31.7, 37.3, 43.1, 49.9];
    const baseApMs = cfg.style === 'plate' ? [4.7, 2.3] : [5.5, 1.9];

    const sizePct = clamp(cfg.size ?? 22 + (clamp(cfg.seconds, 0.2, 8) / 4) * 56, 0, 100);
    const sizeScale = 0.5 * Math.pow(2.2 / 0.5, sizePct / 100);

    const combMs = baseCombMs.map((ms) => ms * sizeScale);
    const apMs = baseApMs.map((ms) => ms * sizeScale);

    const roomScale = clamp(cfg.seconds / 3.5, 0.12, 1.0);
    this.feedbacks = combMs.map((_, idx) => clamp(0.68 + roomScale * 0.24 - idx * 0.008, 0.5, 0.94));

    // [channel][comb]
    this.combBuffers = [0, 1].map((ch) =>
      combMs.map((ms) => new Float32Array(Math.max(8, Math.round((ms * sampleRate) / 1000) + (ch === 1 ? 23 : 0)))),
    );
    this.combIdx = [0, 1].map((ch) => combMs.map(() => 0));
    this.combLp = [0, 1].map((ch) => combMs.map(() => 0));
    this.apBuffers = [0, 1].map((ch) =>
      apMs.map((ms) => new Float32Array(Math.max(4, Math.round((ms * sampleRate) / 1000) + (ch === 1 ? 7 : 0)))),
    );
    this.apIdx = [0, 1].map((ch) => apMs.map(() => 0));

    const pre = Math.max(0, Math.round((clamp(cfg.preDelayMs, 0, 80) / 1000) * sampleRate));
    this.preDelaySamples = pre;
    const preLen = Math.max(1, pre);
    this.preBufL = new Float32Array(preLen);
    this.preBufR = new Float32Array(preLen);
    this.preIdxL = 0;
    this.preIdxR = 0;

    const cut = clamp(cfg.lowCutHz ?? 0, 0, 400);
    this.feedHighPassHz = cut;
    const c = cut > 25 ? highpassCoefficients(cut, Math.SQRT1_2, sampleRate) : EMPTY_COEFFICIENTS;
    this.hpL.setCoefficients(c);
    this.hpL2.setCoefficients(c);
    this.hpR.setCoefficients(c);
    this.hpR2.setCoefficients(c);

    if (this.feedL.length < 2048) {
      this.feedL = new Float32Array(2048);
      this.feedR = new Float32Array(2048);
    }
  }

  /**
   * Silence the tail. A seek into different audio must not carry the previous
   * position's reverb with it, or the space would smear across the jump.
   */
  reset(): void {
    for (const ch of this.combBuffers) for (const b of ch) b.fill(0);
    for (const ch of this.apBuffers) for (const b of ch) b.fill(0);
    for (const ch of this.combLp) ch.fill(0);
    this.preBufL.fill(0);
    this.preBufR.fill(0);
    this.preIdxL = 0;
    this.preIdxR = 0;
  }

  /** Processes in place, adding the hall on top of the dry signal. */
  process(left: Float32Array, right: Float32Array, length: number): void {
    if (!this.enabled) return;
    if (this.feedL.length < length) {
      this.feedL = new Float32Array(length);
      this.feedR = new Float32Array(length);
    }
    this.processChannel(left, right, length, 0);
    this.processChannel(right, left, length, 1);
  }

  /**
   * One channel of the network.
   *
   * The feed is high-passed BEFORE the pre-delay line and the comb network, the
   * same order as offline: the tail is never fed the boom in the first place.
   * `other` is only needed to keep the shared pre-delay write in step.
   */
  private processChannel(
    bufInOut: Float32Array,
    otherChannel: Float32Array,
    length: number,
    chIdx: number,
  ): void {
    const combs = this.combBuffers[chIdx];
    const idxs = this.combIdx[chIdx];
    const lps = this.combLp[chIdx];
    const aps = this.apBuffers[chIdx];
    const apIdxs = this.apIdx[chIdx];
    const preBuf = chIdx === 0 ? this.preBufL : this.preBufR;
    let preIdx = chIdx === 0 ? this.preIdxL : this.preIdxR;
    const hp = chIdx === 0 ? this.hpL : this.hpR;
    const hp2 = chIdx === 0 ? this.hpL2 : this.hpR2;
    const filtering = this.feedHighPassHz > 25;
    const dry = this.dry;
    const wet = this.wet;
    const damp = this.dampCoeff;
    const feedbacks = this.feedbacks;
    const combCount = combs.length;

    // Filter the feed into scratch, so the dry signal written to the output is
    // the untouched one.
    const feedBuf = chIdx === 0 ? this.feedL : this.feedR;
    for (let i = 0; i < length; i++) feedBuf[i] = bufInOut[i];
    if (filtering) {
      hp.process(feedBuf, length);
      hp2.process(feedBuf, length);
    }

    for (let i = 0; i < length; i++) {
      const drySample = bufInOut[i];

      let feed: number;
      if (this.preDelaySamples > 0) {
        feed = preBuf[preIdx];
        preBuf[preIdx] = feedBuf[i];
        preIdx = (preIdx + 1) % preBuf.length;
      } else {
        feed = feedBuf[i];
      }

      let wetSum = 0;
      for (let c = 0; c < combCount; c++) {
        const buf = combs[c];
        const idx = idxs[c];
        const delayed = buf[idx];
        const lpNext = delayed * (1 - damp) + lps[c] * damp;
        lps[c] = lpNext;
        buf[idx] = feed + lpNext * feedbacks[c];
        idxs[c] = (idx + 1) % buf.length;
        wetSum += delayed / combCount;
      }

      for (let a = 0; a < aps.length; a++) {
        const buf = aps[a];
        const idx = apIdxs[a];
        const delayed = buf[idx];
        const val = -0.5 * wetSum + delayed;
        buf[idx] = wetSum + 0.5 * delayed;
        apIdxs[a] = (idx + 1) % buf.length;
        wetSum = val;
      }

      bufInOut[i] = drySample * dry + wetSum * wet;
    }
    if (chIdx === 0) this.preIdxL = preIdx;
    else this.preIdxR = preIdx;
    void otherChannel;
  }
}
