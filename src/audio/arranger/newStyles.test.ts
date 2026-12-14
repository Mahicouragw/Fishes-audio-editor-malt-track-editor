import { describe, expect, it } from 'vitest';
import { getPattern, SECTIONS, STYLE_GROUPS, STYLES } from '../arranger';
import { meterById, stepsForMeter } from './meter';

/** The styles added for the cinema / club / odd-metre request. */
const NEW_STYLES = [
  'cinematic-trailer',
  'cinematic-romance',
  'cinematic-chase',
  'strings-ostinato',
  'guitar-anthem',
  'dj-bigroom',
  'dj-techhouse',
  'dj-drill',
  'dance-dappu',
  'odd-5-8',
  'odd-7-8',
  'odd-9-8',
  'odd-3-4',
] as const;

describe('the cinema, club and odd-metre styles', () => {
  it('are all present in the style table', () => {
    const ids = STYLES.map((s) => s.id);
    for (const id of NEW_STYLES) expect(ids).toContain(id);
  });

  it('are all reachable from a picker group, not stranded in the table', () => {
    // A style that exists in the data but sits in no group still shows up
    // (under "More styles"), so this is about being findable, not merely
    // reachable. A player looking for 7/8 should not have to hunt.
    const grouped = new Set(STYLE_GROUPS.flatMap((g) => g.ids));
    for (const id of NEW_STYLES) expect(grouped.has(id)).toBe(true);
  });

  it('every style in the table still has a tempo and a description', () => {
    for (const s of STYLES) {
      expect(s.tempo).toBeGreaterThan(40);
      expect(s.tempo).toBeLessThanOrEqual(200);
      expect(s.description.length).toBeGreaterThan(10);
    }
  });

  it('the odd-metre styles declare the signature their pattern is written in', () => {
    const expected: Record<string, string> = {
      'odd-5-8': '3+2/8',
      'odd-7-8': '2+2+3/8',
      'odd-9-8': '2+2+2+3/8',
      'odd-3-4': '3/4',
    };
    for (const [id, sig] of Object.entries(expected)) {
      const style = STYLES.find((s) => s.id === id)!;
      expect(style.timeSig).toBe(sig);
      // And that signature must be one the engine can actually count.
      expect(meterById(sig).id).toBe(sig);
    }
  });

  it('each odd-metre style writes a bar exactly as long as its signature', () => {
    /*
     * The defect this replaces: every style was sixteen steps and every
     * signature was a label. If a "5/8" style wrote a sixteen-step bar, the
     * bar and the metre would disagree and the extra steps would be dropped
     * (or worse, played into the next bar).
     */
    const cases: Array<[string, number, 4 | 8]> = [
      ['odd-5-8', 3 + 2, 8],
      ['odd-7-8', 2 + 2 + 3, 8],
      ['odd-9-8', 2 + 2 + 2 + 3, 8],
      ['odd-3-4', 3, 4],
    ];
    for (const [id, beats, unit] of cases) {
      const pattern = getPattern(id, 'mainA');
      expect(pattern.length).toBe(stepsForMeter(beats, unit));
    }
  });

  it('puts the first accent of each odd metre on the downbeat', () => {
    for (const id of ['odd-5-8', 'odd-7-8', 'odd-9-8', 'odd-3-4']) {
      const first = getPattern(id, 'mainA')[0];
      const hasSomething = Boolean(
        (first.drums && first.drums.length) ||
        (first.tabla && first.tabla.length) ||
        (first.piano && first.piano.length) ||
        (first.strings && first.strings.length) ||
        (first.guitar && first.guitar.length),
      );
      expect(hasSomething, `${id} has an empty downbeat`).toBe(true);
    }
  });

  it('marks the group boundaries of 7/8 with an accent', () => {
    // 7/8 as 2+2+3 starts at steps 0, 4 and 8. Each of those should carry a
    // stroke, or the metre is being felt as a flat run of sevens.
    const pattern = getPattern('odd-7-8', 'mainA');
    for (const step of [0, 4, 8]) {
      const s = pattern[step];
      expect(Boolean((s.drums && s.drums.length) || (s.tabla && s.tabla.length))).toBe(true);
    }
  });

  it('gives every new style a full set of playable sections', () => {
    // An empty intro or ending would play silence without any error, which is
    // the failure mode that gets noticed last.
    for (const id of NEW_STYLES) {
      for (const section of SECTIONS) {
        const pattern = getPattern(id, section.id);
        expect(Array.isArray(pattern)).toBe(true);
        expect(pattern.length).toBeGreaterThan(0);
      }
      const mainA = getPattern(id, 'mainA');
      const notes = mainA.reduce(
        (n, s) =>
          n +
          (s.drums?.length ?? 0) + (s.tabla?.length ?? 0) + (s.piano?.length ?? 0) +
          (s.strings?.length ?? 0) + (s.guitar?.length ?? 0) + (s.brass?.length ?? 0) +
          (s.bass != null ? 1 : 0),
        0,
      );
      expect(notes, `${id} has a near-empty Main A`).toBeGreaterThan(8);
    }
  });

  it('uses a different instrument family per genre, not the same bed recoloured', () => {
    // The complaint that started this was "everything sounds the same". A
    // cinema style has to have strings in it, a DJ style a four-to-the-floor
    // kick, and a folk dance its drum — checked here rather than assumed.
    const has = (id: string, part: 'strings' | 'guitar' | 'brass' | 'tabla') =>
      getPattern(id, 'mainA').some((s) => (s[part]?.length ?? 0) > 0);

    expect(has('cinematic-trailer', 'strings')).toBe(true);
    expect(has('cinematic-trailer', 'brass')).toBe(true);
    expect(has('cinematic-chase', 'strings')).toBe(true);
    expect(has('dance-dappu', 'tabla')).toBe(true);
    expect(has('guitar-anthem', 'guitar')).toBe(true);

    // Four-on-the-floor: a kick on every quarter of a 4/4 bar.
    for (const id of ['dj-bigroom', 'dj-techhouse']) {
      const drums = getPattern(id, 'mainA').map((s) => s.drums ?? []);
      for (const step of [0, 4, 8, 12]) {
        expect(drums[step], `${id} step ${step}`).toContain('kick');
      }
    }
  });

  it('keeps the melody out of it: no style claims a lead line', () => {
    /*
     * The anti-copy rule is standing: only a groove and a harmony may be
     * borrowed, never a melody or hook. These styles are accompaniment beds —
     * the assertion is that they carry harmony/rhythm parts and the engine's
     * own pattern shape, so nothing here is a tune smuggled in as data.
     */
    const HARMONY_OR_RHYTHM = new Set([
      'drums', 'tabla', 'tanpura', 'bass', 'guitar', 'piano', 'strings',
      'brass', 'bells', 'sleighBells', 'shaker',
    ]);
    for (const id of NEW_STYLES) {
      for (const step of getPattern(id, 'mainA')) {
        for (const key of Object.keys(step)) {
          if (key.endsWith('HoldSteps') || key === 'stringsHigh') continue;
          expect(HARMONY_OR_RHYTHM.has(key), `${id} carries unexpected part "${key}"`).toBe(true);
        }
      }
    }
  });
});
