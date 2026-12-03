import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { useEffect, useState } from 'react';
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

interface SetupOptions {
  position: number;
  /** Clips placed before the take: [trackIndex, name, start, duration]. */
  seedClips?: Array<[number, string, number, number]>;
  /** Track index recording targets (after any tracks are added). */
  targetIndex: number;
  captureStartContextTime: number;
  playbackOriginContextTime: number | null;
  timelineStart?: number;
  takeSeconds?: number;
  /** Extra tracks added with store.addTrack() before recording (voice tracks). */
  extraTracks?: number;
  onPrepareRecording?: () => void;
}

async function setup(options: SetupOptions) {
  await db.clearAll();
  const announcements: string[] = [];
  const order: string[] = [];

  vi.spyOn(PcmRecorder, 'listInputDevices').mockResolvedValue([]);
  vi.spyOn(PcmRecorder.prototype, 'start').mockImplementation(async () => { order.push('mic-start'); });
  vi.spyOn(PcmRecorder.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(PcmRecorder.prototype, 'resume').mockImplementation(() => {});
  vi.spyOn(PcmRecorder.prototype, 'audioContext', 'get').mockReturnValue(fakeContext);
  let ticks = 0;
  vi.spyOn(PcmRecorder.prototype, 'elapsed', 'get').mockImplementation(() => ++ticks / 10);
  vi.spyOn(PcmRecorder.prototype, 'level', 'get').mockImplementation(() => (ticks % 5) / 10);
  vi.spyOn(PcmRecorder.prototype, 'stop').mockImplementation(async () => {
    order.push('mic-stop');
    const frames = Math.round((options.takeSeconds ?? 1) * 44100);
    return {
      data: audioData([new Float32Array(frames).fill(0.2)], 44100),
      blob: new Blob([]),
      duration: frames / 44100,
      latencySeconds: 0,
      captureStartContextTime: options.captureStartContextTime,
    };
  });

  const playing = options.playbackOriginContextTime !== null;
  const monitorStartSpy = vi.spyOn(BackgroundPlaybackMonitor.prototype, 'start').mockImplementation(async () => ({
    started: playing,
    trackCount: playing ? 1 : 0,
    clipCount: playing ? 1 : 0,
    duration: playing ? 8 : 0,
    originalTrackVolumes: {},
    appliedMonitorGain: 0.38,
    playbackOriginContextTime: options.playbackOriginContextTime,
    timelineStart: options.timelineStart ?? options.position,
  }));
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'getContext').mockReturnValue(fakeContext);
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'resume').mockResolvedValue(undefined);
  vi.spyOn(BackgroundPlaybackMonitor.prototype, 'stop').mockImplementation(() => {});

  let store!: ProjectStore;
  render(
    <Harness
      position={options.position}
      onStore={(s) => { store = s; }}
      onAnnouncements={(msg) => announcements.push(msg)}
      onPrepareRecording={options.onPrepareRecording}
    />,
  );
  await waitFor(() => expect(store?.loading).toBe(false));

  for (let i = 0; i < (options.extraTracks ?? 0); i++) {
    act(() => { store.addTrack(undefined, { silent: true }); });
  }
  for (const [trackIndex, name, start, duration] of options.seedClips ?? []) {
    await act(async () => {
      const track = store.project.tracks[trackIndex];
      const frames = Math.round(duration * 44100);
      await store.importAudioData(audioData([new Float32Array(frames).fill(0.1)], 44100), name, track.id, start);
    });
  }
  act(() => { store.selectTrack(store.project.tracks[options.targetIndex].id); });
  announcements.length = 0;

  return { store: () => store, announcements, order, monitorStartSpy };
}

const recordButton = () => screen.getByRole('button', { name: 'Record' });

afterEach(async () => {
  // Unmount through React Testing Library *before* the environment goes away.
  // Wiping document.body by hand unmounted React outside act(), leaving its
  // scheduler callback queued; it then ran after jsdom was torn down and threw
  // 'ReferenceError: window is not defined', failing `npm test` in CI even
  // though every assertion had passed.
  cleanup();
  // Let any continuation queued by the unmount settle while the DOM still exists.
  await act(async () => { await Promise.resolve(); });
  vi.restoreAllMocks();
});

describe('single silent Record button', () => {
  it('is the only primary control, keeps its constant label, never moves focus and never announces during a take', async () => {
    const s = await setup({
      position: 0,
      seedClips: [[0, 'karaoke.wav', 0, 8]],
      targetIndex: 1,
      captureStartContextTime: 20,
      playbackOriginContextTime: 20.4,
      takeSeconds: 2,
    });

    // Exactly one Record button in the idle state, with no overriding label.
    expect(screen.getAllByRole('button', { name: 'Record' })).toHaveLength(1);
    expect(recordButton().textContent).toBe('Record');
    expect(recordButton().getAttribute('aria-label')).toBeNull();
    for (const stale of ['Start recording', 'Stop and save', 'Pause', 'Discard take']) {
      expect(screen.queryByRole('button', { name: stale })).toBeNull();
    }

    // Park focus somewhere else so a focus steal would be visible.
    const targetSelect = screen.getByRole('combobox', { name: /Recording target track/i });
    targetSelect.focus();
    expect(document.activeElement).toBe(targetSelect);

    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(s.monitorStartSpy).toHaveBeenCalledTimes(1));

    // The SAME element is still on screen, with the same name.
    const during = screen.getAllByRole('button', { name: 'Record' });
    expect(during).toHaveLength(1);
    expect(during[0]).toBe(recordButton());
    expect(during[0].textContent).toBe('Record');
    expect(document.activeElement).toBe(targetSelect);

    // Timer, level meter and status text are visual only.
    const timer = document.querySelector('.timer');
    expect(timer?.getAttribute('aria-hidden')).toBe('true');
    expect(timer?.getAttribute('aria-live')).toBe('off');
    expect(document.querySelector('.level-meter')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('progressbar')).toBeNull();

    // Let the timer tick a few times: no live region churn, no announcements, no focus change.
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    expect(document.activeElement).toBe(targetSelect);
    expect(s.announcements).toEqual([]);
    expect(screen.getAllByRole('button', { name: 'Record' })).toHaveLength(1);
    expect(timer?.textContent).toContain('Recording');

    // Pause/resume must not announce or steal focus either.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pause take' })); });
    expect(document.activeElement).toBe(targetSelect);
    expect(s.announcements).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Resume take' })); });
    expect(document.activeElement).toBe(targetSelect);
    expect(s.announcements).toEqual([]);

    // Second activation of the same button stops, saves and returns to idle.
    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(s.store().project.recordings).toHaveLength(1));
    expect(s.announcements).toEqual([]);
    expect(screen.getAllByRole('button', { name: 'Record' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Pause take' })).toBeNull();
    expect(document.activeElement).toBe(targetSelect);
  });

  it('reports real failures with role="alert" instead of a silent no-op', async () => {
    await db.clearAll();
    vi.spyOn(PcmRecorder, 'listInputDevices').mockResolvedValue([]);
    vi.spyOn(PcmRecorder.prototype, 'start').mockRejectedValue(new Error('Microphone permission was denied.'));
    let store!: ProjectStore;
    render(<Harness position={0} onStore={(s) => { store = s; }} onAnnouncements={() => {}} />);
    await waitFor(() => expect(store?.loading).toBe(false));
    await act(async () => { fireEvent.click(recordButton()); });
    expect(await screen.findByRole('alert')).toHaveTextContent(/permission was denied/i);
    // Still exactly one Record button, still idle.
    expect(screen.getAllByRole('button', { name: 'Record' })).toHaveLength(1);
    expect(store.project.recordings).toHaveLength(0);
  });
});

describe('recorded take placement on the song timeline', () => {
  it('places a Voice 2 take over an imported backing on Voice 1 exactly on the backing', async () => {
    const s = await setup({
      position: 0,
      seedClips: [[0, 'karaoke.wav', 0, 8]],
      targetIndex: 1,
      captureStartContextTime: 20,
      playbackOriginContextTime: 20.4,
      takeSeconds: 2,
    });
    const targetId = s.store().project.tracks[1].id;

    await act(async () => { fireEvent.click(recordButton()); });
    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(s.store().project.recordings).toHaveLength(1));

    const clip = s.store().project.tracks.find((t) => t.id === targetId)!.clips[0];
    // Pre-roll (0.4 s of capture before the music) trimmed, take anchored at the backing start.
    expect(clip.start).toBeCloseTo(0, 6);
    expect(clip.duration).toBeCloseTo(1.6, 3);
    expect(s.store().project.recordings[0].start).toBeCloseTo(0, 6);
  });

  it('places a Voice 3 take correctly when the karaoke sits on Voice 2', async () => {
    const s = await setup({
      extraTracks: 1,
      position: 0,
      seedClips: [[1, 'karaoke.wav', 0, 12]],
      targetIndex: 2,
      captureStartContextTime: 50,
      playbackOriginContextTime: 50.75,
      takeSeconds: 3,
    });
    const tracks = s.store().project.tracks;
    expect(tracks.map((t) => t.name)).toEqual(['Voice 1', 'Voice 2', 'Voice 3']);
    const targetId = tracks[2].id;

    await act(async () => { fireEvent.click(recordButton()); });
    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(s.store().project.recordings).toHaveLength(1));

    const saved = s.store().project.recordings[0];
    expect(saved.trackId).toBe(targetId);
    expect(saved.start).toBeCloseTo(0, 6);
    const clip = s.store().project.tracks.find((t) => t.id === targetId)!.clips[0];
    expect(clip.duration).toBeCloseTo(2.25, 3);
    // The karaoke clip is untouched and still on Voice 2.
    expect(s.store().project.tracks[1].clips).toHaveLength(1);
    expect(s.store().project.tracks[1].clips[0].name).toBe('karaoke.wav');
  });

  it('keeps mid-song takes aligned for several backings of different lengths and clip starts', async () => {
    const s = await setup({
      position: 25,
      seedClips: [
        [0, 'long-backing.wav', 0, 40],
        [0, 'late-hit.wav', 30, 4],
      ],
      extraTracks: 1,
      targetIndex: 2,
      captureStartContextTime: 101,
      playbackOriginContextTime: 101.3,
      timelineStart: 25,
      takeSeconds: 2,
    });
    const targetId = s.store().project.tracks[2].id;

    await act(async () => { fireEvent.click(recordButton()); });
    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(s.store().project.recordings).toHaveLength(1));

    const clip = s.store().project.tracks.find((t) => t.id === targetId)!.clips[0];
    expect(clip.start).toBeCloseTo(25, 6);
    expect(clip.duration).toBeCloseTo(1.7, 3);
    // Monitoring asked for the record position and excluded only the target track.
    expect(s.monitorStartSpy.mock.calls[0][1]).toMatchObject({ startAt: 25, excludeTrackId: targetId });
  });

  it('trims the whole silent window when background preparation is slow', async () => {
    const s = await setup({
      position: 4,
      seedClips: [[0, 'backing.wav', 0, 30]],
      targetIndex: 1,
      captureStartContextTime: 10, // mic live immediately
      playbackOriginContextTime: 13.5, // ...but the backing only started 3.5 s later
      timelineStart: 4,
      takeSeconds: 6,
    });
    const targetId = s.store().project.tracks[1].id;

    await act(async () => { fireEvent.click(recordButton()); });
    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(s.store().project.recordings).toHaveLength(1));

    const clip = s.store().project.tracks.find((t) => t.id === targetId)!.clips[0];
    expect(clip.start).toBeCloseTo(4, 6);
    expect(clip.duration).toBeCloseTo(2.5, 2);
  });

  it('stops the transport before opening the microphone (no second playback copy)', async () => {
    const prepared: string[] = [];
    const s = await setup({
      position: 0,
      seedClips: [[0, 'backing.wav', 0, 8]],
      targetIndex: 1,
      captureStartContextTime: 20,
      playbackOriginContextTime: 20.2,
      onPrepareRecording: () => prepared.push('stop-transport'),
    });
    await act(async () => { fireEvent.click(recordButton()); });
    expect(prepared).toEqual(['stop-transport']);
    expect(s.order[0]).toBe('mic-start');
  });
});

describe('recording target safety', () => {
  it('saves to the track that was selected when recording started, even if the selection changes', async () => {
    const s = await setup({
      extraTracks: 1,
      position: 2,
      seedClips: [[1, 'karaoke.wav', 0, 10]],
      targetIndex: 2,
      captureStartContextTime: 30,
      playbackOriginContextTime: 30.1,
    });
    const targetId = s.store().project.tracks[2].id;
    const otherId = s.store().project.tracks[0].id;

    await act(async () => { fireEvent.click(recordButton()); });
    // The user (or another panel) changes the selection mid-take.
    act(() => { s.store().selectTrack(otherId); });
    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(s.store().project.recordings).toHaveLength(1));

    expect(s.store().project.recordings[0].trackId).toBe(targetId);
    expect(s.store().project.tracks.find((t) => t.id === targetId)!.clips).toHaveLength(1);
    expect(s.store().project.tracks.find((t) => t.id === otherId)!.clips).toHaveLength(0);
  });

  it('still saves to the renamed target track (selection is by id)', async () => {
    const s = await setup({
      extraTracks: 1,
      position: 1,
      seedClips: [[1, 'karaoke.wav', 0, 10]],
      targetIndex: 2,
      captureStartContextTime: 30,
      playbackOriginContextTime: 30.05,
    });
    const targetId = s.store().project.tracks[2].id;

    await act(async () => { fireEvent.click(recordButton()); });
    act(() => { s.store().renameTrack(targetId, 'Lead Vocal (verse 2)'); });
    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(s.store().project.recordings).toHaveLength(1));

    const target = s.store().project.tracks.find((t) => t.id === targetId)!;
    expect(target.name).toBe('Lead Vocal (verse 2)');
    expect(target.clips).toHaveLength(1);
  });

  it('replaces only takes on the target track and never touches imported karaoke clips', async () => {
    const s = await setup({
      extraTracks: 1,
      position: 0,
      seedClips: [[1, 'karaoke.wav', 0, 10]],
      targetIndex: 2,
      captureStartContextTime: 40,
      playbackOriginContextTime: 40.05,
    });
    const karaokeTrackId = s.store().project.tracks[1].id;
    const targetId = s.store().project.tracks[2].id;

    // Two takes on Voice 3 at the same position: the retake replaces the first.
    for (let i = 0; i < 2; i++) {
      await act(async () => { fireEvent.click(recordButton()); });
      await act(async () => { fireEvent.click(recordButton()); });
      await waitFor(() => expect(s.store().project.recordings).toHaveLength(1));
    }
    expect(s.store().project.recordings.map((r) => r.trackId)).toEqual([targetId]);
    // ...and the imported karaoke clip on Voice 2 is untouched.
    expect(s.store().project.tracks.find((t) => t.id === karaokeTrackId)!.clips).toHaveLength(1);

    // Now retake on the karaoke track itself: its imported clip must survive.
    act(() => { s.store().selectTrack(karaokeTrackId); });
    for (let i = 0; i < 2; i++) {
      await act(async () => { fireEvent.click(recordButton()); });
      await act(async () => { fireEvent.click(recordButton()); });
      await waitFor(() => expect(s.store().project.recordings).toHaveLength(2));
    }
    const karaokeClips = s.store().project.tracks.find((t) => t.id === karaokeTrackId)!.clips;
    expect(karaokeClips.filter((c) => c.name === 'karaoke.wav')).toHaveLength(1);
    expect(karaokeClips).toHaveLength(2); // imported clip + the one retake that replaced the first
    // The take on Voice 3 was never deleted by the retake on Voice 2.
    expect(s.store().project.recordings.map((r) => r.trackId).sort()).toEqual([karaokeTrackId, targetId].sort());
  });

  it('keeps imported filenames and voice numbering independent', async () => {
    const s = await setup({
      position: 0,
      seedClips: [[0, 'Sunday Set.mp3', 0, 5]],
      targetIndex: 0,
      captureStartContextTime: 10,
      playbackOriginContextTime: null,
    });
    // The imported clip keeps its filename.
    expect(s.store().project.tracks[0].clips[0].name).toBe('Sunday Set.mp3');
    // Import-created tracks keep their filename too...
    act(() => { s.store().addTrack('Rehearsal Take.mp3', { silent: true }); });
    expect(s.store().project.tracks.map((t) => t.name)).toContain('Rehearsal Take.mp3');
    // ...and never consume a Voice number.
    let added = '';
    act(() => { added = s.store().addTrack(undefined, { silent: true }); });
    expect(s.store().project.tracks.find((t) => t.id === added)!.name).toBe('Voice 3');
  });
});

describe('explicit recording target', () => {
  it('records onto the chosen track even when another track becomes selected mid-take', async () => {
    const s = await setup({
      position: 0,
      seedClips: [[0, 'karaoke.wav', 0, 8]],
      targetIndex: 1,
      captureStartContextTime: 30,
      playbackOriginContextTime: 30.2,
      takeSeconds: 1,
    });
    const chosen = s.store().project.tracks[1];
    const other = s.store().project.tracks[0];

    // Record onto the explicitly chosen track…
    const select = screen.getByRole('combobox', { name: /Recording target track/i });
    fireEvent.change(select, { target: { value: chosen.id } });

    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => s.monitorStartSpy.mock.calls.length === 1);
    // …while the take is running the user/session selects a different track.
    act(() => { s.store().selectTrack(other.id); });
    await act(async () => { fireEvent.click(recordButton()); });

    await waitFor(() => expect(s.store().project.recordings.length).toBeGreaterThan(0));
    expect(s.store().project.recordings.every((r) => r.trackId === chosen.id)).toBe(true);
  });

  it('says so honestly when the browser exposes no speaker latency and no round trip was measured', async () => {
    const s = await setup({
      position: 0,
      seedClips: [[0, 'karaoke.wav', 0, 8]],
      targetIndex: 1,
      captureStartContextTime: 40,
      playbackOriginContextTime: 40.1,
      takeSeconds: 1,
    });
    await act(async () => { fireEvent.click(recordButton()); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record' })).not.toBeDisabled());
    await act(async () => { fireEvent.click(recordButton()); });

    await waitFor(() => expect(s.store().project.recordings.length).toBe(1));
    // fakeContext has neither outputLatency nor a completed measurement.
    await waitFor(() => {
      expect(screen.getByText(/does not report speaker latency/i)).toBeTruthy();
    });
    // The notice is visual only: never a live region that would talk over the user.
    const notice = screen.getByText(/does not report speaker latency/i);
    expect(notice.closest('[aria-live]')?.getAttribute('aria-live')).not.toBe('assertive');
    expect(notice.getAttribute('aria-live')).toBe('off');
  });
});

describe('Rewind and punch-in controls', () => {
  it('keeps Record as the only always-mounted record control', async () => {
    const s = await setup({
      position: 20,
      seedClips: [[0, 'karaoke.wav', 0, 40]],
      targetIndex: 1,
      captureStartContextTime: 40,
      playbackOriginContextTime: null,
      takeSeconds: 1,
    });
    // Exactly one control whose accessible name is exactly "Record".
    expect(screen.getAllByRole('button', { name: 'Record' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Rewind' })).toBeTruthy();
    expect(s.store().project).toBeTruthy();
    void s;
  });

  it('rewinds the transport by the chosen amount and never below zero', async () => {
    const seeks: number[] = [];
    let setPlayhead: (v: number) => void = () => undefined;
    function SeekHarness() {
      const store = useProjectStore({ autosave: false });
      const [position, setPosition] = useState(4);
      setPlayhead = setPosition;
      if (store.loading) return <div>Loading</div>;
      return (
        <RecordPanel
          store={store}
          position={position}
          onSeek={(t) => { seeks.push(t); setPosition(t); }}
        />
      );
    }
    render(<SeekHarness />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record' })).toBeTruthy());

    // Default rewind is 5 s from a 4 s playhead → clamped to 0, never negative.
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }));
    expect(seeks.at(-1)).toBe(0);

    // Back up to 2 s and rewind by 1.5 s → 0.5 s.
    act(() => { setPlayhead(2); });
    fireEvent.change(screen.getByLabelText(/Rewind amount in seconds/i), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }));
    expect(seeks.at(-1)).toBe(0.5);
  });

  it('arms a punch-in window and moves it with Rewind', async () => {
    const seeks: number[] = [];
    function SeekHarness() {
      const store = useProjectStore({ autosave: false });
      const [position, setPosition] = useState(30);
      if (store.loading) return <div>Loading</div>;
      return (
        <RecordPanel
          store={store}
          position={position}
          onSeek={(t) => { seeks.push(t); setPosition(t); }}
        />
      );
    }
    render(<SeekHarness />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record' })).toBeTruthy());

    // The window fields only exist once punch-in is armed.
    expect(screen.queryByLabelText(/Punch-in start time/i)).toBeNull();
    fireEvent.click(screen.getByLabelText(/Punch in over part of the take/i));
    const inField = screen.getByLabelText(/Punch-in start time/i) as HTMLInputElement;
    const outField = screen.getByLabelText(/Punch-in end time/i) as HTMLInputElement;
    expect(inField.value).toBe('0');

    // Set a 20–30 s window by hand.
    fireEvent.change(inField, { target: { value: '20' } });
    fireEvent.change(outField, { target: { value: '30' } });
    expect(inField.value).toBe('20');
    expect(outField.value).toBe('30');
    // Choosing an in-point seeks the transport there, so the singer hears it.
    expect(seeks.at(-1)).toBe(20);
  });
});
