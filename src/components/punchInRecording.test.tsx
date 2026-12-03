/**
 * Punch-in re-record: the singer chooses a time, records again over an existing
 * take, and everything outside that window is preserved exactly.
 *
 * The reported need was "rewind to 00:20, sing again, keep the rest of the take".
 * The failure modes this guards against are all destructive:
 *   - the whole take being replaced instead of just the window
 *   - the tail silently shifting earlier by the punch length
 *   - a cancelled punch leaving the take already cut in half
 *   - the head/tail losing their original asset offset (audio moves in time)
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import React from 'react';
import { render, waitFor, cleanup, act } from '@testing-library/react';
import { useProjectStore, type ProjectStore } from '../store/projectStore';
import * as db from '../storage/db';
import type { AudioData } from '../types';

function Harness({ onStore }: { onStore: (s: ProjectStore) => void }) {
  const store = useProjectStore({ autosave: false });
  React.useEffect(() => { onStore(store); }, [store, onStore]);
  if (store.loading) return <div>Loading</div>;
  return <div>ready</div>;
}

/** Deterministic non-silent audio so a saved take is recognisable. */
function tone(seconds: number, value = 0.4): AudioData {
  const rate = 44100;
  const length = Math.round(seconds * rate);
  return { channels: [new Float32Array(length).fill(value)], sampleRate: rate, length };
}

async function setup() {
  await db.clearAll();
  let store!: ProjectStore;
  render(<Harness onStore={(s) => { store = s; }} />);
  await waitFor(() => expect(store?.loading).toBe(false));
  return () => store;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('punch-in re-record', () => {
  it('replaces only the chosen window and keeps the head and tail of the take', async () => {
    const store = await setup();
    const trackId = store().project.tracks[0].id;

    // An existing 10 s take placed at 0 s.
    await act(async () => {
      await store().importAudioData(tone(4), 'Take original', trackId, 0, { recording: true, silent: true });
    });
    const original = store().project.tracks[0].clips;
    expect(original).toHaveLength(1);
    expect(original[0].start).toBe(0);
    expect(original[0].duration).toBeCloseTo(4, 2);

    // The take runs 0-4 s; punch in the 1.2-2.2 s window.
    await act(async () => {
      await store().punchInRecording(trackId, tone(1, 0.9), 'Punch take', 1.2, 2.2, { silent: true });
    });

    const clips = [...store().project.tracks[0].clips].sort((a, b) => a.start - b.start);
    expect(clips).toHaveLength(3);

    // Head keeps its place and length.
    expect(clips[0].start).toBeCloseTo(0, 3);
    expect(clips[0].duration).toBeCloseTo(1.2, 2);
    expect(clips[0].sourceStart).toBeCloseTo(0, 3);

    // The punch sits exactly in the window.
    expect(clips[1].start).toBeCloseTo(1.2, 3);
    expect(clips[1].duration).toBeCloseTo(1, 2);
    expect(clips[1].name).toBe('Punch take');

    // The tail does NOT shift: it starts where the punch ends and keeps its offset.
    expect(clips[2].start).toBeCloseTo(2.2, 3);
    expect(clips[2].duration).toBeCloseTo(1.8, 2);
    expect(clips[2].sourceStart).toBeCloseTo(2.2, 2);
    expect(clips[2].start + clips[2].duration).toBeCloseTo(4, 2);
  });

  it('keeps a punch-in take that is shorter than the window from shortening the song', async () => {
    const store = await setup();
    const trackId = store().project.tracks[0].id;
    await act(async () => {
      await store().importAudioData(tone(4), 'Take original', trackId, 0, { recording: true, silent: true });
    });
    // The singer stopped after 1 s inside a 3 s punch window.
    await act(async () => {
      await store().punchInRecording(trackId, tone(1, 0.9), 'Short punch', 2, 5, { silent: true });
    });
    const clips = [...store().project.tracks[0].clips].sort((a, b) => a.start - b.start);
    expect(clips).toHaveLength(3);
    expect(clips[1].start).toBeCloseTo(2, 3);
    expect(clips[1].duration).toBeCloseTo(1, 2);
    // Only the 1 s that was really sung is replaced; the listener keeps the old
    // take's audio from 3 s onward. No hole, no discarded material.
    expect(clips[2].start).toBeCloseTo(3, 3);
    expect(clips[2].duration).toBeCloseTo(1, 2);
    expect(clips[2].start + clips[2].duration).toBeCloseTo(4, 2);
    // The whole 4 s still plays with no gap.
    expect(clips[0].duration + clips[1].duration + clips[2].duration).toBeCloseTo(4, 2);
  });

  it('never misplaces the punch when recording starts later than requested', async () => {
    const store = await setup();
    const trackId = store().project.tracks[0].id;
    await act(async () => {
      await store().importAudioData(tone(5), 'Take original', trackId, 0, { recording: true, silent: true });
    });
    // The caller passes the MEASURED start (e.g. 20.043 s), not a rounded one.
    await act(async () => {
      await store().punchInRecording(trackId, tone(2, 0.9), 'Measured punch', 4.043, 6.043, { silent: true });
    });
    const clip = store().project.tracks[0].clips.find((c) => c.name === 'Measured punch')!;
    expect(clip).toBeDefined();
    expect(clip.start).toBeCloseTo(4.043, 3);
    expect(clip.duration).toBeCloseTo(2, 2);
  });

  it('keeps clips that are completely outside the window untouched', async () => {
    const store = await setup();
    const trackId = store().project.tracks[0].id;
    await act(async () => {
      await store().importAudioData(tone(1), 'Intro', trackId, 0, { silent: true });
      await store().importAudioData(tone(1), 'Outro', trackId, 20, { silent: true });
      await store().importAudioData(tone(3), 'Middle', trackId, 5, { recording: true, silent: true });
    });
    const before = store().project.tracks[0].clips.length;
    expect(before).toBe(3);

    await act(async () => {
      await store().punchInRecording(trackId, tone(1, 0.9), 'Punch', 6, 7, { silent: true });
    });

    const clips = store().project.tracks[0].clips;
    // Intro and Outro are untouched (same ids, same timing).
    expect(clips.find((c) => c.name === 'Intro')?.start).toBe(0);
    expect(clips.find((c) => c.name === 'Outro')?.start).toBe(20);
    // Only the middle take was split.
    expect(clips.filter((c) => c.start === 0)).toHaveLength(1);
    expect(clips.filter((c) => c.start === 20)).toHaveLength(1);
  });

  it('reports the ids it replaced so the caller can undo or verify', async () => {
    const store = await setup();
    const trackId = store().project.tracks[0].id;
    await act(async () => {
      await store().importAudioData(tone(3), 'Take', trackId, 0, { recording: true, silent: true });
    });
    const originalId = store().project.tracks[0].clips[0].id;
    let result!: { clipId: string; replacedClipIds: string[] };
    await act(async () => {
      result = await store().punchInRecording(trackId, tone(1), 'Punch', 2, 3, { silent: true });
    });
    expect(result.replacedClipIds).toContain(originalId);
    expect(store().project.tracks[0].clips.some((c) => c.id === originalId)).toBe(false);
    expect(store().project.tracks[0].clips.some((c) => c.id === result.clipId)).toBe(true);
  });
});

describe('split clips do not make the editor spin', () => {
  it('leaves a clip that is shorter than its asset alone', async () => {
    // The regression: `loadAssetLengths` compared every clip with its FULL asset
    // length and rewrote the duration, so head/tail pieces were continually
    // "corrected" back to the full length. Each write re-ran the effect, which
    // wrote again — an endless render loop that froze the studio as soon as a
    // take was split or punched into.
    const store = await setup();
    const trackId = store().project.tracks[0].id;
    await act(async () => {
      await store().importAudioData(tone(3), 'Take', trackId, 0, { recording: true, silent: true });
    });
    await act(async () => {
      await store().punchInRecording(trackId, tone(0.5, 0.9), 'Punch', 1, 1.5, { silent: true });
    });
    // Give every effect a chance to settle and misbehave.
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
    const clips = [...store().project.tracks[0].clips].sort((a, b) => a.start - b.start);
    expect(clips.map((c) => Number(c.duration.toFixed(2)))).toEqual([1, 0.5, 1.5]);
    expect(clips[0].start + clips[0].duration).toBeCloseTo(1, 2);
    expect(clips[2].start + clips[2].duration).toBeCloseTo(3, 2);
  });
});
