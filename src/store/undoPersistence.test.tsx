import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useProjectStore, type ProjectStore } from './projectStore';
import * as db from '../storage/db';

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

describe('undo and redo are saved', () => {
  it('an undo reaches storage, so it survives a reload', async () => {
    const { getStore, unmount } = await freshStore();
    const projectId = getStore().project.id;
    const trackId = getStore().project.tracks[0].id;
    act(() => {
      getStore().setTrackPitch(trackId, 4);
    });
    // Let the 900 ms autosave of the change land first.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1100));
    });
    act(() => getStore().undo());
    // The undo itself must be autosaved; without that the stored copy still has +4.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1100));
    });
    const stored = await db.getProject(projectId);
    expect(stored?.tracks[0].pitchSemis).toBe(0);
    unmount();
  });

  it('a redo reaches storage too', async () => {
    const { getStore, unmount } = await freshStore();
    const projectId = getStore().project.id;
    const trackId = getStore().project.tracks[0].id;
    act(() => {
      getStore().setTrackPitch(trackId, 5);
    });
    act(() => getStore().undo());
    act(() => getStore().redo());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1100));
    });
    const stored = await db.getProject(projectId);
    expect(stored?.tracks[0].pitchSemis).toBe(5);
    unmount();
  });
});

describe('a change that changes nothing is not an undo step', () => {
  it('setting a track to the pitch it already has adds no history', async () => {
    const { getStore, unmount } = await freshStore();
    const trackId = getStore().project.tracks[0].id;
    expect(getStore().project.tracks[0].pitchSemis).toBe(0);
    act(() => {
      getStore().setTrackPitch(trackId, 0);
    });
    expect(getStore().canUndo).toBe(false);
    unmount();
  });

  it('a real change is still one undo step', async () => {
    const { getStore, unmount } = await freshStore();
    const trackId = getStore().project.tracks[0].id;
    act(() => {
      getStore().setTrackPitch(trackId, 2);
    });
    expect(getStore().canUndo).toBe(true);
    unmount();
  });
});
