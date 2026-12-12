import { describe, it, expect } from 'vitest';
import { noteOffset, strumOffset, timingNudge, HUMANIZE_LIMITS } from './humanize';
import { AccompanimentEngine } from './accompanimentEngine';
import { getPattern, detectChord } from './arranger';

const ctx = (part: string, stepIndex = 0) => ({ part, stepIndex });

describe('human timing', () => {
  it('never places a note early, for any part or step', () => {
    // The whole ensemble is nudged forward against one shared clock. A note
    // that starts before its step would read as a mistake, not as feel.
    for (const part of ['guitar', 'piano', 'strings', 'bells', 'drums']) {
      for (let step = 0; step < 64; step++) {
        for (let i = 0; i < 4; i++) {
          expect(noteOffset(part, i, 4, ctx(part, step))).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('stays within a musically small window', () => {
    // Bounded on purpose: past ~20 ms a listener hears "late", not "played".
    for (let step = 0; step < 200; step++) {
      for (let i = 0; i < 4; i++) {
        const total = noteOffset('guitar', i, 4, ctx('guitar', step));
        expect(total).toBeLessThan(0.06);
      }
    }
    expect(HUMANIZE_LIMITS.strumSpreadSec.guitar).toBeLessThan(0.04);
  });

  it('is deterministic, so a render matches playback', () => {
    // Same inputs must give the same offset, every time. If this ever became
    // Math.random(), an exported file would not match what the user heard.
    for (let step = 0; step < 20; step++) {
      const a = noteOffset('piano', 2, 4, ctx('piano', step));
      const b = noteOffset('piano', 2, 4, ctx('piano', step));
      expect(a).toBe(b);
    }
  });

  it('gives every bar a different feel', () => {
    // Bars must not be carbon copies, or the groove machine-guns.
    const barOffsets = new Set<number>();
    for (let step = 0; step < 16; step++) {
      barOffsets.add(Number(timingNudge(ctx('piano', step)).toFixed(6)));
    }
    expect(barOffsets.size).toBeGreaterThan(12);
  });

  it('rolls a chord low to high, one note at a time', () => {
    // A downstroke opens up as it crosses the strings, so each successive note
    // lands later than the one below it.
    const offsets = [0, 1, 2].map((i) => strumOffset('guitar', i, 3, ctx('guitar', 4)));
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBeGreaterThan(offsets[0]);
    expect(offsets[2]).toBeGreaterThan(offsets[1]);
  });

  it('rolls a guitar wider than a string section', () => {
    // A wrist crossing six strings is a much bigger gesture than a section
    // bowing together, so the spread has to differ by part.
    const guitar = strumOffset('guitar', 3, 4, ctx('guitar', 2));
    const strings = strumOffset('strings', 3, 4, ctx('strings', 2));
    expect(guitar).toBeGreaterThan(strings);
  });

  it('leaves single-note parts and bells unrolled', () => {
    // A drum hit or a single piano note has nothing to roll across.
    expect(strumOffset('guitar', 0, 1, ctx('guitar', 0))).toBe(0);
    expect(strumOffset('bells', 1, 3, ctx('bells', 0))).toBe(0);
  });
});

describe('human timing in a real pattern', () => {
  const stubEngine = () => {
    const played: Array<{ midi: number; at?: number }> = [];
    const engine = {
      playNote: async (midi: number, _v: number, _i: string, opts?: { startAt?: number }) => {
        played.push({ midi, at: opts?.startAt });
        return { token: 0, midi, instrumentId: _i, channel: 'accompaniment', stop: () => {} };
      },
      getCurrentTime: () => 10,
      releaseGroup: () => {},
    };
    return { engine: engine as never, played };
  };

  it('rolls the guitar chord in a rock pattern instead of stacking it', () => {
    const { engine } = stubEngine();
    const accomp = new AccompanimentEngine(engine);
    accomp.setStyle('rock-anthem');
    const chord = detectChord([48], true)!;
    const step = getPattern('rock-anthem', 'mainA')[0];
    const events = accomp.buildStepEvents(step, chord, 2, 0);

    const guitar = events.filter((e) => e.startTime > 2 && e.startTime < 2.06);
    expect(guitar.length).toBeGreaterThan(1);
    // Distinct start times: not a single stacked attack.
    const times = new Set(guitar.map((e) => e.startTime.toFixed(5)));
    expect(times.size).toBe(guitar.length);
    // And they ascend in pitch, which is what makes it read as a strum.
    expect(guitar.map((e) => e.midi)).toEqual([...guitar.map((e) => e.midi)].sort((a, b) => a - b));
  });

  it('schedules live notes on the audio clock instead of firing them all at once', async () => {
    // This was the real bug: playback discarded startTime, so the roll existed
    // only in the exported file and never in what the user heard.
    const { engine, played } = stubEngine();
    const accomp = new AccompanimentEngine(engine);
    accomp.setStyle('rock-anthem');
    // Reach the private step player the way the ticker does.
    const step = getPattern('rock-anthem', 'mainA')[0];
    (accomp as unknown as {
      currentChord: unknown;
      playStep: (s: unknown, c: unknown) => void;
    }).currentChord = detectChord([48], true);
    (accomp as unknown as { playStep: (s: unknown, c: unknown) => void }).playStep(
      step,
      detectChord([48], true),
    );

    const scheduled = played.filter((p) => typeof p.at === 'number');
    expect(scheduled.length).toBeGreaterThan(0);
    // Anchored to the audio clock (10 s here), and later than it, never before.
    for (const p of scheduled) {
      expect(p.at).toBeGreaterThanOrEqual(10);
      expect(p.at).toBeLessThan(10.06);
    }
  });
});
