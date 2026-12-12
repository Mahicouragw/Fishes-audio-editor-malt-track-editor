import { describe, expect, it, vi } from 'vitest';
import { InstrumentEngine, SampleUnavailableError, VOICE_NET_GAIN } from './instrumentEngine';
import { getArticulation } from './instruments';
import { getInstrument, getSampleUrl } from './instruments';
import { audioData } from './dsp';
import { decodeWav, encodeWavBytes } from './wav';
import { mixEntries } from './mixdown';

interface TrackedSource {
  buffer: AudioBuffer | null;
  playbackRate: { value: number };
  started: boolean;
  stopped: boolean;
  disconnected: boolean;
  onended: (() => void) | null;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface TrackedGain {
  gain: {
    value: number;
    setTargetAtTime: ReturnType<typeof vi.fn>;
    setValueAtTime: ReturnType<typeof vi.fn>;
    cancelScheduledValues: ReturnType<typeof vi.fn>;
    linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

/**
 * Deterministic WebAudio harness that decodes REAL WAV payloads using `decodeWav`
 * (zero synthetic fallback — invalid bytes reject just like real browsers).
 */
function createTestAudioHarness(contextSampleRate = 44100) {
  const sources: TrackedSource[] = [];
  const gains: TrackedGain[] = [];
  let failDecodeAudioData = false;

  const createBuffer = (channels: number, length: number, sr: number): AudioBuffer => {
    const chData = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate: sr,
      duration: length / sr,
      getChannelData: (c: number) => chData[c],
      copyToChannel: (src: Float32Array, c: number) => chData[c].set(src),
    } as unknown as AudioBuffer;
  };

  const ctx = {
    state: 'running' as AudioContextState,
    currentTime: 0,
    sampleRate: contextSampleRate,
    destination: {} as AudioNode,
    resume: vi.fn(async () => {
      ctx.state = 'running';
    }),
    createBuffer,
    createGain: vi.fn(() => {
      const g: TrackedGain = {
        gain: {
          value: 1,
          setTargetAtTime: vi.fn((v: number) => {
            g.gain.value = v;
          }),
          setValueAtTime: vi.fn((v: number) => {
            g.gain.value = v;
          }),
          cancelScheduledValues: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(g);
      return g as unknown as GainNode;
    }),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBufferSource: vi.fn(() => {
      const src: TrackedSource = {
        buffer: null,
        playbackRate: { value: 1 },
        started: false,
        stopped: false,
        disconnected: false,
        onended: null,
        start: vi.fn(() => {
          src.started = true;
        }),
        stop: vi.fn(() => {
          if (!src.stopped) {
            src.stopped = true;
            src.onended?.();
          }
        }),
        connect: vi.fn(),
        disconnect: vi.fn(() => {
          src.disconnected = true;
        }),
      };
      sources.push(src);
      return src as unknown as AudioBufferSourceNode;
    }),
    decodeAudioData: vi.fn(async (buf: ArrayBuffer) => {
      if (failDecodeAudioData) {
        throw new Error('Simulated browser decodeAudioData rejection');
      }
      const wav = decodeWav(buf);
      const ab = createBuffer(wav.channels.length, wav.length, wav.sampleRate);
      wav.channels.forEach((ch, idx) => ab.getChannelData(idx).set(ch));
      return ab;
    }),
  };

  return {
    ctx: ctx as unknown as AudioContext,
    sources,
    gains,
    setFailDecodeAudioData(flag: boolean) {
      failDecodeAudioData = flag;
    },
  };
}

/** Builds a real encoded stereo WAV ArrayBuffer with a distinct deterministic signature value per sample URL. */
function makeSignedSampleWav(leftVal: number, rightVal: number, frames = 8820, sampleRate = 44100): ArrayBuffer {
  const left = new Float32Array(frames).fill(leftVal);
  const right = new Float32Array(frames).fill(rightVal);
  const bytes = encodeWavBytes(audioData([left, right], sampleRate), { bitDepth: 16, channels: 2 });
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function createSampleMapFetch(samples: Record<string, ArrayBuffer>, delayMs = 0) {
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    const payload = samples[url];
    if (!payload) {
      return new Response(null, { status: 404, statusText: 'Not Found' });
    }
    return new Response(payload.slice(0), {
      status: 200,
      headers: { 'Content-Type': 'audio/wav' },
    });
  });
  return fetchSpy as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe('InstrumentEngine (genuine sample playback, polyphony, isolation & rendering)', () => {
  it('plays simultaneous chords and multiple overlapping notes on the same MIDI pitch without stopping each other', async () => {
    const harness = createTestAudioHarness();
    const samples: Record<string, ArrayBuffer> = {
      [getSampleUrl('grand-piano', 60)]: makeSignedSampleWav(0.25, 0.2),
      [getSampleUrl('grand-piano', 64)]: makeSignedSampleWav(0.3, 0.25),
      [getSampleUrl('grand-piano', 67)]: makeSignedSampleWav(0.35, 0.3),
    };
    const fetchFn = createSampleMapFetch(samples);
    const engine = new InstrumentEngine({ contextFactory: () => harness.ctx, fetchFn });

    // Play a C major chord simultaneously
    const hC = await engine.playNote(60, 0.8, 'grand-piano');
    const hE = await engine.playNote(64, 0.8, 'grand-piano');
    const hG = await engine.playNote(67, 0.8, 'grand-piano');
    // Strike C4 a second time while first C4 is still sounding
    const hC2 = await engine.playNote(60, 0.6, 'grand-piano');

    expect(engine.getActiveVoiceCount()).toBe(4);
    expect(hC.token).not.toBe(hC2.token);
    expect(harness.sources.every((s) => s.started && !s.stopped)).toBe(true);

    // Releasing ONLY the first C4 fades that one voice and leaves E4, G4 and the
    // second C4 holding. The fade is the piano's own damper (~0.5 s), not a chop:
    // this is the "every note ends in a ting" behaviour that was fixed.
    const pianoGain = harness.gains[harness.gains.length - 4];
    hC.stop();
    expect(pianoGain.gain.setTargetAtTime).toHaveBeenCalled();
    const [, , timeConstant] = pianoGain.gain.setTargetAtTime.mock.calls[0] as [number, number, number];
    expect(timeConstant).toBeGreaterThan(0.1); // musical damper, not a 27 ms click
    expect(harness.sources[1].stopped).toBe(false);
    expect(harness.sources[2].stopped).toBe(false);
    expect(harness.sources[3].stopped).toBe(false);

    // It rings out and is released after the fade, never instantly.
    await new Promise((r) => setTimeout(r, 700));
    expect(harness.sources[0].stopped).toBe(true);
    expect(harness.sources[1].stopped).toBe(false);
    expect(harness.sources[2].stopped).toBe(false);
    expect(harness.sources[3].stopped).toBe(false);
    expect(engine.getActiveVoiceCount()).toBe(3);

    engine.stopAll();
    await new Promise((r) => setTimeout(r, 130));
    expect(engine.getActiveVoiceCount()).toBe(0);
  });

  it('lets every note of one chord ring, while the next chord still replaces it', async () => {
    // Regression: every note of a chord carried the same replacement group, so
    // striking C-E-G in order faded C and E out as G arrived. A chord sounded
    // like one note plus two ghosts, and a humanized (rolled) strum made it
    // obvious. Notes are tied together by a chord token now.
    const harness = createTestAudioHarness();
    const samples: Record<string, ArrayBuffer> = {
      [getSampleUrl('grand-piano', 60)]: makeSignedSampleWav(0.25, 0.2),
      [getSampleUrl('grand-piano', 64)]: makeSignedSampleWav(0.3, 0.25),
      [getSampleUrl('grand-piano', 67)]: makeSignedSampleWav(0.35, 0.3),
      [getSampleUrl('grand-piano', 65)]: makeSignedSampleWav(0.28, 0.22),
      [getSampleUrl('grand-piano', 69)]: makeSignedSampleWav(0.32, 0.26),
      [getSampleUrl('grand-piano', 72)]: makeSignedSampleWav(0.34, 0.28),
    };
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch(samples),
    });

    // One chord, struck a few ms apart exactly as a rolled strum is.
    for (const [i, midi] of [60, 64, 67].entries()) {
      await engine.playNote(midi, 0.8, 'grand-piano', {
        channel: 'accompaniment',
        group: 'chord-piano',
        chordToken: 1,
        startAt: i * 0.008,
        duration: 2,
        releaseSec: 0.05,
      });
    }
    await new Promise((r) => setTimeout(r, 300));
    // All three notes of the chord are still sounding.
    expect(engine.getActiveVoiceCount()).toBe(3);

    // The next chord in the same part replaces the old one, as before.
    for (const midi of [65, 69, 72]) {
      await engine.playNote(midi, 0.8, 'grand-piano', {
        channel: 'accompaniment',
        group: 'chord-piano',
        chordToken: 2,
        startAt: 1,
        duration: 2,
        releaseSec: 0.05,
      });
    }
    await new Promise((r) => setTimeout(r, 300));
    // Only the new chord holds.
    expect(engine.getActiveVoiceCount()).toBe(3);

    engine.stopAll();
    await new Promise((r) => setTimeout(r, 150));
    expect(engine.getActiveVoiceCount()).toBe(0);
  });

  it('remembers a failed sample instead of re-fetching it on every key', async () => {
    // Reported bug: with no negative cache, every keypress issued a fresh
    // request for a sample that had already failed. Each one waited up to the
    // 12 s fetch timeout and then raised another error, so the app looked like
    // it was permanently announcing "sample unavailable".
    const harness = createTestAudioHarness();
    let fetches = 0;
    const fetchFn = (async () => {
      fetches += 1;
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    const engine = new InstrumentEngine({ contextFactory: () => harness.ctx, fetchFn });

    await expect(engine.playNote(60, 0.8, 'grand-piano')).rejects.toThrow(SampleUnavailableError);
    expect(fetches).toBe(1);

    // Three more presses of the same dead sample: no further network traffic.
    for (let i = 0; i < 3; i++) {
      await expect(engine.playNote(60, 0.8, 'grand-piano')).rejects.toThrow(SampleUnavailableError);
    }
    expect(fetches).toBe(1);
  });

  it('retries again after the cache is cleared', async () => {
    // A remembered failure must not become permanent: fixing the network, or
    // pressing "try again", has to be able to work.
    const harness = createTestAudioHarness();
    let fetches = 0;
    const fetchFn = (async () => {
      fetches += 1;
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    const engine = new InstrumentEngine({ contextFactory: () => harness.ctx, fetchFn });

    await expect(engine.playNote(60, 0.8, 'grand-piano')).rejects.toThrow(SampleUnavailableError);
    expect(fetches).toBe(1);
    engine.clearCache();
    await expect(engine.playNote(60, 0.8, 'grand-piano')).rejects.toThrow(SampleUnavailableError);
    expect(fetches).toBe(2);
  });

  it('isolates stopNote by instrumentId and channel so accompaniment never stops live melody', async () => {
    const harness = createTestAudioHarness();
    const samples: Record<string, ArrayBuffer> = {
      [getSampleUrl('grand-piano', 60)]: makeSignedSampleWav(0.25, 0.25),
      [getSampleUrl('string-ensemble', 60)]: makeSignedSampleWav(0.4, 0.4),
    };
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch(samples),
    });

    await engine.playNote(60, 0.8, 'grand-piano', { channel: 'live' });
    await engine.playNote(60, 0.7, 'string-ensemble', { channel: 'accompaniment' });
    expect(engine.getActiveVoiceCount()).toBe(2);

    // Releasing accompaniment on MIDI 60 must NOT release the live piano voice on the same pitch.
    engine.stopNote(60, 'string-ensemble', 'accompaniment');
    await new Promise((r) => setTimeout(r, 130));
    expect(harness.sources[0].stopped).toBe(false);
    // A bowed string releases musically, so the source is still ringing here.
    // It stays a tracked voice during the fade (so stopAll can still cut it).
    expect(harness.sources[1].stopped).toBe(false);
    expect(engine.getActiveVoiceCount()).toBe(2);

    // …and only after its release does it stop. The live piano is never touched.
    await new Promise((r) => setTimeout(r, 900));
    expect(harness.sources[1].stopped).toBe(true);
    expect(harness.sources[0].stopped).toBe(false);
    expect(engine.getActiveVoiceCount()).toBe(1);

    // stopChannel('accompaniment') also leaves 'live' untouched
    engine.stopChannel('accompaniment');
    await new Promise((r) => setTimeout(r, 130));
    expect(harness.sources[0].stopped).toBe(false);
    expect(engine.getActiveVoiceCount()).toBe(1);
  });

  it('auto-stop duration timer stops ONLY its exact voice token and never stops a newer hit on the same pitch', async () => {
    const harness = createTestAudioHarness();
    const samples: Record<string, ArrayBuffer> = {
      [getSampleUrl('snare', 38)]: makeSignedSampleWav(0.6, 0.6, 44100),
    };
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch(samples),
    });

    // Hit 1 with short 40ms duration, then immediately hit 2 with no duration cap
    await engine.playNote(38, 0.8, 'snare', { duration: 0.04 });
    await engine.playNote(38, 0.9, 'snare');
    expect(engine.getActiveVoiceCount()).toBe(2);

    // A drum is one-shot: its short `duration` schedules the natural end of the
    // hit rather than fading it, so hit 1 rings out and stops by itself, while
    // hit 2 (no duration) keeps sounding. Nothing is switched off abruptly.
    await new Promise((r) => setTimeout(r, 180));
    expect(harness.sources[0].stopped).toBe(true);
    expect(harness.sources[1].stopped).toBe(false);

    // Releasing a drum (key up) does not fade it: a real hit rings out. This is
    // what makes percussion sound struck instead of switched off.
    engine.stopNote(38, 'snare');
    await new Promise((r) => setTimeout(r, 60));
    expect(harness.sources[1].stopped).toBe(false);

    // Only a hard stop (engine teardown / panic) cuts every ringing hit.
    engine.stopAll();
    // A hard stop uses the engine's quick release (100 ms), still a short fade
    // rather than a click.
    await new Promise((r) => setTimeout(r, 140));
    expect(harness.sources[1].stopped).toBe(true);
    expect(engine.getActiveVoiceCount()).toBe(0);
  });

  it('cancels a pending voice when released while its sample is still loading (zero ghost notes)', async () => {
    const harness = createTestAudioHarness();
    const samples: Record<string, ArrayBuffer> = {
      [getSampleUrl('acoustic-guitar', 64)]: makeSignedSampleWav(0.3, 0.3),
    };
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch(samples, 40),
    });

    const playPromise = engine.playNote(64, 0.8, 'acoustic-guitar', { channel: 'live' });
    // User releases the key before the 40ms fetch finishes
    engine.stopNote(64, 'acoustic-guitar', 'live');
    await playPromise;

    expect(harness.sources.length).toBe(0);
    expect(engine.getActiveVoiceCount()).toBe(0);
  });

  it('deduplicates concurrent fetches for the same sample URL and caches decoded AudioBuffers', async () => {
    const harness = createTestAudioHarness();
    const samples: Record<string, ArrayBuffer> = {
      [getSampleUrl('electric-bass', 36)]: makeSignedSampleWav(0.3, 0.3),
    };
    const fetchFn = createSampleMapFetch(samples, 25);
    const engine = new InstrumentEngine({ contextFactory: () => harness.ctx, fetchFn });

    await Promise.all([
      engine.playNote(36, 0.8, 'electric-bass'),
      engine.playNote(36, 0.7, 'electric-bass'),
    ]);
    await engine.playNote(36, 0.9, 'electric-bass');

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(engine.getActiveVoiceCount()).toBe(3);
  });

  it('throws SampleUnavailableError for unknown IDs, HTTP 404, or corrupt payloads (zero piano or synthetic fallback)', async () => {
    const harness = createTestAudioHarness();
    const corruptUrl = getSampleUrl('church-organ', 60);
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === corruptUrl) {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    const engine = new InstrumentEngine({ contextFactory: () => harness.ctx, fetchFn });

    // Unknown ID must NOT substitute grand-piano
    await expect(engine.playNote(60, 0.8, 'not-a-real-instrument')).rejects.toThrow(SampleUnavailableError);
    expect(fetchFn).not.toHaveBeenCalled();

    // Missing HTTP 404 sample throws cleanly
    await expect(engine.playNote(60, 0.8, 'acoustic-guitar')).rejects.toThrow(SampleUnavailableError);

    // Undecodable corrupt audio throws cleanly (no synthetic fallback)
    await expect(engine.playNote(60, 0.8, 'church-organ')).rejects.toThrow(SampleUnavailableError);
    expect(harness.sources.length).toBe(0);
  });

  it('persists masterVolume configured before first AudioContext creation', async () => {
    const harness = createTestAudioHarness();
    const samples: Record<string, ArrayBuffer> = {
      [getSampleUrl('grand-piano', 60)]: makeSignedSampleWav(0.25, 0.25),
    };
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch(samples),
    });

    engine.setMasterVolume(0.42);
    expect(engine.getMasterVolume()).toBeCloseTo(0.42, 4);

    await engine.playNote(60, 0.8, 'grand-piano');
    // gains[0] is the masterGain created in ensureContext()
    expect(harness.gains[0].gain.value).toBeCloseTo(0.42, 4);

    engine.setMasterVolume(0.75);
    expect(harness.gains[0].gain.value).toBeCloseTo(0.75, 4);
  });

  it('falls back cleanly to real WAV PCM decoding when decodeAudioData rejects on a valid .wav sample', async () => {
    const harness = createTestAudioHarness();
    harness.setFailDecodeAudioData(true);
    const kickUrl = getSampleUrl('kick', 36);
    expect(kickUrl.endsWith('.wav')).toBe(true);

    const samples: Record<string, ArrayBuffer> = {
      [kickUrl]: makeSignedSampleWav(0.5, -0.5, 4410),
    };
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch(samples),
    });

    const handle = await engine.playNote(36, 0.8, 'kick');
    expect(handle.instrumentId).toBe('kick');
    expect(harness.sources.length).toBe(1);
    expect(harness.sources[0].buffer?.getChannelData(0)[10]).toBeCloseTo(0.5, 2);
    expect(harness.sources[0].buffer?.getChannelData(1)[10]).toBeCloseTo(-0.5, 2);
  });

  it('keeps every real ensemble under the limiter ceiling instead of clipping at full scale', async () => {
    // Round 7: every voice summed to ~17x full scale into a 2 ms compressor, and
    // the audible result was crackle. The fix is two-part: per-voice headroom so
    // a stack is not absurdly hot, and a soft-knee limiter that is the last thing
    // in the chain. This test reads the compressor the engine ACTUALLY builds and
    // applies its static curve, so tuning one without the other fails here.
    const harness = createTestAudioHarness();
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch({}),
    });
    // Touch the bus so the compressor node is created.
    await engine.playNote(60, 0.5, 'acoustic-guitar', { channel: 'live' }).catch(() => {});
    const limiter = (harness.ctx.createDynamicsCompressor as unknown as { mock: { results: Array<{ value: Record<string, { value: number }> }> } })
      .mock.results[0]?.value;
    expect(limiter, 'engine must build a limiter on the master bus').toBeTruthy();
    const thresholdDb = limiter.threshold.value;
    const kneeDb = limiter.knee.value;
    const ratio = limiter.ratio.value;
    expect(kneeDb).toBeGreaterThan(0);

    // Static transfer of a soft-knee downward compressor (the standard curve).
    const limited = (x: number) => {
      const xDb = 20 * Math.log10(x);
      const over = xDb - thresholdDb;
      if (over <= -kneeDb / 2) return xDb;
      if (over >= kneeDb / 2) return thresholdDb + over / ratio;
      const t = over + kneeDb / 2;
      return xDb + (1 / ratio - 1) * ((t * t) / (2 * kneeDb));
    };
    const peakFs = (x: number) => 10 ** (limited(x) / 20);

    const loudestTrim = Math.max(
      ...['string-ensemble', 'warm-strings', 'grand-piano', 'soft-piano', 'tanpura', 'brass-section'].map(
        (id) => getInstrument(id)?.gainTrim ?? 0,
      ),
    );
    // A real four-part accompaniment at DEFAULT_VOLUMES: strings pad, piano
    // chord, bass and guitar sounding together. Measured at 10.5x full scale
    // before the fix.
    const denseEnsemble = 10.5 * VOICE_NET_GAIN;
    expect(peakFs(denseEnsemble)).toBeLessThan(1);
    // A pathological stack must still be bounded — no >0 dBFS sample can escape.
    const worstCase = loudestTrim * 1.0 * VOICE_NET_GAIN * 12;
    expect(peakFs(worstCase)).toBeLessThan(1);
    // A single loud note must stay clearly audible rather than being squashed.
    const singleLoudNote = 0.85 * 2.4 * VOICE_NET_GAIN;
    expect(peakFs(singleLoudNote)).toBeGreaterThan(0.25);
    // And the limiter should not be doing heavy gain reduction on a normal note:
    // it is a safety net, not the sound.
    expect(limited(singleLoudNote)).toBeGreaterThan(-6);

    engine.stopAll();
  });

  it('renderToAudioData renders genuine stereo samples with exact timing, velocity, release fade, SRC, and clipping prevention', async () => {
    const harness = createTestAudioHarness(44100);
    const guitarUrl = getSampleUrl('acoustic-guitar', 60);
    const pianoUrl = getSampleUrl('grand-piano', 60);
    const kickUrl = getSampleUrl('kick', 36);

    // Distinct PCM signatures so we verify real sample rendering (guitar ≠ piano ≠ kick!)
    const samples: Record<string, ArrayBuffer> = {
      [guitarUrl]: makeSignedSampleWav(0.15, 0.05, 22050, 44100), // 0.5s stereo guitar sample
      [pianoUrl]: makeSignedSampleWav(0.35, -0.2, 22050, 44100),  // 0.5s stereo piano sample
      [kickUrl]: makeSignedSampleWav(0.6, 0.6, 13230, 44100),     // 0.3s drum sample
    };
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch(samples),
    });

    const guitarTrim = getInstrument('acoustic-guitar')!.gainTrim!;
    const rendered = await engine.renderToAudioData(
      [{ midi: 60, velocity: 0.5, startTime: 0.1, duration: 0.15 }],
      'acoustic-guitar',
      0.9,
      44100,
    );

    expect(rendered.channels.length).toBe(2);
    expect(rendered.sampleRate).toBe(44100);
    // Silence before startTime (0.1s = sample 4410)
    expect(rendered.channels[0][1000]).toBe(0);
    // Exact stereo ratio & velocity * gainTrim during hold window [0.1s..0.25s].
    // The render shares the live bus's staging: per-voice headroom, then one
    // master makeup. Assert against that same product, not a loose guess.
    const expectedL = 0.15 * 0.5 * guitarTrim * VOICE_NET_GAIN;
    const expectedR = 0.05 * 0.5 * guitarTrim * VOICE_NET_GAIN;
    expect(rendered.channels[0][6000]).toBeCloseTo(expectedL, 2);
    expect(rendered.channels[1][6000]).toBeCloseTo(expectedR, 2);
    // Smooth release tail decays after hold end (0.25s = sample 11025) and finishes silent
    const midRelease = rendered.channels[0][11025 + Math.round(0.03 * 44100)];
    expect(midRelease).toBeGreaterThan(0);
    expect(midRelease).toBeLessThan(expectedL);
    // The release is the guitar's own damper time (0.35 s), not the old generic
    // 60 ms fade: a real instrument must not stop dead the instant the key lifts.
    const releaseSec = getArticulation('acoustic-guitar').releaseSec;
    expect(releaseSec).toBeGreaterThan(0.2);
    expect(rendered.channels[0][11025 + Math.round(0.02 * 44100)]).toBeGreaterThan(0);
    // It does end: past hold + release the note is silent.
    const silenceIndex = 11025 + Math.round(releaseSec * 44100) + 10;
    expect(rendered.channels[0][silenceIndex] ?? 0).toBe(0);

    // Sample-rate conversion (44100 source -> 48000 target) preserves exact wall-clock timing
    const rendered48k = await engine.renderToAudioData(
      [{ midi: 60, velocity: 0.5, startTime: 0.1, duration: 0.15 }],
      'acoustic-guitar',
      0.5,
      48000,
    );
    expect(rendered48k.sampleRate).toBe(48000);
    expect(rendered48k.channels[0][Math.round(0.05 * 48000)]).toBe(0);
    expect(rendered48k.channels[0][Math.round(0.15 * 48000)]).toBeCloseTo(expectedL, 2);

    // Drum one-shot ignores tiny key-tap duration and lets full real drum decay ring out
    const renderedKick = await engine.renderToAudioData(
      [{ midi: 36, velocity: 0.8, startTime: 0, duration: 0.05 }],
      'kick',
      0.4,
      44100,
    );
    // Still audible at 0.2s even though key-tap duration was 0.05s. Compared
    // against its own expected peak so a gain-staging change cannot make this
    // pass or fail by accident.
    const kickPeak = 0.6 * 0.8 * getInstrument('kick')!.gainTrim! * VOICE_NET_GAIN;
    expect(Math.abs(renderedKick.channels[0][Math.round(0.2 * 44100)])).toBeGreaterThan(kickPeak * 0.1);

    // Polyphonic dense chord clipping prevention: peak stays <= 0.95 (never clips > 1.0)
    const loudMix = await engine.renderEventsToAudioData(
      [
        { midi: 60, velocity: 1, startTime: 0, duration: 0.2, instrumentId: 'grand-piano' },
        { midi: 60, velocity: 1, startTime: 0, duration: 0.2, instrumentId: 'grand-piano' },
        { midi: 60, velocity: 1, startTime: 0, duration: 0.2, instrumentId: 'grand-piano' },
        { midi: 60, velocity: 1, startTime: 0, duration: 0.2, instrumentId: 'acoustic-guitar' },
      ],
      0.3,
      44100,
    );
    let peak = 0;
    for (const ch of loudMix.channels) {
      for (let i = 0; i < ch.length; i++) {
        const a = Math.abs(ch[i]);
        if (a > peak) peak = a;
      }
    }
    expect(peak).toBeGreaterThan(0.85);
    expect(peak).toBeLessThanOrEqual(0.95);

    // Full export round-trip consistency: render -> mixEntries -> encodeWavBytes -> decodeWav
    const mixed = mixEntries([{ data: rendered, start: 0.25, gain: 1 }], 44100, 2);
    const wavBytes = encodeWavBytes(mixed, { bitDepth: 16, channels: 2 });
    const wavBuf = wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength) as ArrayBuffer;
    const decodedExport = decodeWav(wavBuf);
    expect(decodedExport.sampleRate).toBe(44100);
    expect(decodedExport.channels.length).toBe(2);
    // Silence before 0.35s (clip start 0.25 + note start 0.1)
    expect(Math.abs(decodedExport.channels[0][Math.round(0.2 * 44100)])).toBeLessThan(1e-4);
    // Note present at 0.4s
    expect(decodedExport.channels[0][Math.round(0.4 * 44100)]).toBeCloseTo(expectedL, 2);
  });

  it('applies exact playbackRate pitching consistently across live playback and offline render (e.g. Tanpura across keys)', async () => {
    const harness = createTestAudioHarness(44100);
    const tanpuraUrl = getSampleUrl('tanpura', 50); // D3 pitches C#3 sample up by 1 semitone
    const samples: Record<string, ArrayBuffer> = {
      [tanpuraUrl]: makeSignedSampleWav(0.3, 0.3, 22050, 44100),
    };
    const engine = new InstrumentEngine({
      contextFactory: () => harness.ctx,
      fetchFn: createSampleMapFetch(samples),
    });

    await engine.playNote(50, 0.8, 'tanpura');
    expect(harness.sources[0].playbackRate.value).toBeCloseTo(Math.pow(2, 1 / 12), 4);

    const rendered = await engine.renderToAudioData(
      [{ midi: 50, velocity: 0.8, startTime: 0, duration: 0.3 }],
      'tanpura',
      0.5,
      44100,
    );
    expect(rendered.channels[0][4410]).toBeGreaterThan(0.1);
  });
});
