import { describe, expect, it } from 'vitest';
import { getPattern, STYLES, DEFAULT_VOLUMES } from './arranger';
import { STYLE_VOICES } from './accompanimentEngine';
import { getInstrument } from './instruments';

const STRINGS = ['strings-quartet', 'strings-soaring', 'strings-pizzicato'] as const;
const DJ = ['dj-house', 'dj-techno', 'dj-trap', 'dj-lofi'] as const;
const CINEMATIC = ['cinematic-epic', 'cinematic-suspense'] as const;
// The grand anthem names a brass voice of its own, so it belongs in the
// instrument-existence check below.
const ANTHEM = ['telugu-grand-anthem'] as const;
const ALL = [...STRINGS, ...DJ, ...CINEMATIC, ...ANTHEM];

const SECTIONS = ['mainA', 'mainB', 'fill1', 'intro1', 'ending1'] as const;

function fingerprint(style: string) {
  return SECTIONS.map((section) =>
    getPattern(style, section as never)
      .map((step) =>
        [
          (step.drums ?? []).join('+'),
          (step.tabla ?? []).join('+'),
          step.piano?.[0] ?? '-',
          step.bass ?? '-',
          step.bassHoldSteps ?? '-',
          (step.strings ?? []).join('+'),
          step.stringsHoldSteps ?? '-',
          (step.guitar ?? []).join('+'),
          (step.brass ?? []).join('+'),
        ].join(','),
      )
      .join('|'),
  ).join('#');
}

function soundingCount(style: string, section: string) {
  return getPattern(style, section as never).filter(
    (step) =>
      step.drums || step.tabla || step.piano || step.strings || step.guitar || step.brass || step.bass !== undefined || step.tanpura,
  ).length;
}

describe('Strings-led, DJ and big-cinematic styles', () => {
  it('are all registered and listed', () => {
    const ids = STYLES.map((s) => s.id) as string[];
    for (const id of ALL) expect(ids, id).toContain(id);
  });

  it('no two of them share a pattern, and none copies an existing style', () => {
    const signatures = new Map<string, string>();
    for (const style of STYLES) {
      const fp = fingerprint(style.id);
      const previous = signatures.get(fp);
      expect(previous, `${style.id} duplicates ${previous}`).toBeUndefined();
      signatures.set(fp, style.id);
    }
  });

  it('each set is internally distinct — strings differ from strings, DJ from DJ', () => {
    for (const group of [STRINGS, DJ, CINEMATIC] as const) {
      const seen = new Set(group.map((id) => fingerprint(id)));
      expect(seen.size, `a style in ${group[0]}'s group is a copy`).toBe(group.length);
    }
  });

  it('covers the bar with sound in main and fill', () => {
    // Counting EVENTS is the wrong measure for a legato style: "Soaring
    // Strings" deliberately plays two whole-bar holds, which is less than four
    // events but total coverage. Measure how many of the 16 steps are actually
    // sounding instead, so both a busy groove and a sustained pad pass, and a
    // nearly-empty pattern still fails.
    const coverage = (id: string, section: string) => {
      const covered = new Set<number>();
      for (let index = 0; index < 16; index++) {
        const step = getPattern(id, section as never)[index];
        if (!step) continue;
        if (step.drums || step.tabla || step.tanpura || step.sleighBells || step.shaker) covered.add(index);
        if (step.bass !== undefined) {
          for (let k = 0; k < (step.bassHoldSteps ?? 1) && index + k < 16; k++) covered.add(index + k);
        }
        for (const [notes, hold] of [
          [step.piano, step.pianoHoldSteps],
          [step.strings, step.stringsHoldSteps],
          [step.guitar, step.guitarHoldSteps],
          [step.brass, step.brassHoldSteps],
        ] as const) {
          if (!notes?.length) continue;
          for (let k = 0; k < (hold ?? 1) && index + k < 16; k++) covered.add(index + k);
        }
      }
      return covered.size;
    };

    for (const id of ALL) {
      for (const section of ['mainA', 'mainB', 'fill1'] as const) {
        expect(coverage(id, section), `${id}/${section} covers ${coverage(id, section)}/16 steps`)
          .toBeGreaterThanOrEqual(10);
      }
    }
  });

  it('strings styles really are strings-led, and techno/suspense have no backbeat', () => {
    // A "strings" style that never sounds a string is a lie in the picker.
    for (const id of STRINGS) {
      expect(soundingCount(id, 'mainA')).toBeGreaterThan(0);
      expect(getPattern(id, 'mainA').some((step) => (step.strings ?? []).length > 0), id).toBe(true);
    }
    // Techno keeps a straight kick and no snare backbeat; suspense has no kit
    // beyond a distant pulse.
    const techno = getPattern('dj-techno', 'mainA');
    expect(techno.some((step) => (step.drums ?? []).includes('kick'))).toBe(true);
    expect(techno.filter((step) => (step.drums ?? []).includes('snare')).length).toBe(0);
    const suspense = getPattern('cinematic-suspense', 'mainA');
    expect(suspense.filter((step) => (step.drums ?? []).includes('snare')).length).toBe(0);
  });

  it('trap really is half-time — one snare per bar', () => {
    const trap = getPattern('dj-trap', 'mainA');
    const snares = trap.filter((step) => (step.drums ?? []).includes('snare')).length;
    expect(snares).toBe(1);
  });

  it('every instrument these styles name actually exists', () => {
    // A voice entry is not always an instrument id: `brassVoicing` is a
    // setting ('piano' | 'section'), and checking it as an instrument would
    // fail for a perfectly valid style. Only the instrument fields are looked
    // up, so adding another non-instrument setting cannot silently weaken (or
    // wrongly break) this test.
    const INSTRUMENT_PARTS = new Set(['piano', 'guitar', 'bass', 'strings', 'drums', 'brass']);
    for (const id of ALL) {
      const voice: Record<string, unknown> = STYLE_VOICES[id] ?? {};
      for (const [part, instrumentId] of Object.entries(voice)) {
        if (!INSTRUMENT_PARTS.has(part)) continue;
        expect(typeof instrumentId, `${id}.${part} should be an id`).toBe('string');
        expect(getInstrument(String(instrumentId)), `${id}.${part} -> ${String(instrumentId)}`).toBeDefined();
      }
    }
  });

  it('pizzicato is detached — notes stay short instead of ringing', () => {
    // The whole point of the style is the pluck. A long hold would make it a
    // pad with a misleading name.
    const pattern = getPattern('strings-pizzicato', 'mainA');
    const holds = pattern.flatMap((step) => (step.strings ? [step.stringsHoldSteps ?? 0] : []));
    expect(holds.length).toBeGreaterThan(4);
    for (const hold of holds) expect(hold).toBeLessThanOrEqual(2);
  });
});
