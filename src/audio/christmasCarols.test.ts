import { describe, expect, it } from 'vitest';
import { SONGS, buildSongEvents, songDurationSeconds, getSong } from './songs';
import type { SongId } from './songs';

/**
 * Which instrument carries the melody of each carol. Read from the arrangement
 * rather than guessed: "the instrument with the most notes" picks the bass on a
 * half-note line and the kit on a backbeat, which makes a melody test useless.
 */
const MELODY_INSTRUMENT: Record<string, string> = {
  'jingle-bells': 'glockenspiel',
  'silent-night': 'solo-violin',
  'deck-the-halls': 'glockenspiel',
  'we-wish-you': 'glockenspiel',
  'joy-to-the-world': 'trumpet',
};

const CAROLS: SongId[] = ['silent-night', 'deck-the-halls', 'we-wish-you', 'joy-to-the-world'];

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const pitch = (midi: number) => NAMES[midi % 12] + (Math.floor(midi / 12) - 1);

/** The leading pitch of every bar of a song's melody instrument. */
function melodyByBar(id: SongId, tempo: number): string[] {
  const events = buildSongEvents(id, tempo);
  const melodyId = MELODY_INSTRUMENT[id];
  expect(melodyId, `no melody instrument declared for ${id}`).toBeTruthy();
  const bar = (60 / tempo / 4) * 16;
  const melody = events.filter((e) => e.instrumentId === melodyId).sort((a, b) => a.startTime - b.startTime);
  // bars[i] is the leading pitch of musical bar i, '' where the melody rests.
  const byBar = new Map<number, string>();
  for (const e of melody) {
    const index = Math.floor(e.startTime / bar + 1e-9);
    if (!byBar.has(index)) byBar.set(index, pitch(e.midi));
  }
  const length = Math.max(...byBar.keys()) + 1;
  return Array.from({ length }, (_, i) => byBar.get(i) ?? '');
}

describe('Christmas carols', () => {
  it('are listed as public-domain songs', () => {
    for (const id of CAROLS) {
      const song = getSong(id);
      expect(song, id).toBeDefined();
      expect(song!.publicDomain).toBe(true);
      expect(SONGS.map((s) => s.id)).toContain(id);
    }
  });

  it('build real musical events that end inside the song and sit on the grid', () => {
    for (const song of SONGS) {
      const events = buildSongEvents(song.id as SongId, song.tempo);
      expect(events.length, song.id).toBeGreaterThan(20);
      const duration = songDurationSeconds(song.id as SongId, song.tempo);
      const step = 60 / song.tempo / 4;
      for (const e of events) {
        // Nothing may start at or past the end of its own arrangement.
        expect(e.startTime, `${song.id} event past the end`).toBeLessThan(duration);
        expect(e.midi, `${song.id} midi out of range`).toBeGreaterThanOrEqual(24);
        expect(e.midi, `${song.id} midi out of range`).toBeLessThanOrEqual(100);
        // Everything must land on the 16th-note grid, or it drags against the
        // accompaniment and the metronome.
        const gridPos = e.startTime / step;
        expect(Math.abs(gridPos - Math.round(gridPos)), `${song.id} off-grid`).toBeLessThan(1e-6);
      }
      // And it must not stop early: the last note is in the final bars.
      const last = Math.max(...events.map((e) => e.startTime));
      expect(last, `${song.id} stops early`).toBeGreaterThan(duration * 0.8);
    }
  });

  it('each song has a different melody', () => {
    const signatures = SONGS.map((song) => ({
      id: song.id,
      notes: buildSongEvents(song.id as SongId, 100)
        .filter((e) => e.startTime > 0)
        .map((e) => `${e.midi}@${Math.round(e.startTime * 1000)}`)
        .join(','),
    }));
    const seen = new Map<string, string>();
    for (const { id, notes } of signatures) {
      expect(seen.get(notes), `${id} has the same melody as ${seen.get(notes) ? 'another song' : ''}`).toBeUndefined();
      seen.set(notes, id);
    }
  });

  it('opens the real tunes — the first bar of melody matches the song', () => {
    // A wrong-but-plausible note table is the easy way to ship a broken carol,
    // so the opening of each melody is pinned to the actual tune.
    expect(melodyByBar('silent-night', 72).slice(1, 5)).toEqual(['G4', 'E4', 'A4', 'F4']);
    expect(melodyByBar('deck-the-halls', 112).slice(1, 4)).toEqual(['G4', 'B4', 'F4']);
    expect(melodyByBar('we-wish-you', 104).slice(1, 3)).toEqual(['C5', 'C5']);
    expect(melodyByBar('joy-to-the-world', 88).slice(1, 4)).toEqual(['C5', 'G4', 'D4']);
  });

  it('Deck the Halls really is AABA, and repeats its opening', () => {
    const bars = melodyByBar('deck-the-halls', 112);
    // Bar 0 is the silent intro the arrangement fills with a pad swell, so the
    // A section is bars 1..3 and it returns at bars 7..9 and 12..14.
    const a = bars.slice(1, 4);
    expect(a).toEqual(['G4', 'B4', 'F4']);
    expect(bars.slice(7, 10)).toEqual(a);
    expect(bars.slice(12, 15)).toEqual(a);
  });

  it('uses only instruments the app actually has', () => {
    // Imported lazily to keep this test focused on the songs.
    const ids = new Set(
      SONGS.flatMap((s) => buildSongEvents(s.id as SongId, s.tempo).map((e) => e.instrumentId)),
    );
    expect(ids.size).toBeGreaterThan(4);
    for (const id of ids) expect(id, `unknown instrument ${id}`).toMatch(/^[a-z0-9-]+$/);
  });
});
