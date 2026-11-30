import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { RecordPanel } from './RecordPanel';
import { useProjectStore, type ProjectStore } from '../store/projectStore';
import { PcmRecorder } from '../audio/recorder';
import { BackgroundPlaybackMonitor } from '../audio/backgroundMonitor';
import { audioData } from '../audio/dsp';
import * as db from '../storage/db';

function Harness({
  position,
  onStore,
  onAnnouncements,
  onPrepareRecording,
}: {
  position: number;
  onStore: (s: ProjectStore) => void;
  onAnnouncements: (msg: string) => void;
  onPrepareRecording?: () => void;
}) {
  const store = useProjectStore({ autosave: false });
  useEffect(() => {
    onStore(store);
  }, [store, onStore]);
  useEffect(() => {
    if (store.announcement) onAnnouncements(store.announcement);
  }, [store.announcement, onAnnouncements]);
  if (store.loading) return <div>Loading</div>;
  return (
    <div>
      <RecordPanel store={store} position={position} onPrepareRecording={onPrepareRecording} />
      <div role="status" aria-live="polite" aria-atomic="true">
        {store.settings.announcements ? store.announcement : ''}
      </div>
    </div>
  );
}

const fakeContext = { state: 'running', sampleRate: 44100 } as unknown as AudioContext;

function mockRecorder(options: {
  captureStartContextTime: number;
  latencySeconds?: number;
  lengthFrames?: number;
}): { order: string[] } {
  const order: string[] = [];
  let level = 0.1;

  vi.spyOn(PcmRecorder, 'listInputDevices').mockResolvedValue([]);
  vi.spyOn(PcmRecorder.prototype, 'start').mockImplementation(async () => {
    order.push('start');
  });
  vi.spyOn(PcmRecorder.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(PcmRecorder.prototype, 'resume').mockImplementation(() => {});
  vi.spyOn(PcmRecorder.prototype, 'audioContext', 'get').mockReturnValue(fakeContext);
  vi.spyOn(PcmRecorder.prototype, 'elapsed', 'get').mockImplementation(() => {
    level += 1;
    return level % 7;
  });
  vi.spyOn(PcmRecorder.prototype, 'level', 'get').mockImplementation(() => (level % 5) / 10);
  vi.spyOn(PcmRecorder.prototype, 'stop').mockImplementation(async () => {
    order.push('stop');
    return {
      data: audioData([new Float32Array(options.lengthFrames ?? 44100).fill(0.2)], 44100),
      blob: new Blob([]),
      duration: (options.lengthFrames ?? 44100) / 44100,
      latencySeconds: options.latencySeconds ?? 0,
      captureStartContextTime: options.captureStartContextTime,
    };
  });

  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'getContext').mockReturnValue(fakeContext);
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'resume').mockResolvedValue(undefined);
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'stop').mockImplementation(() => {});

  return { order };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

async function setup(options: {
  position: number;
  seedBacking: boolean;
  monitorOriginContextTime?: number;
  monitorTimelineStart?: number;
  captureStartContextTime: number;
  latencySeconds?: number;
  lengthFrames?: number;
  onPrepareRecording?: () => void;
}) {
  await db.clearAll();
  const { order } = mockRecorder(options);
  const announcements: string[] = [];
  let latestStore!: ProjectStore;
  const monitorStartSpy = vi.spyOn(BackgroundPlaybackMonitor.prototype, 'start').mockResolvedValue(
    options.seedBacking
      ? {
          started: true,
          trackCount: 1,
          clipCount: 1,
          duration: 8,
          originalTrackVolumes: { backing: 0.7 },
          appliedMonitorGain: 0.38,
          playbackOriginContextTime: options.monitorOriginContextTime ?? 20,
          timelineStart: options.monitorTimelineStart ?? options.position,
        }
      : {
          started: false,
          trackCount: 0,
          clipCount: 0,
          duration: 0,
          originalTrackVolumes: {},
          appliedMonitorGain: 0.38,
          playbackOriginContextTime: null,
          timelineStart: options.position,
        },
  );

  render(
    <Harness
      position={options.position}
      onStore={(s) => { latestStore = s; }}
      onAnnouncements={(msg) => announcements.push(msg)}
      onPrepareRecording={options.onPrepareRecording}
    />,
  );
  const getStore = () => latestStore;
  await waitFor(() => expect(getStore()?.loading).toBe(false));

  if (options.seedBacking) {
    const backingId = getStore().project.tracks[0].id;
    await act(async () => {
      await getStore().addClip(backingId, audioData([new Float32Array(4410).fill(0.1)], 44100), 'Backing');
      getStore().selectTrack(getStore().project.tracks[1].id);
    });
  } else {
    act(() => getStore().selectTrack(getStore().project.tracks[1].id));
  }

  return { announcements, order, getStore, monitorStartSpy };
}

describe('recording accessibility focus', () => {
  it('moves focus to the Stop button exactly once, keeps it there, and never re-announces', async () => {
    const s = await setup({
      position: 10,
      seedBacking: true,
      monitorOriginContextTime: 20.15,
      captureStartContextTime: 20.4,
    });
    s.announcements.length = 0;

    const startButton = screen.getByRole('button', { name: /^Start recording$/i });
    startButton.focus();
    expect(document.activeElement).toBe(startButton);

    await act(async () => {
      fireEvent.click(startButton);
    });

    const stopButton = await screen.findByRole('button', { name: /^Stop and save recording$/i });
    await waitFor(() => expect(document.activeElement).toBe(stopButton));

    // One announcement for the start transition only.
    expect(s.announcements).toEqual(['Recording started. Background music is playing.']);

    // The accessible name is stable and contains no timer.
    expect(stopButton.getAttribute('aria-label')).toBe('Stop and save recording');
    expect(stopButton.textContent).toBe('Stop and save');

    // Timer + meter + ducking slider update for several cycles.
    await new Promise((r) => setTimeout(r, 300));
    expect(document.activeElement).toBe(stopButton);
    expect(stopButton.getAttribute('aria-label')).toBe('Stop and save recording');
    expect(s.announcements).toHaveLength(1);

    const slider = screen.getByRole('slider', { name: /^Background monitor volume$/i });
    fireEvent.change(slider, { target: { value: '0.5' } });
    expect(document.activeElement).toBe(stopButton);
    expect(s.announcements).toHaveLength(1);

    // Pause/resume are user actions: focus is not moved automatically either.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Pause recording$/i }));
    });
    expect(document.activeElement).toBe(stopButton);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Resume recording$/i }));
    });
    expect(document.activeElement).toBe(stopButton);

    await act(async () => {
      fireEvent.click(stopButton);
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));

    // Focus goes back to a real control (Start), not the document body.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Start recording$/i })));
  });
});

describe('recording timeline placement', () => {
  it('places the take using measured capture/playback timestamps', async () => {
    const prepareOrder: string[] = [];
    const s = await setup({
      position: 10,
      seedBacking: true,
      monitorOriginContextTime: 20.15,
      captureStartContextTime: 20.4, // capture began 0.25 s after the music origin
      lengthFrames: 44100,
      onPrepareRecording: () => prepareOrder.push('prepare'),
    });
    const targetId = s.getStore().project.tracks[1].id;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Start recording$/i }));
    });
    const stopButton = await screen.findByRole('button', { name: /^Stop and save recording$/i });
    await act(async () => {
      fireEvent.click(stopButton);
    });

    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const track = s.getStore().project.tracks.find((t) => t.id === targetId)!;
    expect(track.clips).toHaveLength(1);
    expect(track.clips[0].start).toBeCloseTo(10.25, 3);
    // Full take kept: no head trim was necessary.
    expect(track.clips[0].duration).toBeCloseTo(1, 3);

    // The transport is stopped before the microphone opens (no duplicate playback).
    expect(prepareOrder).toEqual(['prepare']);
    expect(s.order[0]).toBe('start');
    // Background monitoring shares the recorder's AudioContext, so timestamps match.
    expect(s.monitorStartSpy).toHaveBeenCalledTimes(1);
    expect(s.monitorStartSpy.mock.calls[0][1]).toMatchObject({ startAt: 10, context: fakeContext });
  });

  it('applies no latency compensation when nothing is playing in the background', async () => {
    const s = await setup({
      position: 10,
      seedBacking: false,
      captureStartContextTime: 20.4,
      latencySeconds: 0.5, // must be ignored entirely
    });
    const targetId = s.getStore().project.tracks[1].id;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Start recording$/i }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /^Stop and save recording$/i }));
    });

    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const track = s.getStore().project.tracks.find((t) => t.id === targetId)!;
    expect(track.clips[0].start).toBeCloseTo(10, 3);
    expect(track.clips[0].duration).toBeCloseTo(1, 3);
  });

  it('trims microphone pre-roll and keeps the clip at the chosen position', async () => {
    const s = await setup({
      position: 10,
      seedBacking: true,
      monitorOriginContextTime: 20.5,
      captureStartContextTime: 20.0, // mic was running 0.5 s before the music origin
      lengthFrames: 44100,
    });
    const targetId = s.getStore().project.tracks[1].id;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Start recording$/i }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /^Stop and save recording$/i }));
    });

    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const track = s.getStore().project.tracks.find((t) => t.id === targetId)!;
    expect(track.clips[0].start).toBeCloseTo(10, 3);
    // 0.5 s of pre-roll removed, the remaining 0.5 s of performance kept.
    expect(track.clips[0].duration).toBeCloseTo(0.5, 3);
  });
});
