import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { InstrumentStudio } from './InstrumentStudio';
import { InstrumentKeyboard } from './InstrumentKeyboard';
import { useProjectStore } from '../store/projectStore';
import { instrumentEngine, SampleUnavailableError } from '../audio/instrumentEngine';
import { accompanimentEngine } from '../audio/accompanimentEngine';
import { audioData } from '../audio/dsp';

function StudioHarness({ onStoreReady }: { onStoreReady?: (store: ReturnType<typeof useProjectStore>) => void }) {
  const store = useProjectStore({ autosave: false });
  onStoreReady?.(store);
  return <InstrumentStudio store={store} />;
}

describe('InstrumentStudio, Compact Piano Keyboard & Arranger Left-Hand Fix', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    accompanimentEngine.stop();
    instrumentEngine.stopAll();
  });

  it('displays authentic Keyboards, Strings/Orchestral, Indian, and Synth/Brass/Choir instruments cleanly in collapsible picker', () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    render(<StudioHarness />);

    // Default Keyboards category includes Grand Piano, Electric Piano, Upright Piano, Soft Piano, Organ
    expect(screen.getByRole('listitem', { name: /^Grand Piano,/i })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: /^Soft Piano,/i })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: /^Upright Piano,/i })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: /^Electric Piano,/i })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: /^Organ,/i })).toBeInTheDocument();

    // Strings & Orchestral category
    fireEvent.click(screen.getByRole('tab', { name: /Strings & Orchestral category/i }));
    expect(screen.getByText('Solo Violin')).toBeInTheDocument();
    expect(screen.getByText('Violin Section')).toBeInTheDocument();
    expect(screen.getByText('Viola')).toBeInTheDocument();
    expect(screen.getByText('Cello')).toBeInTheDocument();
    expect(screen.getByText('Double Bass')).toBeInTheDocument();
    expect(screen.getByText('Orchestral Strings')).toBeInTheDocument();
    expect(screen.getByText('Cinematic Strings')).toBeInTheDocument();
    expect(screen.getByText('Pizzicato Strings')).toBeInTheDocument();
    expect(screen.queryByRole('listitem', { name: /^Grand Piano,/i })).not.toBeInTheDocument();

    // Indian category
    fireEvent.click(screen.getByRole('tab', { name: /Indian category/i }));
    expect(screen.getByText('Tabla')).toBeInTheDocument();
    expect(screen.getByText('Tanpura')).toBeInTheDocument();
    expect(screen.getByText('Flute')).toBeInTheDocument();
    expect(screen.getByText('Harmonium')).toBeInTheDocument();

    // Synth, Brass & Choir category
    fireEvent.click(screen.getByRole('tab', { name: /Synth, Brass & Choir category/i }));
    expect(screen.getByText('Synth Pad')).toBeInTheDocument();
    expect(screen.getByText('Brass')).toBeInTheDocument();
    expect(screen.getByText('Choir')).toBeInTheDocument();
    expect(screen.getByText('Woodblock')).toBeInTheDocument();

    // Picker collapses cleanly with 1 tap so keyboard stays main focus
    fireEvent.click(screen.getByRole('button', { name: /Collapse instrument picker/i }));
    expect(screen.queryByRole('tablist', { name: /Instrument categories/i })).not.toBeInTheDocument();
  });

  it('supports selectable Octaves 2–6 and Key & Scale panel (C# Minor) without deleting existing recordings', async () => {
    let latestStore!: ReturnType<typeof useProjectStore>;
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();

    render(<StudioHarness onStoreReady={(s) => { latestStore = s; }} />);

    // Add an existing vocal recording to ensure Key/Scale changes NEVER reset or delete recordings
    const vocalTrackId = latestStore.project.tracks[0].id;
    await act(async () => {
      await latestStore.addClip(vocalTrackId, audioData([new Float32Array(4410).fill(0.1)], 44100), 'Existing Vocal');
    });

    // Switch octave range to full Octaves 2–6
    fireEvent.click(screen.getByRole('button', { name: /Show Octaves 2–6/i }));
    expect(screen.getByRole('button', { name: /Piano key C2/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Piano key C6/i })).toBeInTheDocument();

    // Open compact collapsible Key & Scale panel and choose C# Minor
    fireEvent.click(screen.getByRole('button', { name: /Key and Scale panel/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Key C#$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Minor scale$/i }));

    // The keyboard becomes the scale: only C# minor notes are drawn, each key
    // the next note of the key, and C natural (not in C# minor) is gone.
    expect(screen.getByRole('button', { name: /Piano key C#3, degree 1, scale root/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Piano key E3, degree 3/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Piano key C4$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Piano key C4,/i })).not.toBeInTheDocument();
    // Only the notes of C# minor are left: C#, D#, E, F#, G#, A, B. The notes
    // that belong to no degree of the key (C, D, F, A#) are not on the keyboard
    // at all, so they cannot be pressed and are not shown greyed out.
    for (const foreign of ['C', 'D', 'F', 'A#']) {
      expect(
        screen.queryByRole('button', { name: new RegExp(`Piano key ${foreign.replace('#', '\\#')}3,`) }),
        `${foreign}3 should be gone`,
      ).not.toBeInTheDocument();
    }
    // The sharps that DO belong are still there.
    expect(screen.getByRole('button', { name: /Piano key D#3, degree 2/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Piano key F#3, degree 4/i })).toBeInTheDocument();

    // Existing recording is 100% preserved
    expect(latestStore.project.tracks[0].clips.length).toBe(1);
    expect(latestStore.project.tracks[0].clips[0].name).toBe('Existing Vocal');
  });

  it('fixes left-hand piano keyboard: plays real polyphonic notes AND detects key/scale-aware chords & accompaniment', async () => {
    let tokenCounter = 1;
    const stopSpies = new Map<number, ReturnType<typeof vi.fn>>();
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const playSpy = vi.spyOn(instrumentEngine, 'playNote').mockImplementation(async (midi, _vel, instrumentId, opts) => {
      const stopFn = vi.fn();
      stopSpies.set(midi, stopFn);
      return {
        token: tokenCounter++,
        midi,
        instrumentId,
        channel: opts?.channel ?? 'live',
        stop: stopFn,
      };
    });

    render(<StudioHarness />);

    // Select C# Minor in Key & Scale panel
    fireEvent.click(screen.getByRole('button', { name: /Key and Scale panel/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Key C#$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Minor scale$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Close Key and Scale panel/i }));

    // Enable Arranger Mode (split at C4 = MIDI 60; Octaves 3–5 gives left hand C3..B3, right hand C4..C5)
    fireEvent.click(screen.getByRole('switch', { name: /Professional arranger keyboard/i }));

    // Press left-hand C#3 (MIDI 49) — MUST play authentic Grand Piano C#3 AND detect C# Minor chord!
    const lhCSharp3 = screen.getByRole('button', { name: /Left hand piano key C#3/i });
    const lhGSharp3 = screen.getByRole('button', { name: /Left hand piano key G#3/i });

    fireEvent.pointerDown(lhCSharp3);
    await waitFor(() => {
      const liveCalls = playSpy.mock.calls.filter(([, , , opts]) => opts?.channel === 'live');
      expect(liveCalls.some(([m, , id]) => m === 49 && id === 'grand-piano')).toBe(true);
    });
    expect(screen.getByText(/LH Chords \+ Notes · C# Minor/i)).toBeInTheDocument();

    // Press second left-hand bass note G#3 (MIDI 56) simultaneously (polyphony!)
    fireEvent.pointerDown(lhGSharp3);
    await waitFor(() => {
      const liveCalls = playSpy.mock.calls.filter(([, , , opts]) => opts?.channel === 'live');
      expect(liveCalls.some(([m, , id]) => m === 56 && id === 'grand-piano')).toBe(true);
    });

    // Release ONLY C#3 — G#3 must NOT be cut off!
    fireEvent.pointerUp(lhCSharp3);
    expect(stopSpies.get(49)).toHaveBeenCalledTimes(1);
    expect(stopSpies.get(56)).not.toHaveBeenCalled();
  });

  it('records simultaneous chord notes while preserving existing vocal track volume & clips, saving cleanly to ONE new track', async () => {
    let latestStore!: ReturnType<typeof useProjectStore>;
    let tokenCounter = 1;
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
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
        return audioData([new Float32Array(len).fill(0.25), new Float32Array(len).fill(0.2)], sampleRate);
      },
    );

    render(<StudioHarness onStoreReady={(s) => { latestStore = s; }} />);

    // Add an existing vocal clip on Voice 1 with custom volume 0.87
    const vocalTrackId = latestStore.project.tracks[0].id;
    await act(async () => {
      latestStore.setTrackVolume(vocalTrackId, 0.87);
      await latestStore.addClip(vocalTrackId, audioData([new Float32Array(4410).fill(0.1)], 44100), 'Lead Vocal');
    });
    const initialTrackCount = latestStore.project.tracks.length;

    // Backing monitor slider appears defaulted to 38% (ducking)
    const bgSlider = screen.getByRole('slider', { name: /^Background monitor volume$/i });
    expect(Number((bgSlider as HTMLInputElement).value)).toBeCloseTo(0.38, 2);

    // Select Guitar -> Acoustic Guitar
    fireEvent.click(screen.getByRole('tab', { name: /Guitar category/i }));
    fireEvent.click(screen.getByRole('listitem', { name: /^Acoustic Guitar,/i }));

    // Start recording while existing vocal track plays
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Start instrument recording/i }));
    });

    // Play a simultaneous C major chord (C4=60, E4=64, G4=67)
    const c4 = screen.getByRole('button', { name: /Piano key C4/i });
    const e4 = screen.getByRole('button', { name: /Piano key E4/i });
    const g4 = screen.getByRole('button', { name: /Piano key G4/i });
    fireEvent.pointerDown(c4);
    fireEvent.pointerDown(e4);
    fireEvent.pointerDown(g4);

    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(3));
    expect(playSpy.mock.calls.map((c) => [c[0], c[2]])).toEqual([
      [60, 'acoustic-guitar'],
      [64, 'acoustic-guitar'],
      [67, 'acoustic-guitar'],
    ]);

    fireEvent.pointerUp(e4);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stop instrument recording/i }));
    });

    await waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
    const [recordedEvents, renderedInstId] = renderSpy.mock.calls[0];
    expect(renderedInstId).toBe('acoustic-guitar');
    expect(recordedEvents.map((e) => e.midi).sort()).toEqual([60, 64, 67]);

    // Exactly ONE new track added; Voice 1's clip and ORIGINAL 0.87 volume remain untouched!
    await waitFor(() => {
      expect(latestStore.project.tracks.length).toBe(initialTrackCount + 1);
    });
    expect(latestStore.project.tracks[0].volume).toBe(0.87);
    expect(latestStore.project.tracks[0].clips.length).toBe(1);
    expect(latestStore.project.tracks[0].clips[0].name).toBe('Lead Vocal');

    const newTrack = latestStore.project.tracks[latestStore.project.tracks.length - 1];
    expect(newTrack.name).toBe('Acoustic Guitar Track');
    expect(newTrack.clips.length).toBe(1);
  });

  it('surfaces missing genuine sample errors cleanly in an accessible alert banner', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    vi.spyOn(instrumentEngine, 'playNote').mockRejectedValue(
      new SampleUnavailableError('grand-piano', 60, 'https://example.invalid/C4.mp3', 'HTTP 404'),
    );

    render(<StudioHarness />);
    fireEvent.pointerDown(screen.getByRole('button', { name: /Piano key C4/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Grand Piano');
    expect(alert.textContent).toContain('HTTP 404');
  });

  it('does not re-announce the same sample error on every key press', async () => {
    // The reported bug: a missing sample made role="alert" repeat the sentence
    // on every note, so the user heard "sample is not available" continuously
    // instead of playing. The banner may exist, but it must not be re-created
    // (re-announced) by a repeat failure.
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    vi.spyOn(instrumentEngine, 'playNote').mockRejectedValue(
      new SampleUnavailableError('grand-piano', 60, 'https://example.invalid/C4.mp3', 'HTTP 404'),
    );

    const { container } = render(<StudioHarness />);
    fireEvent.pointerDown(screen.getByRole('button', { name: /Piano key C4/i }));
    const firstAlert = await screen.findByRole('alert');
    expect(firstAlert.textContent).toContain('Grand Piano');

    // Hammer several more keys, all failing the same way.
    for (const key of [/Piano key D4/i, /Piano key E4/i, /Piano key C4/i]) {
      fireEvent.pointerDown(screen.getByRole('button', { name: key }));
    }
    await new Promise((r) => setTimeout(r, 60));

    // Exactly one alert element, and it is the SAME node: the message was not
    // torn down and rebuilt, which is what makes a screen reader speak again.
    const alerts = container.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toBe(firstAlert);
  });

  it('offers a one-tap Undo take that removes exactly the recording just saved', async () => {
    let latestStore!: ReturnType<typeof useProjectStore>;
    let tokenCounter = 1;
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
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
        return audioData([new Float32Array(len).fill(0.2)], sampleRate);
      },
    );

    render(<StudioHarness onStoreReady={(s) => { latestStore = s; }} />);

    // A vocal take already exists. Undo take must never touch it.
    const vocalTrackId = latestStore.project.tracks[0].id;
    await act(async () => {
      await latestStore.addClip(vocalTrackId, audioData([new Float32Array(4410).fill(0.1)], 44100), 'My real vocal', 0, { recording: true });
    });
    const vocalClips = latestStore.project.tracks[0].clips.length;

    // Nothing has been recorded yet, so there is nothing to undo.
    expect(screen.queryByRole('button', { name: /Undo take/i })).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Start instrument recording/i }));
    });
    fireEvent.pointerDown(screen.getByRole('button', { name: /Piano key C4/i }));
    await new Promise((r) => setTimeout(r, 150));
    fireEvent.pointerUp(screen.getByRole('button', { name: /Piano key C4/i }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stop instrument recording/i }));
    });

    // The take lands on its own new track, and undo is offered immediately.
    const afterTake = latestStore.project.tracks.length;
    expect(afterTake).toBeGreaterThan(1);
    const undoBtn = await screen.findByRole('button', { name: /Undo take/i });

    await act(async () => {
      fireEvent.click(undoBtn);
    });

    // Only the new take is gone. The vocal take survives, and the offer is
    // withdrawn because there is nothing left to undo.
    expect(latestStore.project.tracks.length).toBe(afterTake - 1);
    const vocal = latestStore.project.tracks.find((t) => t.id === vocalTrackId);
    expect(vocal?.clips.length).toBe(vocalClips);
    expect(vocal?.clips.some((c) => c.name === 'My real vocal')).toBe(true);
    expect(screen.queryByRole('button', { name: /Undo take/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Take removed/i)).toBeInTheDocument();
  });

  it('Arranger mode records melody and accompaniment onto clean separate tracks without duplicate copies', async () => {
    let latestStore!: ReturnType<typeof useProjectStore>;
    let tokenCounter = 1;
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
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

    fireEvent.click(screen.getByRole('switch', { name: /Professional arranger keyboard/i }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Start instrument recording/i }));
    });

    const leftC = screen.getByRole('button', { name: /Left hand piano key C3/i });
    const rightG = screen.getByRole('button', { name: /Right hand piano key G4/i });
    fireEvent.pointerDown(leftC);
    fireEvent.pointerDown(rightG);
    await new Promise((r) => setTimeout(r, 200));
    fireEvent.pointerUp(rightG);
    fireEvent.pointerUp(leftC);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stop instrument recording/i }));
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
    const c4Key = screen.getByRole('button', { name: /Piano key C4/i });
    const e4Key = screen.getByRole('button', { name: /Piano key E4/i });

    fireEvent.click(sustainSwitch);
    expect(sustainSwitch).toHaveAttribute('aria-checked', 'true');

    fireEvent.pointerDown(c4Key);
    fireEvent.pointerUp(c4Key);
    fireEvent.pointerDown(e4Key);
    fireEvent.pointerUp(e4Key);
    expect(onNoteOn).toHaveBeenCalledTimes(2);
    expect(onNoteOff).not.toHaveBeenCalled();

    fireEvent.click(sustainSwitch);
    expect(sustainSwitch).toHaveAttribute('aria-checked', 'false');
    expect(onNoteOff).toHaveBeenCalledTimes(2);
    expect(onNoteOff.mock.calls.map((c) => c[0]).sort()).toEqual([60, 64]);
  });
});
