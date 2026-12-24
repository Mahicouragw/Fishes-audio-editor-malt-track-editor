import { describe, it, expect } from 'vitest';
import {
  scaleCards,
  makeChord,
  spokenChordName,
  spokenNoteName,
  barSeconds,
  arrangeTrackName,
  arrangeInstrumentById,
  previewAriaLabel,
  copyAriaLabel,
  ARRANGE_INSTRUMENTS,
} from './arrangeCards';

const labels = (cards: { label: string }[]) => cards.map((c) => c.label);

describe('scaleCards — only what belongs to the chosen scale', () => {
  it('C# minor starts with C# minor, then C# itself — exactly as requested', () => {
    const cards = scaleCards('C#', 'minor');
    expect(cards[0].label).toBe('C# minor');
    expect(cards[0].kind).toBe('chord');
    expect(cards[1].label).toBe('C#');
    expect(cards[1].kind).toBe('note');
  });

  it('C# minor lists ONLY the chords of C# natural minor', () => {
    const cards = scaleCards('C#', 'minor');
    const chordLabels = labels(cards.filter((c) => c.kind === 'chord'));
    expect(chordLabels).toEqual([
      'C# minor', // i
      'D# diminished', // ii°
      'E major', // III
      'F# minor', // iv
      'G# minor', // v
      'A major', // VI
      'B major', // VII
    ]);
  });

  it('never shows chords from outside the scale', () => {
    const chordLabels = labels(scaleCards('C#', 'minor').filter((c) => c.kind === 'chord'));
    expect(chordLabels).not.toContain('C major');
    expect(chordLabels).not.toContain('D minor');
    expect(chordLabels).not.toContain('F major');
  });

  it('C major lists the diatonic major-scale chords', () => {
    const chordLabels = labels(scaleCards('C', 'major').filter((c) => c.kind === 'chord'));
    expect(chordLabels).toEqual([
      'C major',
      'D minor',
      'E minor',
      'F major',
      'G major',
      'A minor',
      'B diminished',
    ]);
  });

  it('every card has a spoken name for TalkBack (C sharp minor, not C# minor)', () => {
    const cards = scaleCards('C#', 'minor');
    expect(cards[0].spoken).toBe('C sharp minor');
    expect(cards[1].spoken).toBe('C sharp');
    expect(spokenNoteName(1)).toBe('C sharp');
    expect(spokenChordName(makeChord(1, 'minor'))).toBe('C sharp minor');
  });

  it('preview and copy buttons announce the card by name', () => {
    const cards = scaleCards('C#', 'minor');
    expect(previewAriaLabel(cards[0])).toBe('Preview C sharp minor chord');
    expect(copyAriaLabel(cards[0])).toBe('Copy C sharp minor chord');
    expect(previewAriaLabel(cards[1])).toBe('Preview C sharp note');
  });

  it('works for every one of the 12 keys in both scales', () => {
    for (const key of ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const) {
      for (const scale of ['major', 'minor'] as const) {
        const cards = scaleCards(key, scale);
        expect(cards.length).toBe(8); // tonic chord + root note + the 6 remaining scale degrees
        expect(cards[0].kind).toBe('chord');
        expect(cards[1].kind).toBe('note');
      }
    }
  });
});

describe('arrange helpers', () => {
  it('one bar length follows the tempo', () => {
    expect(barSeconds(120)).toBeCloseTo(2, 5);
    expect(barSeconds(60)).toBeCloseTo(4, 5);
    expect(barSeconds(100)).toBeCloseTo(2.4, 5);
  });

  it('each instrument pastes onto its own named track', () => {
    expect(arrangeTrackName(arrangeInstrumentById('tabla'))).toBe('Arrange Tabla');
    expect(arrangeTrackName(arrangeInstrumentById('strings'))).toBe('Arrange Strings');
    expect(arrangeInstrumentById('nope').id).toBe(ARRANGE_INSTRUMENTS[0].id);
  });

  it('offers tabla, drums, strings and the other asked-for instruments', () => {
    const ids = ARRANGE_INSTRUMENTS.map((i) => i.id);
    expect(ids).toContain('tabla');
    expect(ids).toContain('drums');
    expect(ids).toContain('strings');
    expect(ids).toContain('piano');
    expect(ids).toContain('bass');
    expect(ids).toContain('guitar');
  });
});

/* ------------------------------------------------------------------ *
 * Independent octave selection (MASTER PROMPT §3)                    *
 * ------------------------------------------------------------------ */
import {
  OCTAVE_OPTIONS,
  buildCardNoteEvents,
  clampOctave,
  instrumentOctave,
  noteMidiForOctave,
  octaveShiftSemitones,
} from './arrangeCards';
import { chordTones } from './arranger';

describe('octave selection is per instrument and never leaks across', () => {
  it('offers octaves 1 to 8 only', () => {
    expect(OCTAVE_OPTIONS).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(clampOctave(0)).toBe(1);
    expect(clampOctave(9)).toBe(8);
    expect(clampOctave(3.4)).toBe(3);
  });

  it('every melodic instrument has its own default; drums have none', () => {
    expect(arrangeInstrumentById('piano').defaultOctave).toBe(4);
    expect(arrangeInstrumentById('strings').defaultOctave).toBe(4);
    expect(arrangeInstrumentById('bass').defaultOctave).toBe(2);
    expect(arrangeInstrumentById('guitar').defaultOctave).toBe(3);
    expect(arrangeInstrumentById('drums').defaultOctave).toBeNull();
    expect(arrangeInstrumentById('tabla').defaultOctave).toBeNull();
  });

  it('one instrument changing octave never changes another', () => {
    const selected = { piano: 3, bass: 1 };
    expect(instrumentOctave(arrangeInstrumentById('piano'), selected)).toBe(3);
    expect(instrumentOctave(arrangeInstrumentById('bass'), selected)).toBe(1);
    expect(instrumentOctave(arrangeInstrumentById('strings'), selected)).toBe(4); // untouched
    expect(instrumentOctave(arrangeInstrumentById('drums'), selected)).toBeNull();
  });

  it('noteMidiForOctave uses the C4 = 60 convention and stays in piano range', () => {
    expect(noteMidiForOctave(0, 4)).toBe(60);   // C4
    expect(noteMidiForOctave(0, 3)).toBe(48);   // C3
    expect(noteMidiForOctave(0, 2)).toBe(36);   // C2
    expect(noteMidiForOctave(0, 1)).toBe(24);
    expect(noteMidiForOctave(11, 1)).toBe(35);
    expect(noteMidiForOctave(0, 8)).toBe(108);  // clamped to the top of a piano
    expect(noteMidiForOctave(0, 1)).toBeGreaterThanOrEqual(21);
  });

  it('octaveShiftSemitones is whole octaves relative to the instrument default', () => {
    const piano = arrangeInstrumentById('piano');
    expect(octaveShiftSemitones(piano, 4)).toBe(0);
    expect(octaveShiftSemitones(piano, 3)).toBe(-12);
    expect(octaveShiftSemitones(arrangeInstrumentById('bass'), 3)).toBe(12);
    expect(octaveShiftSemitones(arrangeInstrumentById('drums'), 3)).toBe(0);
  });

  it('buildCardNoteEvents writes exact note starts at zero and keeps intervals', () => {
    const cMinor = scaleCards('C', 'minor')[0];
    const events4 = buildCardNoteEvents(cMinor, arrangeInstrumentById('piano'), 4, 2);
    const events2 = buildCardNoteEvents(cMinor, arrangeInstrumentById('piano'), 2, 2);
    expect(events4.length).toBeGreaterThan(0);
    // every chord tone starts together, full duration, exact numbers
    for (const e of events4) {
      expect(e.at).toBe(0);
      expect(e.duration).toBe(2);
    }
    // same intervals, two octaves lower — rhythm untouched
    expect(events2.map((e) => e.midi)).toEqual(events4.map((e) => e.midi - 24));
    const tones = chordTones(cMinor.chord).piano.slice(0, 4).map((m) => m % 12);
    expect(events4.map((e) => e.midi % 12)).toEqual(tones);
  });

  it('a solo note card renders at the chosen octave', () => {
    const cards = scaleCards('C', 'minor');
    const noteCard = cards.find((c) => c.kind === 'note')!;
    const events3 = buildCardNoteEvents(noteCard, arrangeInstrumentById('flute'), 3, 1);
    const events5 = buildCardNoteEvents(noteCard, arrangeInstrumentById('flute'), 5, 1);
    expect(events3).toHaveLength(1);
    expect(events5[0].midi - events3[0].midi).toBe(24);
  });
});
