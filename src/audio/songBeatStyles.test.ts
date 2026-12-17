import { describe, expect, it } from 'vitest';
import { STYLES, STYLE_GROUPS, getPattern, type StyleName, type PatternStep } from './arranger';

/**
 * The song beats the player asked to be copied EXACTLY (drums/bass only).
 * The rule that melody is never copied is enforced structurally: every tonal
 * part here must carry chord-tone INDICES (0..3), never anything a tune could
 * hide in. Tempos are best estimates — nothing can be auditioned in CI.
 */

const SONG_BEATS: Array<{ id: StyleName; tempo: number; timeSig: string }> = [
  { id: 'song-taara-velisindi', tempo: 104, timeSig: '4/4' },
  { id: 'song-seetha-kalamlo', tempo: 92, timeSig: '3/4' },
  { id: 'song-yesu-raaju', tempo: 120, timeSig: '4/4' },
  { id: 'song-so-good', tempo: 72, timeSig: '4/4' },
  { id: 'na-tin-tin', tempo: 100, timeSig: '4/4' },
];

function everyStep(id: StyleName): PatternStep[] {
  const steps: PatternStep[] = [];
  for (const section of ['mainA', 'mainB', 'fillA', 'intro1', 'ending1'] as const) {
    steps.push(...getPattern(id, section));
  }
  return steps;
}

describe('song beat styles', () => {
  it('are registered with the song BPM and metre', () => {
    for (const beat of SONG_BEATS) {
      const meta = STYLES.find((s) => s.id === beat.id);
      expect(meta, beat.id).toBeTruthy();
      expect(meta!.tempo, beat.id).toBe(beat.tempo);
      expect(meta!.timeSig, beat.id).toBe(beat.timeSig);
    }
  });

  it('show up in the picker grouping', () => {
    const group = STYLE_GROUPS.find((g) => g.label === 'Song beats');
    expect(group).toBeTruthy();
    for (const beat of SONG_BEATS) expect(group!.ids).toContain(beat.id);
  });

  it('carry no melody: every tonal step is chord tones (indices 0..3), never more', () => {
    for (const beat of SONG_BEATS) {
      for (const step of everyStep(beat.id)) {
        for (const part of [step.piano, step.guitar, step.strings, step.brass, step.bells, step.lead]) {
          for (const tone of part ?? []) {
            expect(tone, `${beat.id} tone ${tone}`).toBeGreaterThanOrEqual(0);
            expect(tone, `${beat.id} tone ${tone}`).toBeLessThanOrEqual(3);
          }
        }
      }
    }
  });

  it('play the waltz as a real 3/4 — twelve sixteenths per bar', () => {
    expect(getPattern('song-seetha-kalamlo', 'mainA')).toHaveLength(12);
    expect(getPattern('song-seetha-kalamlo', 'mainB')).toHaveLength(12);
  });

  it('na-tin-tin really speaks Na Tin Tin and puts bass on one and five', () => {
    const mainA = getPattern('na-tin-tin', 'mainA');
    expect(mainA[0].bass).toBe(0);
    expect(mainA[8].bass).toBe(2);
    expect(mainA[14].tabla).toEqual(['na']);
    expect(mainA[15].tabla).toEqual(['tin']);
    const fill = getPattern('na-tin-tin', 'fillA');
    expect(fill[12].tabla).toEqual(['na']);
    expect(fill[14].tabla).toEqual(['tin']);
    expect(fill[15].tabla).toEqual(['tin']);
  });

  it('each beat differs between mainA and mainB, and the fills differ too', () => {
    for (const beat of SONG_BEATS) {
      const mainA = getPattern(beat.id, 'mainA');
      const mainB = getPattern(beat.id, 'mainB');
      const fill = getPattern(beat.id, 'fillA');
      expect(JSON.stringify(mainB), beat.id).not.toBe(JSON.stringify(mainA));
      expect(JSON.stringify(fill), beat.id).not.toBe(JSON.stringify(mainA));
    }
  });
});
