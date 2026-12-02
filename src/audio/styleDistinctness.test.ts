import { describe, expect, it } from 'vitest';
import { STYLES, getPattern, type Pattern, type StyleName } from './arranger';

/** A comparable fingerprint of a pattern: every part, every step. */
function fingerprint(pattern: Pattern): string {
  return JSON.stringify(
    pattern.map((step) => [
      step.drums ?? [], step.tabla ?? [], step.bass ?? null, step.bassHoldSteps ?? null,
      step.guitar ?? [], step.piano ?? [], step.strings ?? [], step.brass ?? [],
      step.bells ?? [], step.sleighBells ?? false, step.shaker ?? false,
      step.tanpura ?? [],
    ]),
  );
}

/** Rhythmic skeleton only — what the listener actually hears as "the groove". */
function rhythmFingerprint(pattern: Pattern): string {
  return JSON.stringify(
    pattern.map((step) => [step.drums ?? [], step.tabla ?? [], Boolean(step.sleighBells), Boolean(step.shaker)]),
  );
}

describe('every accompaniment style has its own distinct pattern', () => {
  it('no two styles share the same Main A pattern (the root cause of "all styles sound the same")', () => {
    const seen = new Map<string, StyleName>();
    const duplicates: string[] = [];
    for (const style of STYLES) {
      const fp = fingerprint(getPattern(style.id, 'mainA'));
      const previous = seen.get(fp);
      if (previous) duplicates.push(`${previous} and ${style.id}`);
      else seen.set(fp, style.id);
    }
    expect(duplicates).toEqual([]);
    expect(seen.size).toBe(STYLES.length);
  });

  it('no two styles share the same drum groove', () => {
    // Drum-less styles (ballad, ambient, slow worship…) legitimately have no
    // groove; they are kept distinct by their harmony and texture, which the
    // full-pattern test above already enforces. Among styles that DO play
    // drums, no two may share the same groove.
    const hasDrums = (id: StyleName) =>
      getPattern(id, 'mainA').some((step) => (step.drums ?? []).length > 0);
    const seen = new Map<string, StyleName>();
    const duplicates: string[] = [];
    for (const style of STYLES.filter((s) => hasDrums(s.id))) {
      const fp = JSON.stringify(
        getPattern(style.id, 'mainA').map((step) => step.drums ?? []),
      );
      const previous = seen.get(fp);
      if (previous) duplicates.push(`${previous} and ${style.id}`);
      else seen.set(fp, style.id);
    }
    expect(duplicates).toEqual([]);
  });

  it('no two styles share the same tabla taal groove', () => {
    const seen = new Map<string, StyleName>();
    for (const style of STYLES) {
      const pattern = getPattern(style.id, 'mainA');
      if (!pattern.some((s) => (s.tabla ?? []).length > 0)) continue;
      const fp = JSON.stringify(pattern.map((s) => s.tabla ?? []));
      expect(seen.has(fp), `${style.id} repeats ${seen.get(fp)}`).toBe(false);
      seen.set(fp, style.id);
    }
  });

  it('Main A and Main B differ for every style (a variation must vary)', () => {
    for (const style of STYLES) {
      expect(fingerprint(getPattern(style.id, 'mainB')), `${style.id} mainB`).not.toBe(
        fingerprint(getPattern(style.id, 'mainA')),
      );
    }
  });

  it('every style has an intro, a fill and an ending that differ from its main', () => {
    for (const style of STYLES) {
      const main = fingerprint(getPattern(style.id, 'mainA'));
      expect(fingerprint(getPattern(style.id, 'intro1')), `${style.id} intro`).not.toBe(main);
      expect(fingerprint(getPattern(style.id, 'fillA')), `${style.id} fill`).not.toBe(main);
      expect(fingerprint(getPattern(style.id, 'ending1')), `${style.id} ending`).not.toBe(main);
    }
  });

  it('the Indian tabla styles use different taals, not one shared teental', () => {
    const indian = STYLES.filter((s) => s.id.startsWith('indian-')).map((s) => s.id);
    expect(indian.length).toBeGreaterThanOrEqual(4);
    const tabla = new Map<string, StyleName>();
    for (const id of indian) {
      const pattern = getPattern(id as StyleName, 'mainA');
      const fp = JSON.stringify(pattern.map((s) => s.tabla ?? []));
      expect(tabla.has(fp), `${id} repeats another tabla taal`).toBe(false);
      tabla.set(fp, id as StyleName);
      // Every Indian style actually plays tabla strokes.
      expect(pattern.some((s) => (s.tabla ?? []).length > 0), `${id} has no tabla`).toBe(true);
    }
  });

  it('Rupak opens on a khali (Tin) beat, which is what makes it recognisable', () => {
    expect(getPattern('indian-rupak', 'mainA')[0].tabla).toEqual(['tin']);
    // Teental opens with a full Dha+Ge namaskar, not Tin.
    expect(getPattern('indian-classical', 'mainA')[0].tabla).toEqual(['dha', 'ge']);
    // Keherwa opens with a single Dha.
    expect(getPattern('indian-keherwa', 'mainA')[0].tabla).toEqual(['dha']);
  });

  it('each style is played on the instruments its name promises', () => {
    // Rock drives distorted guitars, country strums acoustics, jazz walks a bass.
    expect(getPattern('rock', 'mainA').some((s) => (s.guitar ?? []).length > 0)).toBe(true);
    expect(getPattern('rock', 'mainA').some((s) => (s.drums ?? []).includes('snare'))).toBe(true);
    expect(getPattern('jazz', 'mainA').some((s) => (s.drums ?? []).includes('ride'))).toBe(true);
    expect(getPattern('jazz', 'mainA').filter((s) => s.bass !== undefined).length).toBeGreaterThanOrEqual(4);
    expect(getPattern('country', 'mainA').some((s) => (s.guitar ?? []).length > 0)).toBe(true);
    expect(getPattern('cinematic', 'mainA').some((s) => (s.strings ?? []).length > 0)).toBe(true);
    expect(getPattern('cinematic', 'mainA').some((s) => (s.brass ?? []).length > 0)).toBe(true);
    expect(getPattern('acoustic', 'mainA').some((s) => (s.guitar ?? []).length > 0)).toBe(true);
    expect(getPattern('gospel', 'mainA').some((s) => (s.piano ?? []).length > 0)).toBe(true);
    expect(getPattern('soft-rock', 'mainA').some((s) => (s.strings ?? []).length > 0)).toBe(true);
    expect(getPattern('ballad', 'mainA').some((s) => (s.strings ?? []).length > 0)).toBe(true);
  });

  it('every style is selectable in the UI and has a tempo and description', () => {
    for (const style of STYLES) {
      expect(style.name.length).toBeGreaterThan(0);
      expect(style.description.length).toBeGreaterThan(10);
      expect(style.tempo).toBeGreaterThanOrEqual(40);
      expect(style.tempo).toBeLessThanOrEqual(200);
    }
  });
});
