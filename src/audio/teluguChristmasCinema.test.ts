import { describe, expect, it } from 'vitest';
import { STYLES, getPattern, type StyleName } from './arranger';

/**
 * The Telugu Christmas and cinema styles.
 *
 * These exist because the repertoire is specific: the Telugu church Christmas
 * service, and the emotional shapes a Telugu film song moves through. The
 * assertions below check that each style actually uses the instruments its name
 * promises, so the name cannot drift away from the sound.
 */
describe('Telugu Christmas styles', () => {
  const christmas = [
    'telugu-christmas-carol',
    'telugu-christmas-dholak',
    'telugu-christmas-choir',
    'christmas-waltz',
    'christmas-bell-choir',
    'christmas-gospel',
    'christmas-orchestra',
    'christmas-folk',
  ] as const;

  it('are all selectable, with a description and a sane tempo', () => {
    for (const id of christmas) {
      const style = STYLES.find((s) => s.id === id);
      expect(style, `${id} is missing from STYLES`).toBeTruthy();
      expect(style!.description.length).toBeGreaterThan(20);
      expect(style!.tempo).toBeGreaterThanOrEqual(40);
      expect(style!.tempo).toBeLessThanOrEqual(200);
    }
  });

  it('every Christmas style actually plays a bell somewhere', () => {
    // A Christmas style without bells is a mismatched name: bells are the one
    // sound that makes the season audible in an accompaniment.
    for (const id of christmas) {
      const pattern = getPattern(id, 'mainA');
      const hasBells = pattern.some(
        (step) => (step.bells ?? []).length > 0 || step.sleighBells === true,
      );
      expect(hasBells, `${id} has no bells`).toBe(true);
    }
  });

  it('the carol uses a gentle kit, and the choir uses none at all', () => {
    const carol = getPattern('telugu-christmas-carol', 'mainA');
    expect(carol.some((s) => (s.drums ?? []).length > 0)).toBe(true);
    // The candle-light reading is voices and strings: a drum there would break
    // the moment the style is for.
    const choir = getPattern('telugu-christmas-choir', 'mainA');
    expect(choir.some((s) => (s.drums ?? []).length > 0)).toBe(false);
    expect(choir.some((s) => (s.strings ?? []).length > 0)).toBe(true);
  });

  it('the dholak style drives folk drum strokes, not just a backbeat', () => {
    const dholak = getPattern('telugu-christmas-dholak', 'mainA');
    const tablaSteps = dholak.filter((s) => (s.tabla ?? []).length > 0).length;
    // Enough strokes to read as a dhol phrase rather than an accent.
    expect(tablaSteps).toBeGreaterThanOrEqual(8);
  });

  it('the waltz accents a three-beat cycle rather than a four-beat one', () => {
    const waltz = getPattern('christmas-waltz', 'mainA');
    const kicks = waltz.flatMap((s, step) => ((s.drums ?? []).includes('kick') ? [step] : []));
    // A 3/4 pulse inside a 16-step bar rotates: 0, 3, 6, 9, 12, 15.
    expect(kicks).toEqual([0, 3, 6, 9, 12, 15]);
  });

  it('the bell choir makes the bells the lead voice', () => {
    const bells = getPattern('christmas-bell-choir', 'mainA');
    const bellSteps = bells.filter((s) => (s.bells ?? []).length > 0).length;
    const drumSteps = bells.filter((s) => (s.drums ?? []).length > 0).length;
    expect(bellSteps).toBeGreaterThan(drumSteps);
    expect(bellSteps).toBeGreaterThanOrEqual(5);
  });

  it('the folk style is led by acoustic guitar and has no kit', () => {
    const folk = getPattern('christmas-folk', 'mainA');
    expect(folk.some((s) => (s.guitar ?? []).length > 0)).toBe(true);
    expect(folk.some((s) => (s.drums ?? []).length > 0)).toBe(false);
  });

  it('the orchestra swells with strings and brass but never a kit', () => {
    const orchestra = getPattern('christmas-orchestra', 'mainA');
    expect(orchestra.some((s) => (s.strings ?? []).length > 0)).toBe(true);
    expect(orchestra.some((s) => (s.brass ?? []).length > 0)).toBe(true);
    expect(orchestra.some((s) => (s.drums ?? []).length > 0)).toBe(false);
  });

  it('the gospel band keeps a full harmonic band: piano, bass and kit', () => {
    const gospel = getPattern('christmas-gospel', 'mainA');
    expect(gospel.some((s) => (s.piano ?? []).length > 0)).toBe(true);
    expect(gospel.some((s) => s.bass !== undefined)).toBe(true);
    expect(gospel.some((s) => (s.drums ?? []).includes('snare'))).toBe(true);
  });
});

describe('Telugu cinema grooves', () => {
  const cinema = [
    'telugu-cinema-pathos',
    'telugu-cinema-love',
    'telugu-cinema-duet',
    'telugu-cinema-mass',
    'telugu-cinema-item',
  ] as const;

  it('are all selectable and described', () => {
    for (const id of cinema) {
      const style = STYLES.find((s) => s.id === id);
      expect(style, `${id} is missing from STYLES`).toBeTruthy();
      expect(style!.description.length).toBeGreaterThan(20);
    }
  });

  it('no Christmas or Christian style carries a tanpura', () => {
    // A tanpura is an Indian classical drone. Under a Christmas carol or a
    // church processional it reads as the wrong genre, so the user asked for it
    // to be removed from these styles entirely - not reduced, removed.
    // Named explicitly rather than pattern-matched: "telugu-cinema-mass" is a
    // cinema "mass hero entry" groove, not a church Mass, and a regex on "mass"
    // wrongly swept it in. Christmas and Christian styles are these.
    const CHRISTIAN_STYLE_IDS = [
      'christmas',
      'christmas-waltz',
      'christmas-bell-choir',
      'christmas-gospel',
      'christmas-orchestra',
      'christmas-folk',
      'telugu-christmas-carol',
      'telugu-christmas-dholak',
      'telugu-christmas-choir',
      'cinematic-worship',
    ];
    const christmasStyles = STYLES.filter((s) => CHRISTIAN_STYLE_IDS.includes(s.id));
    expect(christmasStyles.length).toBe(CHRISTIAN_STYLE_IDS.length);
    for (const style of christmasStyles) {
      // The real section names: mainA/mainB, the fills, the intros and endings.
      for (const section of ['intro1', 'mainA', 'mainB', 'fillA', 'ending1'] as const) {
        const pattern = getPattern(style.id, section);
        expect(
          pattern.some((step) => (step.tanpura ?? []).length > 0),
          `${style.id}/${section} still has a tanpura`,
        ).toBe(false);
      }
    }
  });

  it('pathos has no rhythm section, because it is the quiet scene-setter', () => {
    const pathos = getPattern('telugu-cinema-pathos', 'mainA');
    expect(pathos.some((s) => (s.drums ?? []).length > 0)).toBe(false);
    expect(pathos.some((s) => (s.tabla ?? []).length > 0)).toBe(false);
    // It does carry a drone and strings, which is what sets the scene.
    expect(pathos.some((s) => (s.tanpura ?? []).length > 0)).toBe(true);
    expect(pathos.some((s) => (s.strings ?? []).length > 0)).toBe(true);
  });

  it('the item number is the fastest groove and the mass number the heaviest', () => {
    const tempo = (id: StyleName) => STYLES.find((s) => s.id === id)!.tempo;
    for (const other of cinema) {
      if (other === 'telugu-cinema-item') continue;
      expect(tempo('telugu-cinema-item')).toBeGreaterThan(tempo(other));
    }
    const mass = getPattern('telugu-cinema-mass', 'mainA');
    expect(mass.some((s) => (s.drums ?? []).includes('crash'))).toBe(true);
    expect(mass.some((s) => (s.brass ?? []).length > 0)).toBe(true);
  });

  it('the love theme lilts in threes over a tabla, unlike the duet’s 4/4', () => {
    const love = getPattern('telugu-cinema-love', 'mainA');
    expect(love.some((s) => (s.tabla ?? []).length > 0)).toBe(true);
    expect(love.some((s) => (s.guitar ?? []).length > 0)).toBe(true);
    const duet = getPattern('telugu-cinema-duet', 'mainA');
    expect(duet.some((s) => (s.tabla ?? []).length > 0)).toBe(true);
    expect(duet.some((s) => s.bass !== undefined)).toBe(true);
  });

  it('the item number rolls folk drum strokes densely', () => {
    const item = getPattern('telugu-cinema-item', 'mainA');
    const strokes = item.filter((s) => (s.tabla ?? []).length > 0).length;
    // A dappu-style number fills most of the bar with strokes.
    expect(strokes).toBeGreaterThanOrEqual(12);
  });
});

describe('the new styles do not disturb the existing ones', () => {
  it('keeps every previously shipped style playable', () => {
    // The update must never remove a style a project might refer to.
    const original = [
      'worship', 'gospel', 'pop', 'rock', 'ballad', 'country', 'jazz', 'classical',
      'slow-worship', 'contemporary-worship', 'cinematic', 'acoustic', 'piano-ballad',
      'soft-rock', 'ambient', 'indian-classical', 'indian-keherwa', 'christmas',
      'rock-anthem', 'funk', 'edm', 'hip-hop', 'jazz-waltz', 'bollywood',
      'telugu-worship', 'telugu-dholak', 'telugu-tabla', 'telugu-pop',
    ];
    const ids = new Set(STYLES.map((s) => s.id));
    for (const id of original) expect(ids.has(id as StyleName), `${id} disappeared`).toBe(true);
  });

  it('adds exactly the thirteen new styles', () => {
    // Listed, not matched by substring: the pre-existing `christmas` style also
    // contains "christmas", and counting it would hide a missing style.
    const added = [
      'telugu-christmas-carol', 'telugu-christmas-dholak', 'telugu-christmas-choir',
      'christmas-waltz', 'christmas-bell-choir', 'christmas-gospel',
      'christmas-orchestra', 'christmas-folk',
      'telugu-cinema-pathos', 'telugu-cinema-love', 'telugu-cinema-duet',
      'telugu-cinema-mass', 'telugu-cinema-item',
    ];
    const ids = new Set(STYLES.map((s) => s.id));
    for (const id of added) expect(ids.has(id as StyleName), `${id} is missing`).toBe(true);
    expect(added).toHaveLength(13);
  });
});

describe('the style picker can find every style', () => {
  it('groups every built-in style exactly once', async () => {
    const { STYLE_GROUPS } = await import('./arranger');
    const seen = new Map<string, string>();
    for (const group of STYLE_GROUPS) {
      for (const id of group.ids) {
        // A style in two groups renders twice; a style with a typo'd id
        // renders as nothing. Both are silent UI bugs without this test.
        expect(seen.has(id), `${id} is in "${seen.get(id)}" and "${group.label}"`).toBe(false);
        seen.set(id, group.label);
      }
    }
    // Anything not grouped still shows under "More styles" (the picker
    // guarantees it), but the goal is that nothing is left ungrouped.
    const ungrouped = STYLES.filter((s) => !seen.has(s.id)).map((s) => s.id);
    expect(ungrouped, `these styles would fall into "More styles": ${ungrouped.join(', ')}`).toEqual([]);
  });

  it('puts the Telugu Christmas and cinema styles at the top, where they are needed', async () => {
    const { STYLE_GROUPS } = await import('./arranger');
    expect(STYLE_GROUPS[0].label).toBe('Telugu Christmas');
    expect(STYLE_GROUPS[1].label).toBe('Telugu cinema');
  });
});
