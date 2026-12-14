/**
 * Finding where the music actually is inside a decoded loop.
 *
 * A "loop" exported from a DAW is almost never the loop. The file we were given
 * is 55.87 s long with 48.14 s of audio and then a natural decay into about
 * 7.7 s of silence - looping it raw inserts a seven-second gap on every repeat.
 * So the first job is knowing exactly where the sound starts and stops.
 *
 * Two details matter and both were measured on the real file rather than
 * assumed:
 *
 *  - The tail does not "stop": it decays. A threshold picked too low lands in
 *    the noise floor (this file sits around -68 dBFS and never reaches digital
 *    zero), and a threshold picked too high cuts the reverb off early. The
 *    analyser therefore works in dB relative to the file's own peak and takes a
 *    fraction, which is what "the music has ended" actually means.
 *
 *  - A hard cut at the end clicks. The splice keeps a short crossfade of the
 *    material that runs past the loop point, so the join is a taper and not a
 *    step. See `spliceLoop`.
 */

/** Frame size for the level envelope. 10 ms is short enough to catch a fade-in. */
const FRAME_SEC = 0.01;

/** Envelope analysis of a decoded buffer, in dB relative to its own peak. */
export interface Envelope {
  /** RMS per frame, linear. */
  rms: Float32Array;
  /** Frames per second. */
  fps: number;
  /** Highest frame RMS in the file. */
  peakRms: number;
}

function frameRms(channels: Float32Array[], frameSize: number): Float32Array {
  const length = channels[0]?.length ?? 0;
  const frames = Math.max(1, Math.floor(length / frameSize));
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const start = f * frameSize;
    const end = Math.min(start + frameSize, length);
    let sum = 0;
    for (const data of channels) {
      for (let i = start; i < end; i++) sum += data[i] * data[i];
    }
    out[f] = Math.sqrt(sum / (Math.max(1, end - start) * channels.length));
  }
  return out;
}

export function measureEnvelope(channels: Float32Array[], sampleRate: number): Envelope {
  const frameSize = Math.max(1, Math.round(FRAME_SEC * sampleRate));
  const rms = frameRms(channels, frameSize);
  let peakRms = 0;
  for (let i = 0; i < rms.length; i++) if (rms[i] > peakRms) peakRms = rms[i];
  return { rms, fps: sampleRate / frameSize, peakRms };
}

export interface TrimResult {
  /** Sample index of the first kept sample. */
  startSample: number;
  /** Sample index one past the last kept sample. */
  endSample: number;
  /** Seconds of silence removed from the front and the back. */
  leadingSec: number;
  trailingSec: number;
}

/**
 * Where the music starts and ends, in samples.
 *
 * `thresholdDb` is relative to the loudest part of the file, not to full scale.
 * A quiet recording and a loud one are trimmed the same way this way, which is
 * the point: the loop is a musical object, not a level.
 */
export function findMusicBounds(
  channels: Float32Array[],
  sampleRate: number,
  opts: { thresholdDb?: number; envelope?: Envelope; sustainSec?: number } = {},
): TrimResult {
  const thresholdDb = opts.thresholdDb ?? -26;
  // How long the level must STAY up before that counts as the music starting.
  //
  // A single frame over the threshold is not the music: on the real sample the
  // level first crosses it at 0.62 s on a blip (a breath or a reverb bloom) and
  // the music does not actually arrive until 1.1 s. Trimming to the blip left
  // half a second of near-silence at the head of the loop, which is exactly the
  // "gap" this whole module exists to remove. Requiring the level to hold for
  // 120 ms rejects the blip and lands on the note.

  const env = opts.envelope ?? measureEnvelope(channels, sampleRate);
  const sustainFrames = Math.max(1, Math.round((opts.sustainSec ?? 0.12) * env.fps));
  const length = channels[0]?.length ?? 0;
  const frameSize = Math.max(1, Math.round(FRAME_SEC * sampleRate));
  const floor = env.peakRms * Math.pow(10, thresholdDb / 20);

  let first = -1;
  let last = -1;
  for (let i = 0; i < env.rms.length; i++) {
    if (env.rms[i] > floor) {
      last = i;
      if (first < 0) {
        // Accept this frame only if the level then holds for the sustain
        // window. The window is clipped at the end of the file so a sample that
        // starts loud and runs to its last frame still counts.
        const end = Math.min(env.rms.length, i + sustainFrames);
        let held = 0;
        for (let j = i; j < end; j++) if (env.rms[j] > floor) held++;
        if (held >= (end - i) * 0.8) first = i;
      }
    }
  }
  if (first < 0) {
    // Digital silence everywhere: there is nothing to loop. Report the whole
    // file so callers get a usable (if silent) result instead of a crash.
    return { startSample: 0, endSample: length, leadingSec: 0, trailingSec: 0 };
  }

  const startSample = first * frameSize;
  const endSample = Math.min(length, (last + 1) * frameSize);
  return {
    startSample,
    endSample,
    leadingSec: startSample / sampleRate,
    trailingSec: (length - endSample) / sampleRate,
  };
}

export interface SpliceResult {
  channels: Float32Array[];
  /** Length of the loop in samples. */
  length: number;
  /** Seconds of crossfade used at the join. */
  crossfadeSec: number;
}

/**
 * Cut `channels` to [startSample, endSample) and make the ends meet.
 *
 * A hard cut between "the last loud sample" and "the first loud sample" steps
 * from one waveform value to an unrelated one, which is a click. Instead we take
 * up to `crossfadeSec` of the audio that runs PAST the end (the decay) and fade
 * it out under an equal-power fade-in of the beginning. The result is shorter
 * than the raw span, keeps both ends continuous, and - because the fade is
 * equal-power - does not dip in level the way a linear crossfade would.
 *
 * If there is not enough material past the end, the fade is shortened to what
 * exists. It never extends the buffer with zeroes, which would reintroduce the
 * silence that `findMusicBounds` just removed.
 */
export function spliceLoop(
  channels: Float32Array[],
  startSample: number,
  endSample: number,
  sampleRate: number,
  crossfadeSec = 0.012,
): SpliceResult {
  const total = channels[0]?.length ?? 0;
  const start = Math.max(0, Math.min(startSample, total));
  const end = Math.max(start, Math.min(endSample, total));
  const wantFade = Math.max(0, Math.round(crossfadeSec * sampleRate));

  // The crossfade may read past `end`, but never past the file.
  const tailRoom = Math.max(0, total - end);
  // The fade also may not eat more than the body itself, or the loop would be
  // shorter than the fade it needs.
  const fade = Math.min(wantFade, tailRoom, Math.max(0, end - start - 1));

  const keep = end - start - fade;
  const outLength = Math.max(1, keep + fade);
  const out: Float32Array[] = channels.map((data) => {
    const dest = new Float32Array(outLength);
    for (let i = 0; i < keep; i++) dest[i] = data[start + i] ?? 0;
    // Equal-power crossfade over the last `fade` samples.
    for (let i = 0; i < fade; i++) {
      const t = (i + 0.5) / fade;
      const fadeOut = Math.cos((t * Math.PI) / 2);
      const fadeIn = Math.sin((t * Math.PI) / 2);
      const tail = data[end + i] ?? 0;
      const head = data[start + i] ?? 0;
      dest[keep + i] = tail * fadeOut + head * fadeIn;
    }
    return dest;
  });

  return { channels: out, length: outLength, crossfadeSec: fade / sampleRate };
}

/**
 * Remove DC offset in place.
 *
 * A sustained tone with the slightest DC bias alternates between two very
 * different sample values at the loop point, which is audible as a tick even
 * with a crossfade. Subtracting the mean is cheap and always safe. Returns the
 * worst offset found, so a caller can report it.
 */
export function removeDcOffset(channels: Float32Array[]): number {
  let worst = 0;
  for (const data of channels) {
    if (data.length === 0) continue;
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i];
    const mean = sum / data.length;
    if (Math.abs(mean) > worst) worst = Math.abs(mean);
    for (let i = 0; i < data.length; i++) data[i] -= mean;
  }
  return worst;
}
