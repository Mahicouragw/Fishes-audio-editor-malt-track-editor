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

  it('releases the previous chord when the harmony changes instead of stacking it underneath', async () => {
    const { engine } = createHarnessWithAllSamples();
    const accomp = new AccompanimentEngine(engine);
    accomp.setStyle('worship'); // the reported case: sustained strings + soft piano
    accomp.setTempo(120);

    const C = detectChord([48], true)!; // C major
    const F = detectChord([53], true)!; // F major — the chord the user moved to
    const step = { strings: [0, 1, 2], piano: [0, 1, 2], stringsHoldSteps: 12, pianoHoldSteps: 8 };

    const cEvents = accomp.buildStepEvents(step, C, 0);
    const fEvents = accomp.buildStepEvents(step, F, 0);

    const play = async (events: typeof cEvents) => {
      for (const ev of events) {
        await engine.playNote(ev.midi, ev.velocity, ev.instrumentId, {
          channel: 'accompaniment',
          duration: ev.duration,
          releaseSec: ev.releaseSec,
          group: ev.group,
        });
      }
    };

    // Sustained parts are grouped by part, so a restruck part replaces its own
    // previous chord rather than layering a second voicing under it.
    expect(cEvents.every((e) => e.group === undefined || e.group.startsWith('chord-'))).toBe(true);
    expect(new Set(cEvents.map((e) => e.group))).toEqual(new Set(['chord-piano', 'chord-strings']));

    await play(cEvents);
    const chordVoices = cEvents.length;
    expect(engine.getActiveVoiceCount()).toBe(chordVoices);

    // The harmony change also releases every part explicitly, exactly as the
    // transport does when it latches the new chord.
    for (const part of ['strings', 'piano', 'guitar', 'bells', 'brass']) {
      engine.releaseGroup(`chord-${part}`, 'accompaniment');
    }
    await play(fEvents);

    // Measured after the release tail: a releasing voice is still audible while
    // it fades, so counting at note-off would read as a hang. Before the fix
    // this was 12 — both chords stacked under each other forever.
    await new Promise((r) => setTimeout(r, 700));
    const live = engine.getActiveVoiceCount();
    expect(live).toBeLessThanOrEqual(fEvents.length);
    expect(live).toBeLessThan(chordVoices + fEvents.length);

    engine.stopAll();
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

    // Verify genuine instrument IDs. Each style now plays its OWN palette, so a
    // worship style uses the soft piano and warm strings rather than whatever
    // the one global band happened to be — that is what makes styles sound
    // different, not just rhythmically different.
    expect(instrumentsUsed.has('kick')).toBe(true);
    expect(instrumentsUsed.has('fingerstyle-bass')).toBe(true);
    expect(instrumentsUsed.has('soft-piano')).toBe(true);
    expect(instrumentsUsed.has('warm-strings')).toBe(true);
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

    // Must have fetched REAL genuine sample URLs across drums, bass, guitar,
    // piano and brass — resolved through the pop style's own palette.
    expect(requestedUrls.some((u) => u.includes('oramics.github.io/sampled/DRUMS/'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('electric_bass_pick-mp3'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('electric_guitar_clean-mp3'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('bright_acoustic_piano-mp3'))).toBe(true);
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

  it('fixes the piano accompaniment "tong" bug: plays continuous sustained multi-note piano chords across every bar without premature cutoff', async () => {
    // Use realistic 2.5s sustained samples to verify piano chords ring smoothly across beats
    const createLongBuffer = (channels: number, length: number, sr: number): AudioBuffer => {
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
      createBuffer: createLongBuffer,
      createGain: vi.fn(() => ({
        gain: { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), cancelScheduledValues: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createDynamicsCompressor: vi.fn(() => ({
        threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
        connect: vi.fn(), disconnect: vi.fn(),
      })),
      createBufferSource: vi.fn(() => ({
        buffer: null, playbackRate: { value: 1 }, onended: null, start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
      })),
      decodeAudioData: vi.fn(async (buf: ArrayBuffer) => {
        const wav = decodeWav(buf);
        const ab = createLongBuffer(wav.channels.length, wav.length, wav.sampleRate);
        wav.channels.forEach((ch, idx) => ab.getChannelData(idx).set(ch));
        return ab;
      }),
    } as unknown as AudioContext;

    const longWav = makeWavBytes(0.18, 44100 * 2, 44100);
    const fetchFn = vi.fn(async () => new Response(longWav.slice(0), { status: 200 })) as unknown as typeof fetch;
    const engine = new InstrumentEngine({ contextFactory: () => ctx, fetchFn });
    const accomp = new AccompanimentEngine(engine);

    // Verify key-aware C# Minor detection
    const cSharpMinor = detectChord([49], true, { key: 'C#', scale: 'minor' })!;
    expect(cSharpMinor.rootName).toBe('C#');
    expect(cSharpMinor.type).toBe('minor');
    expect(cSharpMinor.name).toBe('C# Minor');

    // Piano-only mix so we verify sustained piano chords exclusively (no drums/strings masking)
    accomp.setStyle('piano-ballad');
    accomp.setSection('mainA');
    accomp.setTempo(72);
    accomp.setVolumes({ drums: 0, bass: 0, guitar: 0, strings: 0, brass: 0, organ: 0, percussion: 0, piano: 0.9 });

    // Beat 1 must trigger a full multi-note sustained chord (not a single 0.8s "tong")
    const step0 = getPattern('piano-ballad', 'mainA')[0];
    const stepEvents = accomp.buildStepEvents(step0, cSharpMinor, 0);
    // piano-ballad plays the concert grand from its own style palette
    const pianoEvents = stepEvents.filter((e) => e.instrumentId === 'concert-piano');
    expect(pianoEvents.length).toBeGreaterThanOrEqual(3);
    for (const ev of pianoEvents) {
      expect(ev.duration).toBeGreaterThanOrEqual(1.15);
      expect(ev.releaseSec).toBeGreaterThanOrEqual(0.2);
    }

    // Render 4 seconds (~1.2 bars at 72 BPM) and verify continuous non-silent sustained energy in every 0.5s window
    const rendered = await accomp.renderToAudioData(4.0, [{ time: 0, chord: cSharpMinor, style: 'piano-ballad', section: 'mainA' }], 44100);
    for (let sec = 0.2; sec < 3.6; sec += 0.5) {
      const idx = Math.floor(sec * 44100);
      expect(Math.abs(rendered.channels[0][idx]), `Expected sustained piano sound at ${sec.toFixed(1)}s (no "tong" dropoff)`).toBeGreaterThan(0.02);
    }
  });

  it('plays authentic 16-beat rhythmic Indian Classical Tabla (Teental) and continuous Tanpura drone', async () => {
    const { engine, requestedUrls } = createHarnessWithAllSamples();
    const accomp = new AccompanimentEngine(engine);
    const cSharpMinor = detectChord([49], true, { key: 'C#', scale: 'minor' })!;

    accomp.setStyle('indian-classical');
    accomp.setSection('mainA');
    accomp.setTempo(90);

    // Every step in the 16-beat Teental bar must produce authentic Tabla rhythmic bols (never a single "tong")
    const pattern = getPattern('indian-classical', 'mainA');
    const tablaMidis = new Set<number>();
    let tablaStepCount = 0;
    for (let s = 0; s < 16; s++) {
      const evs = accomp.buildStepEvents(pattern[s], cSharpMinor, s * 0.16);
      const hits = evs.filter((e) => e.instrumentId === 'tabla');
      if (hits.length > 0) tablaStepCount++;
      for (const h of hits) {
        tablaMidis.add(h.midi);
        // One-shot Tabla strokes must NOT carry an artificial short duration cap
        expect(h.duration).toBeUndefined();
      }
    }
    expect(tablaStepCount).toBe(16);
    expect(tablaMidis.size).toBeGreaterThanOrEqual(6);

    // Offline render pulls real Tabla & Tanpura recordings
    const rendered = await accomp.renderToAudioData(
      2.0,
      [{ time: 0, chord: cSharpMinor, style: 'indian-classical', section: 'mainA' }],
      44100,
    );
    expect(requestedUrls.some((u) => u.includes('tidalcycles/Dirt-Samples/master/tabla2/'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('aditvishnu.github.io/tambura/samples/'))).toBe(true);

    let peak = 0;
    for (let i = 0; i < rendered.length; i++) {
      peak = Math.max(peak, Math.abs(rendered.channels[0][i]));
    }
    expect(peak).toBeGreaterThan(0.1);
    expect(peak).toBeLessThanOrEqual(0.95);
  });
});
