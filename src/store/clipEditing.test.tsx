import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useProjectStore, type ProjectStore } from './projectStore';
import { audioData } from '../audio/dsp';
import { applyVoicePolishToEffects, VOICE_POLISH_EQ } from '../audio/voicePolish';
import * as db from '../storage/db';

const tone = () => audioData([new Float32Array(22050).fill(0.2)], 22050);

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

describe('duplicateClip — copy to the right', () => {
  it('places the copy immediately after the original, selects it, and keeps the original', async () => {
    const { getStore, unmount } = await freshStore();
    const trackId = getStore().project.tracks[0].id;
    await act(async () => {
      await getStore().addClip(trackId, tone(), 'Take A');
    });
    const original = getStore().project.tracks[0].clips[0];
    act(() => {
      getStore().updateClip(original.id, { start: 1 });
    });
    act(() => {
      getStore().duplicateClip(original.id);
    });
    const clips = getStore().project.tracks[0].clips;
    expect(clips).toHaveLength(2);
    const [first, copy] = clips;
    expect(first.id).toBe(original.id);
    expect(first.start).toBe(1);
    expect(copy.id).not.toBe(original.id);
    expect(copy.assetId).toBe(original.assetId);
    expect(copy.duration).toBe(original.duration);
    expect(copy.start).toBe(1 + original.duration);
    expect(getStore().project.selectedClipId).toBe(copy.id);
    unmount();
  });

  it('gives the copy its own effect ids so editing one never edits the other', async () => {
    const { getStore, unmount } = await freshStore();
    const trackId = getStore().project.tracks[0].id;
    await act(async () => {
      await getStore().addClip(trackId, tone(), 'Take B');
    });
    const original = getStore().project.tracks[0].clips[0];
    act(() => {
      getStore().updateClip(original.id, {
        effects: [{ id: 'fx-1', type: 'eq', start: 0, end: original.duration, params: { eqLow: 3 }, enabled: true }],
      });
    });
    act(() => {
      getStore().duplicateClip(original.id);
    });
    const [first, copy] = getStore().project.tracks[0].clips;
    expect(copy.effects).toHaveLength(1);
    expect(copy.effects[0].id).not.toBe(first.effects[0].id);
    expect(copy.effects[0].params).toEqual({ eqLow: 3 });
    unmount();
  });
});

describe('setVoiceEq — dB voice EQ on every clip of the voice', () => {
  it('adds one eq effect per clip and stores the dB gains', async () => {
    const { getStore, unmount } = await freshStore();
    const trackId = getStore().project.tracks[0].id;
    await act(async () => {
      await getStore().addClip(trackId, tone(), 'Voice take');
    });
    act(() => {
      getStore().setVoiceEq(trackId, { eqLow: -3, eqMid: 2.5, eqHigh: 4 });
    });
    const clip = getStore().project.tracks[0].clips[0];
    const eq = clip.effects.filter((e) => e.type === 'eq');
    expect(eq).toHaveLength(1);
    expect(eq[0].params).toEqual({ eqLow: -3, eqMid: 2.5, eqHigh: 4 });
    expect(eq[0].enabled).toBe(true);
    unmount();
  });

  it('clamps to ±12 dB and rounds to half-dB steps', async () => {
    const { getStore, unmount } = await freshStore();
    const trackId = getStore().project.tracks[0].id;
    await act(async () => {
      await getStore().addClip(trackId, tone(), 'Voice take');
    });
    act(() => {
      getStore().setVoiceEq(trackId, { eqLow: -40, eqMid: 1.3, eqHigh: 99 });
    });
    const eq = getStore().project.tracks[0].clips[0].effects.find((e) => e.type === 'eq')!;
    expect(eq.params.eqLow).toBe(-12);
    expect(eq.params.eqMid).toBe(1.5);
    expect(eq.params.eqHigh).toBe(12);
    unmount();
  });

  it('changes only the bands it is given and leaves noise reduction alone', async () => {
    const { getStore, unmount } = await freshStore();
    const trackId = getStore().project.tracks[0].id;
    await act(async () => {
      await getStore().addClip(trackId, tone(), 'Voice take');
    });
    const clip = getStore().project.tracks[0].clips[0];
    act(() => {
      getStore().updateClip(clip.id, { effects: applyVoicePolishToEffects([], clip.duration) });
    });
    act(() => {
      getStore().setVoiceEq(trackId, { eqHigh: -6 });
    });
    const after = getStore().project.tracks[0].clips[0].effects;
    expect(after.some((e) => e.type === 'noiseReduction')).toBe(true);
    const eq = after.find((e) => e.type === 'eq')!;
    expect(eq.params.eqHigh).toBe(-6);
    expect(eq.params.eqLow).toBe(VOICE_POLISH_EQ.eqLow);
    expect(eq.params.eqMid).toBe(VOICE_POLISH_EQ.eqMid);
    unmount();
  });

  it('never touches another track', async () => {
    const { getStore, unmount } = await freshStore();
    const [v1, v2] = getStore().project.tracks;
    await act(async () => {
      await getStore().addClip(v2.id, tone(), 'Voice 2 take');
    });
    act(() => {
      getStore().setVoiceEq(v1.id, { eqLow: 5 });
    });
    expect(getStore().project.tracks.find((t) => t.id === v2.id)!.clips[0].effects.filter((e) => e.type === 'eq')).toHaveLength(0);
    unmount();
  });
});
