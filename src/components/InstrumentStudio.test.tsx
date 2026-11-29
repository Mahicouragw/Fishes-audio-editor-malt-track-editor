import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { InstrumentStudio } from './InstrumentStudio';
import { InstrumentKeyboard } from './InstrumentKeyboard';
import { useProjectStore } from '../store/projectStore';
import { instrumentEngine, SampleUnavailableError } from '../audio/instrumentEngine';
import { accompanimentEngine } from '../audio/accompanimentEngine';
import { audioData } from '../audio/dsp';

function StudioHarness({ onStoreReady }: { onStoreReady?: (store: ReturnType<typeof useProjectStore>) => void }) {
  const store = useProjectStore();
  onStoreReady?.(store);
  return <InstrumentStudio store={store} />;
}

describe('InstrumentStudio & InstrumentKeyboard', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    accompanimentEngine.stop();
    instrumentEngine.stopAll();
  });

  it('displays genuine Other Instruments (String Ensemble, Brass Section, Concert Flute, Woodblock) instead of keyboards', () => {
    render(<StudioHarness />);

    fireEvent.click(screen.getByRole('listitem', { name: /Other Instruments category/i }));
    expect(screen.getByText('String Ensemble')).toBeInTheDocument();
    expect(screen.getByText('Brass Section')).toBeInTheDocument();
    expect(screen.getByText('Concert Flute')).toBeInTheDocument();
    expect(screen.getByText('Woodblock')).toBeInTheDocument();
    expect(screen.queryByText('Grand Piano')).not.toBeInTheDocument();
  });

  it('records simultaneous chord notes while existing vocal tracks remain intact and saves cleanly to a single new track', async () => {
    let latestStore!: ReturnType<typeof useProjectStore>;

    // Spy on instrumentEngine playback & sample rendering to verify exact chord capture and store persistence
    let tokenCounter = 1;
    const playSpy = vi.spyOn(instrumentEngine, 'playNote').mockImplementation(async (midi, _vel, instrumentId, opts) => ({
      token: tokenCounter++,
      midi,
      instrumentId,
      channel: opts?.channel ?? 'live',
      stop: vi.fn(),
    }));
    const renderSpy = vi.spyOn(instrumentEngine, 'renderToAudioData').mockImplementation(
      async (_events, _instrumentId, totalDuration, sampleRate = 44100) => {
        const len = Math.max(1, Math.ceil(totalDuration * sampleRate));
        const left = new Float32Array(len).fill(0.25);
        const right = new Float32Array(len).fill(0.2);
        return audioData([left, right], sampleRate);
      },
    );

    render(<StudioHarness onStoreReady={(s) => { latestStore = s; }} />);

    // Add an existing vocal clip to Voice 1 so we verify recording over an existing vocal track
    const vocalTrackId = latestStore.project.tracks[0].id;
    const vocalData = audioData([new Float32Array(4410).fill(0.1)], 44100);
    await act(async () => {
      await latestStore.addClip(vocalTrackId, vocalData, 'Lead Vocal');
    });
    const initialTrackCount = latestStore.project.tracks.length;
    expect(latestStore.project.tracks[0].clips.length).toBe(1);

    // Navigate: Instruments -> Guitar -> Acoustic Guitar
    fireEvent.click(screen.getByRole('listitem', { name: /^Instruments category/i }));
    fireEvent.click(screen.getByRole('listitem', { name: /Guitar instruments/i }));
    fireEvent.click(screen.getByRole('listitem', { name: /^Acoustic Guitar,/i }));

    // Start recording while existing vocal track plays
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Record instrument while listening to background tracks/i }));
    });

    // Play a simultaneous C major chord (C4=60, E4=64, G4=67)
    const c4 = screen.getByRole('listitem', { name: /C4 .*MIDI 60/i });
    const e4 = screen.getByRole('listitem', { name: /E4 .*MIDI 64/i });
    const g4 = screen.getByRole('listitem', { name: /G4 .*MIDI 67/i });

    fireEvent.pointerDown(c4);
    fireEvent.pointerDown(e4);
    fireEvent.pointerDown(g4);

    // Verify all 3 chord notes triggered Acoustic Guitar simultaneously
    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(3));
    expect(playSpy.mock.calls.map((c) => [c[0], c[2]])).toEqual([
      [60, 'acoustic-guitar'],
      [64, 'acoustic-guitar'],
      [67, 'acoustic-guitar'],
    ]);

    // Release E4 while C4 and G4 stay held, then stop recording
    fireEvent.pointerUp(e4);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stop recording/i }));
    });

    // renderToAudioData must receive all 3 chord notes (including C4 & G4 flushed on stop) with exact instrument ID
    await waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
    const [recordedEvents, renderedInstId] = renderSpy.mock.calls[0];
    expect(renderedInstId).toBe('acoustic-guitar');
    expect(recordedEvents.map((e) => e.midi).sort()).toEqual([60, 64, 67]);

    // Verify exactly ONE new Acoustic Guitar track was added with ONE clip, and existing Voice 1 vocal clip is untouched!
    await waitFor(() => {
      expect(latestStore.project.tracks.length).toBe(initialTrackCount + 1);
    });
    expect(latestStore.project.tracks[0].clips.length).toBe(1);
    expect(latestStore.project.tracks[0].clips[0].name).toBe('Lead Vocal');

    const newTrack = latestStore.project.tracks[latestStore.project.tracks.length - 1];
    expect(newTrack.name).toBe('Acoustic Guitar Track');
    expect(newTrack.clips.length).toBe(1);
    expect(newTrack.clips[0].name).toBe('Acoustic Guitar Track take');
    expect(newTrack.clips[0].duration).toBeGreaterThan(0.5);
  });

  it('surfaces missing genuine sample errors cleanly in an accessible alert banner', async () => {
    vi.spyOn(instrumentEngine, 'playNote').mockRejectedValue(
      new SampleUnavailableError('grand-piano', 60, 'https://example.invalid/C4.mp3', 'HTTP 404'),
    );

    render(<StudioHarness />);
    fireEvent.click(screen.getByRole('listitem', { name: /^Instruments category/i }));
    fireEvent.click(screen.getByRole('listitem', { name: /Keyboard instruments/i }));
    fireEvent.click(screen.getByRole('listitem', { name: /^Grand Piano,/i }));

    fireEvent.pointerDown(screen.getByRole('listitem', { name: /C4 .*MIDI 60/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Grand Piano');
    expect(alert.textContent).toContain('HTTP 404');
  });

  it('Arranger mode records melody and accompaniment onto clean separate tracks without fake duplicate copies', async () => {
    let latestStore!: ReturnType<typeof useProjectStore>;
    let tokenCounter = 1;
    vi.spyOn(instrumentEngine, 'playNote').mockImplementation(async (midi, _vel, instrumentId, opts) => ({
      token: tokenCounter++,
      midi,
      instrumentId,
      channel: opts?.channel ?? 'live',
      stop: vi.fn(),
    }));
    vi.spyOn(instrumentEngine, 'renderToAudioData').mockImplementation(
      async (_events, _instrumentId, totalDuration, sampleRate = 44100) => {
        const len = Math.max(1, Math.ceil(totalDuration * sampleRate));
        return audioData([new Float32Array(len).fill(0.2), new Float32Array(len).fill(0.2)], sampleRate);
      },
    );
    const accompRenderSpy = vi.spyOn(accompanimentEngine, 'renderToAudioData').mockImplementation(
      async (totalDuration, _chords, sampleRate = 44100) => {
        const len = Math.max(1, Math.ceil(totalDuration * sampleRate));
        return audioData([new Float32Array(len).fill(0.3), new Float32Array(len).fill(0.3)], sampleRate);
      },
    );

    render(<StudioHarness onStoreReady={(s) => { latestStore = s; }} />);
    const initialTrackCount = latestStore.project.tracks.length;

    // Select Grand Piano and enable Arranger Mode
    fireEvent.click(screen.getByRole('listitem', { name: /^Instruments category/i }));
    fireEvent.click(screen.getByRole('listitem', { name: /Keyboard instruments/i }));
    fireEvent.click(screen.getByRole('listitem', { name: /^Grand Piano,/i }));
    fireEvent.click(screen.getByRole('switch', { name: /Professional arranger keyboard/i }));

    // Start recording
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Record instrument while listening to background tracks/i }));
    });

    // Trigger a left-hand chord (C3 = MIDI 48, below splitPoint 60) and a right-hand melody note (G4 = MIDI 67)
    const leftC = screen.getByRole('listitem', { name: /C3 left-hand chord control.*MIDI 48/i });
    const rightG = screen.getByRole('listitem', { name: /G4 right-hand melody.*MIDI 67/i });
    fireEvent.pointerDown(leftC);
    fireEvent.pointerDown(rightG);
    await new Promise((r) => setTimeout(r, 300));
    fireEvent.pointerUp(rightG);
    fireEvent.pointerUp(leftC);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stop recording/i }));
    });

    await waitFor(() => expect(accompRenderSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(latestStore.project.tracks.length).toBe(initialTrackCount + 2);
    });

    const addedTracks = latestStore.project.tracks.slice(initialTrackCount);
    expect(addedTracks.map((t) => t.name)).toEqual([
      'Grand Piano Track Melody',
      'Grand Piano Track Accompaniment (worship mainA)',
    ]);
    expect(addedTracks[0].clips.length).toBe(1);
    expect(addedTracks[1].clips.length).toBe(1);
  });

  it('InstrumentKeyboard holds notes while Sustain is ON and releases them cleanly when Sustain turns OFF', () => {
    const onNoteOn = vi.fn();
    const onNoteOff = vi.fn();
    render(
      <InstrumentKeyboard
        startOctave={4}
        octaves={2}
        onNoteOn={onNoteOn}
        onNoteOff={onNoteOff}
        activeNotes={new Set()}
      />,
    );

    const sustainSwitch = screen.getByRole('switch', { name: /Sustain pedal/i });
    const c4Key = screen.getByRole('listitem', { name: /C4 .*MIDI 60/i });
    const e4Key = screen.getByRole('listitem', { name: /E4 .*MIDI 64/i });

    // Enable Sustain ON
    fireEvent.click(sustainSwitch);
    expect(sustainSwitch).toHaveAttribute('aria-checked', 'true');

    // Press & release C4 and E4 — sustain pedal must keep both held (onNoteOff NOT called yet)
    fireEvent.pointerDown(c4Key);
    fireEvent.pointerUp(c4Key);
    fireEvent.pointerDown(e4Key);
    fireEvent.pointerUp(e4Key);
    expect(onNoteOn).toHaveBeenCalledTimes(2);
    expect(onNoteOff).not.toHaveBeenCalled();

    // Release Sustain OFF — both sustained notes must now be released!
    fireEvent.click(sustainSwitch);
    expect(sustainSwitch).toHaveAttribute('aria-checked', 'false');
    expect(onNoteOff).toHaveBeenCalledTimes(2);
    expect(onNoteOff.mock.calls.map((c) => c[0]).sort()).toEqual([60, 64]);
  });
});
