import { describe, it, expect, vi, beforeEach } from 'vitest';
import { audioData } from './dsp';
import { makeChord, renderArrangeCard, renderDrumPadHit, cardFromStoredPart, cardTailSeconds, applyEdgeFades, barSeconds, arrangeInstrumentById } from './arrangeCards';

const renderToAudioData = vi.fn(async (events: Array<{ midi: number }>, _id: string, dur: number, sr: number) => {
  const n = Math.ceil(dur * sr);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  // A real percussive hit: loud for 0.2 s, then silence — the rest of the
  // buffer must be trimmed, and the hit must not click.
  const loud = Math.min(n, Math.ceil(0.2 * sr));
  for (let i = 0; i < loud; i++) { left[i] = 0.4; right[i] = 0.4; }
  return audioData([left, right], sr);
});
const engineRender = vi.fn(async (dur: number, _chords: unknown[], sr: number) => {
  const n = Math.ceil(dur * sr);
  return audioData([new Float32Array(n).fill(0.4), new Float32Array(n).fill(0.4)], sr);
});

vi.mock('./instrumentEngine', () => ({
  instrumentEngine: { renderToAudioData: (...args: unknown[]) => renderToAudioData(...(args as [never, never, never, never])) },
}));

vi.mock('./accompanimentEngine', () => ({
  accompanimentEngine: {
    getVolumes: () => ({ drums: 0.85, bass: 0.9, guitar: 0.75, strings: 0.7, piano: 0.8, brass: 0.7, organ: 0.6, percussion: 0.8, bells: 0.8, sleighBells: 0.7, shaker: 0.55, lead: 0.65 }),
    getSongId: () => null,
    getTempo: () => 100,
    setVolumes: vi.fn(),
    setSong: vi.fn(),
    setTempo: vi.fn(),
    renderToAudioData: (...args: unknown[]) => engineRender(...(args as [never, never, never])),
  },
}));

const stringsInstrument = arrangeInstrumentById('strings');
const pianoInstrument = arrangeInstrumentById('piano');
const drumsInstrument = arrangeInstrumentById('drums');

function cMajorCard() {
  return cardFromStoredPart({ kind: 'chord', rootPc: 0, chordType: 'major' })!;
}

describe('smooth endings — strings stop like real strings, never dead', () => {
  beforeEach(() => vi.clearAllMocks());

  it('strings carry a natural release tail; drums barely need one', () => {
    expect(cardTailSeconds('strings')).toBe(0.8);
    expect(cardTailSeconds('solo')).toBe(0.6);
    expect(cardTailSeconds('piano')).toBe(0.5);
    expect(cardTailSeconds('drums')).toBeLessThan(cardTailSeconds('strings'));
  });

  it('a rendered string card is longer than the bar and fades out to silence — no abrupt stop', async () => {
    const tempo = 100;
    const data = await renderArrangeCard(cMajorCard(), { instrument: stringsInstrument, styleId: 'piano-ballad', tempo });
    const bar = barSeconds(tempo);
    expect(data.length / data.sampleRate).toBeGreaterThan(bar + 0.7); // tail included
    // The last samples are (near) silence — the ending is smooth, not a cliff.
    const ch = data.channels[0];
    expect(Math.abs(ch[ch.length - 1])).toBeLessThan(0.001);
    // …but the middle of the bar is still full level (the fade is at the end only).
    expect(Math.abs(ch[Math.floor(ch.length * 0.4)])).toBeGreaterThan(0.2);
  });

  it('a rendered piano card also ends smoothly', async () => {
    const data = await renderArrangeCard(cMajorCard(), { instrument: pianoInstrument, styleId: 'piano-ballad', tempo: 100 });
    const ch = data.channels[0];
    expect(Math.abs(ch[ch.length - 1])).toBeLessThan(0.001);
  });

  it('applyEdgeFades alone removes a dead stop too', () => {
    const dead = audioData([new Float32Array(44100).fill(0.5)], 44100);
    const faded = applyEdgeFades(dead, 0.8);
    expect(Math.abs(faded.channels[0][faded.length - 1])).toBeLessThan(0.001);
  });

  it('drum hits stay tight (tiny tail) and are trimmed to their natural ring', async () => {
    expect(cardTailSeconds('drums')).toBeLessThanOrEqual(0.05);
    const hit = await renderDrumPadHit('dj-kit', { id: 'kick', name: 'Kick', midi: 36, description: 'Kick drum' });
    expect(hit.length).toBeGreaterThan(0);
    const last = hit.channels[0];
    expect(Math.abs(last[last.length - 1])).toBeLessThan(0.01);
  });

  it('a drum hit renders through the chosen kit with the pad\'s own MIDI note', async () => {
    await renderDrumPadHit('dj-kit', { id: 'snare', name: 'Snare', midi: 38, description: 'Snare drum' });
    expect(renderToAudioData).toHaveBeenCalledTimes(1);
    const [events, kitId] = renderToAudioData.mock.calls[0] as unknown as [Array<{ midi: number }>, string];
    expect(kitId).toBe('dj-kit');
    expect(events[0].midi).toBe(38);
  });
});

describe('cardFromStoredPart — rebuilding parts for "match the piano"', () => {
  it('rebuilds the same chord a stored part was pasted from', () => {
    const card = cardFromStoredPart({ kind: 'chord', rootPc: 2, chordType: 'minor' })!;
    expect(card.label).toBe('D minor');
    expect(card.chord.root).toBe(2);
    expect(card.chord.type).toBe('minor');
  });

  it('rebuilds a root-note part', () => {
    const card = cardFromStoredPart({ kind: 'note', rootPc: 1 })!;
    expect(card.kind).toBe('note');
    expect(card.label).toBe('C#');
  });
});

/* ------------------------------------------------------------------ *
 * Drum pad patterns — "play it two times in one bar" as real audio   *
 * ------------------------------------------------------------------ */
import { renderDrumPadPattern } from './arrangeCards';
import { padsForKitId } from './drumPads';

describe('drum pad pattern renders the exact strikes the musician chose', () => {
  beforeEach(() => vi.clearAllMocks());

  const pad = () => padsForKitId('acoustic-kit')[0]; // Kick

  it('two times in one bar: energy at the start AND exactly at the half', async () => {
    const sr = 44100;
    const barSeconds = 2; // 120 BPM
    const data = await renderDrumPadPattern('acoustic-kit', pad(), { hitsPerBar: 2, speed: 1, barSeconds }, sr);
    expect(data.sampleRate).toBe(sr);
    expect(data.length / sr).toBeGreaterThanOrEqual(2 - 1 / sr); // covers the whole bar
    const ch = data.channels[0];
    const energy = (from: number, to: number) => {
      let sum = 0;
      for (let i = Math.floor(from * sr); i < Math.floor(to * sr); i++) sum += Math.abs(ch[i]);
      return sum;
    };
    expect(energy(0, 0.15)).toBeGreaterThan(1);        // strike one, at 0
    expect(energy(0.9, 1.1)).toBeGreaterThan(1);      // strike two, at exactly 1.0 (the half)
    expect(energy(0.3, 0.8)).toBeLessThan(1);         // clear silence between the strikes
  });

  it('faster pad speed squeezes the strikes together without touching anything else', async () => {
    const sr = 44100;
    const data = await renderDrumPadPattern('acoustic-kit', pad(), { hitsPerBar: 2, speed: 2, barSeconds: 2 }, sr);
    const ch = data.channels[0];
    const energy = (from: number, to: number) => {
      let sum = 0;
      for (let i = Math.floor(from * sr); i < Math.floor(to * sr); i++) sum += Math.abs(ch[i]);
      return sum;
    };
    // 2× speed → strikes at 0 and 0.5, clip only one second long.
    expect(energy(0, 0.1)).toBeGreaterThan(1);
    expect(energy(0.45, 0.6)).toBeGreaterThan(1);
    expect(data.length / sr).toBeLessThan(1.5);
  });
});
