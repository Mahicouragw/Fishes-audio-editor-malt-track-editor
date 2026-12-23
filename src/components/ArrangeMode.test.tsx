import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ArrangeMode } from './ArrangeMode';
import type { Project } from '../types';
import type { ProjectStore } from '../store/projectStore';
import { audioData } from '../audio/dsp';

const importAudioData = vi.fn(async (_data: unknown, name: string, trackId: string, start: number) => {
  // Really land a clip on the track, so repeat-my-parts sees it like the real store.
  const tracks = (makeStoreRef.current?.project.tracks ?? []) as Array<{ id: string; clips: unknown[] }>;
  const track = tracks.find((t) => t.id === trackId);
  track?.clips.push({ id: `clip-${name}-${start}`, assetId: 'asset-1', name, start, sourceStart: 0, duration: 1, gain: 1, effects: [] });
  return 'asset-1';
});
const makeStoreRef: { current: ProjectStore | null } = { current: null };

vi.mock('../audio/decode', () => ({
  decodeAudioFile: vi.fn(async () => audioData([new Float32Array(4410)], 44100)),
  validateMediaFile: vi.fn(() => null),
  audioDataToAudioBuffer: vi.fn(async () => ({ duration: 1 })),
}));

vi.mock('../audio/audioContext', () => ({
  getSharedAudioContext: vi.fn(() => ({
    state: 'running',
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => undefined),
    createBufferSource: vi.fn(() => ({ buffer: null, connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null })),
    createOscillator: vi.fn(() => ({ frequency: { value: 0 }, connect: vi.fn(() => ({ connect: vi.fn() })), start: vi.fn(), stop: vi.fn() })),
    createGain: vi.fn(() => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn(() => ({ connect: vi.fn() })) })),
  })),
}));

vi.mock('../audio/mixdown', () => ({
  prepareClipData: vi.fn(async () => audioData([new Float32Array(4410).fill(0.1)], 44100)),
}));

vi.mock('../audio/arrangeCards', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../audio/arrangeCards')>();
  return {
    ...actual,
    renderArrangeCard: vi.fn(async () => audioData([new Float32Array(4410).fill(0.2), new Float32Array(4410).fill(0.2)], 44100)),
  };
});

function makeStore(): ProjectStore {
  const project = {
    id: 'p1',
    title: 'Test',
    createdAt: 0,
    updatedAt: 0,
    tracks: [],
    harmonies: [],
    selection: null,
    selectedTrackId: null,
    selectedClipId: null,
    zoom: 1,
    recordings: [],
    media: [],
    tempo: 100,
    exportSettings: {},
  } as unknown as Project;
  const store = {
    project,
    settings: { maxFileSizeMB: 100 },
    announce: vi.fn(),
    updateProject: vi.fn((fn: (p: Project) => Project) => { fn(project); return project; }),
    addTrack: vi.fn((name: string) => {
      const id = `tr-${project.tracks.length + 1}`;
      project.tracks.push({
        id, name, volume: 1, pan: 0, delayMs: 0, delayFeedback: 0.35, delayMix: 0,
        muted: false, solo: false, pitchSemis: 0, pitchFineCents: 0,
        clips: [], vocal: {}, automationRegions: [],
      } as never);
      return id;
    }),
    importAudioData,
    importWithNewTrack: vi.fn(async () => ({ trackId: 'tr-song', assetId: 'a-song' })),
    deleteClip: vi.fn(),
    setTrackVolume: vi.fn(),
    toggleMute: vi.fn(),
    addAutomationRegion: vi.fn(() => 'region-1'),
    updateAutomationRegion: vi.fn(),
    updateClip: vi.fn(),
  } as unknown as ProjectStore;
  makeStoreRef.current = store;
  return store;
}

function renderPanel(store: ProjectStore, position = 0) {
  return render(
    <ArrangeMode store={store} position={position} playing={false}
      onPlay={() => {}} onPause={() => {}} onSkip={() => {}} />,
  );
}

function turnOnArrange() {
  fireEvent.click(screen.getByRole('checkbox', { name: 'Arrange mode' }));
}

describe('Arrange mode — the user builds the song from cards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('has an "Arrange mode" option; turning it on shows imports, tempo, scale and cards', () => {
    renderPanel(makeStore());
    expect(screen.getByText(/Turn on Arrange mode/i)).toBeTruthy();
    turnOnArrange();
    expect(screen.getByLabelText('Import vocal')).toBeTruthy();
    expect(screen.getByLabelText('Import audio track')).toBeTruthy();
    expect(screen.getByLabelText('Tempo in beats per minute')).toBeTruthy();
    expect(screen.getByLabelText('Scale type')).toBeTruthy();
    expect(screen.getByLabelText('Root note')).toBeTruthy();
    expect(screen.getByLabelText('Instrument')).toBeTruthy();
    expect(screen.getByLabelText('Cards for C minor')).toBeTruthy();
  });

  it('C# minor puts C# minor first and C# second — and nothing outside the scale', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Root note'), { target: { value: 'C#' } });
    fireEvent.change(screen.getByLabelText('Scale type'), { target: { value: 'minor' } });
    const items = screen.getByLabelText('Cards for C# minor').querySelectorAll('li');
    expect(items[0].textContent).toContain('C# minor');
    expect(items[1].textContent).toContain('C#');
    expect(screen.getByText('Only the notes and chords of C# minor are shown.')).toBeTruthy();
    expect(screen.queryByText('C major')).toBeNull();
  });

  it('every card can be played and copied, with screen-reader names', () => {
    renderPanel(makeStore());
    turnOnArrange();
    expect(screen.getByLabelText('Preview C minor chord')).toBeTruthy();
    expect(screen.getByLabelText('Copy C minor chord')).toBeTruthy();
    expect(screen.getByLabelText('Preview C note')).toBeTruthy();
  });

  it('copy a card, then paste it at the playhead — it lands on the instrument track at that time', async () => {
    const store = makeStore();
    renderPanel(store, 4);
    turnOnArrange();
    fireEvent.click(screen.getByLabelText('Copy C minor chord'));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Copied C minor'));
    const paste = screen.getByRole('button', { name: /Paste C minor at/ });
    expect(paste.textContent).toContain('Paste C minor here');
    expect(paste.getAttribute('aria-label')).toBe('Paste C minor at 4 seconds');
    fireEvent.click(paste);
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    const [, label, trackId, at] = importAudioData.mock.calls[0] as unknown as [unknown, string, string, number];
    expect(label).toBe('C minor');
    expect(at).toBe(4);
    expect(trackId).toBe('tr-1'); // the freshly created "Arrange Piano" track
    expect(store.addTrack).toHaveBeenCalledWith('Arrange Piano', expect.anything());
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Pasted C minor at 4 seconds'));
  });

  it('changing tempo updates the project', () => {
    const store = makeStore();
    renderPanel(store);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Tempo in beats per minute'), { target: { value: '120' } });
    expect(store.project.tempo).toBe(120);
  });

  it('melody and chords can repeat: pasting 4 times lays 4 parts on the bar grid', async () => {
    const store = makeStore();
    renderPanel(store, 4);
    turnOnArrange();
    fireEvent.click(screen.getByLabelText('Copy C minor chord'));
    fireEvent.change(screen.getByLabelText('How many times to paste'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Repeat every how many bars'), { target: { value: '2' } });
    const paste = screen.getByRole('button', { name: /Paste C minor 4 times at 4 seconds/ });
    expect(paste.textContent).toContain('Paste C minor × 4 here');
    fireEvent.click(paste);
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(4));
    const starts = importAudioData.mock.calls.map((c) => (c as unknown[])[3] as number);
    // bar at 100 BPM = 2.4 s; every 2 bars = 4.8 s apart, from 4 s.
    expect(starts).toEqual([4, 4 + 4.8, 4 + 9.6, 4 + 14.4]);
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Pasted C minor 4 times, every 2 bars at 4 seconds'));
  });

  it('loops can be imported, played, copied and pasted at the chosen time', async () => {
    const store = makeStore();
    renderPanel(store, 7);
    turnOnArrange();
    const loopFile = new File([new Uint8Array([1, 2, 3, 4])], 'dholak groove.wav', { type: 'audio/wav' });
    fireEvent.change(screen.getByLabelText('Loop files'), { target: { files: [loopFile] } });
    await waitFor(() => expect(screen.getByLabelText('Imported loops')).toBeTruthy());
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Imported 1 loop'));
    expect(screen.getByLabelText('Play loop dholak groove')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Copy loop dholak groove'));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Copied loop dholak groove'));
    fireEvent.click(screen.getByRole('button', { name: /Paste dholak groove at 7 seconds/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    const [, label, trackId, at] = importAudioData.mock.calls[0] as unknown as [unknown, string, string, number];
    expect(label).toBe('dholak groove');
    expect(trackId).toBe('tr-1'); // the freshly created "Arrange Loops" track
    expect(at).toBe(7);
    expect(store.addTrack).toHaveBeenCalledWith('Arrange Loops', expect.anything());
  });

  it('selecting Drums shows the real kit names and the drum sound names, each playable and copyable', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'drums' } });
    const kit = screen.getByLabelText('Drum kit') as HTMLSelectElement;
    const kitNames = Array.from(kit.options).map((o) => o.textContent);
    expect(kitNames).toContain('DJ / Club Kit');
    expect(kitNames).toContain('Dhol'); // the "double" drum, by its own name
    expect(kitNames).toContain('Tabla');
    // Drum sounds appear by name, with screen-reader labels.
    expect(screen.getByLabelText('Preview Kick drum')).toBeTruthy();
    expect(screen.getByLabelText('Copy Snare drum')).toBeTruthy();
    // No chord cards in drum mode.
    expect(screen.queryByLabelText('Cards for C minor')).toBeNull();
  });

  it('selecting Tabla shows the hand-drum strokes (Ge, Na, Tin…)', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'tabla' } });
    expect(screen.getByLabelText('Preview Bayan bass stroke (Ge)')).toBeTruthy();
    expect(screen.getByLabelText('Preview Dayan ringing stroke (Tin)')).toBeTruthy();
  });

  it('pasting the same instrument twice keeps ONE clean track, and its volume slider drives all of it', async () => {
    const store = makeStore();
    renderPanel(store, 0);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Scale type'), { target: { value: 'major' } });
    fireEvent.click(screen.getByLabelText('Copy C major chord'));
    fireEvent.click(screen.getByRole('button', { name: /Paste C major at/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByLabelText('Copy G major chord'));
    fireEvent.click(screen.getByRole('button', { name: /Paste G major at/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(2));
    // ONE piano track — never "Arrange Piano 2".
    const pianoTracks = store.project.tracks.filter((t) => t.name.startsWith('Arrange Piano'));
    expect(pianoTracks).toHaveLength(1);
    expect(store.addTrack).toHaveBeenCalledTimes(1);
    // The instrument volume slider exists and controls that one track.
    const volume = screen.getByLabelText('Piano volume') as HTMLInputElement;
    expect(volume.disabled).toBe(false);
    fireEvent.change(volume, { target: { value: '0.5' } });
    expect(store.setTrackVolume).toHaveBeenCalledWith(pianoTracks[0].id, 0.5);
  });

  it('repeating my parts duplicates the whole arrangement from the playhead', async () => {
    const store = makeStore();
    renderPanel(store, 0);
    turnOnArrange();
    // Piano C major at 0 s…
    fireEvent.change(screen.getByLabelText('Scale type'), { target: { value: 'major' } });
    fireEvent.click(screen.getByLabelText('Copy C major chord'));
    fireEvent.click(screen.getByRole('button', { name: /Paste C major at/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    // …and G major at 2 s (one bar later).
    cleanup();
    renderPanel(store, 2);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Scale type'), { target: { value: 'major' } });
    fireEvent.change(screen.getByLabelText('Root note'), { target: { value: 'G' } });
    fireEvent.click(screen.getByLabelText('Copy G major chord'));
    fireEvent.click(screen.getByRole('button', { name: /Paste G major at/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(2));
    // Playhead to 4 s, repeat once.
    cleanup();
    renderPanel(store, 4);
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: /Repeat my parts from 4 seconds/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(4));
    const calls = importAudioData.mock.calls.map((c) => ({
      name: (c as unknown[])[1] as string,
      start: (c as unknown[])[3] as number,
    }));
    // Originals at 0 and 2; repeats land at 4 and 6 — the same route, again.
    expect(calls[2].name).toBe('C major');
    expect(calls[2].start).toBeCloseTo(4, 5);
    expect(calls[3].name).toBe('G major');
    expect(calls[3].start).toBeCloseTo(6, 5);
  });

  it('matching the piano adds the SAME chords on strings at the same times', async () => {
    const store = makeStore();
    renderPanel(store, 0);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Scale type'), { target: { value: 'major' } });
    fireEvent.click(screen.getByLabelText('Copy C major chord'));
    fireEvent.click(screen.getByRole('button', { name: /Paste C major at/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByLabelText('Add parts to match the piano'));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(2));
    const [, label, trackId, at] = importAudioData.mock.calls[1] as unknown as [unknown, string, string, number];
    expect(label).toBe('C major');
    expect(at).toBe(0);
    const stringsTrack = store.project.tracks.find((t) => t.name === 'Arrange Strings');
    expect(stringsTrack?.id).toBe(trackId);
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Added strings to match the piano'));
  });

  it('shows only user-facing controls — no internal jargon on screen', () => {
    renderPanel(makeStore());
    turnOnArrange();
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/assetId|worklet|automationRegion|AudioBuffer|backend|debug/i);
    expect(text).toContain('Import vocal');
    expect(text).toContain('Detect scale');
    expect(text).toContain('Metronome');
    expect(text).toContain('Import loops');
    expect(text).toContain('How many times');
  });
});
