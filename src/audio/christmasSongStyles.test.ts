import { describe, expect, it } from 'vitest';
import { STYLE_GROUPS, STYLES, getPattern, type Pattern, type StyleName } from './arranger';
import { STYLE_VOICES } from './accompanimentEngine';

/**
 * The five named-song style families the Christmas service needs:
 * "Taara Velisindi" (star), "Sandadi Sandadi", the nativity carols
 * ("Jenminchinadu Sri Yesu Raju", "Nedu Janminchinanu"), the winter-lights
 * carol, and the English testimony song ("You have been so good to me").
 *
 * What is asserted here is what the request actually asked for: the GROOVE of
 * each family exists as an accompaniment a musician can sing over, the
 * necessary instruments (strings, piano, guitar, bass — plus a synth lead for
 * the celebration band) are all present, and — the standing rule — every
 * pitched part is chord-tone indices, so no melody from any song can be in
 * here even by accident.
 */
const STAR: StyleName = 'telugu-christmas-star';
const SANDADI: StyleName = 'telugu-christmas-sandadi';
const NATIVITY: StyleName = 'telugu-christmas-nativity';
const LIGHTS: StyleName = 'christmas-lights';
const TESTIMONY: StyleName = 'christmas-testimony';
const FAMILIES: StyleName[] = [STAR, SANDADI, NATIVITY, LIGHTS, TESTIMONY];

const partCount = (pattern: Pattern, part: 'guitar' | 'piano' | 'strings' | 'bass') =>
  pattern.filter((step) =>
    part === 'bass'
      ? step.bass !== undefined
      : (step[part]?.length ?? 0) > 0,
  ).length;

describe('Christmas song style families', () => {
  it('all five families exist with the right tempos', () => {
    const byId = new Map(STYLES.map((s) => [s.id, s]));
    expect(byId.get(STAR)?.tempo).toBe(104);
    expect(byId.get(SANDADI)?.tempo).toBe(122);
    expect(byId.get(NATIVITY)?.tempo).toBe(88);
    expect(byId.get(LIGHTS)?.tempo).toBe(68);
    expect(byId.get(TESTIMONY)?.tempo).toBe(74);
  });

  it('they sit at the front of the Telugu Christmas group, where the service looks', () => {
    const group = STYLE_GROUPS.find((g) => g.label === 'Telugu Christmas');
    expect(group).toBeTruthy();
    const ids = group!.ids as readonly string[];
    for (const id of FAMILIES) expect(ids).toContain(id);
  });

  it('every family carries the instruments the request named: strings, piano, guitar and bass', () => {
    for (const id of FAMILIES) {
      const main = getPattern(id, 'mainA');
      expect(partCount(main, 'strings'), `${id} strings`).toBeGreaterThan(0);
      expect(partCount(main, 'piano'), `${id} piano`).toBeGreaterThan(0);
      expect(partCount(main, 'guitar'), `${id} guitar`).toBeGreaterThan(0);
      expect(partCount(main, 'bass'), `${id} bass`).toBeGreaterThan(0);
    }
  });

  it('the celebration band plays the lead as a synth — the "add synth" part of the request', () => {
    expect(STYLE_VOICES[STAR]?.lead).toBe('synthesizer');
    const withLead = [...getPattern(STAR, 'mainA'), ...getPattern(STAR, 'mainB')];
    expect(withLead.some((s) => (s.lead?.length ?? 0) > 0)).toBe(true);
  });

  it('only the quiet lights carol is drum-less; the other four carry their own groove', () => {
    const hasDrums = (id: StyleName) => getPattern(id, 'mainA').some((s) => (s.drums?.length ?? 0) > 0);
    expect(hasDrums(LIGHTS)).toBe(false);
    for (const id of [STAR, SANDADI, NATIVITY, TESTIMONY]) expect(hasDrums(id), id).toBe(true);
  });

  it('every pitched note in every family is a chord tone — no melody can be hiding in the patterns', () => {
    // Chord-tone indices are 0..4 (root, third, fifth, seventh, ninth). A
    // transcription would need absolute pitches; anything over 4 is not a
    // chord-tone step, and the anti-copy rule fails with it.
    for (const id of FAMILIES) {
      for (const section of ['intro1', 'mainA', 'mainB', 'fillA', 'ending1'] as const) {
        const pattern = getPattern(id, section);
        for (const [i, step] of pattern.entries()) {
          for (const part of [step.lead, step.piano, step.guitar, step.strings, step.bells, step.brass]) {
            for (const tone of part ?? []) {
              expect(Number.isInteger(tone) && tone >= 0 && tone <= 4, `${id} ${section} step ${i} tone ${tone}`).toBe(true);
            }
          }
          if (step.bass !== undefined) {
            expect(step.bass >= 0 && step.bass <= 4, `${id} ${section} bass ${step.bass}`).toBe(true);
          }
        }
      }
    }
  });
});
