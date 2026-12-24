import { describe, it, expect } from 'vitest';
import type { ArrangePart } from '../types';
import {
  exactPosition,
  gapBetween,
  transposeNotesByOctaves,
  notesWithOriginalOctaves,
  notesAtDestinationOctave,
  detectLoopPeriod,
  planLoopRepetition,
  buildPasteParts,
  type LoopSourcePart,
} from './midiArrange';

/** Builds a part with MIDI notes at exact positions. */
function part(over: Partial<ArrangePart> & { id: string; at: number }): ArrangePart {
  return {
    instrumentId: 'piano',
    kind: 'chord',
    label: 'C major',
    duration: 2,
    octave: 4,
    notes: [{ midi: 60, at: 0, duration: 2 }],
    ...over,
  } as ArrangePart;
}

/* ----------------------------------------------------------------- Test A */
describe('Test A — a four-chord progression with manually adjusted millisecond gaps repeats with IDENTICAL timing', () => {
  // The musician's own rhythm: every gap hand-placed to the millisecond.
  const progression: LoopSourcePart[] = [
    { id: 'c1', label: 'C major', instrumentId: 'piano', at: 0, duration: 1.1 },
    { id: 'am', label: 'A minor', instrumentId: 'piano', at: 1.237, duration: 1.1 },
    { id: 'f', label: 'F major', instrumentId: 'piano', at: 2.9, duration: 1.1 },
    { id: 'g', label: 'G major', instrumentId: 'piano', at: 4.05, duration: 1.1 },
    { id: 'c2', label: 'C major', instrumentId: 'piano', at: 6.5, duration: 1.1 },
  ];
  const gaps = [
    gapBetween(progression[0], progression[1]),
    gapBetween(progression[1], progression[2]),
    gapBetween(progression[2], progression[3]),
    gapBetween(progression[3], progression[4]),
  ];

  it('the period is measured from the first C to the second C — the musician\'s own loop length', () => {
    const { period, source } = detectLoopPeriod(progression);
    expect(source).toBe('repeat');
    expect(period).toBeCloseTo(6.5, 12);
    // The G→C transition is 2.45 s — NOT "immediately after G".
    expect(period - (progression[3].at - progression[0].at)).toBeCloseTo(2.45, 12);
  });

  it('every repetition keeps every hand-set gap to the millisecond', () => {
    const plan = planLoopRepetition(progression, { startAt: 10, times: 5 });
    expect(plan.placements).toHaveLength(25);
    for (let rep = 0; rep < 5; rep++) {
      const round = plan.placements.filter((p) => p.repetition === rep).sort((a, b) => a.newAt - b.newAt);
      const roundGaps = round.slice(1).map((p, i) => p.newAt - round[i].newAt);
      for (let g = 0; g < gaps.length; g++) {
        expect(roundGaps[g]).toBeCloseTo(gaps[g], 12); // identical rhythm, every round
      }
    }
  });

  it('no cumulative drift over a long loop — positions are computed, not accumulated', () => {
    const plan = planLoopRepetition(progression, { startAt: 0.123456789, times: 50 });
    const first = plan.placements.find((p) => p.sourceId === 'c1' && p.repetition === 49)!;
    expect(first.newAt).toBeCloseTo(0.123456789 + 49 * 6.5, 9);
  });

  it('an explicit manual loop length wins over detection', () => {
    const plan = planLoopRepetition(progression, { startAt: 0, times: 3, manualPeriod: 8.25 });
    expect(plan.periodSource).toBe('manual');
    expect(plan.placements.find((p) => p.sourceId === 'c1' && p.repetition === 2)!.newAt).toBeCloseTo(16.5, 12);
  });
});

/* ----------------------------------------------------------------- Test B */
describe('Test B — copying Piano MIDI into Strings keeps every note\'s exact relative timing', () => {
  const pianoParts: ArrangePart[] = [
    part({ id: 'p1', label: 'C major', at: 0.111, octave: 3 }),
    part({ id: 'p2', label: 'A minor', at: 1.873, octave: 2 }),
    part({ id: 'p3', label: 'F major', at: 3.005, octave: 2 }),
    part({ id: 'p4', label: 'G major', at: 4.444, octave: 2 }),
  ];

  it('the destination receives the SAME event positions — no random offsets, no delays', () => {
    const pasted = buildPasteParts(pianoParts, { pasteAt: 10, mode: 'preserve', destinationOctave: 2 });
    const sourceGaps = pianoParts.slice(1).map((p, i) => p.at - pianoParts[i].at);
    const pastedGaps = pasted.slice(1).map((p, i) => p.at - pasted[i].at);
    // Identical to the nanosecond (float subtraction at a different base can
    // only differ in the last bit — 4e-16 s is not a musical difference).
    for (let i = 0; i < sourceGaps.length; i++) {
      expect(pastedGaps[i]).toBeCloseTo(sourceGaps[i], 9);
    }
    // Every pasted position is exactly pasteAt + the original offset.
    for (let i = 0; i < pasted.length; i++) {
      expect(pasted[i].at).toBe(10 + (pianoParts[i].at - pianoParts[0].at));
    }
    expect(pasted[0].at).toBe(10);
    // Each part's own note offsets and durations survive untouched.
    for (let i = 0; i < pasted.length; i++) {
      expect(pasted[i].notes).toEqual(pianoParts[i].notes);
      expect(pasted[i].duration).toBe(pianoParts[i].duration);
    }
  });
});

/* ----------------------------------------------------------------- Test C */
describe('Test C — Piano Octave 3 material into Strings Octave 2, destination-octave mode', () => {
  const source = part({
    id: 'p1', at: 0, octave: 3,
    notes: [
      { midi: 48, at: 0, duration: 2 },   // C3
      { midi: 52, at: 0, duration: 2 },   // E3
      { midi: 55, at: 0, duration: 2 },   // G3
    ],
  });

  it('transposes the whole chord down one octave — intervals and timing identical', () => {
    const pasted = buildPasteParts([source], { pasteAt: 0, mode: 'destination', destinationOctave: 2 });
    expect(pasted[0].notes.map((n) => n.midi)).toEqual([36, 40, 43]); // C2, E2, G2
    // Intervals preserved: still a major triad (0, +4, +7).
    const m = pasted[0].notes.map((n) => n.midi);
    expect(m[1] - m[0]).toBe(4);
    expect(m[2] - m[0]).toBe(7);
    // Timing identical.
    expect(pasted[0].notes.map((n) => n.at)).toEqual([0, 0, 0]);
    expect(pasted[0].octave).toBe(2);
  });
});

/* ----------------------------------------------------------------- Test D */
describe('Test D — original-octave mode preserves the source octave information', () => {
  const pianoParts: ArrangePart[] = [
    part({ id: 'p1', label: 'C major', at: 0, octave: 3, notes: [{ midi: 48, at: 0, duration: 2 }] }),
    part({ id: 'p2', label: 'A minor', at: 1, octave: 2, notes: [{ midi: 45, at: 0, duration: 2 }] }),
    part({ id: 'p3', label: 'F major', at: 2, octave: 2, notes: [{ midi: 41, at: 0, duration: 2 }] }),
    part({ id: 'p4', label: 'G major', at: 3, octave: 2, notes: [{ midi: 43, at: 0, duration: 2 }] }),
  ];

  it('every chord keeps its OWN octave — C major stays octave 3, the rest octave 2', () => {
    const pasted = buildPasteParts(pianoParts, { pasteAt: 5, mode: 'preserve', destinationOctave: 4 });
    expect(pasted.map((p) => p.octave)).toEqual([3, 2, 2, 2]);
    expect(pasted.map((p) => p.notes[0].midi)).toEqual([48, 45, 41, 43]);
  });
});

/* ----------------------------------------------------------------- Test E */
describe('Test E — copying into Bass and Guitar preserves timing exactly', () => {
  const source: ArrangePart[] = [
    part({ id: 'b1', instrumentId: 'bass', label: 'C', kind: 'note', at: 0.05, duration: 1.9, octave: 1, notes: [{ midi: 24, at: 0, duration: 1.9 }] }),
    part({ id: 'b2', instrumentId: 'bass', label: 'F', kind: 'note', at: 2.6, duration: 1.9, octave: 1, notes: [{ midi: 29, at: 0, duration: 1.9 }] }),
  ];

  it('bass → guitar: same positions, same durations, same note offsets', () => {
    const pasted = buildPasteParts(source, { pasteAt: 3.333, mode: 'preserve', destinationOctave: 3 });
    expect(pasted.map((p) => p.at)).toEqual([3.333, 3.333 + (2.6 - 0.05)]);
    expect(pasted.map((p) => p.duration)).toEqual([1.9, 1.9]);
    expect(pasted.map((p) => p.notes[0])).toEqual(source.map((s) => s.notes![0]));
  });
});

/* ----------------------------------------------------------------- Test F */
describe('Test F — independent progressions never interfere', () => {
  const pianoProgression: ArrangePart[] = [
    part({ id: 'pp1', label: 'C major', at: 0 }),
    part({ id: 'pp2', label: 'A minor', at: 1.5 }),
    part({ id: 'pp3', label: 'F major', at: 3 }),
    part({ id: 'pp4', label: 'G major', at: 4.5 }),
  ];
  const stringsProgression: ArrangePart[] = [
    part({ id: 'sp1', instrumentId: 'strings', label: 'A minor', at: 0.7 }),
    part({ id: 'sp2', instrumentId: 'strings', label: 'F major', at: 2.1 }),
  ];

  it('pasting one progression leaves the other track\'s parts byte-for-byte untouched', () => {
    const before = JSON.stringify(pianoProgression);
    // Copy the strings progression onto the bass track (mode B).
    buildPasteParts(stringsProgression, { pasteAt: 8, mode: 'destination', destinationOctave: 1 });
    expect(JSON.stringify(pianoProgression)).toBe(before);
  });

  it('each track keeps its own timing, octave and identity', () => {
    const pasted = buildPasteParts(stringsProgression, { pasteAt: 8, mode: 'preserve', destinationOctave: 4 });
    // The pasted copies are new objects — the sources are never modified.
    expect(pasted[0].at).not.toBe(stringsProgression[0].at);
    expect(stringsProgression[0].at).toBe(0.7);
    expect(stringsProgression[0].octave).toBe(4);
  });
});

/* ------------------------------------------------------- supporting units */
describe('timing primitives', () => {
  it('exactPosition never rounds a manually placed time', () => {
    expect(exactPosition(1.23456789)).toBe(1.23456789);
    expect(exactPosition(0)).toBe(0);
    expect(exactPosition(-2)).toBe(0);
  });

  it('transposing by octaves keeps note offsets and durations', () => {
    const notes = [{ midi: 60, at: 0.125, duration: 0.75 }, { midi: 64, at: 0.5, duration: 0.25 }];
    const up = transposeNotesByOctaves(notes, 1);
    expect(up).toEqual([{ midi: 72, at: 0.125, duration: 0.75 }, { midi: 76, at: 0.5, duration: 0.25 }]);
    expect(notesWithOriginalOctaves(notes)).toEqual(notes);
    expect(notesWithOriginalOctaves(notes)).not.toBe(notes); // copies, not aliases
  });

  it('destination-octave transposition without a source octave keeps the notes as they are', () => {
    const notes = [{ midi: 60, at: 0, duration: 1 }];
    expect(notesAtDestinationOctave(notes, undefined, 2)).toEqual(notes);
  });
});

/* ------------------------------------------------------------------ *
 * Drum pad repetition — "two times in one bar" + each pad's own speed *
 * ------------------------------------------------------------------ */
import { normalisePadSettings, padPatternDuration, planPadHits } from './midiArrange';

describe('drum pads: times per bar and personal speed, exactly', () => {
  it('"two times in one bar" strikes at the start and the half — exact positions', () => {
    const hits = planPadHits({ at: 0.137, barSeconds: 2.4, hitsPerBar: 2, speed: 1 });
    expect(hits).toHaveLength(2);
    expect(hits[0]).toBe(0.137);                       // exact start
    expect(hits[1] - hits[0]).toBeCloseTo(1.2, 12);    // exactly half a bar later
  });

  it('three hits at 1.5× speed squeeze only this pad — spacing bar / speed / hits', () => {
    const hits = planPadHits({ at: 0, barSeconds: 2.4, hitsPerBar: 3, speed: 1.5 });
    expect(hits).toHaveLength(3);
    expect(hits[1] - hits[0]).toBeCloseTo(2.4 / 1.5 / 3, 12);
    expect(hits[2] - hits[1]).toBeCloseTo(2.4 / 1.5 / 3, 12); // even, zero drift
  });

  it('eight hits across a bar stay evenly spaced with no accumulated drift', () => {
    const hits = planPadHits({ at: 0.5, barSeconds: 3, hitsPerBar: 8, speed: 1 });
    expect(hits).toHaveLength(8);
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i] - hits[i - 1]).toBeCloseTo(3 / 8, 12);
    }
    expect(hits[7]).toBeCloseTo(0.5 + 7 * (3 / 8), 12);
  });

  it('settings are clamped to what can really be played', () => {
    expect(normalisePadSettings({ hitsPerBar: 0, speed: 1 })).toEqual({ hitsPerBar: 1, speed: 1 });
    expect(normalisePadSettings({ hitsPerBar: 99, speed: 99 })).toEqual({ hitsPerBar: 8, speed: 2 });
    expect(normalisePadSettings({ hitsPerBar: 2, speed: 0.01 })).toEqual({ hitsPerBar: 2, speed: 0.5 });
    expect(normalisePadSettings(undefined)).toEqual({ hitsPerBar: 1, speed: 1 });
    expect(planPadHits({ at: -5, barSeconds: 0, hitsPerBar: 1, speed: 1 })[0]).toBe(0);
  });

  it('clip length covers the pad\'s own bar and the hit\'s natural ring-out', () => {
    expect(padPatternDuration({ barSeconds: 2.4, hitsPerBar: 2, speed: 1, hitDurationSeconds: 0.3 })).toBeCloseTo(2.4, 12);
    expect(padPatternDuration({ barSeconds: 2.4, hitsPerBar: 2, speed: 2, hitDurationSeconds: 0.3 })).toBeCloseTo(1.2, 12);
    expect(padPatternDuration({ barSeconds: 2.4, hitsPerBar: 1, speed: 0.5, hitDurationSeconds: 0.3 })).toBeCloseTo(4.8, 12);
    // A long ringing hit after the last strike is never cut off.
    expect(padPatternDuration({ barSeconds: 2, hitsPerBar: 4, speed: 1, hitDurationSeconds: 3 })).toBeCloseTo(1.5 + 3, 12);
  });
});
