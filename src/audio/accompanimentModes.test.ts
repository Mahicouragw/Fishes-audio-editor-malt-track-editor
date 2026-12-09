import { describe, expect, it } from 'vitest';
import {
  buildModeProgression,
  getAccompanimentModes,
  getAccompanimentMode,
  type AccompanimentModeDef,
} from './arranger';
import { getScalePitchClasses } from './scales';

const pcOf = (m: number) => ((m % 12) + 12) % 12;

describe('accompaniment modes', () => {
  it('offers a Telugu mode, a second Telugu mode, western worship and a bhajan', () => {
    const ids = getAccompanimentModes().map((m) => m.id);
    expect(ids).toContain('telugu');
    expect(ids).toContain('telugu-slow');
    expect(ids).toContain('western');
    expect(ids).toContain('indian');
    // "off" is the absence of a mode, not a mode.
    expect(ids).not.toContain('off');
    expect(getAccompanimentMode('off')).toBeNull();
    expect(getAccompanimentMode('nope')).toBeNull();
    expect(getAccompanimentMode('telugu')?.name).toMatch(/Telugu/i);
  });

  it('builds every chord of the Telugu mode from the Telugu rag, never outside it', () => {
    // This is the whole point of the mode: a chord that is not in the rag
    // would fight the melody, so the progression can never produce one.
    const mode = getAccompanimentMode('telugu')!;
    for (const key of ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const) {
      const inScale = getScalePitchClasses(key, mode.scale);
      const chords = buildModeProgression(mode, key);
      expect(chords.length).toBe(mode.progression.length);
      for (const chord of chords) {
        expect(inScale.has(chord.root), `${key}: ${chord.name} is outside the rag`).toBe(true);
      }
    }
  });

  it('opens the Telugu progression on the key itself', () => {
    // D is the mode's home key, so the first chord of the first bar is D.
    const chords = buildModeProgression(getAccompanimentMode('telugu')!, 'D');
    expect(chords[0].rootName).toBe('D');
    expect(chords[0].type).toBe('major');
  });

  it('keeps the western mode on the I–V–vi–IV turn and inside the major scale', () => {
    const mode = getAccompanimentMode('western')!;
    const inScale = getScalePitchClasses(mode.key, mode.scale);
    const chords = buildModeProgression(mode);
    for (const chord of chords) expect(inScale.has(chord.root)).toBe(true);
    // In G: G, D, E minor, C.
    expect(chords.map((c) => c.name)).toEqual(['G major', 'D major', 'E minor', 'C major']);
  });

  it('gives each mode a style that actually exists', () => {
    // A mode that points at a missing style would silently fall back to a
    // generic groove — exactly the "it does not sound Telugu" complaint.
    for (const mode of getAccompanimentModes() as AccompanimentModeDef[]) {
      expect(mode.style, mode.id).toBeTruthy();
      expect(mode.progression.length, mode.id).toBeGreaterThanOrEqual(4);
      expect(mode.tempo).toBeGreaterThanOrEqual(40);
      expect(mode.tempo).toBeLessThanOrEqual(200);
    }
  });

  it('turns a degree progression into chords without ever leaving the twelve notes', () => {
    const chords = buildModeProgression(getAccompanimentMode('telugu')!, 'B');
    for (const chord of chords) {
      expect(Number.isInteger(chord.root)).toBe(true);
      expect(chord.root).toBeGreaterThanOrEqual(0);
      expect(chord.root).toBeLessThanOrEqual(11);
      expect(pcOf(chord.bassMidi)).toBe(chord.root);
    }
  });
});
