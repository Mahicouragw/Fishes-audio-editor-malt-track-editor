/**
 * Real-time auto-pitch worklet — BandLab-style live monitoring.
 *
 * The processor source is kept as a STRING and loaded through a Blob URL, the
 * same way `realtimeWorklet.ts` loads the vocal-effects chain. That avoids a
 * second build pipeline for worklet files and works in the Android WebView.
 *
 * There is only ONE copy of the DSP (the string below): the tests in
 * `realtimePitchWorklet.test.ts` evaluate this exact source inside a Node vm
 * with the minimum AudioWorklet globals and verify it against
 * `detectPitchYin`, so what ships is what is tested — no drift possible.
 *
 * Design points that matter for live vocal monitoring:
 *
 *   - Latency is fixed and small: `warmup` samples of pipeline delay (~27 ms
 *     at 48 kHz) plus one 128-frame block. The UI shows the real number
 *     instead of claiming "zero" — the player asked for honesty.
 *   - Voiced signal is shifted with period-synced Hann grains (2 periods,
 *     weight-normalized overlap-add) so the formants stay put: the singer
 *     sounds like themselves on the right notes, not like a chipmunk.
 *   - Unvoiced signal (breaths, consonants, sibilants) is shifted with a
 *     two-tap wrapped-delay crossfade, which is drift-free and inaudible
 *     there. The two paths crossfade on the voicing decision.
 *   - Pitch tracking is YIN on a 2x-decimated copy of the input — cheap
 *     enough for a phone, accurate enough for grain marks. The key of the
 *     voice is NOT decided here: analysis chunks are posted to the main
 *     thread where the full `VoiceKeyAnalyzer` decides (and honestly
 *     refuses) the key.
 *   - Parameters arrive by `port.postMessage` and only assign fields, so a
 *     slider move cannot throw, allocate or click. Intensity is smoothed and
 *     blends BOTH the correction depth and the dry/wet mix toward zero, so
 *     0% is exactly the dry voice.
 *   - `process()` never throws: on any error the dry signal passes through.
 */
export const REALTIME_PITCH_SOURCE = String.raw`
class YinTracker {
  constructor(sampleRate) {
    this.rate = Math.floor(sampleRate / 2);
    this.win = 1024;
    this.hop = 512; // decimated samples (~21 ms cadence) — half the CPU, plenty fast
    this.buf = new Float32Array(this.win);
    this.head = 0;
    this.lp = 0;
    this.decCount = 0;
    this.sinceAnalysis = 0;
    this.minLag = Math.max(2, Math.floor(this.rate / 900));
    this.maxLag = Math.min(this.win - 2, Math.floor(this.rate / 70));
    this.d = new Float32Array(this.maxLag + 2);
    this.f0 = 0;
    this.confidence = 0;
    this.voiced = 0;
  }

  pushSample(s) {
    this.lp += 0.5 * (s - this.lp);
    this.decCount++;
    if (this.decCount < 2) return;
    this.decCount = 0;
    this.buf[this.head] = this.lp;
    this.head = (this.head + 1) % this.win;
    this.sinceAnalysis++;
    if (this.sinceAnalysis >= this.hop) {
      this.sinceAnalysis = 0;
      this.analyze();
    }
  }

  analyze() {
    const b = this.buf;
    const n = this.win;
    const head = this.head;
    const g = (i) => b[(head + i) % n];
    const minL = this.minLag;
    const maxL = this.maxLag;
    const limit = n - maxL;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      const v = g(i);
      energy += v * v;
    }
    const rms = Math.sqrt(energy / n);
    if (rms < 0.005) {
      this.f0 = 0;
      this.confidence = 0;
      this.voiced = Math.max(0, this.voiced - 0.3);
      return;
    }
    const d = this.d;
    let running = 0;
    for (let tau = 1; tau <= maxL; tau++) {
      let sum = 0;
      for (let i = 0; i < limit; i++) {
        const diff = g(i) - g(i + tau);
        sum += diff * diff;
      }
      running += sum;
      d[tau] = running > 0 ? (sum * tau) / running : 1;
    }
    let tauEst = -1;
    for (let tau = minL; tau <= maxL; tau++) {
      if (d[tau] < 0.13) {
        while (tau + 1 <= maxL && d[tau + 1] < d[tau]) tau++;
        tauEst = tau;
        break;
      }
    }
    if (tauEst < 0) {
      this.f0 = 0;
      this.confidence = 0;
      this.voiced = Math.max(0, this.voiced - 0.2);
      return;
    }
    const a = tauEst - 1 >= 0 ? d[tauEst - 1] : d[tauEst];
    const c2 = tauEst + 1 <= maxL ? d[tauEst + 1] : d[tauEst];
    const denom = a - 2 * d[tauEst] + c2;
    const adj = denom !== 0 ? 0.5 * (a - c2) / denom : 0;
    const tau = tauEst + Math.max(-1, Math.min(1, adj));
    const f0 = this.rate / tau;
    const conf = 1 - d[tauEst];
    if (this.f0 > 0 && f0 > 0) {
      const r = f0 / this.f0;
      if (r > 0.8 && r < 1.25) this.f0 += (f0 - this.f0) * 0.4;
      else this.f0 = f0;
    } else {
      this.f0 = f0;
    }
    this.confidence = conf;
    this.voiced = Math.min(1, this.voiced + 0.3);
  }
}

class PitchShifter {
  constructor(sampleRate) {
    this.rate = sampleRate;
    this.ringSize = 16384;
    this.ring = new Float32Array(this.ringSize);
    this.writeTotal = 0;
    this.outTotal = 0;
    // Fixed pipeline delay: the emitted stream lags the input by this much.
    // 768 samples = 16 ms at 48 kHz — with one 128-frame block the total is
    // under 20 ms, inside the player's 10-20 ms budget.
    this.warmup = 768;
    this.olaSize = 4096;
    this.ola = new Float32Array(this.olaSize);
    this.wsum = new Float32Array(this.olaSize);
    this.outGrainF = this.warmup;
    this.mark = 0;
    this.G = 1024;
    this.uniPhase = -1024;
    this.voicedMix = 0;
    this.grain = new Float32Array(2048);
    this.prevRatio = 1;
    this.out = new Float32Array(0);
    this.pSmooth = this.rate / 120;
    // Grain length is 2*P and reads need P past the mark, so the readable
    // window must satisfy L <= 2*warmup - 1: maxP 760 keeps even a low bass
    // voice (63 Hz) flowing without a single gap at this latency.
    this.maxP = 760;
    this.gridAnchored = false;
    this.humanize = 0;
    this.drift = 0;
  }

  addGrain(outPosF, readMark, L) {
    const start = Math.floor(outPosF);
    const half = L >> 1;
    const ring = this.ring;
    const size = this.ringSize;
    const ola = this.ola;
    const wsum = this.wsum;
    const osize = this.olaSize;
    const grain = this.grain;
    for (let j = 0; j < L; j++) {
      const idx = (((readMark - half + j) % size) + size) % size;
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / (L - 1));
      grain[j] = ring[idx] * w;
    }
    for (let j = 0; j < L; j++) {
      const pos = (start + j) % osize;
      ola[pos] += grain[j];
      wsum[pos] += 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / (L - 1));
    }
  }

  process(x, ratio, f0, voiced) {
    const n = x.length;
    if (this.out.length < n) this.out = new Float32Array(n);
    const out = this.out.subarray(0, n);
    const ring = this.ring;
    const size = this.ringSize;
    for (let i = 0; i < n; i++) {
      ring[this.writeTotal % size] = x[i];
      this.writeTotal++;
    }
    // Smoothed period for grain sizing (voiced marks).
    const targetP = f0 > 20 ? this.rate / f0 : this.rate / 120;
    this.pSmooth += (targetP - this.pSmooth) * 0.05;
    const P = Math.max(40, Math.min(this.maxP, Math.round(this.pSmooth)));
    const L = Math.min(2048, 2 * P);
    const Hp = P / Math.max(0.5, Math.min(2, ratio));
    if (!this.gridAnchored && this.writeTotal > this.warmup + P) {
      // Anchor the period grid ONCE to the nearest rising zero crossing of
      // the voice, so every grain center sits on a waveform zero (phase
      // reference = the signal itself) — zero-crossing-aligned joins that
      // stay coherent because the whole grid moves together.
      this.gridAnchored = true;
      const around = this.writeTotal - this.warmup;
      let best = 0;
      let bestDist = 1e9;
      const from = Math.max(1, around - (P >> 1));
      const to = Math.min(this.writeTotal - 2, around + (P >> 1));
      for (let i = from; i < to; i++) {
        const a = this.ring[((i % size) + size) % size];
        const b = this.ring[(((i + 1) % size) + size) % size];
        if (a <= 0 && b > 0) {
          const d = Math.abs(i - around);
          if (d < bestDist) {
            bestDist = d;
            best = i;
          }
        }
      }
      if (best > 0) this.mark = best;
    }
    while (this.outGrainF < this.outTotal + n) {
      // Rate-1 mapping: output position t carries input (t - warmup), snapped
      // onto the SELF-CONSISTENT period grid of the previous mark (never an
      // absolute grid — a transient offset there would leave every grain
      // phase-flipped by up to half a period). Whole-period shifts of a
      // periodic voice are identical, so adjacent grains stay coherent while
      // consumption stays at exactly real time on average — no drift.
      const want = this.outGrainF + (L >> 1) - this.warmup;
      const mark = this.mark + Math.round((want - this.mark) / P) * P;
      if (mark + (L >> 1) > this.writeTotal - 1) break;
      this.addGrain(this.outGrainF, mark, L);
      this.mark = mark;
      this.outGrainF += Hp;
    }
    const vmTarget = voiced > 0.5 ? 1 : 0;
    this.voicedMix += (vmTarget - this.voicedMix) * Math.min(1, n / (0.02 * this.rate));
    const ola = this.ola;
    const wsum = this.wsum;
    const osize = this.olaSize;
    const G = this.G;
    const ratioA = this.prevRatio;
    const ratioB = ratio;
    this.prevRatio = ratio;
    for (let i = 0; i < n; i++) {
      const outAbs = this.outTotal + i;
      const slot = outAbs % osize;
      const w = wsum[slot];
      const v = ola[slot];
      // Smooth retune curve: the ratio glides linearly across the block, so a
      // slider move or a key change can never step the phase.
      const sampleRatio = ratioA + ((ratioB - ratioA) * (i + 1)) / n;
      ola[slot] = 0;
      wsum[slot] = 0;
      this.uniPhase += sampleRatio - 1;
      if (this.uniPhase > 0) this.uniPhase -= G;
      else if (this.uniPhase <= -G) this.uniPhase += G;
      const base = outAbs - this.warmup;
      // Read positions are fractional — interpolate between ring samples.
      let p1 = (base + this.uniPhase) % size;
      if (p1 < 0) p1 += size;
      let p2 = (base + this.uniPhase + G / 2) % size;
      if (p2 < 0) p2 += size;
      const i1 = Math.floor(p1);
      const f1 = p1 - i1;
      const j1 = (i1 + 1) % size;
      const x1 = ring[i1] * (1 - f1) + ring[j1] * f1;
      const i2 = Math.floor(p2);
      const f2 = p2 - i2;
      const j2 = (i2 + 1) % size;
      const x2 = ring[i2] * (1 - f2) + ring[j2] * f2;
      const wgt = (this.uniPhase + G) / G;
      const dop = x1 * (1 - wgt) + x2 * wgt;
      // If no grain landed (a starve gap at any ratio), fall through to the
      // wrapped-tap signal instead of silence — the voice never stutters.
      const psola = w > 0.001 ? v / w : dop;
      out[i] = psola * this.voicedMix + dop * (1 - this.voicedMix);
    }
    this.outTotal += n;
    return out;
  }
}

class RealtimePitchEngine {
  constructor(sampleRate) {
    this.rate = sampleRate;
    this.tracker = new YinTracker(sampleRate);
    this.shifter = new PitchShifter(sampleRate);
    this.pitchClasses = [0, 2, 4, 5, 7, 9, 11];
    this.centsOffset = 0;
    this.manualMode = false;
    this.manualRatio = 1;
    this.intensity = 0;
    this.intensitySmooth = 0;
    this.ratioSmooth = 1;
    this.glideMs = 80;
    // Humanize 0..1: how much of the singer's SLOW natural center is kept.
    // 1 = a naturally 30-cent-flat singer stays flat (only note-to-note error
    // is fixed); 0 = every note snaps fully to the grid.
    this.humanize = 0;
    this.drift = 0;
    this.chunk = new Float32Array(4096);
    this.chunkLen = 0;
    this.outBuf = new Float32Array(0);
  }

  process(x) {
    const n = x.length;
    if (this.outBuf.length < n) this.outBuf = new Float32Array(n);
    const out = this.outBuf.subarray(0, n);
    for (let i = 0; i < n; i++) {
      this.tracker.pushSample(x[i]);
      if (this.chunkLen < this.chunk.length) this.chunk[this.chunkLen++] = x[i];
    }
    let targetRatio = 1;
    const tr = this.tracker;
    if (this.manualMode) {
      targetRatio = this.manualRatio;
    } else if (tr.voiced > 0.5 && tr.f0 > 0) {
      const midi = 69 + 12 * Math.log2(tr.f0 / 440);
      let pc = midi % 12;
      if (pc < 0) pc += 12;
      let best = 0;
      let bestDist = 99;
      for (let k = 0; k < this.pitchClasses.length; k++) {
        let diff = this.pitchClasses[k] - pc;
        diff = ((((diff + 18) % 12) + 12) % 12) - 6;
        const ad = Math.abs(diff);
        if (ad < bestDist) {
          bestDist = ad;
          best = diff;
        }
      }
      targetRatio = Math.pow(2, (best + this.centsOffset / 100) / 12);
    }
    const inten = this.intensity;
    // Humanize curve: split the correction into a slow "center" term and a
    // fast "note" term; the slow term is preserved proportionally to the
    // humanize amount, so the voice stays yours and the tuning stays honest.
    const delta = targetRatio > 0 ? Math.log2(targetRatio) : 0;
    const driftCoef = Math.min(0.5, Math.max(0.0005, n / (1.2 * this.rate)));
    this.drift += (delta - this.drift) * driftCoef;
    const appliedDelta = delta - Math.max(0, Math.min(1, this.humanize)) * this.drift;
    const effRatio = Math.pow(2, appliedDelta * inten);
    const glideCoef = Math.min(0.9, Math.max(0.002, n / ((this.glideMs / 1000) * this.rate)));
    this.ratioSmooth += (effRatio - this.ratioSmooth) * glideCoef;
    this.intensitySmooth += (inten - this.intensitySmooth) * glideCoef;
    const shifted = this.shifter.process(x, this.ratioSmooth, tr.f0, tr.voiced > 0.4 ? 1 : 0);
    const wet = this.intensitySmooth;
    for (let i = 0; i < n; i++) out[i] = x[i] * (1 - wet) + shifted[i] * wet;
    if (this.chunkLen >= this.chunk.length) {
      const samples = new Float32Array(this.chunk);
      this.chunkLen = 0;
      return {
        out: out,
        message: {
          type: 'analysis',
          samples: samples,
          sampleRate: this.rate,
          f0: tr.f0,
          confidence: tr.confidence,
        },
      };
    }
    return { out: out, message: null };
  }
}

class RealtimePitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new RealtimePitchEngine(sampleRate);
    this.port.onmessage = (e) => {
      const d = e.data || {};
      const eng = this.engine;
      if (d.type === 'configure') {
        const v = d.value || {};
        if (typeof v.intensity === 'number') eng.intensity = Math.max(0, Math.min(1, v.intensity));
        if (Array.isArray(v.pitchClasses)) eng.pitchClasses = v.pitchClasses;
        if (typeof v.centsOffset === 'number') eng.centsOffset = v.centsOffset;
        if (typeof v.glideMs === 'number') eng.glideMs = Math.max(5, Math.min(400, v.glideMs));
        if (typeof v.humanize === 'number') eng.humanize = Math.max(0, Math.min(1, v.humanize));
        if (typeof v.manualMode === 'boolean') eng.manualMode = v.manualMode;
        if (typeof v.manualRatio === 'number') eng.manualRatio = Math.max(0.5, Math.min(2, v.manualRatio));
      } else if (d.type === 'reset') {
        const keep = {
          humanize: eng.humanize,
          intensity: eng.intensity,
          pitchClasses: eng.pitchClasses,
          centsOffset: eng.centsOffset,
          glideMs: eng.glideMs,
          manualMode: eng.manualMode,
          manualRatio: eng.manualRatio,
        };
        this.engine = new RealtimePitchEngine(sampleRate);
        const e2 = this.engine;
        e2.intensity = keep.intensity;
        e2.humanize = keep.humanize;
        e2.pitchClasses = keep.pitchClasses;
        e2.centsOffset = keep.centsOffset;
        e2.glideMs = keep.glideMs;
        e2.manualMode = keep.manualMode;
        e2.manualRatio = keep.manualRatio;
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    const x = input && input[0];
    const y = output && output[0];
    if (!y) return true;
    if (!x) {
      y.fill(0);
      return true;
    }
    let result;
    try {
      result = this.engine.process(x);
    } catch (e) {
      y.set(x);
      return true;
    }
    y.set(result.out);
    for (let ch = 1; ch < output.length; ch++) output[ch].set(result.out);
    if (result.message) {
      try {
        this.port.postMessage(result.message);
      } catch (e) {
        // never let messaging stall the audio thread
      }
    }
    return true;
  }
}

registerProcessor('realtime-auto-pitch', RealtimePitchProcessor);
`;
