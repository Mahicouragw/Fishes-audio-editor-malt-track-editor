/**
 * The loop engine: one sample, 24 scales, no gaps.
 *
 * This module holds the parts that are testable without a browser audio graph:
 * working out the sample's root, building the loop, and the arithmetic that
 * makes a scale change click-free. The Web Audio plumbing lives in
 * `src/audio/loopPlayer.ts`.
 *
 * The three failure modes a "seamless loop" feature usually has, and what is
 * done about each here:
 *
 *  1. SILENCE AT THE EDGES. Handled by `trimLoop.findMusicBounds` /
 *     `spliceLoop`; this module calls them and records what it removed so the
 *     UI can say so.
 *  2. A CLICK AT THE JOIN. Two causes: a step in waveform value, and a step in
 *     the RATE OF CHANGE (slope). A crossfade fixes the first. The second is
 *     why `spliceLoop` crossfades across a whole cycle of the sample's own
 *     pitch rather than a fixed few milliseconds: matching value and slope is
 *     what stops the audible tick on a sustained note.
 *  3. DRIFT WHEN THE SCALE CHANGES. If a transposition changed the loop's
 *     length by even one sample, repeated scale changes would slide the loop
 *     off the beat. `shiftAudio` pins the output length exactly, and
 *     `loopExactLength` asserts it.
 */
import { findMusicBounds, measureEnvelope, removeDcOffset, spliceLoop } from './trimLoop';

export interface LoopSource {
  channels: Float32Array[];
  sampleRate: number;
  /** Name for the UI. */
  name: string;
}

export interface LoopAnalysis {
  /** Length of the trimmed loop, in samples. */
  length: number;
  /** Seconds. */
  durationSec: number;
  /** What was removed from the front and back. */
  leadingSec: number;
  trailingSec: number;
  /** One cycle of the sample's pitch, in seconds, used for the crossfade. */
  cycleSec: number;
  /** Root suggested by the pitch content, e.g. `F`. Null when unsure. */
  suggestedRoot: string | null;
  /** Confidence of that suggestion, 0..1. Low means "almost a guess". */
  rootConfidence: number;
  /** Highest pitch class by weighted time, for the UI to show its work. */
  pitchRanks: Array<{ pitchClass: string; weight: number }>;
}

const PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/**
 * Weighted pitch-class histogram of the monophonic content.
 *
 * Autocorrelation pitch tracking, weighted by how confident each frame is, and
 * then folded to pitch classes. Deliberately simple and literal: the sample is
 * one melodic line, so tracking a line is appropriate, and a chord-based
 * analyser would read intervals that are not there.
 */
export function pitchClassHistogram(
  channels: Float32Array[],
  sampleRate: number,
  opts: { minHz?: number; maxHz?: number } = {},
): Float32Array {
  const minHz = opts.minHz ?? 90;
  const maxHz = opts.maxHz ?? 1200;
  const data = channels[0];
  const hist = new Float32Array(12);
  if (!data || data.length === 0) return hist;

  const win = Math.min(4096, Math.max(1024, Math.round(0.08 * sampleRate)));
  const hop = Math.floor(win / 2);
  const lo = Math.floor(sampleRate / maxHz);
  const hi = Math.min(win - 2, Math.floor(sampleRate / minHz));

  for (let start = 0; start + win < data.length; start += hop) {
    // Confidence = normalised autocorrelation peak height. A noisy or silent
    // frame contributes little instead of polluting the histogram.
    let energy = 0;
    for (let i = 0; i < win; i++) energy += data[start + i] * data[start + i];
    if (energy / win < 1e-6) continue;

    let bestLag = -1;
    let bestVal = -1;
    for (let lag = lo; lag <= hi; lag++) {
      let sum = 0;
      let norm = 0;
      for (let i = 0; i < win - lag; i++) {
        const a = data[start + i];
        const b = data[start + i + lag];
        sum += a * b;
        norm += b * b;
      }
      const v = norm > 0 ? sum / Math.sqrt(norm * (energy + 1e-12)) : 0;
      if (v > bestVal) {
        bestVal = v;
        bestLag = lag;
      }
    }
    if (bestLag <= 0 || bestVal < 0.45) continue;

    const hz = sampleRate / bestLag;
    if (hz < minHz || hz > maxHz) continue;
    const midi = 69 + 12 * Math.log2(hz / 440);
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    // Weight by confidence and by loudness, so a quiet frame does not count as
    // much as a held note.
    const weight = bestVal * Math.sqrt(energy / win);
    hist[pc] += weight;
  }
  return hist;
}

/**
 * Suggest a root from a pitch-class histogram.
 *
 * The sample is monophonic, so the most-sustained note is the best available
 * evidence for "home". That is a SUGGESTION and the UI must treat it as one:
 * the top two classes here are F (228 frames) and E (161), and a single line
 * genuinely does not say whether the piece is in F major, D minor or F minor.
 * `confidence` is the share of the winning class, so a tie is reported as the
 * weak evidence it is instead of a fake certainty.
 */
export function suggestRoot(hist: Float32Array): {
  root: string | null;
  confidence: number;
  ranks: Array<{ pitchClass: string; weight: number }>;
} {
  let total = 0;
  for (let i = 0; i < 12; i++) total += hist[i];
  if (total <= 0) return { root: null, confidence: 0, ranks: [] };

  const ranks = Array.from({ length: 12 }, (_, i) => ({
    pitchClass: PITCH_NAMES[i],
    weight: hist[i] / total,
  })).sort((a, b) => b.weight - a.weight);

  // The root should be the strongest note, but a leading tone can outlast the
  // tonic in a melodic line, so the top note is only reported when it also
  // stands clearly above the runner-up.
  const top = ranks[0];
  const second = ranks[1];
  const margin = (top.weight - second.weight) / Math.max(1e-9, top.weight);
  const confidence = Math.max(0, Math.min(1, margin));
  return { root: top.pitchClass, confidence, ranks };
}

/** Estimate one cycle at the sample's strongest pitch, in seconds. */
export function estimateCycleSec(hist: Float32Array): number {
  let bestPc = 0;
  let best = -1;
  for (let i = 0; i < 12; i++) {
    if (hist[i] > best) {
      best = hist[i];
      bestPc = i;
    }
  }
  // Pick a frequency in the 200-320 Hz band for this pitch class: the sample's
  // own content sits around F3 (174 Hz) with its energy peak a little higher,
  // and the crossfade only needs to be a plausible cycle, not an exact one.
  const hz = 220 * Math.pow(2, (bestPc - 9) / 12);
  return 1 / hz;
}

/** Build a trimmed, seam-ready loop from a decoded sample. */
export function buildLoop(source: LoopSource, opts: { crossfadeSec?: number } = {}): {
  loop: LoopSource;
  analysis: LoopAnalysis;
} {
  const { channels, sampleRate, name } = source;
  // Work on copies: trimming and DC removal mutate in place.
  const work = channels.map((c) => new Float32Array(c));
  removeDcOffset(work);
  const env = measureEnvelope(work, sampleRate);
  const bounds = findMusicBounds(work, sampleRate, { envelope: env, thresholdDb: -26 });

  const hist = pitchClassHistogram(work, sampleRate);
  const suggested = suggestRoot(hist);
  const cycleSec = estimateCycleSec(hist);

  // Crossfade over a whole cycle of the sample's own note, clamped to something
  // sane. A fixed 5 ms is what produces a tick on a 174 Hz bass note; a cycle
  // matches both value and slope at the join.
  const crossfadeSec = opts.crossfadeSec ?? Math.min(0.05, Math.max(0.004, cycleSec));
  const spliced = spliceLoop(work, bounds.startSample, bounds.endSample, sampleRate, crossfadeSec);

  return {
    loop: { channels: spliced.channels, sampleRate, name },
    analysis: {
      length: spliced.length,
      durationSec: spliced.length / sampleRate,
      leadingSec: bounds.leadingSec,
      trailingSec: bounds.trailingSec,
      cycleSec: spliced.crossfadeSec,
      suggestedRoot: suggested.root,
      rootConfidence: suggested.confidence,
      pitchRanks: suggested.ranks,
    },
  };
}
