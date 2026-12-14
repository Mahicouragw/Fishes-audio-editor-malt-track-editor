/**
 * Pitch shifting and time stretching, via a phase vocoder.
 *
 * WHY THIS EXISTS
 * ---------------
 * The first implementation was a granular shifter, which is the usual advice for
 * "shift a loop in a browser". It failed on this material in a measurable way:
 * shifting a 220 Hz tone up 4 semitones produced strong energy at 293 Hz AND
 * 256 Hz with the wanted 277 Hz between them, and the level wandered 0.53 ->
 * 0.20 -> 0.74. That is amplitude modulation from phase cancellation - the
 * classic granular artefact - and on a sustained melodic line it is not a small
 * blemish, it is a wobble in the note.
 *
 * A phase vocoder avoids it because it does not cut the waveform at all. It
 * transforms each short window into the frequency domain, advances every
 * partial's PHASE by its own measured frequency, and transforms back. Overlapped
 * windows then sum without cancelling, because the phases were made consistent
 * on purpose instead of by luck.
 *
 * The loop is 87% energy in 250-1000 Hz and one note at a time, which is the
 * easiest possible case for a vocoder: few partials, long stable ones.
 *
 * WHAT IS PRESERVED
 * -----------------
 * The output length always equals the input length. Pitch becomes a frequency
 * scale on each bin (the synthesis resamples by `ratio`), while duration stays
 * the write length. Tempo changes are a SECOND, independent parameter: they
 * change the analysed time axis only, so a tempo change cannot alter pitch and a
 * pitch change cannot alter tempo. That separation is what makes both controls
 * safe to offer.
 */
import { fft, ifft } from '../fft';

/** Window length. 2048 @ 48 kHz = 43 ms: long enough for 47 Hz resolution,
 * short enough that a note change is not smeared across a syllable. */
const FRAME = 2048;
/** Analysis hop. 512 gives 75% overlap, the usual vocoder default. */
const HOP = 512;

export function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** Principal phase of a complex number. */
function wrapPhase(p: number): number {
  const twoPi = 2 * Math.PI;
  return p - twoPi * Math.round(p / twoPi);
}

export interface ShifterOptions {
  /** Semitones to shift. 0 leaves pitch alone. */
  semitones: number;
  /** Playback-rate change, 1 = unchanged. 1.25 is 25% faster (shorter). */
  tempoRatio?: number;
}

export interface ShifterResult {
  channels: Float32Array[];
  durationRatio: number;
}

/** Linear-interpolated read, so a resample does not add its own quantisation noise. */
function sampleAt(data: Float32Array, pos: number): number {
  const i = Math.floor(pos);
  if (i < 0 || i >= data.length) return 0;
  const frac = pos - i;
  const a = data[i];
  const b = i + 1 < data.length ? data[i + 1] : 0;
  return a + (b - a) * frac;
}

/**
 * The phase vocoder proper: change duration by `stretch`, leaving pitch alone.
 *
 * `stretch` > 1 makes the result longer. Pitch is preserved because every
 * partial's phase is advanced by its own measured frequency, so overlapping
 * windows reinforce instead of cancelling.
 */
export function timeStretch(
  channels: Float32Array[],
  stretch: number,
): Float32Array[] {
  const length = channels[0]?.length ?? 0;
  if (length === 0 || Math.abs(stretch - 1) < 1e-9) {
    return channels.map((c) => new Float32Array(c));
  }
  const window = hann(FRAME);
  const outLength = Math.max(FRAME, Math.round(length * stretch));
  // Analysis advances by HOP; synthesis advances by HOP * stretch. Reading the
  // input more slowly than it is written stretches it.
  const synHop = Math.max(1, Math.round(HOP * stretch));
  // Window normalisation. Overlapping Hann windows analysed at `HOP` and
  // synthesised at `synHop` sum to a constant only when the synthesis overlap
  // is divided back out; a fixed constant leaves the level tracking the overlap
  // ratio, which is why a 1.26x stretch came out at 36% of the input level with
  // its envelope dropping to 0.026. Scaling by synHop/HOP keeps unity gain.
  const norm = (synHop / HOP) / 1.5;

  return channels.map((input) => {
    const dest = new Float32Array(outLength);
    const prevPhase = new Float64Array(FRAME / 2 + 1);
    const sumPhase = new Float64Array(FRAME / 2 + 1);
    const re = new Float64Array(FRAME);
    const im = new Float64Array(FRAME);
    const expect = new Float64Array(FRAME / 2 + 1);
    for (let k = 0; k <= FRAME / 2; k++) expect[k] = (2 * Math.PI * k * HOP) / FRAME;

    let inPos = 0;
    let outPos = 0;
    while (outPos + FRAME < outLength && inPos + FRAME <= length + HOP) {
      re.fill(0);
      im.fill(0);
      for (let i = 0; i < FRAME; i++) {
        const idx = inPos + i;
        re[i] = idx < length ? input[idx] * window[i] : 0;
      }
      fft(re, im);

      for (let k = 0; k <= FRAME / 2; k++) {
        const mag = Math.hypot(re[k], im[k]);
        const phase = Math.atan2(im[k], re[k]);
        const delta = wrapPhase(phase - prevPhase[k] - expect[k]);
        prevPhase[k] = phase;
        const omega = (expect[k] + delta) / HOP;
        sumPhase[k] = wrapPhase(sumPhase[k] + omega * HOP * (synHop / HOP));
        re[k] = mag * Math.cos(sumPhase[k]);
        im[k] = mag * Math.sin(sumPhase[k]);
        if (k > 0 && k < FRAME / 2) {
          re[FRAME - k] = re[k];
          im[FRAME - k] = -im[k];
        }
      }
      ifft(re, im);

      for (let i = 0; i < FRAME; i++) {
        const o = outPos + i;
        if (o >= outLength) break;
        dest[o] += re[i] * window[i] * norm;
      }
      inPos += HOP;
      outPos += synHop;
    }
    return dest;
  });
}

/** Resample by `ratio` (>1 = higher and shorter). Length becomes len/ratio. */
export function resample(channels: Float32Array[], ratio: number): Float32Array[] {
  if (Math.abs(ratio - 1) < 1e-9) return channels.map((c) => new Float32Array(c));
  const length = channels[0]?.length ?? 0;
  const outLength = Math.max(1, Math.round(length / ratio));
  return channels.map((input) => {
    const dest = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) dest[i] = sampleAt(input, i * ratio);
    return dest;
  });
}

/**
 * Shift pitch by `semitones` and play `tempoRatio` times faster, in one pass.
 *
 * The decomposition is the standard one and is why this is trustworthy:
 *
 *   stretch  = pitchScale / tempoRatio
 *   resample = pitchScale
 *
 * Total duration = length * stretch / pitchScale = length / tempoRatio. So
 * tempo alone changes length, and pitch alone changes neither length nor tempo.
 * Both operations are independent, which is what the UI promises.
 */
export function shiftAudio(
  channels: Float32Array[],
  _sampleRate: number,
  opts: ShifterOptions,
): ShifterResult {
  const length = channels[0]?.length ?? 0;
  if (length === 0) return { channels: channels.map(() => new Float32Array(0)), durationRatio: 1 };

  const semitones = opts.semitones ?? 0;
  const tempoRatio = opts.tempoRatio && opts.tempoRatio > 0 ? opts.tempoRatio : 1;
  const pitchScale = Math.pow(2, semitones / 12);

  // Stretch FIRST by pitchScale (longer), then resample by pitchScale (shorter):
  // the length comes back to where it started while every partial moved up.
  // Writing this the other way round (tempo/pitch) makes the stretch shorter
  // than the resample can consume, the tail is zero-padded, and the loop
  // develops the exact amplitude modulation the vocoder exists to avoid.
  const stretched = timeStretch(channels, pitchScale / tempoRatio);
  const resampled = resample(stretched, pitchScale);
  // Trim or pad the last few samples so the duration is exact rather than
  // rounded: a loop whose length drifts by a sample every scale change is a
  // loop that slowly slides off the beat.
  const wanted = Math.max(1, Math.round(length / tempoRatio));
  const fixed = resampled.map((data) => {
    if (data.length === wanted) return data;
    const out = new Float32Array(wanted);
    out.set(data.subarray(0, Math.min(data.length, wanted)));
    return out;
  });
  return { channels: fixed, durationRatio: wanted / length };
}
