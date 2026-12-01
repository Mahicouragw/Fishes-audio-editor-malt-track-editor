import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  useProjectStore,
  importedTrackName,
  nextVoiceTrackNumber,
  type ProjectStore,
} from './projectStore';
import { audioData } from '../audio/dsp';
import * as db from '../storage/db';

const take = (seconds = 0.5) => audioData([new Float32Array(Math.round(44100 * seconds)).fill(0.1)], 44100);

async function freshStore(): Promise<{ getStore: () => ProjectStore; unmount: () => void }> {
  await db.clearAll();
  const { result, unmount } = renderHook(() => useProjectStore({ autosave: false }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return { getStore: () => result.current, unmount };
}

beforeEach(async () => {
  await db.clearAll();
});

describe('imported track naming', () => {
  it('derives a readable track name from a file name without the extension', () => {
    expect(importedTrackName('karaoke.mp3')).toBe('karaoke');
    expect(importedTrackName('Sunday Set.m4a')).toBe('Sunday Set');
    expect(importedTrackName('song.final.wav')).toBe('song.final');
    expect(importedTrackName('recording')).toBe('recording');
    expect(importedTrackName('   ')).toBe('Imported audio');
  });

  it('creates a named track for an import and never selects it or consumes a Voice number', async () => {
    const { getStore, unmount } = await freshStore();
    const targetBefore = getStore().project.selectedTrackId;
    await act(async () => {
      await getStore().importWithNewTrack(take(), 'karaoke.mp3');
    });
    const project = getStore().project;
    expect(project.tracks.map((t) => t.name)).toEqual(['Voice 1', 'Voice 2', 'karaoke']);
    expect(project.tracks[2].clips).toHaveLength(1);
    expect(project.tracks[2].clips[0].name).toBe('karaoke.mp3');
    // The recording target is untouched by an import.
    expect(getStore().project.selectedTrackId).toBe(targetBefore);
    // The next voice track is still Voice 3.
    expect(nextVoiceTrackNumber(project.tracks)).toBe(3);
    unmount();
  });

  it('de-duplicates repeat imports of the same file name', async () => {
    const { getStore, unmount } = await freshStore();
    await act(async () => {
      await getStore().importWithNewTrack(take(), 'karaoke.mp3');
      await getStore().importWithNewTrack(take(), 'karaoke.mp3');
    });
    expect(getStore().project.tracks.map((t) => t.name)).toEqual(['Voice 1', 'Voice 2', 'karaoke', 'karaoke (2)']);
    unmount();
  });
});

describe('recording target and retake safety', () => {
  it('addRecording saves to the requested track, not to whatever is selected', async () => {
    const { getStore, unmount } = await freshStore();
    const [v1, v2] = getStore().project.tracks;
    act(() => getStore().selectTrack(v1.id));
    await act(async () => {
      await getStore().addRecording(v2.id, take(), 'Take', 1.25);
    });
    const project = getStore().project;
    expect(project.tracks.find((t) => t.id === v2.id)!.clips).toHaveLength(1);
    expect(project.tracks.find((t) => t.id === v2.id)!.clips[0].start).toBeCloseTo(1.25, 6);
    expect(project.tracks.find((t) => t.id === v1.id)!.clips).toHaveLength(0);
    unmount();
  });

  it('replaceTake only removes an earlier recording on the same track at the same position', async () => {
    const { getStore, unmount } = await freshStore();
    const [v1, v2] = getStore().project.tracks;
    const karaokeId = getStore().addTrack('karaoke.mp3', { silent: true, select: false });
    await act(async () => {
      // Imported karaoke audio at exactly the recording position.
      await getStore().importAudioData(take(2), 'karaoke.mp3', karaokeId, 5);
      await getStore().addRecording(v2.id, take(), 'Take A', 5);
    });
    expect(getStore().project.recordings).toHaveLength(1);

    let replaced: string[] = [];
    await act(async () => {
      replaced = (await getStore().addRecording(v2.id, take(0.7), 'Take B', 5, { replaceTake: true })).replacedTakeIds;
    });
    expect(replaced).toHaveLength(1);
    const project = getStore().project;
    // Karaoke audio survived untouched.
    const karaoke = project.tracks.find((t) => t.id === karaokeId)!;
    expect(karaoke.clips).toHaveLength(1);
    expect(karaoke.clips[0].duration).toBeCloseTo(2, 3);
    // The old take is gone and the new one is in its place.
    expect(project.recordings).toHaveLength(1);
    expect(project.recordings[0].name).toBe('Take B');
    expect(project.tracks.find((t) => t.id === v2.id)!.clips).toHaveLength(1);
    unmount();
  });

  it('replaceTake never deletes a take on a different track', async () => {
    const { getStore, unmount } = await freshStore();
    const [v1, v2] = getStore().project.tracks;
    await act(async () => {
      await getStore().addRecording(v1.id, take(), 'Voice 1 take', 2);
      await getStore().addRecording(v2.id, take(), 'Voice 2 take', 2);
    });
    expect(getStore().project.recordings).toHaveLength(2);
    await act(async () => {
      await getStore().addRecording(v2.id, take(), 'Voice 2 retake', 2, { replaceTake: true });
    });
    const project = getStore().project;
    expect(project.recordings.map((r) => r.name)).toEqual(['Voice 1 take', 'Voice 2 retake']);
    expect(project.tracks.find((t) => t.id === v1.id)!.clips).toHaveLength(1);
    unmount();
  });

  it('addTrack with select:false leaves the recording target alone', async () => {
    const { getStore, unmount } = await freshStore();
    const [v1] = getStore().project.tracks;
    act(() => getStore().selectTrack(v1.id));
    act(() => {
      getStore().addTrack('karaoke', { silent: true, select: false });
    });
    expect(getStore().project.selectedTrackId).toBe(v1.id);
    unmount();
  });

  it('deleting a track also drops its takes so no orphan can be deleted later', async () => {
    const { getStore, unmount } = await freshStore();
    const [, v2] = getStore().project.tracks;
    await act(async () => {
      await getStore().addRecording(v2.id, take(), 'Take', 0);
    });
    expect(getStore().project.recordings).toHaveLength(1);
    act(() => getStore().deleteTrack(v2.id));
    expect(getStore().project.recordings).toHaveLength(0);
    unmount();
  });
});

describe('harmony placement', () => {
  it('places the shifted layer on top of the source clip and leaves the dry take untouched', async () => {
    const { getStore, unmount } = await freshStore();
    const [v1, v2] = getStore().project.tracks;
    await act(async () => {
      await getStore().importAudioData(take(1), 'dry.wav', v1.id, 4.5);
    });
    const dryBefore = { ...getStore().project.tracks[0].clips[0] };
    await act(async () => {
      await getStore().addHarmony(v1.id, v2.id, 4, take(1), {
        start: 4.5,
        sourceStart: 0,
        duration: 1,
      });
    });
    const project = getStore().project;
    const dry = project.tracks.find((t) => t.id === v1.id)!.clips[0];
    // The original vocal is bit-for-bit unchanged: same position, offset, length.
    expect(dry.start).toBe(dryBefore.start);
    expect(dry.sourceStart).toBe(dryBefore.sourceStart);
    expect(dry.duration).toBe(dryBefore.duration);
    // The harmony layer sits exactly on the same timeline position.
    const harmonyClip = project.tracks.find((t) => t.id === v2.id)!.clips[0];
    expect(harmonyClip.start).toBeCloseTo(4.5, 6);
    expect(harmonyClip.sourceStart).toBeCloseTo(0, 6);
    expect(project.harmonies[0].clipId).toBe(harmonyClip.id);
    unmount();
  });

  it('uses the longest clip as the source when no placement is supplied', async () => {
    const { getStore, unmount } = await freshStore();
    const [v1, v2] = getStore().project.tracks;
    await act(async () => {
      await getStore().importAudioData(take(0.3), 'short reference.wav', v1.id, 0);
      await getStore().importAudioData(take(2), 'long take.wav', v1.id, 6);
      await getStore().addHarmony(v1.id, v2.id, 7, take(2));
    });
    const harmonyClip = getStore().project.tracks.find((t) => t.id === v2.id)!.clips[0];
    expect(harmonyClip.start).toBeCloseTo(6, 6);
    unmount();
  });
});
