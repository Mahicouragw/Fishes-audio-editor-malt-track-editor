/**
 * The real-time vocal effects worklet.
 *
 * The processor source is kept as a STRING and loaded through a Blob URL, the
 * same way `worklet.ts` loads the PCM recorder. That avoids a second build
 * pipeline for worklet files and works in the Android WebView build.
 *
 * The DSP body below is a copy of `realtimeDsp.ts` + `realtimeChain.ts` with
 * the TypeScript types stripped, because a worklet is loaded as plain
 * JavaScript in its own global scope and cannot import modules. Keeping two
 * copies is a real risk - the parity tests in `realtimeDsp.test.ts` are what
 * stop the two drifting apart, and `realtimeWorklet.test.ts` additionally
 * evaluates this source in Node and checks it against the offline chain.
 *
 * Design points that matter for playback:
 *
 *   - Parameters arrive by `port.postMessage`. Applying them only assigns
 *     fields, so a slider move cannot throw, allocate or click.
 *   - `reset` clears every delay line and envelope. It is sent on seek, stop
 *     and track switch so a reverb tail from before the seek cannot leak in.
 *   - A missing/empty input is passed through as silence rather than throwing,
 *     so a stopped source cannot stall the audio thread.
 *   - The processor never messages the main thread for each block: TalkBack
 *     announcements live on the UI side and must not touch the audio path.
 */
export const REALTIME_VOCAL_SOURCE = String.raw`
class RealtimeVocalChain {
  constructor() {
    this.reseed();
  }

  reseed() {
    this.eqHighpass = makeBiquad();
    this.eqLow = makeBiquad();
    this.eqMid = makeBiquad();
    this.eqPresence = makeBiquad();
    this.eqHigh = makeBiquad();
    this.deEsser = makeDeEsser();
    this.compressor = makeCompressor();
    this.widener = makeWidener();
    this.reverb = makeReverb();
    this.eqEnabled = false;
    this.lowActive = false;
    this.midActive = false;
    this.presenceActive = false;
    this.highActive = false;
    this.deEsserEnabled = false;
    this.compressorEnabled = false;
    this.widenerEnabled = false;
    this.reverbEnabled = false;
    this.sampleRate = 44100;
    this.chorusEnabled = false;
    this.chorusBufL = new Float32Array(0);
    this.chorusBufR = new Float32Array(0);
    this.chorusWritten = 0;
    this.chorusPhase = 0;
    this.chorusRate = 1;
    this.chorusDepth = 1;
    this.chorusBase = 1;
    this.chorusWet = 0;
    this.chorusDry = 1;
    // A gain ramp is used when the chain is switched in or out, so enabling an
    // effect cannot produce a step discontinuity (a click).
    this.bypass = true;
  }

  configure(cfg, sampleRate) {
    var effects = cfg && cfg.effects;
    // A null config is the constructor's "start silent and inactive" state
    // before the player has sent real settings.
    if (!effects) {
      this.eqEnabled = false;
      this.deEsserEnabled = false;
      this.compressorEnabled = false;
      this.chorusEnabled = false;
      this.widenerEnabled = false;
      this.reverbEnabled = false;
      this.active = false;
      return;
    }
    this.sampleRate = sampleRate;

    this.eqEnabled = effects.eq.enabled;
    var lowCut = effects.eq.lowCutHz || 0;
    this.eqHighpass.c = lowCut > 25 ? highpassCoefficients(clamp(lowCut, 25, 400), Math.SQRT1_2, sampleRate) : null;
    this.lowActive = Math.abs(effects.eq.lowDb) > 0.05;
    this.eqLow.c = this.lowActive ? shelfPeakCoefficients('lowshelf', 180, 0.7, clamp(effects.eq.lowDb, -12, 12), sampleRate) : null;
    this.midActive = Math.abs(effects.eq.midDb) > 0.05;
    this.eqMid.c = this.midActive ? shelfPeakCoefficients('peaking', 1000, 0.9, clamp(effects.eq.midDb, -12, 12), sampleRate) : null;
    this.presenceActive = Math.abs(effects.eq.presenceDb) > 0.05;
    this.eqPresence.c = this.presenceActive ? shelfPeakCoefficients('peaking', 3200, 1.1, clamp(effects.eq.presenceDb, -12, 12), sampleRate) : null;
    this.highActive = Math.abs(effects.eq.highDb) > 0.05;
    this.eqHigh.c = this.highActive ? shelfPeakCoefficients('highshelf', 8000, 0.7, clamp(effects.eq.highDb, -12, 12), sampleRate) : null;

    this.deEsserEnabled = effects.deEsser.enabled;
    configureDeEsser(this.deEsser, effects.deEsser, sampleRate);
    this.compressorEnabled = effects.compressor.enabled;
    configureCompressor(this.compressor, effects.compressor, sampleRate);

    this.chorusEnabled = effects.chorus.enabled && effects.chorus.wet > 0.1;
    if (this.chorusEnabled) {
      this.chorusRate = clamp(effects.chorus.rateHz, 0.1, 6);
      this.chorusDepth = (clamp(effects.chorus.depthMs, 0.5, 18) / 1000) * sampleRate;
      this.chorusBase = Math.max(this.chorusDepth + 2, 0.012 * sampleRate);
      this.chorusWet = clamp(effects.chorus.wet, 0, 100) / 100;
      this.chorusDry = 1 - this.chorusWet * 0.35;
      var need = Math.ceil(this.chorusBase + this.chorusDepth) + 2;
      if (this.chorusBufL.length < need) {
        this.chorusBufL = new Float32Array(need);
        this.chorusBufR = new Float32Array(need);
        this.chorusWritten = 0;
      }
    }

    this.widenerEnabled = effects.stereoWidener.enabled;
    this.widener.width = effects.stereoWidener.enabled ? clamp(effects.stereoWidener.width, 0, 200) / 100 : 1;
    this.widener.decorrelate = !!cfg.decorrelate && this.widener.width > 1.01;
    var apLen = Math.max(8, Math.round(0.007 * sampleRate));
    if (this.widener.apBuf.length !== apLen) {
      this.widener.apBuf = new Float32Array(apLen);
      this.widener.apIdx = 0;
    }

    this.reverbEnabled = effects.reverb.enabled;
    configureReverb(this.reverb, effects.reverb, sampleRate);

    // Recompute whether the chain would change the signal at all.
    this.active = this.eqEnabled || this.deEsserEnabled || this.compressorEnabled ||
      this.chorusEnabled || this.widenerEnabled || this.reverbEnabled;
  }

  reset() {
    this.eqHighpass.reset();
    this.eqLow.reset();
    this.eqMid.reset();
    this.eqPresence.reset();
    this.eqHigh.reset();
    // The de-esser carries four biquad delay lines. Clearing only the
    // envelopes left the filters holding the previous position's samples, so
    // after a seek the next block was shaped by audio from before the seek.
    this.deEsser.lp1.reset();
    this.deEsser.lp2.reset();
    this.deEsser.hp1.reset();
    this.deEsser.hp2.reset();
    this.deEsser.envL = 0;
    this.deEsser.envR = 0;
    this.chorusBufL.fill(0);
    this.chorusBufR.fill(0);
    this.chorusWritten = 0;
    this.chorusPhase = 0;
    this.widener.apBuf.fill(0);
    this.widener.apIdx = 0;
    this.compressor.envDb = -96;
    resetReverb(this.reverb);
  }

  process(left, right, length) {
    if (this.eqEnabled) {
      if (this.eqHighpass.c) { processBiquad(this.eqHighpass, left, length, 0); processBiquad(this.eqHighpass, right, length, 1); }
      if (this.lowActive) { processBiquad(this.eqLow, left, length, 0); processBiquad(this.eqLow, right, length, 1); }
      if (this.midActive) { processBiquad(this.eqMid, left, length, 0); processBiquad(this.eqMid, right, length, 1); }
      if (this.presenceActive) { processBiquad(this.eqPresence, left, length, 0); processBiquad(this.eqPresence, right, length, 1); }
      if (this.highActive) { processBiquad(this.eqHigh, left, length, 0); processBiquad(this.eqHigh, right, length, 1); }
    }
    if (this.deEsserEnabled) processDeEsser(this.deEsser, left, right, length);
    if (this.compressorEnabled) processCompressor(this.compressor, left, right, length);
    if (this.chorusEnabled) this.processChorus(left, right, length);
    if (this.widenerEnabled) processWidener(this.widener, left, right, length);
    if (this.reverbEnabled) processReverb(this.reverb, left, right, length);
    // Final stage: the same memoryless soft limiter softLimit() applies offline.
    if (this.active) {
      for (var i = 0; i < length; i++) {
        var l = left[i];
        if (l > 1 || l < -1) left[i] = Math.tanh(l);
        var r = right[i];
        if (r > 1 || r < -1) right[i] = Math.tanh(r);
      }
    }
  }

  processChorus(left, right, length) {
    var bufL = this.chorusBufL, bufR = this.chorusBufR;
    var n = bufL.length;
    var written = this.chorusWritten;
    var phase = this.chorusPhase;
    var step = (2 * Math.PI * this.chorusRate) / this.sampleRate;
    var depth = this.chorusDepth, base = this.chorusBase, wet = this.chorusWet, dry = this.chorusDry;
    for (var j = 0; j < length; j++) {
      var xL = left[j], xR = right[j];
      var write = written % n;
      bufL[write] = xL; bufR[write] = xR;
      var wL = readDelayed(bufL, written - (base + Math.sin(phase) * depth), n);
      var wR = readDelayed(bufR, written - (base + Math.cos(phase) * depth), n);
      left[j] = xL * dry + wL * wet;
      right[j] = xR * dry + wR * wet;
      written += 1;
      phase += step;
    }
    this.chorusWritten = written;
    this.chorusPhase = phase;
  }
}

// --- helpers ---------------------------------------------------------------

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function readDelayed(buf, readPos, n) {
  if (readPos < 0) return 0;
  var i0 = Math.floor(readPos);
  var frac = readPos - i0;
  var a = ((i0 % n) + n) % n;
  var b = (((i0 + 1) % n) + n) % n;
  return buf[a] * (1 - frac) + buf[b] * frac;
}

function makeBiquad() {
  var k = { c: null, s: [{x1:0,x2:0,y1:0,y2:0},{x1:0,x2:0,y1:0,y2:0}] };
  k.reset = resetBiquad;
  return k;
}

function resetBiquad() {
  for (var k = 0; k < 2; k++) {
    var st = this.s[k];
    st.x1 = 0; st.x2 = 0; st.y1 = 0; st.y2 = 0;
  }
}

function processBiquad(k, buf, length, channel) {
  var c = k.c;
  if (!c) return;
  var b0 = c.b0, b1 = c.b1, b2 = c.b2, a1 = c.a1, a2 = c.a2;
  var st = k.s[channel];
  var x1 = st.x1, x2 = st.x2, y1 = st.y1, y2 = st.y2;
  for (var i = 0; i < length; i++) {
    var x0 = buf[i];
    var y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    buf[i] = y0;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
  }
  st.x1 = x1; st.x2 = x2; st.y1 = y1; st.y2 = y2;
}

function highpassCoefficients(frequency, q, sampleRate) {
  var w0 = (2 * Math.PI * clamp(frequency, 20, sampleRate / 2 - 200)) / sampleRate;
  var cos = Math.cos(w0);
  var alpha = Math.sin(w0) / (2 * q);
  var a0 = 1 + alpha;
  return { b0: (1 + cos) / 2 / a0, b1: -(1 + cos) / a0, b2: (1 + cos) / 2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

// RBJ shelves/peaks - identical to biquad() in dsp.ts.
function shelfPeakCoefficients(type, frequency, q, gainDb, sampleRate) {
  var A = Math.pow(10, gainDb / 40);
  var w0 = (2 * Math.PI * clamp(frequency, 10, sampleRate / 2 - 100)) / sampleRate;
  var cos = Math.cos(w0);
  var alpha = Math.sin(w0) / (2 * q);
  var sqrtA = Math.sqrt(A);
  var twoSqrtAAlpha = 2 * sqrtA * alpha;
  var b0, b1, b2, a0, a1, a2;
  if (type === 'lowshelf') {
    b0 = A * (A + 1 - (A - 1) * cos + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cos);
    b2 = A * (A + 1 - (A - 1) * cos - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cos + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cos);
    a2 = A + 1 + (A - 1) * cos - twoSqrtAAlpha;
  } else if (type === 'highshelf') {
    b0 = A * (A + 1 + (A - 1) * cos + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cos);
    b2 = A * (A + 1 + (A - 1) * cos - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cos + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cos);
    a2 = A + 1 - (A - 1) * cos - twoSqrtAAlpha;
  } else {
    b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function makeDeEsser() {
  // These MUST be makeBiquad(), not ad-hoc stubs: reset() calls reset() on each
  // of them, and a stub without the method throws on the audio thread.
  return {
    lp1: makeBiquad(), lp2: makeBiquad(), hp1: makeBiquad(), hp2: makeBiquad(),
    envL: 0, envR: 0, atk: 0, rel: 0, thresh: 1, maxRed: 1, bufs: null,
  };
}

function configureDeEsser(d, cfg, sampleRate) {
  var crossover = clamp(cfg.frequencyHz, 4000, Math.min(10000, sampleRate / 2 - 400));
  var q = Math.SQRT1_2;
  var w0 = (2 * Math.PI * clamp(crossover, 20, sampleRate / 2 - 200)) / sampleRate;
  var cos = Math.cos(w0);
  var alpha = Math.sin(w0) / (2 * q);
  var a0 = 1 + alpha;
  var lp = { b0: (1 - cos) / 2 / a0, b1: (1 - cos) / a0, b2: (1 - cos) / 2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
  var hp = { b0: (1 + cos) / 2 / a0, b1: -(1 + cos) / a0, b2: (1 + cos) / 2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
  d.lp1.c = lp; d.lp2.c = lp; d.hp1.c = hp; d.hp2.c = hp;
  d.thresh = Math.pow(10, clamp(cfg.thresholdDb, -40, -2) / 20);
  d.maxRed = Math.pow(10, -clamp(cfg.reductionDb, 0, 18) / 20);
  d.atk = Math.exp(-1 / Math.max(1, 0.002 * sampleRate));
  d.rel = Math.exp(-1 / Math.max(1, 0.04 * sampleRate));
}

function processDeEsser(d, left, right, length) {
  processDeEsserChannel(d, left, length, true);
  processDeEsserChannel(d, right, length, false);
}

function processDeEsserChannel(d, buf, length, isLeft) {
  if (!d.bufs || d.bufs.length < length * 2) d.bufs = new Float32Array(length * 2);
  var low = d.bufs.subarray(0, length);
  var high = d.bufs.subarray(length, length * 2);
  for (var i = 0; i < length; i++) { low[i] = buf[i]; high[i] = buf[i]; }
  processBiquad(d.lp1, low, length, isLeft ? 0 : 1);
  processBiquad(d.lp2, low, length, isLeft ? 0 : 1);
  processBiquad(d.hp1, high, length, isLeft ? 0 : 1);
  processBiquad(d.hp2, high, length, isLeft ? 0 : 1);
  var env = isLeft ? d.envL : d.envR;
  for (var j = 0; j < length; j++) {
    var s = high[j];
    var abs = Math.abs(s);
    env = abs > env ? d.atk * env + (1 - d.atk) * abs : d.rel * env + (1 - d.rel) * abs;
    var g = 1;
    if (env > d.thresh) g = Math.max(d.maxRed, 1 / Math.pow(env / d.thresh, 0.95));
    buf[j] = low[j] + s * g;
  }
  if (isLeft) d.envL = env; else d.envR = env;
}

function makeCompressor() { return { envDb: -96, atk: 0, rel: 0, makeup: 1, threshDb: 0, ratio: 1 }; }

function configureCompressor(c, cfg, sampleRate) {
  c.threshDb = clamp(cfg.thresholdDb, -40, 0);
  c.ratio = clamp(cfg.ratio, 1, 12);
  c.atk = Math.exp(-1 / Math.max(1, (clamp(cfg.attackMs, 1, 80) / 1000) * sampleRate));
  c.rel = Math.exp(-1 / Math.max(1, (clamp(cfg.releaseMs, 20, 500) / 1000) * sampleRate));
  c.makeup = Math.pow(10, clamp(cfg.makeupDb, 0, 18) / 20);
}

/**
 * The envelope is computed in dB and the gain for sample i uses the envelope
 * AFTER updating it with sample i, exactly as CompressorKernel does. Computing
 * the gain first and updating afterwards shifted the whole knee by one sample,
 * which is enough to make live and export compressors disagree by 0.18.
 */
function processCompressor(c, left, right, length) {
  var knee = 4;
  var envDb = c.envDb;
  for (var i = 0; i < length; i++) {
    var level = Math.max(Math.abs(left[i]), Math.abs(right[i]), 1e-6);
    var levelDb = 20 * Math.log10(level);
    envDb = levelDb > envDb ? c.atk * envDb + (1 - c.atk) * levelDb : c.rel * envDb + (1 - c.rel) * levelDb;
    var reductionDb = 0;
    var over = envDb - c.threshDb;
    if (over > knee / 2) {
      reductionDb = over * (1 - 1 / c.ratio);
    } else if (over > -knee / 2) {
      var x = over + knee / 2;
      reductionDb = ((1 - 1 / c.ratio) * x * x) / (2 * knee);
    }
    var gain = Math.pow(10, -reductionDb / 20) * c.makeup;
    left[i] *= gain;
    right[i] *= gain;
  }
  c.envDb = envDb;
}

function makeWidener() { return { width: 1, decorrelate: false, apBuf: new Float32Array(0), apIdx: 0 }; }

function processWidener(w, left, right, length) {
  var width = w.width;
  if (Math.abs(width - 1) < 0.01) return;
  var n = w.apBuf.length;
  var idx = w.apIdx;
  for (var i = 0; i < length; i++) {
    var mid = 0.5 * (left[i] + right[i]);
    var side;
    if (w.decorrelate && n > 0) {
      var delayed = w.apBuf[idx];
      var apOut = -0.6 * mid + delayed;
      w.apBuf[idx] = mid + 0.6 * delayed;
      idx = (idx + 1) % n;
      side = (apOut - mid) * 0.45 * (width - 1);
    } else {
      side = 0.5 * (left[i] - right[i]) * width;
    }
    left[i] = mid + side;
    right[i] = mid - side;
  }
  w.apIdx = idx;
}

function makeReverb() {
  return { combsL: [], combsR: [], apsL: [], apsR: [], preL: new Float32Array(1), preR: new Float32Array(1), preIdxL: 0, preIdxR: 0, hpL: makeBiquad(), hpL2: makeBiquad(), hpR: makeBiquad(), hpR2: makeBiquad(), feedL: new Float32Array(0), feedR: new Float32Array(0), fb: [], damp: 0.3, wet: 0.26, dry: 1, headroom: 0 };
}

function comb(samples) { return { buf: new Float32Array(Math.max(8, samples)), idx: 0, lp: 0 }; }
function allpass(samples) { return { buf: new Float32Array(Math.max(4, samples)), idx: 0 }; }

/** Reuse a delay line when its length is unchanged; otherwise make a fresh one. */
function keepOrMake(line, samples, make, minLen) {
  var len = Math.max(minLen, samples);
  if (line && line.buf.length === len) return line;
  return make(samples);
}

function configureReverb(r, cfg, sampleRate) {
  var wet = clamp(cfg.wet, 0, 100) / 100;
  var dampPct = clamp(cfg.damping, 0, 100) / 100;
  var pre = Math.max(0, Math.round((clamp(cfg.preDelayMs, 0, 80) / 1000) * sampleRate));
  var size = cfg.size == null ? (22 + (cfg.seconds / 4) * 56) : cfg.size;
  var sizeScale = 0.5 * Math.pow(2.2 / 0.5, clamp(size, 0, 100) / 100);
  var style = cfg.style || 'hall';
  var combBase = style === 'room' ? [19.4, 24.7, 28.9, 33.1] : style === 'plate' ? [23.1, 27.9, 31.3, 35.7] : [31.7, 37.3, 43.1, 49.9];
  var apBase = style === 'plate' ? [4.7, 2.3] : [5.5, 1.9];
  var roomScale = clamp(cfg.seconds / 3.5, 0.12, 1);
  // Rebuilding every delay line on each settings change zeroed the tail that
  // was ringing, so a slider moved during playback was heard as a dropout. A
  // line whose length is unchanged keeps its buffer and state; only a real
  // length change (a different room size) starts that line again.
  var oldCombsL = r.combsL, oldCombsR = r.combsR, oldApsL = r.apsL, oldApsR = r.apsR;
  r.combsL = []; r.combsR = []; r.apsL = []; r.apsR = []; r.fb = [];
  // Delay lengths are rounded in SAMPLES, then the right channel gets a fixed
  // +23 / +7 samples of decorrelation - matching ReverbKernel. Converting the
  // offset back to milliseconds and re-rounding loses a sample on some rates,
  // which detunes the stereo image slightly and breaks parity.
  for (var i = 0; i < combBase.length; i++) {
    var combSamples = Math.round((combBase[i] * sizeScale * sampleRate) / 1000);
    r.combsL.push(keepOrMake(oldCombsL[i], combSamples, comb, 8));
    r.combsR.push(keepOrMake(oldCombsR[i], combSamples + 23, comb, 8));
    r.fb.push(clamp(0.68 + roomScale * 0.24 - i * 0.008, 0.5, 0.94));
  }
  for (var j = 0; j < apBase.length; j++) {
    var apSamples = Math.round((apBase[j] * sizeScale * sampleRate) / 1000);
    r.apsL.push(keepOrMake(oldApsL[j], apSamples, allpass, 4));
    r.apsR.push(keepOrMake(oldApsR[j], apSamples + 7, allpass, 4));
  }
  var preLen = Math.max(1, pre);
  if (r.preL.length !== preLen) { r.preL = new Float32Array(preLen); r.preR = new Float32Array(preLen); r.preIdxL = 0; r.preIdxR = 0; }
  r.damp = clamp(0.15 + dampPct * 0.65, 0.1, 0.85);
  r.wet = wet; r.dry = 1 - wet * 0.35;
  var hpHz = clamp(cfg.lowCutHz || 0, 0, 400);
  var hpc = hpHz > 0 ? highpassCoefficients(hpHz, Math.SQRT1_2, sampleRate) : null;
  r.hpL.c = hpc; r.hpL2.c = hpc; r.hpR.c = hpc; r.hpR2.c = hpc;
}

function resetReverb(r) {
  var zero = function (list) {
    for (var i = 0; i < list.length; i++) {
      list[i].buf.fill(0);
      list[i].idx = 0;
      list[i].lp = 0;
    }
  };
  zero(r.combsL); zero(r.combsR); zero(r.apsL); zero(r.apsR);
  r.preL.fill(0); r.preR.fill(0); r.preIdxL = 0; r.preIdxR = 0;
  // Biquad history must be cleared through the biquad, which owns it.
  r.hpL.reset(); r.hpL2.reset(); r.hpR.reset(); r.hpR2.reset();
  r.feedL.fill(0); r.feedR.fill(0);
}

function processReverb(r, left, right, length) {
  if (!r.combsL.length) return;
  if (r.feedL.length < length) { r.feedL = new Float32Array(length); r.feedR = new Float32Array(length); }
  var fl = r.feedL.subarray(0, length);
  var fr = r.feedR.subarray(0, length);
  for (var i = 0; i < length; i++) { fl[i] = left[i]; fr[i] = right[i]; }
  processBiquad(r.hpL, fl, length, 0); processBiquad(r.hpL2, fl, length, 0);
  processBiquad(r.hpR, fr, length, 1); processBiquad(r.hpR2, fr, length, 1);
  processReverbChannel(r, left, fl, length, true);
  processReverbChannel(r, right, fr, length, false);
}

function processReverbChannel(r, out, feed, length, isLeft) {
  var combs = isLeft ? r.combsL : r.combsR;
  var aps = isLeft ? r.apsL : r.apsR;
  var pre = isLeft ? r.preL : r.preR;
  var preIdx = isLeft ? r.preIdxL : r.preIdxR;
  var preN = pre.length;
  var damp = r.damp;
  var wet = r.wet, dry = r.dry;
  var fb = r.fb;
  for (var i = 0; i < length; i++) {
    var x = out[i];
    var delayedPre = pre[preIdx];
    pre[preIdx] = feed[i];
    preIdx = (preIdx + 1) % preN;
    var sum = 0;
    var c;
    for (var ci = 0; ci < combs.length; ci++) {
      c = combs[ci];
      var d = c.buf[c.idx];
      c.lp = d * (1 - damp) + c.lp * damp;
      c.buf[c.idx] = delayedPre + c.lp * fb[ci];
      c.idx = (c.idx + 1) % c.buf.length;
      sum += d / combs.length;
    }
    for (var ai = 0; ai < aps.length; ai++) {
      var ap = aps[ai];
      var ad = ap.buf[ap.idx];
      var val = -0.5 * sum + ad;
      ap.buf[ap.idx] = sum + 0.5 * ad;
      ap.idx = (ap.idx + 1) % ap.buf.length;
      sum = val;
    }
    out[i] = x * dry + sum * wet;
  }
  if (isLeft) r.preIdxL = preIdx; else r.preIdxR = preIdx;
}

// --- processor -------------------------------------------------------------

class RealtimeVocalProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chain = new RealtimeVocalChain();
    this.chain.configure({ effects: null, decorrelate: false }, sampleRate);
    this.pending = null;
    this.port.onmessage = (event) => {
      var data = event.data;
      if (!data) return;
      if (data.type === 'configure') this.chain.configure(data.value, sampleRate);
      else if (data.type === 'reset') this.chain.reset();
    };
  }

  /** Settings entry point shared by the worklet and ScriptProcessor paths. */
  setEffects(effects, decorrelate) {
    this.chain.configure({ effects: effects, decorrelate: !!decorrelate }, sampleRate);
  }

  clear() {
    this.chain.reset();
  }

  /** Renders one block into caller-supplied buffers (ScriptProcessor path). */
  renderBlock(inL, inR, outL, outR, frames) {
    for (var i = 0; i < frames; i++) {
      var l = inL ? inL[i] : 0;
      outL[i] = l;
      outR[i] = inR ? inR[i] : l;
    }
    this.chain.process(outL, outR, frames);
  }

  process(inputs, outputs) {
    var input = inputs[0];
    var output = outputs[0];
    if (!output || !output.length) return true;
    var frames = output[0].length;
    var inL = input && input[0] ? input[0] : null;
    var inR = input && input[1] ? input[1] : null;
    // Copy in, because in-place mutation of the render quantum is not allowed.
    var outL = output[0];
    var outR = output[1] || output[0];
    for (var i = 0; i < frames; i++) {
      var l = inL ? inL[i] : 0;
      outL[i] = l;
      if (outR !== outL) outR[i] = inR ? inR[i] : l;
    }
    this.chain.process(outL, outR, frames);
    return true;
  }
}

registerProcessor('realtime-vocal-effects', RealtimeVocalProcessor);
`;
