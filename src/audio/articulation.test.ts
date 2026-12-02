/**
 * Instrument articulation: what a real instrument does after the key is struck
 * or released. This is the root cause of "every note ends in a ting" — one
 * generic 80 ms fade was used for a piano, a bowed violin and a drum alike.
 */
import { describe, expect, it, vi } from 'vitest';
import { getArticulation, ALL_INSTRUMENTS, getInstrument } from './instruments';
import { InstrumentEngine } from './instrumentEngine';
import { getSampleUrl } from './instruments';

function harness(bufferSeconds = 2) {
  const sources: any[] = [];
  const gains: any[] = [];
  const ctx: any = {
    state: 'running', currentTime: 0, sampleRate: 44100, destination: {},
    resume: vi.fn(async () => {}),
    createBuffer: (c: number, l: number, sr: number) => ({
      numberOfChannels: c, length: l, sampleRate: sr, duration: l / sr,
      getChannelData: () => new Float32Array(l),
    }),
    createGain: vi.fn(() => {
      const g: any = {
        gain: { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), cancelScheduledValues: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(), disconnect: vi.fn(),
      };
      gains.push(g);
      return g;
    }),
    createDynamicsCompressor: () => ({ threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}, connect: vi.fn(), disconnect: vi.fn() }),
    createBufferSource: vi.fn(() => {
      const s: any = {
        buffer: null, playbackRate: { value: 1 }, loop: false, loopStart: 0, loopEnd: 0,
        onended: null, start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
      };
      sources.push(s);
      return s;
    }),
    decodeAudioData: vi.fn(async () => ({
      numberOfChannels: 2, length: Math.round(44100 * bufferSeconds), sampleRate: 44100,
      duration: bufferSeconds, getChannelData: () => new Float32Array(Math.round(44100 * bufferSeconds)),
    })),
  };
  const engine = new InstrumentEngine({
    contextFactory: () => ctx,
    fetchFn: (async () => new Response(new ArrayBuffer(8), { status: 200 })) as any,
  });
  return { engine, ctx, sources, gains };
}

describe('instrument articulation model', () => {
  it('gives every shipped instrument an articulation (no silent generic default)', () => {
    for (const inst of ALL_INSTRUMENTS) {
      const art = getArticulation(inst.id);
      expect(['natural', 'sustained', 'percussive']).toContain(art.mode);
      expect(art.releaseSec).toBeGreaterThan(0);
    }
  });

  it('classifies instruments the way they physically behave', () => {
    // Struck/plucked bodies ring then damp.
    expect(getArticulation('grand-piano').mode).toBe('natural');
    expect(getArticulation('acoustic-guitar').mode).toBe('natural');
    expect(getArticulation('electric-bass').mode).toBe('natural');
    // Bowed/blown instruments sustain for as long as the key is held.
    expect(getArticulation('solo-violin').mode).toBe('sustained');
    expect(getArticulation('cello').mode).toBe('sustained');
    expect(getArticulation('flute').mode).toBe('sustained');
    expect(getArticulation('choir').mode).toBe('sustained');
    // One-shot percussion has no key release at all.
    expect(getArticulation('tabla').mode).toBe('percussive');
    expect(getArticulation('acoustic-kit').mode).toBe('percussive');
    expect(getArticulation('shaker').mode).toBe('percussive');
  });

  it('gives release times that are musical, not click-length', () => {
    // The bug: every instrument released in ~27 ms, which is a "ting".
    expect(getArticulation('grand-piano').releaseSec).toBeGreaterThanOrEqual(0.3);
    expect(getArticulation('solo-violin').releaseSec).toBeGreaterThanOrEqual(0.4);
    expect(getArticulation('cello').releaseSec).toBeGreaterThanOrEqual(0.4);
    expect(getArticulation('synth-pad').releaseSec).toBeGreaterThanOrEqual(0.6);
  });

  it('falls back sensibly for an unknown instrument instead of hard-cutting', () => {
    const art = getArticulation('some-future-instrument');
    expect(art.releaseSec).toBeGreaterThanOrEqual(0.3);
  });

  it('derives the fallback from the instrument category', () => {
    // Bowed strings sustain; plucked strings (pizzicato) ring instead. Both are
    // physically right, which is the point of per-instrument articulation.
    const bowed = ALL_INSTRUMENTS.filter(
      (i) => i.category === 'strings' && i.id !== 'pizzicato-strings',
    );
    for (const inst of bowed) {
      expect(getArticulation(inst.id).mode, inst.id).toBe('sustained');
    }
    expect(getArticulation('pizzicato-strings').mode).toBe('natural');
    for (const inst of ALL_INSTRUMENTS.filter((i) => i.isPercussive || i.category === 'drums')) {
      expect(getArticulation(inst.id).mode, inst.id).toBe('percussive');
    }
  });
});

describe('live playback honours the articulation', () => {
  it('fades a released piano with its damper time, not a 27 ms click', async () => {
    const h = harness();
    const handle = await h.engine.playNote(60, 0.8, 'grand-piano');
    const gain = h.gains[h.gains.length - 1];
    handle.stop();
    const [, , timeConstant] = gain.gain.setTargetAtTime.mock.calls[0];
    const pianoRelease = getArticulation('grand-piano').releaseSec;
    expect(timeConstant).toBeCloseTo(pianoRelease / 3, 5);
    // The old code used 0.0267 s here.
    expect(timeConstant).toBeGreaterThan(0.1);
  });

  it('loops a bowed string while the key is held so a hold never runs out of sample', async () => {
    const h = harness(2);
    await h.engine.playNote(60, 0.8, 'solo-violin');
    const source = h.sources[0];
    expect(source.loop).toBe(true);
    const art = getArticulation('solo-violin');
    expect(source.loopStart).toBeCloseTo(2 * art.loop!.start, 2);
    expect(source.loopEnd).toBeCloseTo(2 * art.loop!.end, 2);
    expect(source.loopEnd).toBeGreaterThan(source.loopStart);
  });

  it('does not loop a piano or a drum — their natural decay is the instrument', async () => {
    const h = harness(2);
    await h.engine.playNote(60, 0.8, 'grand-piano');
    expect(h.sources[0].loop).toBeFalsy();
    await h.engine.playNote(38, 0.8, 'acoustic-kit');
    expect(h.sources[1].loop).toBeFalsy();
  });

  it('never fades a drum when the key is released', async () => {
    const h = harness(2);
    const handle = await h.engine.playNote(38, 0.8, 'acoustic-kit');
    const gain = h.gains[h.gains.length - 1];
    handle.stop();
    // No gain automation at all: the recorded hit keeps ringing.
    expect(gain.gain.setTargetAtTime).not.toHaveBeenCalled();
    expect(h.sources[0].stop).not.toHaveBeenCalled();
  });

  it('still lets a hard stop cut every voice, including a released one', async () => {
    const h = harness(2);
    await h.engine.playNote(60, 0.8, 'grand-piano');
    expect(h.engine.getActiveVoiceCount()).toBe(1);
    h.engine.stopAll();
    await new Promise((r) => setTimeout(r, 140));
    expect(h.sources[0].stop).toHaveBeenCalled();
    expect(h.engine.getActiveVoiceCount()).toBe(0);
  });

  it('loads a real sample for every instrument the articulation model covers', () => {
    for (const inst of ALL_INSTRUMENTS) {
      for (const midi of [48, 60, 72]) {
        const resolved = getInstrument(inst.id);
        if (!resolved) continue;
        // Just prove the instrument resolves through the shipped sample map.
        expect(getSampleUrl(inst.id, midi)).toBeTruthy();
      }
    }
  });
});
