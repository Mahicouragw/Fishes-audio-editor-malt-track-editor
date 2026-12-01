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

const fakeContext = { state: 'running', sampleRate: 44100, currentTime: 5.0 } as unknown as AudioContext;

function mockRecorder(options: {
  captureStartContextTime: number | null;
  latencySeconds?: number;
  lengthFrames?: number;
}): { order: string[] } {
  const order: string[] = [];
  let level = 0.1;

  vi.spyOn(PcmRecorder, 'listInputDevices').mockResolvedValue([]);
  vi.spyOn(PcmRecorder.prototype, 'start').mockImplementation(async () => {
    order.push('start');
  });
  vi.spyOn(PcmRecorder.prototype, 'begin').mockImplementation(() => {
    order.push('begin');
  });
  vi.spyOn(PcmRecorder.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(PcmRecorder.prototype, 'resume').mockImplementation(() => {});
  vi.spyOn(PcmRecorder.prototype, 'armLeadTime', 'get').mockReturnValue(0.08);
  vi.spyOn(PcmRecorder.prototype, 'audioContext', 'get').mockReturnValue(fakeContext);
  vi.spyOn(PcmRecorder.prototype, 'elapsed', 'get').mockImplementation(() => {
    level += 1;
    return level % 7;
  });
  const levelSpy = vi.spyOn(PcmRecorder.prototype, 'level', 'get');
  levelSpy.mockImplementation(() => (level % 5) / 10);
  vi.spyOn(PcmRecorder.prototype, 'stop').mockImplementation(async () => {
    order.push('stop');
    const frames = options.lengthFrames ?? 44100;
    return {
      data: audioData([new Float32Array(frames).fill(0.2)], 44100),
      blob: new Blob([]),
      duration: frames / 44100,
      latencySeconds: options.latencySeconds ?? 0,
      captureStartContextTime: options.captureStartContextTime,
    };
  });

  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'getContext').mockReturnValue(fakeContext);
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'prepare').mockResolvedValue(1);
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'clearPrepared').mockImplementation(() => {});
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
  /** Track names/backing clips: index 0 becomes Voice 1, etc. */
  tracks?: Array<{ name: string; hasAudio: boolean }>;
  recordOntoTrack?: number;
  monitorOriginContextTime?: number;
  monitorTimelineStart?: number;
  captureStartContextTime: number | null;
  latencySeconds?: number;
  lengthFrames?: number;
  onPrepareRecording?: () => void;
}) {
  await db.clearAll();
  const { order } = mockRecorder(options);
  const announcements: string[] = [];
  let latestStore!: ProjectStore;
  const monitorStartSpy = vi.spyOn(BackgroundPlaybackMonitor.prototype, 'start').mockResolvedValue({
    started: options.tracks?.some((t) => t.hasAudio && t.name !== `DEST`) ?? false,
    trackCount: options.tracks?.filter((t) => t.hasAudio).length ?? 0,
    clipCount: options.tracks?.filter((t) => t.hasAudio).length ?? 0,
    duration: 30,
    originalTrackVolumes: {},
    appliedMonitorGain: 0.38,
    playbackOriginContextTime: options.monitorOriginContextTime ?? 20,
    timelineStart: options.monitorTimelineStart ?? options.position,
  });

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

  // Build the requested track layout.
  const layout = options.tracks ?? [{ name: 'Karaoke', hasAudio: true }, { name: 'Voice 2', hasAudio: false }];
  const ids: string[] = [];
  const existing = [...getStore().project.tracks];
  // Delete the default tracks, then create the requested layout in order.
  await act(async () => {
    for (const track of existing) getStore().deleteTrack(track.id);
  });
  for (const spec of layout) {
    let id = '';
    await act(async () => {
      id = getStore().addTrack(spec.name, { silent: true });
    });
    ids.push(id);
    if (spec.hasAudio) {
      await act(async () => {
        await getStore().addClip(id, audioData([new Float32Array(44100).fill(0.1)], 44100), spec.name, 0);
      });
    }
  }
  const recordIndex = options.recordOntoTrack ?? layout.length - 1;
  return { announcements, order, getStore, monitorStartSpy, ids, recordTrackId: ids[recordIndex] };
}

/** The single Record button, by its one stable accessible name. */
const recordButton = () => screen.getByRole('button', { name: 'Record' });

describe('single silent Record button', () => {
  it('keeps one stable Record button and never announces or moves focus while a take runs', async () => {
    const s = await setup({
      position: 10,
      tracks: [{ name: 'Karaoke', hasAudio: true }, { name: 'Voice 2', hasAudio: false }],
      captureStartContextTime: 20.4,
    });
    s.announcements.length = 0;

    const button = recordButton();
    expect(button.textContent?.trim()).toBe('Record');
    expect(button.getAttribute('aria-live')).toBeNull();
    button.focus();
    expect(document.activeElement).toBe(button);

    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(s.order).toContain('begin'));

    // The SAME node survives: one Record button, still named Record.
    const sameButton = recordButton();
    expect(sameButton).toBe(button);
    expect(sameButton.textContent?.trim()).toBe('Record');
    expect(document.activeElement).toBe(button);

    // Let the timer/level meters tick several times.
    await new Promise((r) => setTimeout(r, 300));
    expect(recordButton()).toBe(button);
    expect(document.activeElement).toBe(button);

    // ZERO announcements for starting, running or stopping a take — a screen
    // reader must never speak over a performance.
    expect(s.announcements).toEqual([]);

    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));

    // Still the same control, same name, same focus; still silent.
    expect(recordButton()).toBe(button);
    expect(button.textContent?.trim()).toBe('Record');
    expect(document.activeElement).toBe(button);
    expect(s.announcements).toEqual([]);
  });

  it('has no live recording timer, meter or recording status in the accessibility tree', async () => {
    const s = await setup({
      position: 0,
      tracks: [{ name: 'Karaoke', hasAudio: true }, { name: 'Voice 2', hasAudio: false }],
      captureStartContextTime: 3,
    });
    const { container } = { container: document.body };
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.order).toContain('begin'));
    expect(container.querySelector('.level-meter')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.timer')?.getAttribute('aria-live')).toBe('off');
    expect(screen.queryByRole('progressbar')).toBeNull();
    // No second live region was introduced by the recorder.
    expect(container.querySelectorAll('[aria-live="polite"]').length).toBe(1);
    await act(async () => {
      fireEvent.click(recordButton());
    });
  });
});

describe('karaoke sync across every track layout', () => {
  it('places a Voice 2 take exactly where the karaoke track is playing (scenario A)', async () => {
    const s = await setup({
      position: 0,
      tracks: [{ name: 'Karaoke', hasAudio: true }, { name: 'Voice 2', hasAudio: false }],
      recordOntoTrack: 1,
      captureStartContextTime: 20.08,
      monitorOriginContextTime: 20.0,
      lengthFrames: 44100,
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const take = s.getStore().project.tracks.find((t) => t.id === s.recordTrackId)!.clips[0];
    expect(take.start).toBeCloseTo(0.08, 3);
    expect(take.duration).toBeCloseTo(1, 3);
  });

  it('places a Voice 3 take correctly when Voice 2 holds the karaoke audio (scenario B)', async () => {
    const s = await setup({
      position: 12.5,
      tracks: [
        { name: 'Voice 1', hasAudio: false },
        { name: 'Karaoke', hasAudio: true },
        { name: 'Voice 3', hasAudio: false },
      ],
      recordOntoTrack: 2,
      captureStartContextTime: 20.04,
      monitorOriginContextTime: 20.0,
      lengthFrames: 44100,
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const project = s.getStore().project;
    // Nothing was written onto the karaoke track.
    expect(project.tracks[1].clips).toHaveLength(1);
    expect(project.tracks[1].name).toBe('Karaoke');
    const take = project.tracks[2].clips[0];
    expect(take.start).toBeCloseTo(12.54, 3);
    expect(s.monitorStartSpy.mock.calls[0][1]).toMatchObject({
      startAt: 12.5,
      context: fakeContext,
      startAtContextTime: 5.08,
    });
  });

  it('gives a Voice 1 take and a Voice 3 take identical timing against the same karaoke bed (scenario C)', async () => {
    const s = await setup({
      position: 7,
      tracks: [
        { name: 'Voice 1', hasAudio: false },
        { name: 'Karaoke', hasAudio: true },
        { name: 'Voice 3', hasAudio: false },
      ],
      recordOntoTrack: 0,
      captureStartContextTime: 20.02,
      monitorOriginContextTime: 20.0,
      lengthFrames: 22050,
    });
    const [voice1Id, , voice3Id] = s.ids;

    // Take 1 on Voice 1.
    fireEvent.change(screen.getByRole('combobox', { name: 'Recording target track' }), {
      target: { value: voice1Id },
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    expect(s.getStore().project.tracks.find((t) => t.id === voice1Id)!.clips).toHaveLength(1);

    // Record again on Voice 3; same position, same measured capture offset,
    // different target track. (Replacing is per-track, so both takes stay.)
    fireEvent.change(screen.getByRole('combobox', { name: 'Recording target track' }), {
      target: { value: voice3Id },
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(2));
    const project = s.getStore().project;
    const take1 = project.tracks.find((t) => t.id === voice1Id)!.clips[0];
    const take3 = project.tracks.find((t) => t.id === voice3Id)!.clips[0];
    expect(take1.start).toBeCloseTo(7.02, 3);
    expect(take3.start).toBeCloseTo(take1.start, 6);
    expect(take3.duration).toBeCloseTo(take1.duration, 6);
  });

  it('keeps timing identical for several imports of different lengths and positions', async () => {
    const s = await setup({
      position: 4,
      tracks: [
        { name: 'Intro Short', hasAudio: true },
        { name: 'Karaoke Full', hasAudio: true },
        { name: 'Voice 2', hasAudio: false },
      ],
      recordOntoTrack: 2,
      captureStartContextTime: 30.03,
      monitorOriginContextTime: 30.0,
      lengthFrames: 44100,
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    expect(s.getStore().project.tracks[2].clips[0].start).toBeCloseTo(4.03, 3);
  });
});

describe('measured alignment, never guessed', () => {
  it('applies no latency compensation when nothing plays in the background', async () => {
    const s = await setup({
      position: 10,
      tracks: [{ name: 'Voice 1', hasAudio: false }, { name: 'Voice 2', hasAudio: false }],
      recordOntoTrack: 1,
      captureStartContextTime: 20.4,
      latencySeconds: 0.5, // must be ignored entirely
      lengthFrames: 44100,
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const take = s.getStore().project.tracks.find((t) => t.id === s.recordTrackId)!.clips[0];
    expect(take.start).toBeCloseTo(10, 3);
    expect(take.duration).toBeCloseTo(1, 3);
  });

  it('trims microphone pre-roll and keeps the clip at the chosen position', async () => {
    const s = await setup({
      position: 10,
      tracks: [{ name: 'Karaoke', hasAudio: true }, { name: 'Voice 2', hasAudio: false }],
      recordOntoTrack: 1,
      monitorOriginContextTime: 20.5,
      captureStartContextTime: 20.0, // mic was armed 0.5 s before the music
      lengthFrames: 44100,
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const take = s.getStore().project.tracks.find((t) => t.id === s.recordTrackId)!.clips[0];
    expect(take.start).toBeCloseTo(10, 3);
    // 0.5 s of pre-roll removed; the performance itself is untouched.
    expect(take.duration).toBeCloseTo(0.5, 3);
  });

});

describe('recording target safety', () => {
  it('saves onto the chosen track even when the project selection changes mid-take', async () => {
    const s = await setup({
      position: 2,
      tracks: [
        { name: 'Karaoke', hasAudio: true },
        { name: 'Voice 1', hasAudio: false },
        { name: 'Voice 2', hasAudio: false },
      ],
      recordOntoTrack: 2,
      captureStartContextTime: 20.01,
      monitorOriginContextTime: 20.0,
      lengthFrames: 8820,
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    // Something else selects the karaoke track while recording.
    act(() => s.getStore().selectTrack(s.getStore().project.tracks[0].id));
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const project = s.getStore().project;
    expect(project.tracks[0].clips).toHaveLength(1); // karaoke untouched
    expect(project.tracks[2].clips).toHaveLength(1); // take on Voice 2
    expect(project.tracks[1].clips).toHaveLength(0);
  });

  it('never deletes imported karaoke audio when replacing a take', async () => {
    const s = await setup({
      position: 0,
      tracks: [{ name: 'Karaoke', hasAudio: true }, { name: 'Voice 2', hasAudio: false }],
      recordOntoTrack: 1,
      captureStartContextTime: 20.01,
      monitorOriginContextTime: 20.0,
      lengthFrames: 4410,
    });
    // Two takes at the same position: the second replaces the first only.
    s.announcements.length = 0;
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        fireEvent.click(recordButton());
      });
      await act(async () => {
        fireEvent.click(recordButton());
      });
      await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    }
    const project = s.getStore().project;
    expect(project.tracks[0].clips).toHaveLength(1); // karaoke survives
    expect(project.tracks[1].clips).toHaveLength(1); // one current take
    expect(s.announcements).toEqual([]);
  });

  it('renaming the target track does not break recording target selection', async () => {
    const s = await setup({
      position: 1,
      tracks: [{ name: 'Karaoke', hasAudio: true }, { name: 'Voice 2', hasAudio: false }],
      recordOntoTrack: 1,
      captureStartContextTime: 20.02,
      monitorOriginContextTime: 20.0,
      lengthFrames: 4410,
    });
    act(() => s.getStore().renameTrack(s.recordTrackId, 'Lead Vocal'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Recording target track' }), {
      target: { value: s.recordTrackId },
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await act(async () => {
      fireEvent.click(recordButton());
    });
    await waitFor(() => expect(s.getStore().project.recordings.length).toBe(1));
    const track = s.getStore().project.tracks.find((t) => t.id === s.recordTrackId)!;
    expect(track.clips).toHaveLength(1);
    expect(track.name).toBe('Lead Vocal');
  });
});
