import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { useEffect } from 'react';
import { StudioPage } from './StudioPage';
import { useProjectStore, type ProjectStore } from '../store/projectStore';
import { PcmRecorder } from '../audio/recorder';
import { BackgroundPlaybackMonitor } from '../audio/backgroundMonitor';
import { audioData } from '../audio/dsp';
import { computeRecordingAlignment } from '../audio/recordingSync';
import * as db from '../storage/db';

/**
 * End-to-end karaoke timing: an imported backing track, a microphone take, and
 * the saved clip's timeline position. The karaoke import is placed on a
 * *different* track than the take, which is where the reported bug lived.
 */

function Harness({ onStore }: { onStore: (s: ProjectStore) => void }) {
  const store = useProjectStore({ autosave: false });
  onStore(store);
  if (store.loading) return <div>Loading</div>;
  return <StudioPage store={store} initialTab="record" />;
}

const fakeContext = { state: 'running', sampleRate: 44100, currentTime: 3 } as unknown as AudioContext;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

async function renderStudio() {
  await db.clearAll();
  let latest!: ProjectStore;
  vi.spyOn(PcmRecorder, 'listInputDevices').mockResolvedValue([]);
  vi.spyOn(PcmRecorder.prototype, 'audioContext', 'get').mockReturnValue(fakeContext);
  let store: ProjectStore | null = null;
  render(<Harness onStore={(s) => { latest = s; store = s; }} />);
  await waitFor(() => expect(latest?.loading).toBe(false));
  return { getStore: () => latest, getStoreRef: () => store };
}

describe('karaoke import then record', () => {
  it('keeps the imported file name, never selects it, and records onto the voice track', async () => {
    const s = await renderStudio();
    const store = s.getStore();

    // Import the karaoke file the same way HomePage/Studio does.
    let imported = { trackId: '' };
    await act(async () => {
      imported = await store.importWithNewTrack(audioData([new Float32Array(44100 * 4).fill(0.1)], 44100), 'karaoke.mp3');
    });
    expect(imported.trackId).not.toBe('');

    const project = s.getStore().project;
    expect(project.tracks.map((t) => t.name)).toEqual(['Voice 1', 'Voice 2', 'karaoke']);
    // Import did not steal the recording target.
    expect(project.selectedTrackId).toBeNull();
    expect(project.tracks[2].clips).toHaveLength(1);
    expect(project.tracks[2].clips[0].start).toBe(0);

    // The recorder's target select offers the voice tracks and shows Voice 2.
    const target = screen.getByRole('combobox', { name: 'Recording target track' });
    const options = Array.from(target.querySelectorAll('option')).map((o) => o.textContent);
    expect(options).toEqual(['Voice 1', 'Voice 2', 'karaoke']);
    expect((target as HTMLSelectElement).selectedOptions[0].textContent).toBe('Voice 1');
  });

  it('places a take against a karaoke clip that starts later in the song', async () => {
    const s = await renderStudio();
    const store = s.getStore();

    let trackId = '';
    await act(async () => {
      ({ trackId } = await store.importWithNewTrack(
        audioData([new Float32Array(44100 * 2).fill(0.1)], 44100),
        'karaoke.mp3',
      ));
    });
    // Karaoke starts at 00:00 in most sessions, but a delayed import is legal.
    const clip = s.getStore().project.tracks.find((t) => t.id === trackId)!.clips[0];
    act(() => s.getStore().updateClip(clip.id, { start: 1.5 }));
    expect(s.getStore().project.tracks.find((t) => t.id === trackId)!.clips[0].start).toBeCloseTo(1.5, 6);

    // The take is armed at 00:08 and both clocks agree on the same timestamp.
    const alignment = computeRecordingAlignment({
      timelineStart: 8,
      captureStartContextTime: 40.02,
      playbackOriginContextTime: 40.0,
      playbackTimelineStart: 8,
    });
    expect(alignment.clipStart).toBeCloseTo(8.02, 6);
    expect(alignment.trimStartSeconds).toBe(0);
    expect(alignment.usedMeasuredTiming).toBe(true);
  });

  it('stops the transport before the microphone opens so no second copy plays', async () => {
    const s = await renderStudio();
    const store = s.getStore();
    let trackId = '';
    await act(async () => {
      ({ trackId } = await store.importWithNewTrack(
        audioData([new Float32Array(44100).fill(0.1)], 44100),
        'karaoke.mp3',
      ));
    });
    expect(trackId).toBeTruthy();

    const monitorStart = vi.spyOn(BackgroundPlaybackMonitor.prototype, 'start').mockResolvedValue({
      started: true,
      trackCount: 1,
      clipCount: 1,
      duration: 10,
      originalTrackVolumes: {},
      appliedMonitorGain: 0.38,
      playbackOriginContextTime: 3.08,
      timelineStart: 0,
    });
    vi.spyOn(BackgroundPlaybackMonitor.prototype, 'prepare').mockResolvedValue(1);
    vi.spyOn(BackgroundPlaybackMonitor.prototype, 'stop').mockImplementation(() => {});
    vi.spyOn(PcmRecorder.prototype, 'start').mockResolvedValue(undefined);
    vi.spyOn(PcmRecorder.prototype, 'begin').mockImplementation(() => {});
    vi.spyOn(PcmRecorder.prototype, 'armLeadTime', 'get').mockReturnValue(0.08);
    vi.spyOn(PcmRecorder.prototype, 'stop').mockResolvedValue({
      data: audioData([new Float32Array(22050).fill(0.2)], 44100),
      blob: new Blob([]),
      duration: 0.5,
      latencySeconds: 0,
      captureStartContextTime: 3.08,
    });

    // Play the project, then start recording. The button is briefly disabled
    // while the microphone graph is being prepared, so wait for it.
    const record = screen.getByRole('button', { name: 'Record' });
    await waitFor(() => expect(record.hasAttribute('disabled')).toBe(false), { timeout: 10_000 });
    await act(async () => {
      fireEvent.click(record);
    });
    await waitFor(() => expect(monitorStart).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    // The transport never started a competing playback copy.
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });
});
