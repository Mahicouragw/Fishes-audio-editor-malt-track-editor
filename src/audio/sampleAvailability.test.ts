import { describe, it, expect } from 'vitest';
import { ALL_INSTRUMENTS, resolveInstrumentSample } from './instruments';
import { SOUNDFONT_SETS } from './soundfontSets';

/**
 * Every instrument must be able to make a sound.
 *
 * The previous test checked only that `resolveInstrumentSample` returns a
 * well-formed URL string, which it does for ANY sampleSet - the URL is just
 * built by concatenation. That is why the mandolin shipped pointing at a set
 * that does not exist in any bank: the test happily produced
 * ".../MusyngKite/mandolin-mp3/C4.mp3", which 404s on the first keypress.
 *
 * This test checks the set name against the real upstream listing instead.
 */
describe('every instrument can actually sound', () => {
  it('uses a soundfont set that exists in its bank', () => {
    const broken: string[] = [];
    for (const inst of ALL_INSTRUMENTS) {
      if (!inst.soundfontBank || !inst.sampleSet) continue;
      const sets = SOUNDFONT_SETS[inst.soundfontBank];
      expect(sets, `unknown bank ${inst.soundfontBank}`).toBeTruthy();
      if (!sets.includes(inst.sampleSet)) {
        broken.push(`${inst.id}: ${inst.soundfontBank}/${inst.sampleSet}`);
      }
    }
    expect(broken, `instruments pointing at a missing soundfont set:\n${broken.join('\n')}`).toEqual([]);
  });

  it('resolves to a URL built from a verified set, for every instrument', () => {
    for (const inst of ALL_INSTRUMENTS) {
      const midi = inst.minMidi ?? 60;
      const resolved = resolveInstrumentSample(inst.id, midi);
      expect(resolved, `${inst.id} resolves no sample at its own low note`).toBeTruthy();
      if (inst.soundfontBank) {
        // The URL must name the instrument's real set, which the test above
        // proved exists.
        expect(resolved!.url).toContain(`/${inst.sampleSet}-mp3/`);
      }
    }
  });

  it('never offers an instrument with no way to be heard', () => {
    // Every instrument must have exactly one sound source: a drum map, a
    // cycle, pitched samples, or a soundfont. An instrument with none is a
    // button that makes silence.
    const silent = ALL_INSTRUMENTS.filter(
      (i) =>
        !i.drumMap &&
        !i.drumCycle &&
        !(i.pitchedSamples && i.pitchedSamples.length > 0) &&
        !i.soundfontBank,
    ).map((i) => i.id);
    expect(silent, `instruments with no sound source: ${silent.join(', ')}`).toEqual([]);
  });
});
