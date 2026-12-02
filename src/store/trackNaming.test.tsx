import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  useProjectStore,
  nextVoiceTrackName,
  nextVoiceTrackNumber,
  isVoiceTrackName,
  uniqueTrackName,
  type ProjectStore,
} from './projectStore';
import { audioData } from '../audio/dsp';
import * as db from '../storage/db';

const take = () => audioData([new Float32Array(2205).fill(0.1)], 44100);

async function freshStore(): Promise<{ getStore: () => ProjectStore; unmount: () => void }> {
  await db.clearAll();
  const { result, unmount } = renderHook(() => useProjectStore());
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return { getStore: () => result.current, unmount };
}

beforeEach(async () => {
  await db.clearAll();
});

describe('voice track numbering', () => {
  it('recognizes only Voice-category names', () => {
    expect(isVoiceTrackName('Voice 1')).toBe(true);
    expect(isVoiceTrackName('voice 12')).toBe(true);
    expect(isVoiceTrackName('Voice 2 take')).toBe(false);
    expect(isVoiceTrackName('Backing Track')).toBe(false);
    expect(isVoiceTrackName('Piano')).toBe(false);
    expect(nextVoiceTrackName([{ name: 'Backing Track' }, { name: 'Piano' }])).toBe('Voice 1');
  });

  it('sequences Voice 1, Voice 2, Voice 3 on an empty project', async () => {
    const { getStore, unmount } = await freshStore();
    for (const track of [...getStore().project.tracks]) {
      act(() => getStore().deleteTrack(track.id));
    }
    expect(getStore().project.tracks).toHaveLength(0);

    const names: string[] = [];
    for (let i = 0; i < 3; i++) {
      let id = '';
      act(() => {
        id = getStore().addTrack(undefined, { silent: true });
      });
      names.push(getStore().project.tracks.find((t) => t.id === id)!.name);
    }
    expect(names).toEqual(['Voice 1', 'Voice 2', 'Voice 3']);
    unmount();
  });

  it('does not let imported audio or instrument tracks consume Voice numbers', async () => {
    const { getStore, unmount } = await freshStore();
    expect([...getStore().project.tracks].map((t) => t.name)).toEqual(['Voice 1', 'Voice 2']);

    // Two imports, exactly as the import handler names them (filename based).
    act(() => {
      getStore().addTrack('Sunday Set', { silent: true });
      getStore().addTrack('Rehearsal Take', { silent: true });
    });
    expect(getStore().project.tracks).toHaveLength(4);

    const voiceNames = [...getStore().project.tracks].map((t) => t.name);
    expect(voiceNames).toContain('Sunday Set');
    expect(voiceNames).toContain('Rehearsal Take');

    let id = '';
    act(() => {
      id = getStore().addTrack(undefined, { silent: true });
    });
    // Previously this produced "Voice 5" because tracks.length + 1 was used.
    expect(getStore().project.tracks.find((t) => t.id === id)!.name).toBe('Voice 3');
    unmount();
  });

  it('never renames existing tracks when a Voice track is deleted', async () => {
    const { getStore, unmount } = await freshStore();
    const created: string[] = [];
    for (let i = 0; i < 2; i++) {
      let id = '';
      act(() => {
        id = getStore().addTrack(undefined, { silent: true });
      });
      created.push(id);
    }
    const before = [...getStore().project.tracks].map((t) => ({ id: t.id, name: t.name }));
    expect(before.map((t) => t.name)).toEqual(['Voice 1', 'Voice 2', 'Voice 3', 'Voice 4']);

    act(() => getStore().deleteTrack(created[0])); // delete "Voice 3"

    const after = [...getStore().project.tracks].map((t) => ({ id: t.id, name: t.name }));
    expect(after).toEqual(before.filter((t) => t.id !== created[0]));
    // Existing names are never rewritten, and the freed number is reused so the
    // Voice sequence stays 1, 2, 3, 4 with no holes.
    expect([...getStore().project.tracks].map((t) => t.name)).toEqual(['Voice 1', 'Voice 2', 'Voice 4']);
    expect(nextVoiceTrackNumber(getStore().project.tracks)).toBe(3);

    let id = '';
    act(() => {
      id = getStore().addTrack(undefined, { silent: true });
    });
    expect(getStore().project.tracks.find((t) => t.id === id)!.name).toBe('Voice 3');
    expect([...getStore().project.tracks].map((t) => t.name)).toEqual(['Voice 1', 'Voice 2', 'Voice 4', 'Voice 3']);
    unmount();
  });

  it('preserves user-renamed track names and still avoids duplicates', async () => {
    const { getStore, unmount } = await freshStore();
    const v1 = getStore().project.tracks[0].id;
    act(() => getStore().renameTrack(v1, 'Lead Vocal'));
    expect(getStore().project.tracks.find((t) => t.id === v1)!.name).toBe('Lead Vocal');

    let id = '';
    act(() => {
      id = getStore().addTrack(undefined, { silent: true });
    });
    // A renamed track frees its Voice number, so the next voice track is Voice 1.
    expect(getStore().project.tracks.find((t) => t.id === id)!.name).toBe('Voice 1');
    expect(getStore().project.tracks.find((t) => t.id === v1)!.name).toBe('Lead Vocal');
    unmount();
  });

  it('keeps imported filenames intact and de-duplicates repeat imports', () => {
    expect(uniqueTrackName([{ name: 'Voice 1' }], 'My Song')).toBe('My Song');
    expect(uniqueTrackName([{ name: 'My Song' }], 'My Song')).toBe('My Song (2)');
    expect(uniqueTrackName([{ name: 'My Song' }, { name: 'My Song (2)' }], 'My Song')).toBe('My Song (3)');
    expect(uniqueTrackName([{ name: 'voice 1' }], 'Voice 1')).toBe('Voice 1 (2)');
  });

  it('saves a recording into the intended selected target track at the requested position', async () => {
    const { getStore, unmount } = await freshStore();
    const [v1, v2] = getStore().project.tracks;
    act(() => getStore().selectTrack(v2.id));
    let clipId = '';
    await act(async () => {
      clipId = await getStore().importAudioData(take(), 'Take 1', v2.id, 4.25, { recording: true });
    });
    const target = getStore().project.tracks.find((t) => t.id === v2.id)!;
    const other = getStore().project.tracks.find((t) => t.id === v1.id)!;
    expect(target.clips).toHaveLength(1);
    expect(target.clips[0].start).toBeCloseTo(4.25, 6);
    expect(target.clips[0].assetId).toBe(clipId);
    expect(other.clips).toHaveLength(0);
    expect(getStore().project.recordings[0].start).toBeCloseTo(4.25, 6);
    expect(getStore().project.recordings[0].trackId).toBe(v2.id);
    unmount();
  });
});
