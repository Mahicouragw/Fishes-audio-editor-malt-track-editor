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
