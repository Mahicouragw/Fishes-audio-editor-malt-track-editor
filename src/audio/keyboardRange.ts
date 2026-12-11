/**
 * The one definition of which MIDI notes the on-screen keyboard may show.
 *
 * Before this existed, InstrumentStudio and ArrangerKeyboard each carried their
 * own clamp and they disagreed: both floored the start at octave 2, and one
 * also required `7 - start`, so asking for 5 octaves from C2 gave 4. The
 * keyboard the user saw was therefore not always the keyboard they asked for.
 *
 * The rules that matter:
 *
 *  * MIDI 21 (A0) is the floor. It is the lowest note any sample set in the
 *    project can produce, so a key below it would silently do nothing.
 *  * MIDI 96 (C7) is the ceiling. C8 (108) has no sample in any bank and was
 *    never shippable; shipping it meant a key that looked real and was silent.
 *  * Nothing above C7 is shown unless a caller explicitly opts into
 *    resynthesis, and then it must be labelled (see `rangeLabel`).
 */

/** Lowest MIDI note the keyboard will show: A0. */
export const KEYBOARD_FLOOR_MIDI = 21;

/** Highest MIDI note that has a real sample in every bank: C7. */
export const KEYBOARD_CEILING_MIDI = 96;

/** Widest span allowed on screen. Five octaves fit a tablet without scrolling. */
export const MAX_VISIBLE_OCTAVES = 5;

/** Lowest octave number the keyboard can start at (A0 lives in octave 0). */
export const MIN_START_OCTAVE = 0;

/** Highest octave number a range may start at, so a key above C7 cannot appear. */
export const MAX_START_OCTAVE = Math.floor(KEYBOARD_CEILING_MIDI / 12) - 1;

export interface KeyboardRange {
  /** First MIDI note drawn. */
  startMidi: number;
  /** Last MIDI note drawn, inclusive. */
  endMidi: number;
  /** Number of octaves actually granted, which may be fewer than requested. */
  octaves: number;
  /**
   * True when the requested top went past the sampled ceiling and the range
   * was stopped at C7. The UI says so rather than pretending the keys exist.
   */
  clampedAtCeiling: boolean;
}

/** MIDI number of the C at the start of `octave` (C4 = 60). */
export function midiForOctaveStart(octave: number): number {
  return (octave + 1) * 12;
}

/**
 * Work out the keys to draw.
 *
 * `startOctave` is clamped to a start whose C is on or above the floor, and the
 * span is clamped so the top never passes C7 unless `allowResynthesis` is set.
 */
export function resolveKeyboardRange(
  startOctave: number,
  octaveCount: number,
  options: { allowResynthesis?: boolean } = {},
): KeyboardRange {
  const requestedStart = Number.isFinite(startOctave) ? Math.round(startOctave) : 3;
  const ceiling = options.allowResynthesis ? 108 : KEYBOARD_CEILING_MIDI;

  // The start moves up only as far as it must for the floor, and never so high
  // that a whole octave of keys could not fit below the ceiling.
  const minStart = Math.max(MIN_START_OCTAVE, Math.ceil((KEYBOARD_FLOOR_MIDI - 12) / 12));
  const highestUsefulStart = Math.floor((ceiling - 1) / 12) - 1;
  const start = Math.min(Math.max(requestedStart, minStart), highestUsefulStart);
  const startMidi = midiForOctaveStart(start);

  const requestedOctaves = Number.isFinite(octaveCount) ? Math.round(octaveCount) : 2;
  const wanted = Math.min(Math.max(requestedOctaves, 1), MAX_VISIBLE_OCTAVES);

  // One octave below the ceiling may be partial. A range ends on a C, so the
  // reachable span is however many whole octaves fit under the ceiling.
  const maxOctavesHere = Math.max(1, Math.floor((ceiling - startMidi) / 12));
  const granted = Math.min(wanted, maxOctavesHere);

  return {
    startMidi,
    endMidi: startMidi + granted * 12,
    octaves: granted,
    clampedAtCeiling: granted < wanted,
  };
}

/** Human label for a range, e.g. "C3–C6" or "C1–C6 (extended)". */
export function rangeLabel(range: KeyboardRange): string {
  const name = (midi: number) => {
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    return `${names[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
  };
  return `${name(range.startMidi)}–${name(range.endMidi)}`;
}

/**
 * Whether a note needs resynthesis to sound.
 *
 * Used to label a key that is drawn outside the sampled floor/ceiling: the app
 * will stretch the nearest real recording to it, which is an approximation and
 * must not be presented as a recorded note.
 */
export function isResynthesized(midi: number): boolean {
  return midi < KEYBOARD_FLOOR_MIDI || midi > KEYBOARD_CEILING_MIDI;
}
