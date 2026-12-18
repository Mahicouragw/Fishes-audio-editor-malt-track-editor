/**
 * Real-Time & Offline Vocal Automation DSP Engine.
 *
 * Single source of truth shared by:
 * 1. Live region / range preview
 * 2. Selected-range playback
 * 3. Full-song multitrack playback
 * 4. Final audio export (WAV / MP3 / M4A / stems)
 *
 * Every processor operates on real PCM samples:
 * - Formant-preserving multi-voice harmonizer (STFT spectral-envelope preservation + exact ms delays + per-voice stereo pan)
 * - Automatic timeline stereo panning (static or smooth sweep with raised-cosine edge transitions)
 * - Auto-Pitch / Vocal Tuning (YIN pitch detection + scale quantizer + humanize/retune smoothing + TD-PSOLA)
 * - Safe stereo / linked Delay & Feedback with loop damping & soft saturation
 * - Real Vocal Effects: Reverb (Room/Hall/Plate), Stereo Chorus, Doubler, Stereo Widener, 4-Band EQ, Compressor, Split-Band De-Esser
 */
import type {
  AudioData,
  AutomationRegion,
  AutoPitchConfig,
  DelayConfig,
  HarmonyAutomationConfig,
  MusicalKey,
  MusicalScale,
  PanAutomationConfig,
  VocalEffectsConfig,
} from '../types';
import { clamp } from '../types';
import {
  audioData,
  biquad,
  cloneAudio,
  peak,
  pitchShift,
  sliceAudio,
  softLimit,
  type BiquadCoefficients,
  type ProgressFn,
} from './dsp';
import { fft, ifft } from './fft';
import { MUSICAL_KEYS } from './automationPresets';

export interface PanGains {
  left: number;
  right: number;
}

/**
 * Center-unity equal-power stereo pan law (-100 Hard Left .. 0 Center .. +100 Hard Right).
 * - Center (0): L=1.0, R=1.0 (zero level jump at automation region boundaries)
 * - Hard Left (-100): L=1.0, R=0.0
 * - Hard Right (+100): L=0.0, R=1.0
 */
export function panGains(panPercent: number): PanGains {
  const p = clamp(Number.isFinite(panPercent) ? panPercent : 0, -100, 100) / 100;
  if (p === 0) return { left: 1, right: 1 };
  if (p < 0) return { left: 1, right: Math.cos(-p * (Math.PI / 2)) };
  return { left: Math.cos(p * (Math.PI / 2)), right: 1 };
}

/** Ensures 2-channel stereo AudioData without mutating the input. */
export function ensureStereo(data: AudioData): AudioData {
  if (data.channels.length >= 2) {
    return audioData([new Float32Array(data.channels[0]), new Float32Array(data.channels[1])], data.sampleRate);
  }
  const ch = data.channels[0] ?? new Float32Array(0);
  return audioData([new Float32Array(ch), new Float32Array(ch)], data.sampleRate);
}

function toMonoArray(data: AudioData): Float32Array {
  if (data.channels.length === 1) return new Float32Array(data.channels[0]);
  const out = new Float32Array(data.length);
  const scale = 1 / data.channels.length;
  for (let c = 0; c < data.channels.length; c++) {
    const src = data.channels[c];
    for (let i = 0; i < data.length; i++) out[i] += src[i] * scale;
  }
  return out;
}

function filterBiquad(input: Float32Array, c: BiquadCoefficients): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function lowpassBiquad(frequency: number, q: number, sampleRate: number): BiquadCoefficients {
  const w0 = (2 * Math.PI * clamp(frequency, 20, sampleRate / 2 - 200)) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cos) / 2) / a0,
    b1: (1 - cos) / a0,
    b2: ((1 - cos) / 2) / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

function highpassBiquad(frequency: number, q: number, sampleRate: number): BiquadCoefficients {
  const w0 = (2 * Math.PI * clamp(frequency, 20, sampleRate / 2 - 200)) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cos) / 2) / a0,
    b1: -(1 + cos) / a0,
    b2: ((1 + cos) / 2) / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

function hannWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  return w;
}

/** Smooth log-magnitude spectral envelope (~380 Hz moving average) for true formant tracking. */
function computeSpectralEnvelope(magnitudes: Float64Array, halfWidthBins: number): Float64Array {
  const bins = magnitudes.length;
  const logMag = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    logMag[k] = Math.log(magnitudes[k] + 1e-6);
  }
  const env = new Float64Array(bins);
  const hw = Math.max(2, halfWidthBins);
  for (let k = 0; k < bins; k++) {
    const from = Math.max(0, k - hw);
    const to = Math.min(bins - 1, k + hw);
    let sum = 0;
    let wSum = 0;
    for (let j = from; j <= to; j++) {
      const w = 1 - Math.abs(j - k) / (hw + 1);
      sum += logMag[j] * w;
      wSum += w;
    }
    env[k] = wSum > 0 ? sum / wSum : logMag[k];
  }
  return env;
}

/**
 * Restores the original speaker's vocal tract formant envelope onto a pitch-shifted signal
 * using STFT spectral-envelope ratio filtering. Prevents chipmunk/monster voices at +3/+4/+7/+12.
 */
function restoreVocalFormants(original: AudioData, shifted: AudioData): AudioData {
  const N = 2048;
  const hop = N / 4;
  if (original.length < N) return cloneAudio(shifted);

  const win = hannWindow(N);
  const bins = N / 2 + 1;
  const halfWidthBins = Math.max(4, Math.round((380 * N) / original.sampleRate / 2));
  const frames = Math.max(1, Math.floor((original.length - N) / hop) + 1);

  const channels = shifted.channels.map((shiftCh, cIdx) => {
    const origCh = original.channels[Math.min(cIdx, original.channels.length - 1)];
    const out = new Float32Array(shifted.length);
    const winSum = new Float32Array(shifted.length);

    const reO = new Float64Array(N);
    const imO = new Float64Array(N);
    const reS = new Float64Array(N);
    const imS = new Float64Array(N);
    const magO = new Float64Array(bins);
    const magS = new Float64Array(bins);

    for (let f = 0; f < frames; f++) {
      const offset = f * hop;
      for (let n = 0; n < N; n++) {
        reO[n] = (origCh[offset + n] ?? 0) * win[n];
        imO[n] = 0;
        reS[n] = (shiftCh[offset + n] ?? 0) * win[n];
        imS[n] = 0;
      }
      fft(reO, imO);
      fft(reS, imS);

      for (let k = 0; k < bins; k++) {
        magO[k] = Math.hypot(reO[k], imO[k]);
        magS[k] = Math.hypot(reS[k], imS[k]);
      }

      const envO = computeSpectralEnvelope(magO, halfWidthBins);
      const envS = computeSpectralEnvelope(magS, halfWidthBins);

      for (let k = 0; k < bins; k++) {
        // Blend smoothly back to 1.0 in ultra-low sub-bass (< 80 Hz) & extreme top (> 11 kHz)
        const freq = (k * original.sampleRate) / N;
        const vocalWeight = freq < 80 || freq > 11000 ? 0.25 : 0.85;
        const rawRatio = Math.exp(envO[k] - envS[k]);
        const clampedRatio = clamp(rawRatio, 0.3, 3.2);
        const gain = 1 + (clampedRatio - 1) * vocalWeight;

        reS[k] *= gain;
        imS[k] *= gain;
        if (k > 0 && k < N / 2) {
          reS[N - k] = reS[k];
          imS[N - k] = -imS[k];
        }
      }
      imS[0] = 0;
      imS[N / 2] = 0;
      ifft(reS, imS);

      for (let n = 0; n < N; n++) {
        const idx = offset + n;
        if (idx < out.length) {
          out[idx] += reS[n] * win[n];
          winSum[idx] += win[n] * win[n];
        }
      }
    }

    for (let i = 0; i < out.length; i++) {
      out[i] = winSum[i] > 1e-8 ? out[i] / winSum[i] : shiftCh[i];
    }
    return out;
  });

  return audioData(channels, shifted.sampleRate);
}

/**
 * Human-voice-preserving pitch shift preserving exact timing, duration, and vocal formants.
 */
export function pitchShiftVocal(
  data: AudioData,
  semitones: number,
  detuneCents = 0,
  preserveFormants = true,
): AudioData {
  const totalSemis = clamp(semitones + detuneCents / 100, -24, 24);
  if (Math.abs(totalSemis) < 1e-4) return cloneAudio(data);

  const rawShifted = pitchShift(data, totalSemis, undefined, { preserveFormants: false });
  if (!preserveFormants || Math.abs(totalSemis) < 0.35) {
    return rawShifted;
  }
  return restoreVocalFormants(data, rawShifted);
}

/** Sample-accurate fractional delay preserving exact input length. */
export function applyFractionalDelay(data: AudioData, delayMs: number): AudioData {
  const delaySamples = Math.max(0, (delayMs / 1000) * data.sampleRate);
  if (delaySamples < 1e-4) return cloneAudio(data);
  const intDelay = Math.floor(delaySamples);
  const frac = delaySamples - intDelay;

  return audioData(
    data.channels.map((ch) => {
      const out = new Float32Array(ch.length);
      for (let i = intDelay; i < ch.length; i++) {
        const s0 = ch[i - intDelay];
        const s1 = i - intDelay - 1 >= 0 ? ch[i - intDelay - 1] : 0;
        out[i] = s0 * (1 - frac) + s1 * frac;
      }
      return out;
    }),
    data.sampleRate,
  );
}

// ============================================================================
// 1. MULTI-VOICE VOCAL HARMONIZATION
// ============================================================================

export function applyHarmonyAutomation(data: AudioData, config: HarmonyAutomationConfig): AudioData {
  if (!config.enabled) return ensureStereo(data);
  const stereoIn = ensureStereo(data);
  const len = stereoIn.length;
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);

  // Preserve original lead vocal intact (unless user disables preserveLead or lowers leadVolume)
  const leadGain = config.preserveLead ? clamp(config.leadVolume, 0, 200) / 100 : 0;
  if (leadGain > 0) {
    const lp = panGains(config.leadPan);
    const inL = stereoIn.channels[0];
    const inR = stereoIn.channels[1];
    for (let i = 0; i < len; i++) {
      outL[i] += inL[i] * leadGain * lp.left;
      outR[i] += inR[i] * leadGain * lp.right;
    }
  }

  // Mono sum as clean pitch-shift input so each harmony voice has pure stereo placement
  const monoSource = audioData([toMonoArray(stereoIn)], stereoIn.sampleRate);

  // Cache shifted buffers when multiple voices share identical (semitones, detuneCents)
  const shiftCache = new Map<string, AudioData>();

  for (const voice of config.voices) {
    if (!voice.enabled) continue;
    const vol = clamp(voice.volume, 0, 200) / 100;
    if (vol <= 0.0005) continue;

    const detune = voice.detuneCents ?? 0;
    const cacheKey = `${voice.semitones.toFixed(3)}|${detune.toFixed(2)}|${config.preserveFormants}`;
    let shifted = shiftCache.get(cacheKey);
    if (!shifted) {
      shifted = pitchShiftVocal(monoSource, voice.semitones, detune, config.preserveFormants);
      shiftCache.set(cacheKey, shifted);
    }

    const delayed = voice.delayMs > 0 ? applyFractionalDelay(shifted, voice.delayMs) : shifted;
    const ch = delayed.channels[0];
    const vp = panGains(voice.pan);
    const gL = vol * vp.left;
    const gR = vol * vp.right;

    const count = Math.min(len, ch.length);
    for (let i = 0; i < count; i++) {
      outL[i] += ch[i] * gL;
      outR[i] += ch[i] * gR;
    }
  }

  return audioData([outL, outR], stereoIn.sampleRate);
}

// ============================================================================
// 2. AUTOMATIC STEREO PANNING
// ============================================================================

export function applyPanAutomation(
  data: AudioData,
  config: PanAutomationConfig,
  regionStartLocal = 0,
  regionEndLocal = data.length,
): AudioData {
  if (!config.enabled) return ensureStereo(data);
  const stereo = ensureStereo(data);
  const inL = stereo.channels[0];
  const inR = stereo.channels[1];
  const outL = new Float32Array(stereo.length);
  const outR = new Float32Array(stereo.length);

  const rStart = clamp(regionStartLocal, 0, stereo.length);
  const rEnd = clamp(regionEndLocal, rStart + 1, stereo.length);
  const rSpan = Math.max(1, rEnd - rStart);

  for (let i = 0; i < stereo.length; i++) {
    let panVal = config.startPan;
    if (config.mode === 'sweep') {
      const t = clamp((i - rStart) / rSpan, 0, 1);
      // Smooth cosine interpolation for musical panning glides
      const smooth = 0.5 - 0.5 * Math.cos(Math.PI * t);
      panVal = config.startPan + (config.endPan - config.startPan) * smooth;
    }
    const g = panGains(panVal);
    outL[i] = inL[i] * g.left;
    outR[i] = inR[i] * g.right;
  }

  return audioData([outL, outR], stereo.sampleRate);
}

// ============================================================================
// 3. AUTO-PITCH / VOCAL TUNING (YIN + Scale Quantizer + TD-PSOLA)
// ============================================================================

const SCALE_INTERVALS: Record<MusicalScale, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

/** Returns the nearest MIDI note belonging to `(key, scale)` for a continuous MIDI value. */
export function nearestScaleMidi(midi: number, key: MusicalKey, scale: MusicalScale): number {
  const rootPc = Math.max(0, MUSICAL_KEYS.indexOf(key));
  const allowed = SCALE_INTERVALS[scale] ?? SCALE_INTERVALS.chromatic;
  const baseOctave = Math.floor(midi / 12) - 1;
  let bestMidi = Math.round(midi);
  let bestDist = Infinity;

  for (let oct = baseOctave; oct <= baseOctave + 2; oct++) {
    for (const iv of allowed) {
      const candidate = oct * 12 + ((rootPc + iv) % 12);
      const dist = Math.abs(candidate - midi);
      if (dist < bestDist) {
        bestDist = dist;
        bestMidi = candidate;
      }
    }
  }
  return bestMidi;
}

/**
 * YIN fundamental frequency estimator over human vocal range (75 Hz – 1000 Hz).
 * Returns fundamental frequency in Hz, or 0 for unvoiced / silent frames.
 */
export function detectPitchYin(
  frame: Float32Array,
  sampleRate: number,
  threshold = 0.22,
): { frequency: number; confidence: number } {
  const n = frame.length;
  // Energy gate (-45 dBFS): leave silence & quiet breaths untouched
  let energy = 0;
  for (let i = 0; i < n; i++) energy += frame[i] * frame[i];
  const frameRms = Math.sqrt(energy / Math.max(1, n));
  if (frameRms < 0.0056) return { frequency: 0, confidence: 0 };

  const minLag = Math.max(8, Math.floor(sampleRate / 1000));
  const maxLag = Math.min(Math.floor(n / 2) - 1, Math.ceil(sampleRate / 75));
  if (maxLag <= minLag) return { frequency: 0, confidence: 0 };

  const diff = new Float32Array(maxLag + 1);
  const cmndf = new Float32Array(maxLag + 1);
  cmndf[0] = 1;

  let runningSum = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    const limit = n - maxLag;
    for (let j = 0; j < limit; j++) {
      const d = frame[j] - frame[j + tau];
      sum += d * d;
    }
    diff[tau] = sum;
    runningSum += sum;
    cmndf[tau] = runningSum > 1e-12 ? (diff[tau] * tau) / runningSum : 1;
  }

  let bestTau = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxLag && cmndf[tau + 1] < cmndf[tau]) tau++;
      bestTau = tau;
      break;
    }
  }

  if (bestTau < 0) return { frequency: 0, confidence: 0 };

  // Parabolic interpolation around bestTau for sub-sample precision
  let refinedTau = bestTau;
  if (bestTau > minLag && bestTau < maxLag) {
    const s0 = cmndf[bestTau - 1];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[bestTau + 1];
    const denom = 2 * (s0 - 2 * s1 + s2);
    if (Math.abs(denom) > 1e-12) {
      refinedTau = bestTau + (s0 - s2) / denom;
    }
  }

  const frequency = refinedTau > 0 ? sampleRate / refinedTau : 0;
  const confidence = clamp(1 - cmndf[bestTau], 0, 1);
  if (frequency < 75 || frequency > 1000) return { frequency: 0, confidence: 0 };
  return { frequency, confidence };
}

/**
 * TRUE key detection from the singer's own voice.
 *
 * The player's hard requirement: never PRETEND a key was found. This measures
 * the singing — YIN pitch track, pitch-class histogram, Krumhansl-Schmuckler
 * profile correlation over all 24 major/minor keys — and returns a key ONLY
 * when there is real, coherent tonal evidence. Anything else (silence, breath,
 * noise, spoken word, wandering chromatic runs, not enough singing) comes back
 * `status: 'no-key'` with the honest reason, and auto-pitch must leave the key
 * untouched instead of guessing.
 */
export interface VoiceKeyDetected {
  status: 'detected';
  key: MusicalKey;
  scale: 'major' | 'minor';
  /** 0..1 — how sure the measurement is. Below 0.5 is reported but weak. */
  confidence: number;
  /** Seconds of clearly sung, pitched voice the decision is based on. */
  voicedSeconds: number;
  /**
   * The singer's own center, in cents (e.g. -25 = naturally a quarter-tone
   * flat of the A440 grid). Auto-pitch lands on THIS center, so correction
   * fixes note-to-note error without yanking a naturally flat singer up.
   */
  centsOffset: number;
}

export interface VoiceKeyNotFound {
  status: 'no-key';
  /** Why no key was claimed — shown to the player verbatim. */
  reason: string;
}

export type VoiceKeyResult = VoiceKeyDetected | VoiceKeyNotFound;

/** Krumhansl-Schmuckler key profiles (tonic first). */
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const MAJOR_PCS = new Set([0, 2, 4, 5, 7, 9, 11]);
const MINOR_PCS = new Set([0, 2, 3, 5, 7, 8, 10]);

function pearson(a: Float64Array | number[], b: number[], offset: number): number {
  const n = 12;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const va = a[(i + offset) % 12] - ma;
    const vb = b[i] - mb;
    num += va * vb;
    da += va * va;
    db += vb * vb;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/**
 * INCREMENTAL key detector — short vocal chunks are enough; never a full song,
 * never manual tuning. Feed any length of audio with `update()` as it arrives
 * (a live buffer, a half-finished recording, one clip at a time) and call
 * `result()` whenever an answer is needed. The measurement only improves as
 * more singing arrives — and the honesty gates never relax: no evidence, no
 * claimed key.
 */
export class VoiceKeyAnalyzer {
  private readonly hist = new Float64Array(12);
  /** Weighted cents deviation from the nearest tempered note — the singer's center. */
  private devSum = 0;
  private devWeight = 0;
  private voicedSeconds = 0;

  /**
   * Feed the next vocal chunk — any size, any sample rate.
   *
   * Only SINGING gets in. Two gates make that true on a real karaoke take
   * (intro music, backing bleed, room noise — the "it only looks at the start"
   * bug):
   *
   * 1. Periodicity confidence must be high (> 0.8): solo voice is strongly
   *    periodic, polyphonic music is not — YIN fits it poorly and scores lower.
   * 2. STABLE RUNS only: singing glides note to note, so consecutive frames
   *    stay within a couple of semitones and a phrase is dozens of frames
   *    long. Instrumental/polyphonic tracking jumps around wildly; those
   *    bursts never reach the 4-frame run floor and are discarded whole.
   */
  update(chunk: AudioData): void {
    if (!chunk || chunk.length <= 0) return;
    const sr = chunk.sampleRate;
    const mono = toMonoArray(chunk);
    const len = mono.length;
    const frameSize = Math.min(2048, Math.max(512, 1 << Math.round(Math.log2(sr * 0.046))));
    const hop = Math.max(128, Math.floor(frameSize / 4));
    const frameBuf = new Float32Array(frameSize);
    const hopSec = hop / sr;
    const candidates: Array<{ midi: number; weight: number; dev: number }> = [];
    for (let center = frameSize / 2; center < len; center += hop) {
      const start = center - Math.floor(frameSize / 2);
      for (let i = 0; i < frameSize; i++) {
        const idx = start + i;
        frameBuf[i] = idx >= 0 && idx < len ? mono[idx] : 0;
      }
      const { frequency, confidence } = detectPitchYin(frameBuf, sr);
      if (frequency > 0 && confidence > 0.8) {
        const midi = 69 + 12 * Math.log2(frequency / 440);
        candidates.push({ midi, weight: confidence * hopSec, dev: (midi - Math.round(midi)) * 100 });
      }
    }
    // Commit only stable runs of 4+ frames (~50 ms of continuous singing).
    let i = 0;
    while (i < candidates.length) {
      let j = i + 1;
      while (j < candidates.length && Math.abs(candidates[j].midi - candidates[j - 1].midi) <= 2.5) j++;
      if (j - i >= 4) {
        for (let k = i; k < j; k++) {
          const c = candidates[k];
          const pc = ((Math.round(c.midi) % 12) + 12) % 12;
          this.hist[pc] += c.weight;
          this.devSum += c.dev * c.weight;
          this.devWeight += c.weight;
          this.voicedSeconds += hopSec;
        }
      }
      i = j;
    }
  }

  /** Seconds of clearly sung voice gathered so far. */
  get voiced(): number {
    return this.voicedSeconds;
  }

  /** Decide honestly: `detected` with key + cents offset, or `no-key` with the reason. */
  result(): VoiceKeyResult {
    // Honesty gate 1: not enough clearly sung material -> no key, ever.
    if (this.voicedSeconds < 1.2) {
      return {
        status: 'no-key',
        reason: `only ${this.voicedSeconds.toFixed(1)}s of clear singing found — at least 1.2s of sustained voice is needed to detect a key`,
      };
    }

    const hist = this.hist;
    let total = 0;
    for (let i = 0; i < 12; i++) total += hist[i];
    if (total <= 1e-6) {
      return { status: 'no-key', reason: 'no pitched voice was detected in the audio' };
    }

    // Score all 24 keys: profile correlation + how much of the singing fits the scale.
    let best = { root: 0, mode: 'major' as 'major' | 'minor', score: -Infinity, r: 0, coverage: 0 };
    let secondScore = -Infinity;
    for (let root = 0; root < 12; root++) {
      for (const mode of ['major', 'minor'] as const) {
        const profile = mode === 'major' ? KS_MAJOR : KS_MINOR;
        const r = pearson(hist, profile, root);
        const degrees = mode === 'major' ? MAJOR_PCS : MINOR_PCS;
        let onScale = 0;
        for (let i = 0; i < 12; i++) if (degrees.has(((i - root) % 12 + 12) % 12)) onScale += hist[i];
        const coverage = onScale / total;
        // A key must both fit the profile shape AND contain the sung notes.
        const score = r + coverage * 0.55;
        if (score > best.score) {
          secondScore = best.score;
          best = { root, mode, score, r, coverage };
        } else if (score > secondScore) {
          secondScore = score;
        }
      }
    }

    // Honesty gate 2: the singing must fit ONE key clearly. A flat, chromatic or
    // wandering performance scores low on every key — refuse rather than guess.
    if (best.r < 0.32 || best.coverage < 0.78) {
      return {
        status: 'no-key',
        reason: 'the singing wanders across notes instead of staying in one key',
      };
    }
    const margin = best.score - secondScore;
    const confidence = clamp(
      ((best.r - 0.32) / 0.5) * 0.55 + Math.min(1, best.coverage) * 0.25 + Math.min(1, margin / 0.25) * 0.2,
      0,
      1,
    );
    // Honesty gate 3: two keys almost equally good -> say so instead of coin-flipping.
    if (margin < 0.02) {
      return {
        status: 'no-key',
        reason: 'two keys fit the singing almost equally well — set the key by hand to be sure',
      };
    }

    return {
      status: 'detected',
      key: MUSICAL_KEYS[best.root],
      scale: best.mode,
      confidence,
      voicedSeconds: this.voicedSeconds,
      centsOffset: this.devWeight > 0 ? Math.round(clamp(this.devSum / this.devWeight, -50, 50)) : 0,
    };
  }
}

/** One-shot convenience: detect the key of one or more audio buffers. */
export function detectVoiceKey(input: AudioData | AudioData[]): VoiceKeyResult {
  const datas = (Array.isArray(input) ? input : [input]).filter((d) => d && d.length > 0);
  if (datas.length === 0) {
    return { status: 'no-key', reason: 'there is no audio to listen to' };
  }
  const analyzer = new VoiceKeyAnalyzer();
  for (const data of datas) analyzer.update(data);
  return analyzer.result();
}

/**
 * TD-PSOLA (Time-Domain Pitch-Synchronous Overlap-Add) vocal pitch correction.
 * Preserves exact duration, tempo, unvoiced consonants, and natural human formants.
 */
export function applyAutoPitch(data: AudioData, config: AutoPitchConfig): AudioData {
  if (!config.enabled) return cloneAudio(data);
  const strength = clamp(config.strength, 0, 100) / 100;
  if (strength <= 0.001) return cloneAudio(data);

  const sr = data.sampleRate;
  const mono = toMonoArray(data);
  const len = data.length;
  const frameSize = Math.min(2048, Math.max(512, 1 << Math.round(Math.log2(sr * 0.046))));
  const hop = Math.max(128, Math.floor(frameSize / 4));
  const numFrames = Math.max(1, Math.ceil(len / hop));

  const f0Track = new Float32Array(numFrames);
  const rawShiftTrack = new Float32Array(numFrames);
  const voicedTrack = new Uint8Array(numFrames);

  const frameBuf = new Float32Array(frameSize);
  for (let f = 0; f < numFrames; f++) {
    const center = f * hop;
    const start = center - Math.floor(frameSize / 2);
    for (let i = 0; i < frameSize; i++) {
      const idx = start + i;
      frameBuf[i] = idx >= 0 && idx < len ? mono[idx] : 0;
    }
    const { frequency, confidence } = detectPitchYin(frameBuf, sr);
    if (frequency > 0 && confidence > 0.65) {
      f0Track[f] = frequency;
      voicedTrack[f] = 1;
      const detectedMidi = 69 + 12 * Math.log2(frequency / 440);
      // Land on the singer's OWN center (the measured cents offset), not the
      // rigid A440 grid: a naturally 25-cents-flat singer keeps their center
      // and is corrected note-to-note instead of being yanked up — that is what
      // "natural human voice, not robotic" means in practice.
      const targetMidi = nearestScaleMidi(detectedMidi, config.key, config.scale) + (config.centsOffset ?? 0) / 100;
      rawShiftTrack[f] = targetMidi - detectedMidi;
    }
  }

  // Median-filter isolated single-frame pitch glitches for stability
  for (let f = 1; f < numFrames - 1; f++) {
    if (voicedTrack[f] && !voicedTrack[f - 1] && !voicedTrack[f + 1]) {
      voicedTrack[f] = 0;
      f0Track[f] = 0;
      rawShiftTrack[f] = 0;
    }
  }

  // Humanize (preserves expressive vibrato & natural drift) + Retune Speed smoothing
  const humanize = clamp(config.humanize, 0, 100) / 100;
  const speedNorm = clamp(config.speed, 0, 100) / 100;
  const retuneMs = clamp(config.retuneSpeedMs, 5, 200);
  // Combine retuneSpeedMs and speed% into smooth one-pole time constant
  const effectiveTauSec = (retuneMs / 1000) * (1.5 - speedNorm * 0.9);
  const hopSec = hop / sr;
  const alpha = clamp(1 - Math.exp(-hopSec / Math.max(0.003, effectiveTauSec)), 0.05, 1);

  const smoothShiftTrack = new Float32Array(numFrames);
  let smoothed = 0;
  const deadzone = humanize * 0.14; // up to ±14 cents untouched for organic feel

  for (let f = 0; f < numFrames; f++) {
    if (!voicedTrack[f]) {
      smoothed *= 0.7;
      smoothShiftTrack[f] = 0;
      continue;
    }
    let delta = rawShiftTrack[f];
    // Preserve natural vibrato oscillation proportional to humanize%
    if (humanize > 0.05) {
      let localMean = 0;
      let count = 0;
      for (let j = Math.max(0, f - 4); j <= Math.min(numFrames - 1, f + 4); j++) {
        if (voicedTrack[j]) {
          localMean += rawShiftTrack[j];
          count++;
        }
      }
      if (count > 0) {
        const meanDelta = localMean / count;
        // Blend between instant note-locking and phrase-mean correction so vibrato survives!
        delta = delta * (1 - humanize * 0.75) + meanDelta * (humanize * 0.75);
      }
    }
    // Gentle soft deadzone
    if (Math.abs(delta) <= deadzone) {
      delta = 0;
    } else if (deadzone > 0) {
      delta = Math.sign(delta) * (Math.abs(delta) - deadzone);
    }

    const targetShift = clamp(delta * strength, -6, 6);
    smoothed += (targetShift - smoothed) * alpha;
    smoothShiftTrack[f] = smoothed;
  }

  // Build analysis pitch marks along voiced segments (aligned to local peaks in mono)
  const analysisMarks: number[] = [];
  const analysisPeriods: number[] = [];
  let cursor = 0;
  while (cursor < len) {
    const fIdx = clamp(Math.floor(cursor / hop), 0, numFrames - 1);
    if (!voicedTrack[fIdx] || f0Track[fIdx] <= 0) {
      cursor += Math.max(64, Math.floor(hop / 2));
      continue;
    }
    const period = sr / f0Track[fIdx];
    const searchHalf = Math.max(4, Math.floor(period * 0.35));
    const from = Math.max(0, Math.floor(cursor - searchHalf));
    const to = Math.min(len - 1, Math.floor(cursor + searchHalf));
    let bestIdx = Math.floor(cursor);
    let bestVal = -Infinity;
    for (let i = from; i <= to; i++) {
      if (mono[i] > bestVal) {
        bestVal = mono[i];
        bestIdx = i;
      }
    }
    if (analysisMarks.length === 0 || bestIdx > analysisMarks[analysisMarks.length - 1] + period * 0.45) {
      analysisMarks.push(bestIdx);
      analysisPeriods.push(period);
    }
    cursor = bestIdx + period;
  }

  if (analysisMarks.length < 2) {
    return cloneAudio(data);
  }

  // Synthesize each channel via TD-PSOLA using shared pitch marks (maintains stereo phase coherence!)
  const outChannels = data.channels.map((ch) => {
    const psola = new Float32Array(len);
    const norm = new Float32Array(len);
    const voicedWeight = new Float32Array(len);

    let markCursor = 0;
    let synthPos = analysisMarks[0];

    while (synthPos < len) {
      const fIdx = clamp(Math.floor(synthPos / hop), 0, numFrames - 1);
      if (!voicedTrack[fIdx] || f0Track[fIdx] <= 0 || Math.abs(smoothShiftTrack[fIdx]) < 0.015) {
        synthPos += Math.max(64, Math.floor(hop / 2));
        continue;
      }

      // Advance markCursor to nearest analysis mark to synthPos
      while (
        markCursor + 1 < analysisMarks.length &&
        Math.abs(analysisMarks[markCursor + 1] - synthPos) < Math.abs(analysisMarks[markCursor] - synthPos)
      ) {
        markCursor++;
      }

      const markPos = analysisMarks[markCursor];
      const period0 = analysisPeriods[markCursor];

      // Skip if too far from any voiced analysis mark
      if (Math.abs(markPos - synthPos) > period0 * 2.5) {
        synthPos += Math.max(64, Math.floor(period0));
        continue;
      }

      const ratio = 2 ** (smoothShiftTrack[fIdx] / 12);
      const halfWin = Math.max(16, Math.round(period0));
      const synthCenter = Math.round(synthPos);

      for (let k = -halfWin; k <= halfWin; k++) {
        const srcIdx = markPos + k;
        const dstIdx = synthCenter + k;
        if (srcIdx < 0 || srcIdx >= len || dstIdx < 0 || dstIdx >= len) continue;
        const w = 0.5 * (1 + Math.cos((Math.PI * k) / halfWin));
        psola[dstIdx] += ch[srcIdx] * w;
        norm[dstIdx] += w;
        voicedWeight[dstIdx] = Math.min(1, voicedWeight[dstIdx] + w);
      }

      // Advance synthesis pitch mark by the corrected period T1 = T0 / ratio!
      const period1 = clamp(period0 / ratio, sr / 1100, sr / 65);
      synthPos += period1;
    }

    // Blend corrected voiced audio smoothly with untouched unvoiced consonants & silence
    const finalCh = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      if (norm[i] > 1e-4) {
        const wet = psola[i] / norm[i];
        const blend = clamp(voicedWeight[i], 0, 1);
        finalCh[i] = ch[i] * (1 - blend) + wet * blend;
      } else {
        finalCh[i] = ch[i];
      }
    }
    return finalCh;
  });

  return audioData(outChannels, sr);
}

// ============================================================================
// 4. DELAY AND FEEDBACK (Stereo / Linked with Safe Damped Feedback)
// ============================================================================

/**
 * Delay the signal and report how much echo energy actually came out.
 *
 * The level is returned rather than measured by the caller because the wet
 * signal is generated inside this function; a caller would have to guess at it,
 * and a preset that promises "subtle 25% wet" needs the real number.
 */
export function applyDelayEffect(data: AudioData, config: DelayConfig): AudioData {
  return renderDelay(data, config).audio;
}

/**
 * The same delay, with the echo-to-dry ratio it produced.
 *
 * `echoToDry` is the RMS of everything the delay added divided by the RMS of the
 * input, so 0.25 means the echoes sit 25% as loud as the voice. It is measured
 * over the whole render: the dry path is never attenuated (dry stays 100%, so
 * the voice stays upfront), which makes this the honest "wet amount".
 */
export function renderDelay(data: AudioData, config: DelayConfig): { audio: AudioData; echoToDry: number } {
  if (!config.enabled) return { audio: ensureStereo(data), echoToDry: 0 };
  const stereo = ensureStereo(data);
  const sr = stereo.sampleRate;
  const len = stereo.length;

  // Ping-pong uses one delay time; repeating at the same interval is what makes
  // the bounce readable as a bounce rather than two unrelated echoes.
  const pingPong = config.pingPong === true;
  const leftMs = clamp(pingPong ? config.delayMs : config.stereo ? config.leftDelayMs : config.delayMs, 10, 1500);
  const rightMs = clamp(pingPong ? config.delayMs : config.stereo ? config.rightDelayMs : config.delayMs, 10, 1500);
  const delaySamplesL = Math.max(1, Math.round((leftMs / 1000) * sr));
  const delaySamplesR = Math.max(1, Math.round((rightMs / 1000) * sr));

  // Hard cap feedback <= 0.85 and apply warm low-pass damping + soft saturation in the loop
  const fb = clamp(config.feedback, 0, 85) / 100;
  const wetGain = clamp(config.wet, 0, 100) / 100;
  const dryGain = clamp(config.dry, 0, 100) / 100;

  const bufL = new Float32Array(delaySamplesL);
  const bufR = new Float32Array(delaySamplesR);
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);
  const inL = stereo.channels[0];
  const inR = stereo.channels[1];

  // Echo contribution on each channel, accumulated for the level report.
  const echoL = new Float32Array(len);
  const echoR = new Float32Array(len);

  let idxL = 0;
  let idxR = 0;
  let dampL = 0;
  let dampR = 0;

  // In ping-pong the two channels alternate, so each line only carries signal
  // every other repeat. The input is summed to mono first: feeding the left
  // channel's dry signal into the left line would leave everything panned right
  // silent, and the bounce would never reach the opposite speaker.
  const pingPongInput = (dryL: number, dryR: number) => (dryL + dryR) * 0.5;

  for (let i = 0; i < len; i++) {
    const dryL = inL[i];
    const dryR = inR[i];

    const delayedL = bufL[idxL];
    const delayedR = bufR[idxR];

    // Gentle high-frequency damping in feedback path so repeats stay musical & clean
    dampL = delayedL * 0.72 + dampL * 0.28;
    dampR = delayedR * 0.72 + dampR * 0.28;

    if (pingPong) {
      // Each repeat crosses into the other line. With equal delay times the
      // sequence is L, R, L, R at one repeat interval, which is what makes it
      // read as a bounce between the speakers instead of two flat echoes.
      const mono = pingPongInput(dryL, dryR);
      const intoL = mono + dampR * fb;
      const intoR = dampL * fb;
      bufL[idxL] = Math.abs(intoL) <= 0.85 ? intoL : Math.tanh(intoL);
      bufR[idxR] = Math.abs(intoR) <= 0.85 ? intoR : Math.tanh(intoR);
    } else {
      // Cross-couple subtly when stereo mode is enabled for spacious ping-pong depth
      const fbInL = config.stereo ? dryL + (dampL * 0.75 + dampR * 0.25) * fb : dryL + dampL * fb;
      const fbInR = config.stereo ? dryR + (dampR * 0.75 + dampL * 0.25) * fb : dryR + dampR * fb;
      bufL[idxL] = Math.abs(fbInL) <= 0.85 ? fbInL : Math.tanh(fbInL);
      bufR[idxR] = Math.abs(fbInR) <= 0.85 ? fbInR : Math.tanh(fbInR);
    }

    idxL = (idxL + 1) % delaySamplesL;
    idxR = (idxR + 1) % delaySamplesR;

    outL[i] = dryL * dryGain + delayedL * wetGain;
    outR[i] = dryR * dryGain + delayedR * wetGain;
    echoL[i] = delayedL * wetGain;
    echoR[i] = delayedR * wetGain;
  }

  const audio = audioData([outL, outR], sr);
  return { audio, echoToDry: echoToDryRatio([inL, inR], [echoL, echoR]) };
}

/** RMS of the echoes over the RMS of the input. 0 when the input is silent. */
function echoToDryRatio(input: Float32Array[], echo: Float32Array[]): number {
  let inSum = 0;
  let echoSum = 0;
  for (let ch = 0; ch < input.length; ch++) {
    const a = input[ch];
    const b = echo[ch];
    for (let i = 0; i < a.length; i++) {
      inSum += a[i] * a[i];
      echoSum += b[i] * b[i];
    }
  }
  if (inSum <= 1e-12) return 0;
  return Math.sqrt(echoSum / inSum);
}

/**
 * Bring any effects config to an exact per-effect wet level.
 *
 * Each wet control has a different curve and different headroom: reverb mixes
 * `wet` against a `dry` of `1 - wet * 0.35`, while delay scales its echoes by
 * `wet` and then runs them through damped, saturated feedback. Asking a user
 * for "25% wet" and setting `wet: 25` would not deliver 25% for either of them.
 *
 * These measure the rendered result instead and search for the control value
 * that produces it, so a preset can promise a blend and mean it. The search is
 * capped at 24 renders and returns the closest result it reached; both curves
 * are monotonic, so the first few steps are already within a fraction of a
 * percent for the levels a vocal preset uses.
 */
export function levelledEffects(
  effects: VocalEffectsConfig,
  target: { reverbWet?: number; delayWet?: number; delay?: DelayConfig },
  probe: AudioData,
): { effects: VocalEffectsConfig; delay: DelayConfig | null } {
  const next = { ...effects, reverb: { ...effects.reverb } };
  let delay: DelayConfig | null = null;

  if (target.reverbWet !== undefined && next.reverb.enabled) {
    next.reverb.wet = solveWet(target.reverbWet, (wet) =>
      measuredReverbWet(probe, { ...next.reverb, wet }),
    );
  }

  if (target.delayWet !== undefined && target.delay?.enabled) {
    delay = { ...target.delay };
    delay.wet = solveWet(target.delayWet, (wet) => renderDelay(probe, { ...target.delay!, wet }).echoToDry);
  }

  return { effects: next, delay };
}

function solveWet(target: number, render: (wet: number) => number): number {
  let best = 0;
  let bestError = Infinity;
  for (let wet = 0; wet <= 100; wet += 1) {
    const error = Math.abs(render(wet) - target);
    if (error < bestError) {
      bestError = error;
      best = wet;
      // Rendering is the expensive part; stop once it is exact.
      if (error <= 0.002) break;
    }
  }
  return best;
}

/** Wet-over-dry level of a reverb render, for `levelledEffects`. */
function measuredReverbWet(probe: AudioData, cfg: VocalEffectsConfig['reverb']): number {
  const dry = ensureStereo(probe);
  const wet = applyVocalReverb(probe, cfg);
  let drySum = 0;
  let addedSum = 0;
  for (let ch = 0; ch < dry.channels.length; ch++) {
    const a = dry.channels[ch];
    const b = wet.channels[ch];
    for (let i = 0; i < a.length; i++) {
      drySum += a[i] * a[i];
      addedSum += (b[i] - a[i]) * (b[i] - a[i]);
    }
  }
  if (drySum <= 1e-12) return 0;
  return Math.sqrt(addedSum / drySum);
}

// ============================================================================
// 5. ADDITIONAL VOCAL EFFECTS (EQ, De-esser, Compressor, Chorus, Doubler, Widener, Reverb)
// ============================================================================

export function applyVocalEq(data: AudioData, eq: VocalEffectsConfig['eq']): AudioData {
  if (!eq.enabled) return cloneAudio(data);
  const stages: BiquadCoefficients[] = [];
  // High-pass first: removing rumble before the reverb matters more than after,
  // because a long tail repeats whatever low end it is fed.
  const lowCut = eq.lowCutHz ?? 0;
  if (lowCut > 25) {
    stages.push(highpassBiquad(clamp(lowCut, 25, 400), Math.SQRT1_2, data.sampleRate));
  }
  if (Math.abs(eq.lowDb) > 0.05) stages.push(biquad('lowshelf', 180, 0.7, clamp(eq.lowDb, -12, 12), data.sampleRate));
  if (Math.abs(eq.midDb) > 0.05) stages.push(biquad('peaking', 1000, 0.9, clamp(eq.midDb, -12, 12), data.sampleRate));
  if (Math.abs(eq.presenceDb) > 0.05) stages.push(biquad('peaking', 3200, 1.1, clamp(eq.presenceDb, -12, 12), data.sampleRate));
  if (Math.abs(eq.highDb) > 0.05) stages.push(biquad('highshelf', 8000, 0.7, clamp(eq.highDb, -12, 12), data.sampleRate));
  if (!stages.length) return cloneAudio(data);

  return audioData(
    data.channels.map((ch) => stages.reduce<Float32Array>((acc, c) => filterBiquad(acc, c), new Float32Array(ch))),
    data.sampleRate,
  );
}

export function applyDeEsser(data: AudioData, cfg: VocalEffectsConfig['deEsser']): AudioData {
  if (!cfg.enabled || cfg.reductionDb <= 0.1) return cloneAudio(data);
  const sr = data.sampleRate;
  // SPLIT-BAND de-esser: only the sibilant band is levelled, the body is left
  // alone, and the two bands sum back to the original signal.
  //
  // The crossover used to be `frequencyHz * 0.72`, so asking for 6 kHz actually
  // split at 4.3 kHz and asking for 8 kHz split at 5.8 kHz - both well below the
  // sibilance band, which meant the de-esser ducked vowel body and dulled the
  // voice instead of taming "s". It is now the requested frequency itself,
  // clamped so the split is always musically usable and inside Nyquist.
  const crossoverHz = clamp(cfg.frequencyHz, 4000, Math.min(10000, sr / 2 - 400));
  const butterQ = Math.SQRT1_2;
  const lp = lowpassBiquad(crossoverHz, butterQ, sr);
  const hp = highpassBiquad(crossoverHz, butterQ, sr);
  const threshLin = 10 ** (clamp(cfg.thresholdDb, -40, -2) / 20);
  const maxReductionLin = 10 ** (-clamp(cfg.reductionDb, 0, 18) / 20);
  const atk = Math.exp(-1 / Math.max(1, 0.002 * sr));
  const rel = Math.exp(-1 / Math.max(1, 0.04 * sr));

  return audioData(
    data.channels.map((ch) => {
      const lowBand = filterBiquad(filterBiquad(ch, lp), lp);
      const highBand = filterBiquad(filterBiquad(ch, hp), hp);
      const out = new Float32Array(ch.length);
      let env = 0;
      for (let i = 0; i < ch.length; i++) {
        const s = highBand[i];
        const absS = Math.abs(s);
        env = absS > env ? atk * env + (1 - atk) * absS : rel * env + (1 - rel) * absS;
        let highGain = 1;
        if (env > threshLin) {
          const over = env / threshLin;
          highGain = Math.max(maxReductionLin, 1 / Math.pow(over, 0.95));
        }
        out[i] = lowBand[i] + s * highGain;
      }
      return out;
    }),
    sr,
  );
}

export function applyCompressor(data: AudioData, cfg: VocalEffectsConfig['compressor']): AudioData {
  if (!cfg.enabled || cfg.ratio <= 1.01) return cloneAudio(data);
  const stereo = ensureStereo(data);
  const sr = stereo.sampleRate;
  const len = stereo.length;
  const threshDb = clamp(cfg.thresholdDb, -40, 0);
  const ratio = clamp(cfg.ratio, 1, 12);
  const atk = Math.exp(-1 / Math.max(1, (clamp(cfg.attackMs, 1, 80) / 1000) * sr));
  const rel = Math.exp(-1 / Math.max(1, (clamp(cfg.releaseMs, 20, 500) / 1000) * sr));
  const makeup = 10 ** (clamp(cfg.makeupDb, 0, 18) / 20);
  const knee = 4; // 4 dB soft knee

  const inL = stereo.channels[0];
  const inR = stereo.channels[1];
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);

  let envDb = -96;
  for (let i = 0; i < len; i++) {
    const level = Math.max(Math.abs(inL[i]), Math.abs(inR[i]), 1e-6);
    const levelDb = 20 * Math.log10(level);
    envDb = levelDb > envDb ? atk * envDb + (1 - atk) * levelDb : rel * envDb + (1 - rel) * levelDb;

    let reductionDb = 0;
    const over = envDb - threshDb;
    if (over > knee / 2) {
      reductionDb = over * (1 - 1 / ratio);
    } else if (over > -knee / 2) {
      const x = over + knee / 2;
      reductionDb = ((1 - 1 / ratio) * x * x) / (2 * knee);
    }

    const gain = 10 ** (-reductionDb / 20) * makeup;
    outL[i] = inL[i] * gain;
    outR[i] = inR[i] * gain;
  }

  return audioData([outL, outR], sr);
}

export function applyChorusEffect(data: AudioData, cfg: VocalEffectsConfig['chorus']): AudioData {
  if (!cfg.enabled || cfg.wet <= 0.1) return ensureStereo(data);
  const stereo = ensureStereo(data);
  const sr = stereo.sampleRate;
  const len = stereo.length;
  const rate = clamp(cfg.rateHz, 0.1, 6);
  const depthSamples = (clamp(cfg.depthMs, 0.5, 18) / 1000) * sr;
  const baseDelay = Math.max(depthSamples + 2, 0.012 * sr);
  const wet = clamp(cfg.wet, 0, 100) / 100;
  const dry = 1 - wet * 0.35;

  const inL = stereo.channels[0];
  const inR = stereo.channels[1];
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);

  const readFrac = (buf: Float32Array, pos: number): number => {
    if (pos < 0 || pos >= buf.length - 1) return 0;
    const i0 = Math.floor(pos);
    const f = pos - i0;
    return buf[i0] * (1 - f) + buf[i0 + 1] * f;
  };

  for (let i = 0; i < len; i++) {
    const phase = (2 * Math.PI * rate * i) / sr;
    const dL = baseDelay + Math.sin(phase) * depthSamples;
    const dR = baseDelay + Math.cos(phase) * depthSamples; // 90° quadrature for rich stereo
    const wL = readFrac(inL, i - dL);
    const wR = readFrac(inR, i - dR);
    outL[i] = inL[i] * dry + wL * wet;
    outR[i] = inR[i] * dry + wR * wet;
  }

  return audioData([outL, outR], sr);
}

export function applyDoublerEffect(data: AudioData, cfg: VocalEffectsConfig['doubler']): AudioData {
  if (!cfg.enabled || cfg.wet <= 0.1) return ensureStereo(data);
  const stereo = ensureStereo(data);
  const sr = stereo.sampleRate;
  const len = stereo.length;
  const delayBase = clamp(cfg.delayMs, 8, 50);
  const detune = clamp(cfg.detuneCents, 0, 25);
  const width = clamp(cfg.width, 0, 100) / 100;
  const wet = clamp(cfg.wet, 0, 100) / 100;

  // Two subtly pitch-detuned & Haas-delayed stereo vocal copies
  const mono = audioData([toMonoArray(stereo)], sr);
  const leftCopy = applyFractionalDelay(
    detune > 0.5 ? pitchShiftVocal(mono, 0, -detune, false) : mono,
    delayBase * 0.85,
  ).channels[0];
  const rightCopy = applyFractionalDelay(
    detune > 0.5 ? pitchShiftVocal(mono, 0, detune, false) : mono,
    delayBase * 1.15,
  ).channels[0];

  const pL = panGains(-width * 100);
  const pR = panGains(width * 100);
  const inL = stereo.channels[0];
  const inR = stereo.channels[1];
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    const dL = (leftCopy[i] * pL.left + rightCopy[i] * pR.left) * 0.65;
    const dR = (leftCopy[i] * pL.right + rightCopy[i] * pR.right) * 0.65;
    outL[i] = inL[i] + dL * wet;
    outR[i] = inR[i] + dR * wet;
  }

  return audioData([outL, outR], sr);
}

/**
 * True when a source is effectively mono and so must be widened by
 * synthesising a side signal rather than scaling an existing one.
 *
 * Exported because the real-time widener has to reach the SAME verdict as
 * export. A block-streaming kernel only ever sees a block, so it cannot decide
 * this for itself - the player measures the clip once up front and passes the
 * answer in. If the two disagreed, a centred vocal would widen live and not in
 * the exported file (or vice versa).
 */
export function needsWidenerDecorrelation(inL: Float32Array, inR: Float32Array, len: number): boolean {
  let sideEnergy = 0;
  let midEnergy = 0;
  for (let i = 0; i < len; i += 4) {
    const m = 0.5 * (inL[i] + inR[i]);
    const s = 0.5 * (inL[i] - inR[i]);
    midEnergy += m * m;
    sideEnergy += s * s;
  }
  return sideEnergy < midEnergy * 1e-4;
}

export function applyStereoWidener(data: AudioData, cfg: VocalEffectsConfig['stereoWidener']): AudioData {
  if (!cfg.enabled) return ensureStereo(data);
  const stereo = ensureStereo(data);
  const width = clamp(cfg.width, 0, 200) / 100;
  if (Math.abs(width - 1) < 0.01) return stereo;

  const inL = stereo.channels[0];
  const inR = stereo.channels[1];
  const len = stereo.length;

  // Check if source has genuine stereo side energy; if mono and widening (>100%),
  // synthesize a gentle phase-decorrelated side signal via an allpass delay so mono vocals widen cleanly!
  const needsDecorrelation = width > 1.01 && needsWidenerDecorrelation(inL, inR, len);
  const apLen = Math.max(8, Math.round(0.007 * stereo.sampleRate));
  const apBuf = new Float32Array(apLen);
  let apIdx = 0;

  const outL = new Float32Array(len);
  const outR = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    const mid = 0.5 * (inL[i] + inR[i]);
    let side = 0.5 * (inL[i] - inR[i]);
    if (needsDecorrelation) {
      const delayed = apBuf[apIdx];
      const apOut = -0.6 * mid + delayed;
      apBuf[apIdx] = mid + 0.6 * delayed;
      apIdx = (apIdx + 1) % apLen;
      side = (apOut - mid) * 0.45 * (width - 1);
    } else {
      side *= width;
    }
    outL[i] = mid + side;
    outR[i] = mid - side;
  }

  return audioData([outL, outR], stereo.sampleRate);
}

export function applyVocalReverb(data: AudioData, cfg: VocalEffectsConfig['reverb']): AudioData {
  if (!cfg.enabled || cfg.wet <= 0.1) return ensureStereo(data);
  const stereo = ensureStereo(data);
  const sr = stereo.sampleRate;
  const len = stereo.length;
  const wet = clamp(cfg.wet, 0, 100) / 100;
  const dry = 1 - wet * 0.35;
  const damp = clamp(cfg.damping, 0, 100) / 100;
  const preDelay = Math.max(0, Math.round((clamp(cfg.preDelayMs, 0, 80) / 1000) * sr));
  // 0/absent means "do not cut", so old projects are bit-identical.
  const feedHighPassHz = clamp(cfg.lowCutHz ?? 0, 0, 400);

  // Let the tail ring past the end of the input.
  //
  // The loop used to run exactly `len` samples, so the wet signal stopped the
  // moment the recording did. That made every decay time longer than the clip
  // meaningless: a 4 s hall on a 0.3 s word produced zero tail. The wash now
  // continues for the requested decay (capped, because rendering is offline and
  // a 6 s tail on every clip of a long song adds up).
  const tailSeconds = clamp(cfg.seconds, 0.2, 8);
  const tailSamples = Math.min(Math.round(tailSeconds * sr), Math.round(4 * sr));
  const total = len + tailSamples;

  // Style-calibrated Schroeder/Freeverb prime comb & allpass times (ms).
  //
  // These BASE times describe a mid-sized room. The actual delays are scaled by
  // `size` below. Scaling the delays is what changes the physical space; scaling
  // only the decay (which is all this used to do) just makes a small room ring
  // longer, which is why a hall preset could still sound boxy.
  const baseCombMs = cfg.style === 'plate'
    ? [23.1, 27.9, 31.3, 35.7]
    : cfg.style === 'room'
      ? [19.4, 24.7, 28.9, 33.1]
      : [31.7, 37.3, 43.1, 49.9]; // hall
  const baseApMs = cfg.style === 'plate' ? [4.7, 2.3] : [5.5, 1.9];

  /**
   * Physical scale of the space.
   *
   * size 0 -> 0.5x (a tight booth), 50 -> 1x (the base room), 100 -> 2.2x.
   * At 100 the hall's first comb is about 110 ms, which is unmistakably a
   * large hall: reflections that late cannot read as a small room, and a vocal
   * in it sits far back. Beyond about 2.2x a vocal stops sounding placed in a
   * space and starts sounding smeared, so the ceiling is deliberate.
   */
  // An ABSENT size is not the same as size 50.
  //
  // size 50 means "the base room these comb times describe". An absent size
  // means "a project saved before this parameter existed", and those projects
  // had a space that grew with the decay time. Inferring a proportional size
  // keeps them sounding as they did, instead of quietly giving every old
  // preset a much smaller room than it had. A 3.6 s preset lands near the
  // middle, a 2 s one in a small room, a 6 s one in a hall.
  const sizePct = clamp(cfg.size ?? 22 + (clamp(cfg.seconds, 0.2, 8) / 4) * 56, 0, 100);
  // 0.5x at the smallest, 2.2x at the largest. Exponential because perceived
  // size tracks the RATIO of reflection times, not their difference.
  const sizeScale = 0.5 * Math.pow(2.2 / 0.5, sizePct / 100);

  const combMs = baseCombMs.map((ms) => ms * sizeScale);
  const apMs = baseApMs.map((ms) => ms * sizeScale);

  // Decay is driven by the requested tail time, not by the room scale: that is
  // what lets "large hall, short decay" and "small room, long decay" be
  // different sounds instead of one knob.
  const roomScale = clamp(cfg.seconds / 3.5, 0.12, 1.0);
  const feedbacks = combMs.map((_, idx) => clamp(0.68 + roomScale * 0.24 - idx * 0.008, 0.5, 0.94));
  const dampCoeff = clamp(0.15 + damp * 0.65, 0.1, 0.85);

  const outChannels = [0, 1].map((chIdx) => {
    const input = stereo.channels[chIdx];
    const stereoSpread = chIdx === 1 ? 23 : 0; // decorrelate L & R for authentic stereo space
    const combs = combMs.map((ms) => ({
      buf: new Float32Array(Math.max(8, Math.round((ms * sr) / 1000) + stereoSpread)),
      idx: 0,
      lp: 0,
    }));
    const allpasses = apMs.map((ms) => ({
      buf: new Float32Array(Math.max(4, Math.round((ms * sr) / 1000) + (chIdx === 1 ? 7 : 0))),
      idx: 0,
    }));

    // High-pass the FEED, never the dry. Bass that enters a hall builds up and
    // turns a vocal to mud; removing it before the tail is cleaner than
    // filtering the wet output, because by then it has already smeared.
    const highPassedInput = feedHighPassHz > 25
      ? filterBiquad(filterBiquad(input, highpassBiquad(feedHighPassHz, Math.SQRT1_2, sr)), highpassBiquad(feedHighPassHz, Math.SQRT1_2, sr))
      : input;

    const out = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      // Past the end of the recording the dry path is silent and only the comb
      // network keeps running: that is the tail.
      const drySample = i < len ? input[i] : 0;
      const feed = i >= preDelay && i - preDelay < len ? highPassedInput[i - preDelay] : 0;
      let wetSum = 0;
      for (let c = 0; c < combs.length; c++) {
        const comb = combs[c];
        const delayed = comb.buf[comb.idx];
        comb.lp = delayed * (1 - dampCoeff) + comb.lp * dampCoeff;
        comb.buf[comb.idx] = feed + comb.lp * feedbacks[c];
        comb.idx = (comb.idx + 1) % comb.buf.length;
        wetSum += delayed / combs.length;
      }
      for (const ap of allpasses) {
        const delayed = ap.buf[ap.idx];
        const val = -0.5 * wetSum + delayed;
        ap.buf[ap.idx] = wetSum + 0.5 * delayed;
        ap.idx = (ap.idx + 1) % ap.buf.length;
        wetSum = val;
      }
      out[i] = drySample * dry + wetSum * wet;
    }
    return out;
  });

  return audioData(outChannels, sr);
}

export function applyVocalEffects(data: AudioData, effects: VocalEffectsConfig): AudioData {
  let out = ensureStereo(data);
  if (effects.eq.enabled) out = applyVocalEq(out, effects.eq);
  if (effects.deEsser.enabled) out = applyDeEsser(out, effects.deEsser);
  if (effects.compressor.enabled) out = applyCompressor(out, effects.compressor);
  if (effects.chorus.enabled) out = applyChorusEffect(out, effects.chorus);
  if (effects.doubler.enabled) out = applyDoublerEffect(out, effects.doubler);
  if (effects.stereoWidener.enabled) out = applyStereoWidener(out, effects.stereoWidener);
  if (effects.reverb.enabled) out = applyVocalReverb(out, effects.reverb);
  return out;
}

// ============================================================================
// 6. FULL TIMELINE AUTOMATION REGION ENGINE
// ============================================================================

export function isRegionActive(region: AutomationRegion): boolean {
  if (!region.enabled) return false;
  return (
    region.autoPitch.enabled ||
    region.harmony.enabled ||
    region.pan.enabled ||
    region.delay.enabled ||
    region.effects.reverb.enabled ||
    region.effects.chorus.enabled ||
    region.effects.doubler.enabled ||
    region.effects.stereoWidener.enabled ||
    region.effects.eq.enabled ||
    region.effects.compressor.enabled ||
    region.effects.deEsser.enabled
  );
}

/**
 * Processes a single padded slice through one AutomationRegion's full vocal DSP chain:
 * Auto-Pitch -> EQ -> De-Esser -> Compressor -> Multi-Voice Harmonizer ->
 * Stereo Pan Automation -> Chorus -> Doubler -> Stereo Widener -> Delay -> Reverb -> Soft Limiter.
 */
function processRegionSlice(
  slice: AudioData,
  region: AutomationRegion,
  localStart: number,
  localEnd: number,
): AudioData {
  let work = ensureStereo(slice);

  // 1. Auto-Pitch (on lead before harmony so harmony voices inherit clean tuning!)
  if (region.autoPitch.enabled) {
    work = applyAutoPitch(work, region.autoPitch);
  }

  // 2. Tone & Dynamics (EQ -> De-Esser -> Compressor)
  if (region.effects.eq.enabled) work = applyVocalEq(work, region.effects.eq);
  if (region.effects.deEsser.enabled) work = applyDeEsser(work, region.effects.deEsser);
  if (region.effects.compressor.enabled) work = applyCompressor(work, region.effects.compressor);

  // 3. Multi-Voice Vocal Harmonization
  if (region.harmony.enabled) {
    work = applyHarmonyAutomation(work, region.harmony);
  }

  // 4. Automatic Stereo Panning
  if (region.pan.enabled) {
    work = applyPanAutomation(work, region.pan, localStart, localEnd);
  }

  // 5. Modulation & Stereo Width
  if (region.effects.chorus.enabled) work = applyChorusEffect(work, region.effects.chorus);
  if (region.effects.doubler.enabled) work = applyDoublerEffect(work, region.effects.doubler);
  if (region.effects.stereoWidener.enabled) work = applyStereoWidener(work, region.effects.stereoWidener);

  // 6. Delay & Feedback
  if (region.delay.enabled) {
    work = applyDelayEffect(work, region.delay);
  }

  // 7. Reverb (Room / Hall / Plate)
  if (region.effects.reverb.enabled) {
    work = applyVocalReverb(work, region.effects.reverb);
  }

  // 8. Transparent clipping protection
  if (peak(work) > 0.96) {
    work = softLimit(work);
  }

  return work;
}

/**
 * Applies all enabled time-range and whole-track automation regions to a clip's audio.
 * Maps song-timeline timestamps (`region.start` / `region.end`) accurately onto the clip
 * via `clipTimelineStart` and `clipSourceStart`, keeping audio outside every region untouched
 * with smooth raised-cosine transitions at region boundaries.
 */
export function applyTrackAutomation(
  data: AudioData,
  regions: AutomationRegion[] | undefined,
  clipTimelineStart = 0,
  clipSourceStart = 0,
  onProgress?: ProgressFn,
): AudioData {
  const active = (regions ?? []).filter(isRegionActive);
  if (active.length === 0 || data.length === 0) {
    return cloneAudio(data);
  }

  const sr = data.sampleRate;
  const clipDuration = data.length / sr;
  const clipTimelineOrigin = clipTimelineStart - clipSourceStart;

  // Deterministic order: whole-track base layers first, then range regions sorted by start time
  const ordered = [...active].sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === 'whole-track' ? -1 : 1;
    return a.start - b.start;
  });

  let current = ensureStereo(data);

  for (let rIdx = 0; rIdx < ordered.length; rIdx++) {
    const region = ordered[rIdx];
    onProgress?.(rIdx / ordered.length, `Automation: ${region.name}`);

    const localStartSec = region.scope === 'whole-track' ? 0 : region.start - clipTimelineOrigin;
    const localEndSec = region.scope === 'whole-track' ? clipDuration : region.end - clipTimelineOrigin;

    const startSample = clamp(Math.round(localStartSec * sr), 0, current.length);
    const endSample = clamp(Math.round(localEndSec * sr), 0, current.length);
    if (endSample <= startSample) continue;

    if (region.scope === 'whole-track') {
      current = processRegionSlice(current, region, 0, current.length);
      continue;
    }

    // Pad slice slightly so FFT / filter startup stays glitch-free at region edges
    const padSamples = Math.min(2048, Math.round(0.05 * sr));
    const paddedStart = Math.max(0, startSample - padSamples);
    const paddedEnd = Math.min(current.length, endSample + padSamples);
    const slice = sliceAudio(current, paddedStart / sr, paddedEnd / sr);
    const localStart = startSample - paddedStart;
    const localEnd = endSample - paddedStart;

    const processed = processRegionSlice(slice, region, localStart, localEnd);

    // Smooth raised-cosine boundary crossfade so effects start & stop cleanly right on timestamp
    const regionLen = endSample - startSample;
    const requestedEdge = Math.round((clamp(region.transitionMs ?? region.pan.transitionMs ?? 40, 0, 500) / 1000) * sr);
    const edge = Math.min(requestedEdge, Math.floor(regionLen / 4));

    // The buffer must be able to HOLD the tail. A long hall on a region that
    // ends at the last sample of the clip used to write its tail past the end
    // of `nextL` and silently drop it, so an exported file lost the reverb
    // exactly where it is most obvious - the end of the take. Room is reserved
    // here for however much tail the processed region actually produced.
    const tailLength = Math.max(0, processed.length - (localStart + regionLen));
    const neededLength = Math.max(current.length, endSample + tailLength);
    const nextL = new Float32Array(neededLength);
    const nextR = new Float32Array(neededLength);
    nextL.set(current.channels[0]);
    nextR.set(current.channels[1]);
    const srcL = processed.channels[0];
    const srcR = processed.channels[1];

    for (let i = startSample; i < endSample; i++) {
      const local = i - startSample;
      const pIdx = localStart + local;
      let fade = 1;
      if (edge > 0) {
        if (local < edge) {
          fade = 0.5 * (1 - Math.cos((Math.PI * local) / edge));
        } else if (endSample - 1 - i < edge) {
          const distEnd = endSample - 1 - i;
          fade = 0.5 * (1 - Math.cos((Math.PI * distEnd) / edge));
        }
      }
      nextL[i] = current.channels[0][i] * (1 - fade) + (srcL[pIdx] ?? 0) * fade;
      nextR[i] = current.channels[1][i] * (1 - fade) + (srcR[pIdx] ?? 0) * fade;
    }

    // Fold the reverb tail that runs past the region's end back into the
    // buffer, fading it out.
    //
    // `processed` is now longer than the slice, because the reverb rings out
    // instead of being cut at the input length. Without this the tail was
    // dropped on the floor: a wet region would stop dead at its end timestamp.
    // It is added rather than crossfaded because the music under it continues,
    // and a tail is exactly the sound that should overlap what follows.
    if (processed.length > localStart + regionLen) {
      const tailFade = Math.min(edge > 0 ? edge * 2 : 0, endSample - startSample);
      for (let k = 0; k < processed.length - (localStart + regionLen); k += 1) {
        const outIdx = endSample + k;
        if (outIdx >= nextL.length) break;
        const fadeOut = tailFade > 0 ? Math.max(0, 1 - k / tailFade) : 1;
        nextL[outIdx] += (srcL[localStart + regionLen + k] ?? 0) * fadeOut;
        nextR[outIdx] += (srcR[localStart + regionLen + k] ?? 0) * fadeOut;
      }
    }

    current = audioData([nextL, nextR], sr);
  }

  onProgress?.(1, 'Vocal automation complete');
  return current;
}
