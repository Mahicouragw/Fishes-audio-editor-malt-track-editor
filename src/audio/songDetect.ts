/**
 * Song detection for Arrange mode.
 *
 * Two honest measurements from imported audio (a vocal take, a backing track,
 * a full song mix):
 *
 * - `estimateBpm`   — the tempo, from the rhythm's onset grid. Returns `null`
 *                     when there is not enough rhythm to measure; it never
 *                     invents a tempo.
 * - `detectSongKey` — the musical key and scale (e.g. "C# minor") from the
 *                     chroma profile of the whole song, scored with
 *                     Krumhansl-Schmuckler. Returns `null` when the audio is
 *                     too short or too quiet to say anything.
 *
 * Both are pure DSP: no network, no samples, deterministic.
 */
import type { AudioData, MusicalKey } from '../types';
import { audioData } from './dsp';
import { fft } from './fft';

export interface BpmEstimate {
  bpm: number;
  /** 0..1 — how strong and unambiguous the beat was. */
  confidence: number;
}

export interface SongKeyEstimate {
  key: MusicalKey;
  scale: 'major' | 'minor';
  /** 0..1 — Krumhansl-Schmuckler correlation of the winner. */
  confidence: number;
}

/** Krumhansl-Schmuckler key profiles (tonic first). */
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const KEY_NAMES: MusicalKey[] = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function toMono(data: AudioData): Float32Array {
  if (data.channels.length === 1) return data.channels[0];
  const n = data.length;
  const out = new Float32Array(n);
  for (const ch of data.channels) {
    for (let i = 0; i < n; i++) out[i] += ch[i] / data.channels.length;
  }
  return out;
}

/**
 * Estimates the tempo of recorded audio from its onset envelope.
 *
 * Method: rectified energy flux per hop, then a comb-scored autocorrelation
 * over 60–190 BPM with a gentle octave-ambiguity prior around 120 BPM (a song
 * measured at 120 and 60 is reported at 120, the more useful number).
 */
export function estimateBpm(data: AudioData): BpmEstimate | null {
  if (!data || data.length === 0 || data.sampleRate <= 0) return null;
  const sr = data.sampleRate;
  const mono = toMono(data);
  if (mono.length < sr * 2) return null; // under 2s of audio is not a tempo

  // Envelope hop ≈ 5.8 ms regardless of rate.
  const hop = Math.max(64, Math.round(sr * 0.0058));
  const envRate = sr / hop;
  const frames = Math.floor(mono.length / hop);
  if (frames < envRate) return null;

  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const start = f * hop;
    const end = Math.min(start + hop, mono.length);
    for (let i = start; i < end; i++) sum += mono[i] * mono[i];
    energy[f] = Math.sqrt(sum / Math.max(1, end - start));
  }

  // Onset strength: positive change in smoothed energy, locally normalised.
  const smooth = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    let count = 0;
    for (let k = -2; k <= 2; k++) {
      const idx = f + k;
      if (idx >= 0 && idx < frames) { sum += energy[idx]; count++; }
    }
    smooth[f] = sum / count;
  }
  const onset = new Float32Array(frames);
  let onsetSum = 0;
  for (let f = 1; f < frames; f++) {
    const d = smooth[f] - smooth[f - 1];
    onset[f] = d > 0 ? d : 0;
    onsetSum += onset[f];
  }
  if (onsetSum < 1e-6) return null; // silence or a flat drone — no beat to measure

  // Autocorrelation of the onset curve, comb-scored per candidate BPM.
  const minBpm = 60;
  const maxBpm = 190;
  const env = new Float32Array(frames);
  for (let f = 0; f < frames; f++) env[f] = onset[f];

  const corrAt = (lag: number): number => {
    let sum = 0;
    let a = 0;
    let b = 0;
    const n = frames - lag;
    for (let f = 0; f < n; f++) {
      sum += env[f] * env[f + lag];
      a += env[f] * env[f];
      b += env[f + lag] * env[f + lag];
    }
    return a > 1e-9 && b > 1e-9 ? sum / Math.sqrt(a * b) : 0;
  };

  let bestBpm = 0;
  let bestScore = 0;
  let totalScore = 0;
  for (let bpm = minBpm; bpm <= maxBpm; bpm += 1) {
    const lag = Math.round((60 / bpm) * envRate);
    if (lag < 1 || lag * 3 >= frames) continue;
    // Comb: the beat itself plus its double and triple — a real tempo keeps
    // lining up with its own multiples, noise does not.
    const score =
      corrAt(lag) + 0.7 * corrAt(lag * 2) + 0.4 * corrAt(lag * 3);
    // Gentle prior around 120 BPM to settle the 60-vs-120 question.
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const weighted = score * (0.75 + 0.25 * prior);
    totalScore += weighted;
    if (weighted > bestScore) {
      bestScore = weighted;
      bestBpm = bpm;
    }
  }
  if (bestBpm === 0) return null;

  // Confidence: how far the winner stands above the field, 0..1.
  const mean = totalScore / (maxBpm - minBpm + 1);
  const confidence = bestScore > 0 && mean > 0
    ? Math.max(0, Math.min(1, (bestScore - mean) / bestScore * 2.5))
    : 0;
  return { bpm: bestBpm, confidence };
}

/**
 * Detects the key and scale of a whole song (vocal, instrumental or a mix)
 * from its chroma profile. Unlike the voice-key analyser this listens to
 * everything — chord beds included — so it works on imported songs, which is
 * exactly what Arrange mode needs to fill the scale dropdowns.
 *
 * Honest by design: too short, too quiet or too little pitched content returns
 * `null` instead of guessing.
 */
export function detectSongKey(data: AudioData): SongKeyEstimate | null {
  if (!data || data.length === 0 || data.sampleRate <= 0) return null;
  const sr = data.sampleRate;
  const mono = toMono(data);
  if (mono.length < sr * 1.5) return null;

  const frameSize = mono.length >= 4096 ? 4096 : 2048;
  const hop = frameSize / 2;
  const re = new Float64Array(frameSize);
  const im = new Float64Array(frameSize);
  const window = new Float64Array(frameSize);
  for (let i = 0; i < frameSize; i++) {
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frameSize - 1));
  }

  const chroma = new Float64Array(12);
  const binHz = sr / frameSize;
  const loBin = Math.max(2, Math.floor(55 / binHz));   // A1 and up
  const hiBin = Math.min(frameSize / 2 - 1, Math.ceil(2000 / binHz));

  let framesUsed = 0;
  for (let start = 0; start + frameSize <= mono.length; start += hop) {
    let energy = 0;
    for (let i = 0; i < frameSize; i++) {
      const s = mono[start + i] * window[i];
      re[i] = s;
      im[i] = 0;
      energy += s * s;
    }
    if (energy < 1e-8) continue; // skip near-silence frames
    fft(re, im);
    let frameMax = 0;
    const mags = new Float64Array(hiBin - loBin + 1);
    for (let b = loBin; b <= hiBin; b++) {
      const m = Math.sqrt(re[b] * re[b] + im[b] * im[b]);
      mags[b - loBin] = m;
      if (m > frameMax) frameMax = m;
    }
    if (frameMax < 1e-7) continue;
    // Normalised contribution: a quiet frame still votes, but weakly.
    for (let b = loBin; b <= hiBin; b++) {
      const mag = mags[b - loBin];
      if (mag < frameMax * 0.1) continue;
      const freq = b * binHz;
      const midi = 69 + 12 * Math.log2(freq / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      // Weight by magnitude (log-compressed so one loud partial cannot own
      // the whole histogram).
      chroma[pc] += Math.log1p((mag / frameMax) * 10);
    }
    framesUsed++;
  }

  if (framesUsed < 4) return null; // almost nothing was pitched

  let chromaTotal = 0;
  for (let i = 0; i < 12; i++) chromaTotal += chroma[i];
  if (chromaTotal < 1e-6) return null;
  const normalised = Array.from(chroma, (c) => c / chromaTotal);

  // Score all 24 keys with Krumhansl-Schmuckler correlation.
  let best: SongKeyEstimate | null = null;
  let bestR = -Infinity;
  const correlate = (profile: number[], rotation: number): number => {
    let ma = 0;
    let mb = 0;
    for (let i = 0; i < 12; i++) { ma += normalised[i]; mb += profile[i]; }
    ma /= 12; mb /= 12;
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < 12; i++) {
      const a = normalised[(i + rotation) % 12] - ma;
      const b = profile[i] - mb;
      num += a * b;
      da += a * a;
      db += b * b;
    }
    return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
  };
  for (let root = 0; root < 12; root++) {
    const rMaj = correlate(KS_MAJOR, root);
    const rMin = correlate(KS_MINOR, root);
    if (rMaj > bestR) {
      bestR = rMaj;
      best = { key: KEY_NAMES[root], scale: 'major', confidence: 0 };
    }
    if (rMin > bestR) {
      bestR = rMin;
      best = { key: KEY_NAMES[root], scale: 'minor', confidence: 0 };
    }
  }
  if (!best || bestR <= 0) return null;
  // Pearson r → 0..1 confidence. A real tonal song scores well above 0.5.
  best.confidence = Math.max(0, Math.min(1, bestR));
  return best.confidence >= 0.25 ? best : null;
}

/** Renders synthetic test audio (exported for tests and diagnostics). */
export function makeTestSignal(
  seconds: number,
  sampleRate: number,
  render: (t: number, i: number) => number,
): AudioData {
  const n = Math.floor(seconds * sampleRate);
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) ch[i] = render(i / sampleRate, i);
  return audioData([ch], sampleRate);
}

/** How much of the singer's audio the scale check listens to. */
export const VOICE_SCALE_SECONDS = 30;

/**
 * The scale of a SINGER, measured with the very same detector Arrange Mode
 * uses for its scale. Only the singer's own audio goes in (the caller passes
 * the separated vocal or the recorded takes — never an imported backing
 * track), and only its first 30 seconds are listened to. Returns null when
 * the detector cannot tell honestly.
 */
export function detectVoiceScaleLikeArrange(sources: AudioData[]): SongKeyEstimate | null {
  let longest: AudioData | null = null;
  for (const source of sources) {
    if (!source || source.length === 0) continue;
    if (!longest || source.length > longest.length) longest = source;
  }
  if (!longest) return null;
  const frames = Math.min(longest.length, Math.round(VOICE_SCALE_SECONDS * longest.sampleRate));
  const clip = audioData(longest.channels.map((ch) => ch.slice(0, frames)), longest.sampleRate);
  return detectSongKey(clip);
}
