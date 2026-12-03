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

  it('offers a DJ / club style family that is rhythmically its own', () => {
    const club = ['edm', 'hip-hop'] as const;
    for (const id of club) {
      const pattern = getPattern(id, 'mainA');
      expect(pattern.some((s) => (s.drums ?? []).length > 0), `${id} has no beat`).toBe(true);
    }
    // EDM is four-on-the-floor: a kick on every beat of the bar.
    const kicks = getPattern('edm', 'mainA').filter((s) => (s.drums ?? []).includes('kick')).length;
    expect(kicks).toBe(4);
    // Hip-hop is half-time: the snare lands on 2 and 4 only, and the kick is
    // sparse, which is the defining contrast with EDM.
    const snares = getPattern('hip-hop', 'mainA').filter((s) => (s.drums ?? []).includes('snare')).length;
    expect(snares).toBe(2);
    const hipHopKicks = getPattern('hip-hop', 'mainA').filter((s) => (s.drums ?? []).includes('kick')).length;
    expect(hipHopKicks).toBeLessThan(kicks);
  });

  it('adds a rock-anthem, funk and jazz-waltz that each have their own identity', () => {
    // Rock anthem drives guitars on the backbeat and never plays a ride.
    const rock = getPattern('rock-anthem', 'mainA');
    expect(rock.some((s) => (s.guitar ?? []).length > 0)).toBe(true);
    expect(rock.some((s) => (s.drums ?? []).includes('ride'))).toBe(false);
    expect(getPattern('rock', 'mainA')).not.toEqual(rock);

    // Funk is a 16th-note groove: more than half the steps carry a guitar chop.
    const funkChops = getPattern('funk', 'mainA').filter((s) => (s.guitar ?? []).length > 0).length;
    expect(funkChops).toBeGreaterThan(8);

    // Jazz waltz swings on the ride but places it differently from the 4/4 jazz style.
    const waltzRide = getPattern('jazz-waltz', 'mainA').map((s) => (s.drums ?? []).includes('ride'));
    const jazzRide = getPattern('jazz', 'mainA').map((s) => (s.drums ?? []).includes('ride'));
    expect(waltzRide).not.toEqual(jazzRide);
    expect(waltzRide.some(Boolean)).toBe(true);
  });

  it('adds Bollywood and three more tabla taals, each with its own cycle', () => {
    const bollywood = getPattern('bollywood', 'mainA');
    // Filmi groove: tabla carries the rhythm and a string pad is present.
    expect(bollywood.some((s) => (s.tabla ?? []).length > 0)).toBe(true);
    expect(bollywood.some((s) => (s.strings ?? []).length > 0)).toBe(true);

    // Dadra is a 6-beat lilting cycle, so its strokes are sparser than the
    // rolling fast-keherwa, and neither repeats another taal.
    const dadraHits = getPattern('indian-dadra', 'mainA').filter((s) => (s.tabla ?? []).length > 0).length;
    const fastHits = getPattern('indian-kaherva-fast', 'mainA').filter((s) => (s.tabla ?? []).length > 0).length;
    expect(fastHits).toBeGreaterThan(dadraHits);
    // Tilwada's bayan-heavy opening is a full Dha+Ge, unlike Rupak's khali Tin.
    expect(getPattern('indian-tilwada', 'mainA')[0].tabla).toEqual(['dha', 'ge']);
    expect(getPattern('indian-rupak', 'mainA')[0].tabla).toEqual(['tin']);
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
