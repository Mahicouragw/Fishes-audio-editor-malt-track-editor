import { describe, expect, it, vi } from 'vitest';
import { getPattern, STYLES } from './arranger';
import { AccompanimentEngine } from './accompanimentEngine';
import { InstrumentEngine } from './instrumentEngine';

const TELUGU = ['telugu-worship', 'telugu-dholak', 'telugu-tabla', 'telugu-pop', 'english-worship'] as const;

/** A rhythm+harmony fingerprint of a whole style, intro included. */
function signature(style: string) {
  return (['mainA', 'mainB', 'fill', 'intro1', 'ending1'] as const)
    .map((section) =>
      getPattern(style, section as never)
        .map((step) =>
          [
            (step.drums ?? []).join('+'),
            (step.tabla ?? []).join('+'),
            step.piano?.[0] ?? '-',
            step.bass ?? '-',
            (step.strings ?? []).length ? 's' : '-',
            (step.tanpura ?? []).length ? 't' : '-',
            (step.guitar ?? []).length ? 'g' : '-',
          ].join(','),
        )
        .join('|'),
    )
    .join('#');
}

describe('Telugu Christian and English worship styles', () => {
  it('are listed in the style picker', () => {
    const ids = STYLES.map((s) => s.id);
    for (const id of TELUGU) expect(ids).toContain(id);
  });

  it('each has its own rhythm — no two styles are the same pattern', () => {
    const signatures = TELUGU.map((id) => signature(id));
    expect(new Set(signatures).size).toBe(TELUGU.length);
    // And none is a copy of the styles they could most easily be confused with.
    for (const other of ['worship', 'contemporary-worship', 'bollywood', 'indian-keherwa', 'pop']) {
      expect(signatures).not.toContain(signature(other));
    }
  });

  it('plays real musical content through main and fill, not empty patterns', () => {
    const sounding = (id: string, section: string) =>
      getPattern(id, section as never).filter(
        (step) =>
          step.drums || step.tabla || step.piano || step.strings || step.guitar || step.bass !== undefined || step.tanpura,
      ).length;

    for (const id of TELUGU) {
      // An ending is deliberately one final chord and a break is deliberately
      // empty, so those are excluded. Everything a song actually runs on must
      // be busy enough to sound like a band playing.
      for (const section of ['mainA', 'mainB', 'fill1'] as const) {
        expect(sounding(id, section), `${id}/${section}`).toBeGreaterThanOrEqual(4);
      }
      // An intro must establish the harmony — at least two events.
      expect(sounding(id, 'intro1'), `${id}/intro1`).toBeGreaterThanOrEqual(2);
    }
  });

  it('uses tabla bols that exist, and the dholak is drummed as a dholak', () => {
    const tabla = getPattern('telugu-tabla', 'mainA');
    const bols = tabla.flatMap((step) => step.tabla ?? []);
    expect(bols.length).toBeGreaterThan(4);
    // The dholak style must NOT be a tabla cycle — that is the whole point of
    // having both, and the user asked for the tabla and the band to differ.
    const dholak = getPattern('telugu-dholak', 'mainA');
    expect(dholak.some((step) => (step.tabla ?? []).length > 0)).toBe(false);
    expect(dholak.some((step) => (step.drums ?? []).length > 0)).toBe(true);
  });

  it('warms the drum samples before the first bar so nothing plays late', async () => {
    // The preload used to cover pitched instruments only. The first downbeat of
    // a dholak or kit style then waited for its sample to download — the delay
    // the user explicitly said must not happen.
    const preloadNotes = vi.fn(async () => undefined);
    const fakeEngine = { preloadNotes, playNote: vi.fn(async () => ({ stop: () => {} })) } as unknown as InstrumentEngine;
    const accomp = new AccompanimentEngine(fakeEngine);
    accomp.setStyle('telugu-dholak');
    accomp.setSection('mainA');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (accomp as any).preloadChordSamples({ root: 0, rootName: 'C', type: 'major', name: 'C Major', midiNotes: [60], bassMidi: 48 });
    const warmedIds = preloadNotes.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(warmedIds).toContain('kick');
    expect(warmedIds).toContain('snare');
  });
});
