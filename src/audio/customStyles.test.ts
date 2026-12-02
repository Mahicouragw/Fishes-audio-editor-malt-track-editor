/**
 * The user's own style slot: a style they author must play through the same
 * sampled engine as the built-ins, survive a save/reload, and never be
 * overwritten by the built-in list.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import type { CustomStyle } from '../types';
import {
  STYLES,
  allStyleOptions,
  buildCustomSections,
  getCustomStyleOptions,
  getPattern,
  isCustomStyleId,
  registerCustomStyles,
} from './arranger';

function makeStyle(overrides: Partial<CustomStyle> = {}): CustomStyle {
  const steps = Array.from({ length: 16 }, () => ({}));
  steps[0] = { drums: ['kick'], bass: 0, bassHoldSteps: 4 };
  steps[4] = { drums: ['snare', 'hihat'] };
  steps[8] = { drums: ['kick'], tabla: ['dha'] };
  steps[12] = { drums: ['snare', 'hihat'], piano: [0, 1, 2], pianoHoldSteps: 4 };
  return {
    id: 'custom:test-1',
    name: 'My Groove',
    description: 'A groove I built',
    tempo: 96,
    timeSig: '4/4',
    steps,
    createdAt: Date.now(),
    ...overrides,
  };
}

beforeEach(() => {
  registerCustomStyles([]);
});

describe('user-authored accompaniment styles', () => {
  it('plays exactly the rhythm the user placed', () => {
    const style = makeStyle();
    registerCustomStyles([style]);
    const pattern = getPattern(style.id, 'mainA');

    expect(pattern).toHaveLength(16);
    expect(pattern[0].drums).toEqual(['kick']);
    expect(pattern[4].drums).toEqual(['snare', 'hihat']);
    expect(pattern[8].tabla).toEqual(['dha']);
    expect(pattern[12].piano).toEqual([0, 1, 2]);
    // Steps the user left empty stay silent.
    expect(pattern[1].drums).toBeUndefined();
    expect(pattern[5].drums).toBeUndefined();
  });

  it('is a first-class style id the engine can resolve', () => {
    const style = makeStyle();
    registerCustomStyles([style]);
    expect(isCustomStyleId(style.id)).toBe(true);
    expect(isCustomStyleId('rock')).toBe(false);
    // An unknown id never throws — it falls back to a playable pattern.
    expect(getPattern('custom:does-not-exist', 'mainA')).toHaveLength(16);
  });

  it('appears in the style list alongside every built-in style', () => {
    const style = makeStyle();
    registerCustomStyles([style]);
    const options = allStyleOptions();
    expect(options.length).toBe(STYLES.length + 1);
    expect(options.map((o) => o.id)).toContain(style.id);
    // Every built-in style is still present and untouched.
    for (const builtIn of STYLES) {
      expect(options.map((o) => o.id)).toContain(builtIn.id);
    }
    expect(getCustomStyleOptions()).toEqual([
      { id: style.id, name: style.name, description: style.description, tempo: style.tempo, timeSig: style.timeSig },
    ]);
  });

  it('pads a short pattern to a full bar so the groove cannot shift', () => {
    const style = makeStyle({ steps: [{ drums: ['kick'] }] });
    registerCustomStyles([style]);
    const pattern = getPattern(style.id, 'mainA');
    expect(pattern).toHaveLength(16);
    expect(pattern[0].drums).toEqual(['kick']);
    expect(pattern[1]).toEqual({});
    expect(pattern[15]).toEqual({});
  });

  it('builds an intro, a fill and an ending from the user groove', () => {
    const style = makeStyle();
    const sections = buildCustomSections(style);
    // The intro holds back to beats 1 and 3 of the user's own groove.
    expect(sections.intro1[0].drums).toEqual(['kick']);
    expect(sections.intro1[8].drums).toEqual(['kick']);
    expect(sections.intro1[4].drums).toBeUndefined();
    // The fill turns the last beat around with a snare + crash.
    expect(sections.fillA[12].drums).toContain('snare');
    expect(sections.fillA[12].drums).toContain('crash');
    // The ending is a single sustained downbeat.
    expect(sections.ending1[0].strings).toEqual([0, 1, 2]);
  });

  it('keeps a user Main B variation when they supply one', () => {
    const variationB = Array.from({ length: 16 }, () => ({}));
    variationB[0] = { drums: ['kick', 'crash'] };
    variationB[2] = { tabla: ['tin'] };
    const style = makeStyle({ variationB });
    registerCustomStyles([style]);

    expect(getPattern(style.id, 'mainB')[0].drums).toEqual(['kick', 'crash']);
    expect(getPattern(style.id, 'mainB')[2].tabla).toEqual(['tin']);
    // Main A is untouched by the variation.
    expect(getPattern(style.id, 'mainA')[2].tabla).toBeUndefined();
  });

  it('falls back to Main A for Main B when the user wrote no variation', () => {
    const style = makeStyle();
    registerCustomStyles([style]);
    expect(getPattern(style.id, 'mainB')).toEqual(getPattern(style.id, 'mainA'));
  });

  it('re-registering replaces the list instead of piling up duplicates', () => {
    const style = makeStyle();
    registerCustomStyles([style]);
    registerCustomStyles([style]);
    expect(getCustomStyleOptions()).toHaveLength(1);
  });

  it('is not confused with a built-in style name', () => {
    // A user style that happens to be called "Rock" must not shadow the built-in.
    const style = makeStyle({ name: 'Rock' });
    registerCustomStyles([style]);
    expect(getPattern('rock', 'mainA')).not.toEqual(getPattern(style.id, 'mainA'));
  });

  it('ignores malformed records instead of breaking the arranger', () => {
    registerCustomStyles([
      { id: '', name: 'bad', description: '', tempo: 90, timeSig: '4/4', steps: [], createdAt: 0 },
      // @ts-expect-error deliberately malformed
      { id: 'custom:bad', name: 'bad', steps: null },
    ]);
    expect(getCustomStyleOptions()).toHaveLength(0);
    // The built-in arranger still works.
    expect(getPattern('rock', 'mainA')).toHaveLength(16);
  });

  it('every user style is playable in every section', () => {
    const style = makeStyle();
    registerCustomStyles([style]);
    for (const section of ['intro1', 'mainA', 'mainB', 'fillA', 'break', 'ending1'] as const) {
      const pattern = getPattern(style.id, section);
      expect(Array.isArray(pattern)).toBe(true);
      expect(pattern.length).toBe(16);
    }
  });
});
