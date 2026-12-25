import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { useEffect } from 'react';
import { RecordPanel } from './RecordPanel';
import { InstrumentStudio } from './InstrumentStudio';
import { AccessibleProgress } from './AccessibleProgress';
import { TrackControls } from './EffectsPanel';
import { ArrangerControls } from './ArrangerControls';
import { useProjectStore, type ProjectStore } from '../store/projectStore';
import { PcmRecorder } from '../audio/recorder';
import { BackgroundPlaybackMonitor } from '../audio/backgroundMonitor';
import { instrumentEngine } from '../audio/instrumentEngine';
import { audioData } from '../audio/dsp';
import { DEFAULT_VOLUMES } from '../audio/arranger';
import { makeTrack } from '../store/projectStore';

function VoiceRecorderHarness({
  onStore,
  onAnnouncements,
}: {
  onStore: (s: ProjectStore) => void;
  onAnnouncements: (msg: string) => void;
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
      <RecordPanel store={store} position={0} />
      <div className="live-region" role="status" aria-live="polite" aria-atomic="true">
        {store.settings.announcements ? store.announcement : ''}
      </div>
    </div>
  );
}

function InstrumentRecorderHarness({
  onStore,
  onAnnouncements,
}: {
  onStore: (s: ProjectStore) => void;
  onAnnouncements: (msg: string) => void;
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
      <InstrumentStudio store={store} />
      <div className="live-region" role="status" aria-live="polite" aria-atomic="true">
        {store.settings.announcements ? store.announcement : ''}
      </div>
    </div>
  );
}

afterEach(async () => {
  // Unmount inside act() and let the recording pipeline's continuations settle
  // while the DOM still exists. Relying on implicit auto-cleanup let a queued
  // React update run after jsdom was torn down, which made `npm test` exit
  // non-zero with 'ReferenceError: window is not defined' despite 208/208
  // assertions passing.
  cleanup();
  await act(async () => { await Promise.resolve(); });
  vi.restoreAllMocks();
});

describe('TalkBack & Screen-Reader Accessibility During Voice and Instrument Recording', () => {
  it('Voice Recording: silences continuous timer, level-meter, and ducking chatter while announcing discrete start/pause/resume/stop/save events once', async () => {
    // Mock PcmRecorder so recording ticks simulate rising elapsed time & fluctuating microphone level
    let mockElapsed = 0;
    let mockLevel = 0.05;
    let paused = false;
    let tickHandle: ReturnType<typeof setInterval> | null = null;

    vi.spyOn(PcmRecorder, 'listInputDevices').mockResolvedValue([]);
    vi.spyOn(PcmRecorder.prototype, 'start').mockImplementation(async () => {
      mockElapsed = 0;
      mockLevel = 0.12;
      paused = false;
      tickHandle = setInterval(() => {
        if (!paused) {
          mockElapsed += 0.1;
          mockLevel = 0.08 + ((Math.round(mockElapsed * 10) % 5) * 0.07);
        }
      }, 40);
    });
    vi.spyOn(PcmRecorder.prototype, 'pause').mockImplementation(() => {
      paused = true;
    });
    vi.spyOn(PcmRecorder.prototype, 'resume').mockImplementation(() => {
      paused = false;
    });
    vi.spyOn(PcmRecorder.prototype, 'stop').mockImplementation(async () => {
      if (tickHandle) clearInterval(tickHandle);
      return {
        data: audioData([new Float32Array(2205).fill(0.15)], 44100),
        blob: new Blob([]),
        duration: 0.05,
        latencySeconds: 0,
      };
    });
    vi.spyOn(PcmRecorder.prototype, 'elapsed', 'get').mockImplementation(() => mockElapsed);
    vi.spyOn(PcmRecorder.prototype, 'level', 'get').mockImplementation(() => mockLevel);

    const monitorStartSpy = vi.spyOn(BackgroundPlaybackMonitor.prototype, 'start').mockResolvedValue({
      started: true,
      trackCount: 1,
      clipCount: 1,
      duration: 5,
      originalTrackVolumes: { backing: 0.9 },
      appliedMonitorGain: 0.38,
    });
    const monitorPauseSpy = vi.spyOn(BackgroundPlaybackMonitor.prototype, 'pause').mockImplementation(() => {});
    const monitorResumeSpy = vi.spyOn(BackgroundPlaybackMonitor.prototype, 'resume').mockResolvedValue(undefined);
    const monitorStopSpy = vi.spyOn(BackgroundPlaybackMonitor.prototype, 'stop').mockImplementation(() => {});

    let latestStore!: ProjectStore;
    const announcements: string[] = [];

    const { container } = render(
      <VoiceRecorderHarness
        onStore={(s) => { latestStore = s; }}
        onAnnouncements={(msg) => announcements.push(msg)}
      />,
    );
    await waitFor(() => expect(latestStore?.loading).toBe(false));

    // Seed an existing background track so auto-background playback triggers
    const backingTrackId = latestStore.project.tracks[0].id;
    const vocalTrackId = latestStore.project.tracks[1].id;
    await act(async () => {
      latestStore.setTrackVolume(backingTrackId, 0.9);
      await latestStore.addClip(backingTrackId, audioData([new Float32Array(4410).fill(0.12)], 44100), 'Backing Track');
      latestStore.selectTrack(vocalTrackId);
    });

    // Clear initial setup announcements (track selection / clip import)
    announcements.length = 0;

    // 1. Level meter must NEVER be a live progressbar (must be decorative aria-hidden="true")
    expect(screen.queryByRole('progressbar')).toBeNull();
    const levelMeter = container.querySelector('.level-meter');
    expect(levelMeter).not.toBeNull();
    expect(levelMeter?.getAttribute('aria-hidden')).toBe('true');

    // 2. Timer must NEVER use aria-live="polite"
    const timer = container.querySelector('.timer');
    expect(timer?.getAttribute('aria-live')).toBe('off');

    // 3. Background monitor volume slider stays accessible when intentionally navigated to
    const bgSlider = screen.getByRole('slider', { name: /^Background monitor volume$/i });
    expect(bgSlider).toHaveAttribute('aria-valuetext', '38 percent');

    // 4. Start recording with the single silent Record button
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    });
    await waitFor(() => expect(monitorStartSpy).toHaveBeenCalledTimes(1));

    // The recording flow is completely silent: no announcement at start.
    expect(announcements).toEqual([]);
    // The timer/status block is hidden from the screen reader entirely.
    expect(timer?.getAttribute('aria-hidden')).toBe('true');

    // Let timer + input level meter run for ~350ms (4+ UI tick cycles)
    await new Promise((r) => setTimeout(r, 350));

    // Still ZERO live announcements during active singing!
    expect(announcements).toEqual([]);
    // Still ZERO progressbars during recording!
    expect(screen.queryByRole('progressbar')).toBeNull();
    // Only the ONE global live region exists in the entire DOM
    expect(container.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);

    // Adjusting background monitor slider works smoothly without spamming live announcements
    fireEvent.change(bgSlider, { target: { value: '0.44' } });
    expect(bgSlider).toHaveAttribute('aria-valuetext', '44 percent');
    expect(announcements).toEqual([]);

    // 5. Pause -> pauses background playback, still silent
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause take' }));
    });
    expect(monitorPauseSpy).toHaveBeenCalledTimes(1);
    expect(announcements).toEqual([]);

    // 6. Resume -> resumes background playback, still silent
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume take' }));
    });
    expect(monitorResumeSpy).toHaveBeenCalledTimes(1);
    expect(announcements).toEqual([]);

    // 7. Stop & Save -> the SAME Record button stops, saves and returns to idle.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    });
    await waitFor(() => expect(latestStore.project.recordings).toHaveLength(1));
    expect(monitorStopSpy).toHaveBeenCalled();
    // Saving a take gives exactly ONE calm confirmation — the singer must KNOW
    // the recording was kept (total silence felt like it had been thrown away).
    expect(announcements).toHaveLength(1);
    expect(announcements[0]).toContain('Take saved');

    // Original backing track volume untouched at 0.90!
    expect(latestStore.project.tracks.find((t) => t.id === backingTrackId)?.volume).toBeCloseTo(0.9, 5);
  });

  it('Instrument Recording: keeps Stop button static, hides ticking duration from TalkBack, and silences chord/sample-loading/ducking chatter', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue(undefined);
    vi.spyOn(instrumentEngine, 'playNote').mockResolvedValue({
      token: 1,
      midi: 60,
      instrumentId: 'grand-piano',
      channel: 'melody',
      stop: vi.fn(),
    });
    vi.spyOn(instrumentEngine, 'renderToAudioData').mockResolvedValue(
      audioData([new Float32Array(2205).fill(0.18), new Float32Array(2205).fill(0.18)], 44100),
    );
    vi.spyOn(BackgroundPlaybackMonitor.prototype, 'start').mockResolvedValue({
      started: true,
      trackCount: 1,
      clipCount: 1,
      duration: 5,
      originalTrackVolumes: { v1: 0.85 },
      appliedMonitorGain: 0.38,
    });
    vi.spyOn(BackgroundPlaybackMonitor.prototype, 'stop').mockImplementation(() => {});

    let latestStore!: ProjectStore;
    const announcements: string[] = [];

    const { container } = render(
      <InstrumentRecorderHarness
        onStore={(s) => { latestStore = s; }}
        onAnnouncements={(msg) => announcements.push(msg)}
      />,
    );
    await waitFor(() => expect(latestStore?.loading).toBe(false));

    // Seed an existing background vocal clip
    const v1 = latestStore.project.tracks[0].id;
    await act(async () => {
      await latestStore.addClip(v1, audioData([new Float32Array(4410).fill(0.1)], 44100), 'Vocal Guide');
    });

    // Enable arranger mode too so chord pill is visible and verified silent
    fireEvent.click(screen.getByRole('switch', { name: /Professional arranger keyboard/i }));
    announcements.length = 0;

    // Verify ONLY ONE aria-live="polite" exists (the dedicated global status region)
    expect(container.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
    expect(container.querySelector('.octave-readout')?.getAttribute('aria-live')).toBe('off');
    expect(container.querySelector('.chord-pill')?.getAttribute('aria-live')).toBe('off');

    // Start instrument recording
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Start instrument recording$/i }));
    });

    // Single crisp start announcement — zero ducking percentage spam
    expect(announcements).toEqual(['Recording started. Background music is playing.']);
    expect(container.querySelector('.inst-status-strip')?.getAttribute('aria-live')).toBe('off');

    // Stop button has 100% STATIC accessible name and STATIC inner text ("■ Stop")
    const stopBtn = screen.getByRole('button', { name: /^Stop instrument recording$/i });
    expect(stopBtn.textContent?.trim()).toBe('■ Stop');

    // Separate visual recording timer is hidden from TalkBack (aria-hidden="true")
    const recTimer = container.querySelector('.rec-timer');
    expect(recTimer).not.toBeNull();
    expect(recTimer?.getAttribute('aria-hidden')).toBe('true');

    // Play notes while recording and wait across multiple 60ms timer ticks
    const c4 = screen.getByRole('button', { name: /Right hand piano key C4/i });
    fireEvent.pointerDown(c4);
    await new Promise((r) => setTimeout(r, 260));
    fireEvent.pointerUp(c4);

    // Stop button text & accessible name NEVER mutated across timer ticks!
    expect(stopBtn.getAttribute('aria-label')).toBe('Stop instrument recording');
    expect(stopBtn.textContent?.trim()).toBe('■ Stop');

    // Zero additional TalkBack announcements during playing/recording!
    expect(announcements).toEqual(['Recording started. Background music is playing.']);

    // Stop recording -> announces stopping & saved cleanly once each
    await act(async () => {
      fireEvent.click(stopBtn);
    });
    await waitFor(() => expect(announcements).toContain('Recording saved.'));
    expect(announcements).toEqual([
      'Recording started. Background music is playing.',
      'Recording stopped. Saving your take.',
      'Recording saved.',
    ]);
  });

  it('Full-App Audit: AccessibleProgress quantizes milestones with aria-live="off", EffectsPanel pitch buttons & ArrangerControls chord readout avoid live spam', () => {
    // 1. AccessibleProgress quantizes aria-valuenow to 25% milestones and silences visual % text
    const { rerender, container: progContainer } = render(
      <AccessibleProgress progress={0.13} message="Exporting mix" />,
    );
    const bar = screen.getByRole('progressbar', { name: 'Exporting mix' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    expect(progContainer.querySelectorAll('[aria-live="polite"]')).toHaveLength(0);
    expect(progContainer.querySelector('span')?.getAttribute('aria-live')).toBe('off');

    rerender(<AccessibleProgress progress={0.37} message="Exporting mix" />);
    expect(bar.getAttribute('aria-valuenow')).toBe('25');

    rerender(<AccessibleProgress progress={0.62} message="Exporting mix" />);
    expect(bar.getAttribute('aria-valuenow')).toBe('50');

    rerender(<AccessibleProgress progress={1} message="Exporting mix" />);
    expect(bar.getAttribute('aria-valuenow')).toBe('100');

    // 2. TrackControls pitch row does NOT wrap buttons in aria-live="polite"
    const track = makeTrack('Voice 1');
    const { container: effectsContainer } = render(
      <TrackControls
        track={track}
        busy={false}
        onPitch={vi.fn()}
        onPreviewPitch={vi.fn()}
        onPreviewOriginal={vi.fn()}
        onVolume={vi.fn()}
        onMute={vi.fn()}
        onSolo={vi.fn()}
        onRename={vi.fn()}
        onDuplicate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(effectsContainer.querySelectorAll('[aria-live="polite"]')).toHaveLength(0);
    const volSlider = screen.getByRole('slider', { name: 'Voice 1 volume fader' });
    expect(volSlider).toHaveAttribute('aria-valuetext', '100 percent');

    // 3. ArrangerControls chord status uses aria-live="off" (never interrupts keyboard playing)
    const { container: arrangerContainer } = render(
      <ArrangerControls
        style="worship"
        section="mainA"
        tempo={90}
        timeSig="4/4"
        transpose={0}
        masterVolume={0.85}
        accompVolume={0.8}
        splitPoint={60}
        singleFingerMode={false}
        metronome={false}
        partVolumes={DEFAULT_VOLUMES}
        currentChordName="C# Minor"
        onStyleChange={vi.fn()}
        onSection={vi.fn()}
        onTempo={vi.fn()}
        onTimeSig={vi.fn()}
        onTranspose={vi.fn()}
        onMasterVolume={vi.fn()}
        onAccompVolume={vi.fn()}
        onSplitPoint={vi.fn()}
        onChordMode={vi.fn()}
        onMetronome={vi.fn()}
        onPartVolume={vi.fn()}
        onTapTempo={vi.fn()}
      />,
    );
    expect(arrangerContainer.querySelectorAll('[aria-live="polite"]')).toHaveLength(0);
    expect(arrangerContainer.querySelector('.current-chord')?.getAttribute('aria-live')).toBe('off');
  });
});
