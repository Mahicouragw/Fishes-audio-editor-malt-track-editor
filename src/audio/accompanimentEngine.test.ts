import { describe, expect, it, vi } from 'vitest';
import { AccompanimentEngine } from './accompanimentEngine';
import { chordTones, detectChord, getPattern } from './arranger';
import { InstrumentEngine } from './instrumentEngine';
import { getInstrument } from './instruments';
import { audioData } from './dsp';
import { decodeWav, encodeWavBytes } from './wav';

function makeWavBytes(value: number, frames = 8820, sampleRate = 44100): ArrayBuffer {
  const ch = new Float32Array(frames).fill(value);
  const bytes = encodeWavBytes(audioData([ch, ch], sampleRate), { bitDepth: 16, channels: 2 });
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function createHarnessWithAllSamples() {
  const createBuffer = (channels: number, length: number, sr: number): AudioBuffer => {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate: sr,
      duration: length / sr,
      getChannelData: (c: number) => data[c],
      copyToChannel: (src: Float32Array, c: number) => data[c].set(src),
    } as unknown as AudioBuffer;
  };

  const ctx = {
    state: 'running' as AudioContextState,
    currentTime: 0,
    sampleRate: 44100,
    destination: {} as AudioNode,
    resume: vi.fn(async () => {}),
    createBuffer,
    createGain: vi.fn(() => ({
      gain: {
        value: 1,
        setTargetAtTime: vi.fn(),
        setValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBufferSource: vi.fn(() => ({
      buffer: null,
      onended: null as (() => void) | null,
      start: vi.fn(),
      stop: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    decodeAudioData: vi.fn(async (buf: ArrayBuffer) => {
      const wav = decodeWav(buf);
      const ab = createBuffer(wav.channels.length, wav.length, wav.sampleRate);
      wav.channels.forEach((ch, idx) => ab.getChannelData(idx).set(ch));
      return ab;
    }),
  } as unknown as AudioContext;

  const requestedUrls: string[] = [];
  const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    // Distinct non-zero real WAV sample payload per instrument family
    const amplitude = url.includes('oramics.github.io') ? 0.45 : 0.14;
    return new Response(makeWavBytes(amplitude), {
      status: 200,
      headers: { 'Content-Type': 'audio/wav' },
    });
  }) as unknown as typeof fetch;

  const engine = new InstrumentEngine({ contextFactory: () => ctx, fetchFn });
  return { engine, requestedUrls };
}

describe('Arranger & AccompanimentEngine (genuine sampled accompaniment)', () => {
  it('builds ascending chord voicings without octave-wrap duplication and keeps mainA unmutated by intro', () => {
    const cMaj = detectChord([48], true)!;
    const tones = chordTones(cMaj);
    expect(tones.piano[0]).toBeLessThan(tones.piano[1]);
    expect(tones.piano[1]).toBeLessThan(tones.piano[2]);
    expect(tones.piano[2]).toBeLessThan(tones.piano[3]);
    expect(new Set(tones.piano).size).toBe(4);

    // Pop intro sets brass on step 0 — pop mainA step 0 must NOT be mutated to have brass
    const popMainA = getPattern('pop', 'mainA');
    const popIntro = getPattern('pop', 'intro1');
    expect(popIntro[0].brass).toEqual([0]);
    expect(popMainA[0].brass).toBeUndefined();
  });

  it('plays genuine drums, bass, guitar, piano, strings, brass, and woodblock metronome on isolated channels without stopping live melody', async () => {
    const { engine } = createHarnessWithAllSamples();
    const playSpy = vi.spyOn(engine, 'playNote');
    const accomp = new AccompanimentEngine(engine);

    // Start a live right-hand melody note on C4 (MIDI 60)
    await engine.playNote(60, 0.85, 'grand-piano', { channel: 'live' });
    expect(engine.getActiveVoiceCount()).toBe(1);

    const chord = detectChord([48], true)!; // C Major
    accomp.setStyle('worship');
    accomp.setSection('intro1'); // step 0 triggers kick, bass, piano, AND strings!
    accomp.setTempo(120);
    accomp.setMetronome(true);
    accomp.setChord(chord);
    accomp.start();

    // Wait a tiny tick for initial step 0 async playNote calls to settle
    await new Promise((r) => setTimeout(r, 40));

    const calls = playSpy.mock.calls.filter(([, , , opts]) => opts?.channel !== 'live');
    const instrumentsUsed = new Set(calls.map(([, , id]) => id));

    // Verify genuine instrument IDs (no drum-* invalid IDs, real string-ensemble for strings, woodblock for metronome)
    expect(instrumentsUsed.has('kick')).toBe(true);
    expect(instrumentsUsed.has('electric-bass')).toBe(true);
    expect(instrumentsUsed.has('grand-piano')).toBe(true);
    expect(instrumentsUsed.has('string-ensemble')).toBe(true);
    expect(instrumentsUsed.has('woodblock')).toBe(true);
    for (const id of instrumentsUsed) {
      expect(getInstrument(id), `Accompaniment used invalid instrument ID "${id}"`).toBeDefined();
    }

    // Verify every accompaniment call is scoped to 'accompaniment' or 'metronome' channel
    for (const [, , , opts] of calls) {
      expect(['accompaniment', 'metronome']).toContain(opts?.channel);
    }

    // Stopping accompaniment must stop accompaniment & metronome WITHOUT stopping the user's live melody voice
    accomp.stop();
    await new Promise((r) => setTimeout(r, 130));
    expect(engine.getActiveVoiceCount()).toBe(1);

    engine.stopAll();
    await new Promise((r) => setTimeout(r, 130));
    expect(engine.getActiveVoiceCount()).toBe(0);
  });

  it('renderToAudioData renders genuine sampled accompaniment across chord changes, parts, and volumes without clipping', async () => {
    const { engine, requestedUrls } = createHarnessWithAllSamples();
    const accomp = new AccompanimentEngine(engine);

    const cMaj = detectChord([48], true)!;
    const gMaj = detectChord([55], true)!;
    accomp.setStyle('pop');
    accomp.setSection('intro1'); // exercises kick, snare, hihat, bass, guitar, piano, AND brass!
    accomp.setTempo(120);
    accomp.setAccompanimentVolume(0.9);

    const rendered = await accomp.renderToAudioData(
      2.0,
      [
        { time: 0, chord: cMaj, section: 'intro1', style: 'pop' },
        { time: 1.0, chord: gMaj, section: 'mainA', style: 'pop' },
      ],
      44100,
    );

    expect(rendered.channels.length).toBe(2);
    expect(rendered.sampleRate).toBe(44100);
    expect(rendered.length).toBe(88200);

    // Must have fetched REAL genuine sample URLs across drums, bass, guitar, piano, and brass!
    expect(requestedUrls.some((u) => u.includes('oramics.github.io/sampled/DRUMS/'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('electric_bass_finger-mp3'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('acoustic_guitar_steel-mp3'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('acoustic_grand_piano-mp3'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('brass_section-mp3'))).toBe(true);

    // Non-silent, non-clipping stereo audio
    let peak = 0;
    for (const ch of rendered.channels) {
      for (let i = 0; i < ch.length; i++) {
        const a = Math.abs(ch[i]);
        if (a > peak) peak = a;
      }
    }
    expect(peak).toBeGreaterThan(0.1);
    expect(peak).toBeLessThanOrEqual(0.95);

    // Setting accompanimentVolume to 0 produces silence
    accomp.setAccompanimentVolume(0);
    const silent = await accomp.renderToAudioData(0.5, [{ time: 0, chord: cMaj }], 44100);
    let silentPeak = 0;
    for (let i = 0; i < silent.length; i++) {
      silentPeak = Math.max(silentPeak, Math.abs(silent.channels[0][i]));
    }
    expect(silentPeak).toBe(0);
  });
});
