import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useProjectStore } from './projectStore';
import { audioData } from '../audio/dsp';
import * as db from '../storage/db';

const tone = (seconds = 0.5, value = 0.1) =>
  audioData([new Float32Array(Math.round(seconds * 44100)).fill(value)], 44100);

beforeEach(async () => {
  await db.clearAll();
});

describe('harmony layers stay on their source clip', () => {
  it('lands on the selected source clip, not on the track\'s first clip', async () => {
    const { result } = renderHook(() => useProjectStore({ autosave: false }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const store = () => result.current;
    const [v1, v2] = store().project.tracks;

    await act(async () => {
      await store().addClip(v1.id, tone(0.5), 'first.wav', 0);
      await store().addClip(v1.id, tone(0.5), 'second.wav', 5);
    });
    const sourceClips = store().project.tracks[0].clips;
    expect(sourceClips.map((c) => c.start)).toEqual([0, 5]);
    const secondClipId = sourceClips[1].id;

    let harmonyId = '';
    await act(async () => {
      harmonyId = await store().addHarmony(v1.id, v2.id, 4, tone(0.5), secondClipId);
    });

    const layer = store().project.harmonies.find((h) => h.id === harmonyId)!;
    const harmonyClip = store().project.tracks.find((t) => t.id === v2.id)!.clips.find((c) => c.id === layer.clipId)!;
    expect(harmonyClip.start).toBeCloseTo(5, 6);
    // The dry source clips never move.
    expect(store().project.tracks[0].clips.map((c) => c.start)).toEqual([0, 5]);
  });

  it('falls back to the first clip and never moves the lead when no clip is passed', async () => {
    const { result } = renderHook(() => useProjectStore({ autosave: false }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const store = () => result.current;
    const [v1, v2] = store().project.tracks;

    await act(async () => {
      await store().addClip(v1.id, tone(0.5), 'lead.wav', 2.25);
    });
    let harmonyId = '';
    await act(async () => {
      harmonyId = await store().addHarmony(v1.id, v2.id, 7, tone(0.5));
    });
    const layer = store().project.harmonies.find((h) => h.id === harmonyId)!;
    const harmonyClip = store().project.tracks.find((t) => t.id === v2.id)!.clips.find((c) => c.id === layer.clipId)!;
    expect(harmonyClip.start).toBeCloseTo(2.25, 6);
    expect(store().project.tracks[0].clips[0].start).toBeCloseTo(2.25, 6);

    // Removing the layer removes its clip and its harmony entry only.
    act(() => store().removeHarmony(harmonyId));
    expect(store().project.harmonies).toHaveLength(0);
    expect(store().project.tracks.find((t) => t.id === v2.id)!.clips).toHaveLength(0);
    expect(store().project.tracks.find((t) => t.id === v1.id)!.clips).toHaveLength(1);
  });
});

describe('punch-in keeps harmony layers consistent', () => {
  it('a punch-in that replaces a harmony layer clip removes that layer, so nothing points at a missing clip', async () => {
    const { result } = renderHook(() => useProjectStore({ autosave: false }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const store = () => result.current;
    const [v1, v2] = store().project.tracks;
    await act(async () => {
      await store().addClip(v1.id, tone(0.5), 'lead.wav', 0);
    });
    await act(async () => {
      await store().addHarmony(v1.id, v2.id, 4, tone(0.5));
    });
    expect(store().project.harmonies).toHaveLength(1);
    const harmonyClipId = store().project.harmonies[0].clipId!;
    expect(store().project.tracks[1].clips.some((c) => c.id === harmonyClipId)).toBe(true);

    await act(async () => {
      await store().punchInRecording(v2.id, tone(0.5, 0.2), 'Punch', 0, 0.5, { silent: true });
    });
    // The replaced layer clip is gone, so its harmony entry must go with it.
    expect(store().project.tracks[1].clips.some((c) => c.id === harmonyClipId)).toBe(false);
    for (const h of store().project.harmonies) {
      if (h.clipId) expect(store().project.tracks.flatMap((t) => t.clips).some((c) => c.id === h.clipId)).toBe(true);
    }
  });
});
