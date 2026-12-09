import { describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useProjectStore } from './projectStore';

const audio = () => ({ sampleRate: 44100, length: 4410, channels: [new Float32Array(4410)] });

describe('undone take', () => {
  it('removes exactly the take just recorded, and its track, leaving everything else alone', async () => {
    const { result } = renderHook(() => useProjectStore());
    let store = result.current;
    // Wait for the initial project to exist.
    for (let i = 0; i < 50 && store.project.tracks.length === 0; i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      store = result.current;
    }
    const vocalTrackId = store.project.tracks[0].id;
    const vocalClipsBefore = store.project.tracks[0].clips.length;

    // An earlier vocal recording exists and must survive the undo.
    await act(async () => {
      await result.current.addClip(vocalTrackId, audio(), 'My real vocal', 0, { recording: true });
    });

    // A brand new instrument take lands on its own track.
    let takeTrackId = '';
    let takeAssetId = '';
    await act(async () => {
      takeTrackId = result.current.addTrack('Grand Piano Track', { silent: true });
      takeAssetId = await result.current.importAudioData(audio(), 'Grand Piano Track take', takeTrackId, 0, { recording: true });
    });
    const takeClipId = result.current.project.tracks
      .find((t) => t.id === takeTrackId)!.clips[0].id;

    const tracksWithTake = result.current.project.tracks.length;
    expect(result.current.project.tracks.some((t) => t.id === takeTrackId)).toBe(true);

    let removed = false;
    act(() => {
      removed = result.current.discardTakes({
        trackIds: [takeTrackId],
        assetIds: [takeAssetId],
        name: 'Grand Piano Track take',
      });
    });

    expect(removed).toBe(true);
    expect(result.current.project.tracks.length).toBe(tracksWithTake - 1);
    expect(result.current.project.tracks.some((t) => t.id === takeTrackId)).toBe(false);
    // The vocal take is untouched, on its track and in the take list.
    const vocal = result.current.project.tracks.find((t) => t.id === vocalTrackId);
    expect(vocal?.clips.length).toBe(vocalClipsBefore + 1);
    expect(vocal?.clips.some((c) => c.name === 'My real vocal')).toBe(true);
    expect(result.current.project.recordings.some((r) => r.name === 'My real vocal')).toBe(true);
    // No orphan take entry points at the deleted clip.
    expect(result.current.project.recordings.some((r) => r.id === takeClipId)).toBe(false);
  });

  it('keeps a track that still holds other material, removing only the take clip', async () => {
    const { result } = renderHook(() => useProjectStore());
    let store = result.current;
    for (let i = 0; i < 50 && store.project.tracks.length === 0; i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      store = result.current;
    }
    let trackId = '';
    await act(async () => {
      trackId = result.current.addTrack('Shared Track', { silent: true });
      await result.current.importAudioData(audio(), 'Kept clip', trackId, 0);
      await result.current.importAudioData(audio(), 'Second take', trackId, 3);
    });
    const kept = result.current.project.tracks.find((t) => t.id === trackId)!.clips;
    const keepClipId = kept.find((c) => c.name === 'Kept clip')!.id;
    const takeClipId = kept.find((c) => c.name === 'Second take')!.id;

    act(() => {
      result.current.discardTakes({ trackIds: [trackId], clipIds: [takeClipId], name: 'Second take' });
    });

    const track = result.current.project.tracks.find((t) => t.id === trackId);
    expect(track, 'track with other material must not be deleted').toBeDefined();
    expect(track?.clips.map((c) => c.id)).toEqual([keepClipId]);
  });
});
