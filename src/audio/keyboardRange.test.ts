import { describe, expect, it } from 'vitest';
import {
  KEYBOARD_CEILING_MIDI,
  KEYBOARD_FLOOR_MIDI,
  MAX_VISIBLE_OCTAVES,
  isResynthesized,
  midiForOctaveStart,
  rangeLabel,
  resolveKeyboardRange,
} from './keyboardRange';
import { getKeyboardNotes, resolveInstrumentSample } from './instruments';

/**
 * The keyboard range rules.
 *
 * These pin the decisions that were argued over rather than guessed:
 *   * C3-C6 by default, which is three octaves;
 *   * never a silent C8 — MIDI 96 (C7) is the ceiling because no bank has 108;
 *   * extend DOWNWARD, since the low register is what was missing.
 */
describe('keyboard range', () => {
  it('gives C3–C6 for the default three octaves', () => {
    const range = resolveKeyboardRange(3, 3);
    expect(range.startMidi).toBe(48); // C3
    expect(range.endMidi).toBe(84); // C6
    expect(rangeLabel(range)).toBe('C3–C6');
    expect(range.clampedAtCeiling).toBe(false);
  });

  it('never draws a key above C7, because no sample exists there', () => {
    // C8 is MIDI 108. A key at 108 looks real and plays nothing, so it must
    // never be reachable through the normal range controls.
    const range = resolveKeyboardRange(4, 5);
    expect(range.endMidi).toBeLessThanOrEqual(KEYBOARD_CEILING_MIDI);
    for (let start = 0; start <= 8; start += 1) {
      for (let count = 1; count <= MAX_VISIBLE_OCTAVES; count += 1) {
        const r = resolveKeyboardRange(start, count);
        expect(r.endMidi, `start ${start}, ${count} octaves`).toBeLessThanOrEqual(
          KEYBOARD_CEILING_MIDI,
        );
        expect(r.startMidi).toBeGreaterThanOrEqual(KEYBOARD_FLOOR_MIDI);
      }
    }
  });

  it('reports when a request was cut short instead of pretending it fit', () => {
    // C6 plus five octaves would end at C11. The keys cannot exist.
    const range = resolveKeyboardRange(6, 5);
    expect(range.clampedAtCeiling).toBe(true);
    expect(range.endMidi).toBeLessThanOrEqual(KEYBOARD_CEILING_MIDI);
    expect(range.octaves).toBeLessThan(5);
  });

  it('extends downward toward A0', () => {
    // The floor is A0 (21), not C2. Starting at octave 1 is three octaves of
    // bass that were previously unreachable.
    const low = resolveKeyboardRange(1, 3);
    expect(low.startMidi).toBe(24); // C1
    expect(low.endMidi).toBe(60); // C4
    expect(rangeLabel(low)).toBe('C1–C4');

    // Requesting below the floor is clamped, not drawn.
    const tooLow = resolveKeyboardRange(-2, 2);
    expect(tooLow.startMidi).toBeGreaterThanOrEqual(KEYBOARD_FLOOR_MIDI);
  });

  it('grants the span that was asked for once it fits', () => {
    // The old clamps required `7 - start` octaves of headroom, so C2 + 5
    // octaves silently became 4. From C2, C7 is exactly 5 octaves away.
    const five = resolveKeyboardRange(2, 5);
    expect(five.octaves).toBe(5);
    expect(five.clampedAtCeiling).toBe(false);
    expect(five.endMidi).toBe(96);
  });

  it('ignores nonsense input rather than drawing a broken keyboard', () => {
    expect(resolveKeyboardRange(Number.NaN, Number.NaN).octaves).toBeGreaterThanOrEqual(1);
    expect(resolveKeyboardRange(3, 0).octaves).toBe(1);
    // From C3 only four octaves fit under C7, so a request for 99 gets four —
    // the width cap and the ceiling clamp both apply, and the ceiling wins.
    expect(resolveKeyboardRange(3, 99).octaves).toBe(4);
    // From C1 there is room for the full five-octave width.
    expect(resolveKeyboardRange(1, 99).octaves).toBe(MAX_VISIBLE_OCTAVES);
  });

  it('labels resynthesis only outside the sampled range', () => {
    expect(isResynthesized(60)).toBe(false);
    expect(isResynthesized(KEYBOARD_CEILING_MIDI)).toBe(false);
    expect(isResynthesized(KEYBOARD_CEILING_MIDI + 1)).toBe(true);
    expect(isResynthesized(KEYBOARD_FLOOR_MIDI - 1)).toBe(true);
  });

  it('matches the notes the instruments layer renders', () => {
    // The shared module and getKeyboardNotes must agree, or the toolbar shows
    // one range while the keyboard below it draws another.
    const range = resolveKeyboardRange(1, 3);
    const notes = getKeyboardNotes(1, range.octaves);
    expect(notes[0].midi).toBe(range.startMidi);
    expect(notes[notes.length - 1].midi).toBe(range.endMidi - 1);
  });

  it('every key it can draw is playable on the instruments that matter', () => {
    // A key that resolves to no sample is a silent key. Piano has the widest
    // coverage, so check the whole drawable span stays inside it.
    const range = resolveKeyboardRange(1, 5);
    for (let midi = range.startMidi; midi < range.endMidi; midi += 1) {
      expect(resolveInstrumentSample('grand-piano', midi), `piano silent at ${midi}`).toBeTruthy();
    }
  });

  it('starts octave numbers where MIDI does', () => {
    expect(midiForOctaveStart(4)).toBe(60); // C4
    expect(midiForOctaveStart(0)).toBe(12);
    expect(midiForOctaveStart(1)).toBe(24);
  });
});
