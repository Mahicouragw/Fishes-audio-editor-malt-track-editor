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

// Drum pads render through the instrument engine — give it a deterministic hit.
vi.mock('../audio/instrumentEngine', async () => {
  const { audioData: make } = await import('../audio/dsp');
  return {
    instrumentEngine: {
      renderToAudioData: vi.fn(async (_events: unknown, _kit: unknown, dur: number, sr: number) => {
        const n = Math.max(1, Math.ceil(dur * sr));
        const left = new Float32Array(n);
        const right = new Float32Array(n);
        const loud = Math.min(n, Math.ceil(0.1 * sr));
        for (let i = 0; i < loud; i++) { left[i] = 0.4; right[i] = 0.4; }
        return make([left, right], sr);
      }),
    },
  };
});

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

/* ================================================================== *
 * 1.12 — exact MIDI timing, independent octaves, octave-aware        *
 * copy/paste and accessible clip organisation (MASTER PROMPT tests   *
 * A–G at component level).                                           *
 * ================================================================== */

/** Pastes one card on the piano at an exact position, ready for later use. */
async function pastePianoPartAt(store: ProjectStore, position: number, cardLabel: RegExp = /Copy C minor chord/) {
  cleanup();
  renderPanel(store, position);
  turnOnArrange();
  fireEvent.click(screen.getByLabelText(cardLabel));
  fireEvent.click(screen.getByRole('button', { name: /Paste C minor at/ }));
  await waitFor(() => expect(importAudioData).toHaveBeenCalled());
}

describe('MIDI timing, octaves and copy/paste — 1.12', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('G · each melodic instrument has its own labelled octave selector; drums have none; changes are announced and independent', () => {
    const store = makeStore();
    renderPanel(store);
    turnOnArrange();
    const pianoOctave = screen.getByLabelText('Octave for Piano') as HTMLSelectElement;
    expect(pianoOctave.value).toBe('4');
    fireEvent.change(pianoOctave, { target: { value: '3' } });
    expect(store.announce).toHaveBeenCalledWith('Piano octave 3');
    expect(store.project.arrangeOctaves?.piano).toBe(3);
    // Switching instrument shows THAT instrument's own octave — untouched.
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'strings' } });
    const stringsOctave = screen.getByLabelText('Octave for Strings') as HTMLSelectElement;
    expect(stringsOctave.value).toBe('4'); // piano change never moved strings
    fireEvent.change(stringsOctave, { target: { value: '2' } });
    expect(store.project.arrangeOctaves).toEqual({ piano: 3, strings: 2 });
    // Up/down buttons work, are labelled, and announce the new octave.
    fireEvent.click(screen.getByLabelText('Strings octave up'));
    expect(store.announce).toHaveBeenCalledWith('Strings octave 3');
    expect((screen.getByLabelText('Octave for Strings') as HTMLSelectElement).value).toBe('3');
    expect(store.project.arrangeOctaves?.piano).toBe(3); // still independent
    // Percussion has no octave control, and says so plainly.
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'drums' } });
    expect(screen.queryByLabelText('Octave for Drums')).toBeNull();
    expect(screen.getByText(/Drums plays at its natural pitch/)).toBeTruthy();
  });

  it('A · pasting keeps the exact millisecond playhead position — no rounding anywhere', async () => {
    const store = makeStore();
    renderPanel(store, 1.237);
    turnOnArrange();
    fireEvent.click(screen.getByLabelText('Copy C minor chord'));
    fireEvent.click(screen.getByRole('button', { name: /Paste C minor at/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    const at = (importAudioData.mock.calls[0] as unknown[])[3] as number;
    expect(at).toBe(1.237); // exact — 10 ms rounding is gone
    const track = store.project.tracks[0];
    expect((track.clips[0] as { start: number }).start).toBe(1.237);
    expect(store.project.arrangeParts?.[0].at).toBe(1.237);
    expect(store.project.arrangeParts?.[0].octave).toBe(4);
    expect(store.project.arrangeParts?.[0].notes?.length).toBeGreaterThan(0);
    expect(store.project.arrangeParts?.[0].clipId).toBe((track.clips[0] as { id: string }).id);
  });

  it('B + E · copy piano parts and paste them to strings — every relative gap is identical, to the millisecond', async () => {
    const store = makeStore();
    await pastePianoPartAt(store, 1.237);
    await pastePianoPartAt(store, 3.9); // second chord, gap 2.663 s
    importAudioData.mockClear();
    cleanup();
    renderPanel(store, 5);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'strings' } });
    fireEvent.click(screen.getByLabelText('Copy Piano parts'));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Copied 2 parts from piano'));
    fireEvent.click(screen.getByRole('button', { name: /Paste 2 copied parts to Strings at 5 seconds/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(2));
    const stringsTrack = store.project.tracks.find((t) => t.name === 'Arrange Strings')!;
    expect(stringsTrack).toBeTruthy();
    const starts = (importAudioData.mock.calls.map((c) => (c as unknown[])[3] as number));
    expect(starts[0]).toBe(5);
    expect(starts[1]).toBeCloseTo(5 + (3.9 - 1.237), 9); // gap preserved
    const stringsParts = (store.project.arrangeParts ?? []).filter((p) => p.instrumentId === 'strings');
    expect(stringsParts).toHaveLength(2);
    // durations and MIDI note events carried across unchanged
    const pianoParts = (store.project.arrangeParts ?? []).filter((p) => p.instrumentId === 'piano');
    expect(stringsParts.map((p) => p.duration)).toEqual(pianoParts.map((p) => p.duration));
    expect(stringsParts.map((p) => p.notes)).toEqual(pianoParts.map((p) => p.notes));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('original octaves'));
  });

  it('C · destination-octave mode transposes the whole progression by whole octaves, announced before and after', async () => {
    const store = makeStore();
    await pastePianoPartAt(store, 2); // piano C minor, octave 4 → C4 area
    importAudioData.mockClear();
    cleanup();
    renderPanel(store, 5);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'strings' } });
    fireEvent.click(screen.getByLabelText('Copy Piano parts'));
    fireEvent.click(screen.getByLabelText('Use destination octave'));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Paste mode: use destination octave'));
    const destOctave = screen.getByLabelText('Destination octave for Strings') as HTMLSelectElement;
    fireEvent.change(destOctave, { target: { value: '2' } });
    expect(store.announce).toHaveBeenCalledWith('Destination octave 2');
    fireEvent.click(screen.getByRole('button', { name: /Paste 1 copied parts to Strings/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    const stringsPart = (store.project.arrangeParts ?? []).find((p) => p.instrumentId === 'strings')!;
    const pianoPart = (store.project.arrangeParts ?? []).find((p) => p.instrumentId === 'piano')!;
    expect(stringsPart.octave).toBe(2);
    // every MIDI note exactly two octaves lower — intervals and rhythm identical
    expect(stringsPart.notes?.map((n) => n.midi)).toEqual(pianoPart.notes?.map((n) => n.midi - 24));
    expect(stringsPart.notes?.map((n) => n.at)).toEqual(pianoPart.notes?.map((n) => n.at));
    expect(stringsPart.notes?.map((n) => n.duration)).toEqual(pianoPart.notes?.map((n) => n.duration));
    expect(stringsPart.at).toBe(5);
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('in strings octave 2'));
  });

  it('D · preserve-original-octaves mode keeps each source part in its own octave', async () => {
    const store = makeStore();
    await pastePianoPartAt(store, 1);
    // set piano octave 2 and paste a second chord — mixed octaves in one source
    cleanup();
    renderPanel(store, 3);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Octave for Piano'), { target: { value: '2' } });
    fireEvent.click(screen.getByLabelText('Copy C minor chord'));
    fireEvent.click(screen.getByRole('button', { name: /Paste C minor at/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalled());
    importAudioData.mockClear();
    cleanup();
    renderPanel(store, 6);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'strings' } });
    fireEvent.click(screen.getByLabelText('Copy Piano parts'));
    fireEvent.click(screen.getByRole('button', { name: /Paste 2 copied parts to Strings/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(2));
    const stringsParts = (store.project.arrangeParts ?? []).filter((p) => p.instrumentId === 'strings');
    expect(stringsParts.map((p) => p.octave)).toEqual([4, 2]); // each kept its own octave
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('with their original octaves'));
  });

  it('F · copying one instrument never touches another instrument\'s arrangement', async () => {
    const store = makeStore();
    await pastePianoPartAt(store, 2);
    // strings already has its own part, pasted independently
    cleanup();
    renderPanel(store, 9);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'strings' } });
    fireEvent.click(screen.getByLabelText('Copy C minor chord'));
    fireEvent.click(screen.getByRole('button', { name: /Paste C minor at/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalled());
    const before = JSON.stringify((store.project.arrangeParts ?? []).filter((p) => p.instrumentId === 'strings'));
    importAudioData.mockClear();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'piano' } });
    fireEvent.click(screen.getByLabelText('Copy Piano parts'));
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'guitar' } });
    fireEvent.click(screen.getByRole('button', { name: /Paste 1 copied parts to Guitar/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    const after = JSON.stringify((store.project.arrangeParts ?? []).filter((p) => p.instrumentId === 'strings'));
    expect(after).toBe(before); // strings arrangement byte-for-byte untouched
  });

  it('G · paste controls, octave modes and success are all announced, once, with accessible names', async () => {
    const store = makeStore();
    renderPanel(store, 4);
    turnOnArrange();
    expect(screen.getByLabelText('Copy parts from instrument')).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Octave mode for pasting' })).toBeTruthy();
    const preserve = screen.getByLabelText('Preserve original octaves') as HTMLInputElement;
    const destination = screen.getByLabelText('Use destination octave') as HTMLInputElement;
    expect(preserve.checked).toBe(true);
    fireEvent.click(destination);
    expect(destination.checked).toBe(true);
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Paste mode: use destination octave'));
    // paste button is labelled for the screen reader with count, target and time
    expect(screen.getByRole('button', { name: /Paste 0 copied parts to Piano at 4 seconds/ })).toBeTruthy();
  });

  it('millisecond start editor moves a pasted part exactly — 1.237 stays 1.237, never snapped', async () => {
    const store = makeStore();
    await pastePianoPartAt(store, 2.5);
    const input = screen.getByLabelText('Start time of C minor in seconds, 0.001 equals one millisecond') as HTMLInputElement;
    expect(input.value).toBe('2.5');
    fireEvent.change(input, { target: { value: '1.237' } });
    const clip = store.project.tracks[0].clips[0] as { id: string; start: number };
    expect(store.updateClip).toHaveBeenCalledWith(clip.id, { start: 1.237 });
    expect(store.project.arrangeParts?.[0].at).toBe(1.237);
  });

  it('pasted parts are grouped under their instrument, collapsible, with accessible names and a tidy control', async () => {
    const store = makeStore();
    await pastePianoPartAt(store, 1);
    await pastePianoPartAt(store, 3);
    expect(screen.getByRole('group', { name: 'Pasted parts by instrument' })).toBeTruthy();
    expect(screen.getByLabelText('Piano pasted parts')).toBeTruthy();
    expect(screen.getByText(/Piano — 2 parts/)).toBeTruthy();
    const tidy = screen.getByRole('button', { name: 'Tidy Piano clips into one' });
    fireEvent.click(tidy);
    await waitFor(() => expect(store.deleteClip).toHaveBeenCalledTimes(2));
    const merged = importAudioData.mock.calls.at(-1) as unknown[];
    expect(merged[1]).toBe('Piano arrangement');
    expect(merged[3]).toBe(1); // starts exactly where the first clip started
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Piano is now one clean clip'));
    // every part kept its exact time
    expect((store.project.arrangeParts ?? []).map((p) => p.at)).toEqual([1, 3]);
  });

  it('repeat uses a manual loop length exactly when the user sets one', async () => {
    const store = makeStore();
    await pastePianoPartAt(store, 0);
    await pastePianoPartAt(store, 2);
    importAudioData.mockClear();
    cleanup();
    renderPanel(store, 6);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('How many times to paste'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Loop length in seconds, blank means automatic'), { target: { value: '4.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Repeat my parts 2 times from 6 seconds' }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(4));
    const starts = importAudioData.mock.calls.map((c) => (c as unknown[])[3] as number);
    // Round 1 keeps the internal gap of 2 s exactly; round 2 begins exactly
    // 4.5 s later — the user's own loop length, never "right after the chord".
    expect(starts[0]).toBe(6);
    expect(starts[1]).toBeCloseTo(8, 9);
    expect(starts[2]).toBeCloseTo(10.5, 9);
    expect(starts[3]).toBeCloseTo(12.5, 9);
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('your loop length of 4.500 seconds'));
  });
});

/* ================================================================== *
 * 1.13 — drum & tabla pads: "play it two times in one bar" and each  *
 * pad's own speed — announced, accessible, exact.                    *
 * ================================================================== */
describe('drum pads: times per bar and own speed — 1.13', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('every pad has accessible "times in one bar" and "own speed" controls, announced on change', () => {
    const store = makeStore();
    renderPanel(store);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'drums' } });
    const hits = screen.getByLabelText('Times in one bar for Kick drum') as HTMLSelectElement;
    expect(hits.value).toBe('1');
    fireEvent.change(hits, { target: { value: '2' } });
    expect(store.announce).toHaveBeenCalledWith('Kick drum plays 2 times in one bar');
    const speed = screen.getByLabelText('Speed of Kick drum') as HTMLSelectElement;
    expect(speed.value).toBe('1');
    fireEvent.change(speed, { target: { value: '1.5' } });
    expect(store.announce).toHaveBeenCalledWith('Kick drum speed 1.5 times the song tempo');
    // each pad keeps its own settings — snare is untouched
    expect((screen.getByLabelText('Times in one bar for Snare drum') as HTMLSelectElement).value).toBe('1');
    expect((screen.getByLabelText('Speed of Snare drum') as HTMLSelectElement).value).toBe('1');
  });

  it('a tabla bol "tin tin": set Na to two times, copy and paste — labelled, recorded and announced', async () => {
    const store = makeStore();
    renderPanel(store, 3);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'tabla' } });
    fireEvent.change(screen.getByLabelText('Times in one bar for Dayan treble stroke (Na)'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Speed of Dayan treble stroke (Na)'), { target: { value: '2' } });
    fireEvent.click(screen.getByLabelText('Copy Dayan treble stroke (Na)'));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Copied Dayan treble stroke (Na). It will play 2 times in one bar, at speed 2.'));
    fireEvent.click(screen.getByRole('button', { name: /Paste Dayan treble stroke \(Na\), 2 times in one bar, speed 2 at 3 seconds/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    const call = importAudioData.mock.calls[0] as unknown[];
    expect(call[1]).toBe('Na ×2');
    expect(call[3]).toBe(3); // exact position kept
    const part = (store.project.arrangeParts ?? []).find((p) => p.kind === 'drum')!;
    expect(part.hitsPerBar).toBe(2);
    expect(part.padSpeed).toBe(2);
    expect(part.at).toBe(3);
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Na ×2 at 3 seconds — Dayan treble stroke (Na) plays 2 times in one bar, at its own speed 2'));
  });

  it('a plain pad (once, song tempo) pastes with its plain name, exactly as before', async () => {
    const store = makeStore();
    renderPanel(store, 4);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'drums' } });
    fireEvent.click(screen.getByLabelText('Copy Kick drum'));
    fireEvent.click(screen.getByRole('button', { name: /Paste Kick drum at 4 seconds/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    expect((importAudioData.mock.calls[0] as unknown[])[1]).toBe('Kick');
    const part = (store.project.arrangeParts ?? []).find((p) => p.kind === 'drum')!;
    expect(part.hitsPerBar).toBe(1);
    expect(part.padSpeed).toBe(1);
  });

  it('preview plays the chosen pattern before copying — hear "tin tin" first', async () => {
    const store = makeStore();
    renderPanel(store);
    turnOnArrange();
    fireEvent.change(screen.getByLabelText('Instrument'), { target: { value: 'tabla' } });
    fireEvent.change(screen.getByLabelText('Times in one bar for Dayan ringing stroke (Tin)'), { target: { value: '2' } });
    fireEvent.click(screen.getByLabelText('Preview Dayan ringing stroke (Tin)'));
    // it played without errors and nothing was pasted yet
    await waitFor(() => expect(store.announce).not.toHaveBeenCalledWith(expect.stringContaining('Could not play')));
    expect(importAudioData).not.toHaveBeenCalled();
  });
});

describe('custom rhythm builder — 1.15', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('is hidden until opened, then offers 1–10 times in one bar, every N bars, bars in total and its own tempo', () => {
    renderPanel(makeStore());
    turnOnArrange();
    expect(screen.queryByLabelText('Custom rhythm times in one bar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    const times = screen.getByLabelText('Custom rhythm times in one bar') as HTMLSelectElement;
    const values = Array.from(times.options).map((o) => o.value);
    expect(values).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    const every = screen.getByLabelText('Custom rhythm every how many bars') as HTMLSelectElement;
    expect(Array.from(every.options).map((o) => o.value)).toEqual(['1', '2', '4']);
    expect(screen.getByLabelText('How many bars in total')).toBeTruthy();
    expect((screen.getByLabelText('Custom rhythm tempo') as HTMLInputElement).value).toBe('100');
  });

  it('offers a time signature (beats per bar and beat unit) that defaults to 4/4', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    const beats = screen.getByLabelText('Custom rhythm beats per bar') as HTMLSelectElement;
    expect(Array.from(beats.options).map((o) => o.value)).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']);
    expect(beats.value).toBe('4');
    const unit = screen.getByLabelText('Custom rhythm beat unit') as HTMLSelectElement;
    expect(Array.from(unit.options).map((o) => o.value)).toEqual(['4', '8']);
    expect(unit.value).toBe('4');
  });

  it('copies a 5/8 rhythm with its time signature spoken, and nothing is spoken for the default 4/4', async () => {
    const store = makeStore();
    renderPanel(store, 2);
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm beats per bar'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Custom rhythm beat unit'), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy my custom rhythm' }));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('in 5/8 time'));
    // The paste button is named from the same spoken description.
    expect(screen.getByRole('button', { name: /^Paste .*in 5\/8 time/ })).toBeTruthy();
  });

  it('offers piano, strings, guitar and drums as the rhythm instruments', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    const select = screen.getByLabelText('Custom rhythm instrument') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['Piano', 'Strings', 'Guitar', 'Drums']);
  });

  it('play, then copy, then paste — the rhythm lands on its instrument track as one clip with its name', async () => {
    const store = makeStore();
    renderPanel(store, 2);
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm times in one bar'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Custom rhythm bars in total'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy my custom rhythm' }));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Copied my rhythm'));
    const paste = screen.getByRole('button', { name: /^Paste Piano C, the tonic/ });
    fireEvent.click(paste);
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    const [, label, trackId, at] = importAudioData.mock.calls[0] as unknown as [unknown, string, string, number];
    expect(label).toMatch(/^My rhythm/);
    expect(trackId).toBe('tr-1');
    expect(at).toBe(2);
    expect(store.addTrack).toHaveBeenCalledWith('Arrange Piano', expect.anything());
  });

  it('the rhythm tempo belongs to that rhythm only — the song tempo never changes', async () => {
    const store = makeStore();
    renderPanel(store);
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm tempo'), { target: { value: '140' } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy my custom rhythm' }));
    fireEvent.click(screen.getByRole('button', { name: /^Paste Piano C, the tonic/ }));
    await waitFor(() => expect(importAudioData).toHaveBeenCalledTimes(1));
    expect(store.project.tempo).toBe(100);
    expect((screen.getByLabelText('Tempo in beats per minute') as HTMLInputElement).value).toBe('100');
  });

  it('drums offer the drum kit and its sounds, with the new dappu, Latin and manjira kits available', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm instrument'), { target: { value: 'drums' } });
    const kit = screen.getByLabelText('Custom rhythm drum kit') as HTMLSelectElement;
    const names = Array.from(kit.options).map((o) => o.textContent ?? '');
    expect(names.some((n) => /Dappu/.test(n))).toBe(true);
    expect(names.some((n) => /Latin/.test(n))).toBe(true);
    expect(names.some((n) => /Manjira/i.test(n) || /manjira/i.test(n))).toBe(true);
    expect(screen.getByLabelText('Custom rhythm drum sound')).toBeTruthy();
  });
});

describe('custom rhythm: chords, melody notes and tempo steps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('offers one sound, chords or melody notes, and only pitched instruments for chords', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    const plays = screen.getByLabelText('Custom rhythm plays') as HTMLSelectElement;
    expect(Array.from(plays.options).map((o) => o.value)).toEqual(['sound', 'chords', 'melody']);
    fireEvent.change(plays, { target: { value: 'chords' } });
    const instrument = screen.getByLabelText('Custom rhythm instrument') as HTMLSelectElement;
    expect(Array.from(instrument.options).map((o) => o.textContent)).toEqual(['Piano', 'Strings', 'Guitar']);
    expect(screen.queryByLabelText('Custom rhythm drum sound')).toBeNull();
  });

  it('chords: a progression of C major and A minor is copied with its names, and is pasteable', () => {
    const store = makeStore();
    renderPanel(store, 2);
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm plays'), { target: { value: 'chords' } });
    // Chord 1 is C major and chord 2 is A minor by default.
    expect((screen.getByLabelText('Chord 1 root') as HTMLSelectElement).value).toBe('0');
    expect((screen.getByLabelText('Chord 2 quality') as HTMLSelectElement).value).toBe('minor');
    fireEvent.click(screen.getByRole('button', { name: 'Copy my custom rhythm' }));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Chords C major, A minor'));
    expect(screen.getByRole('button', { name: /^Paste Chords C major, A minor/ })).toBeTruthy();
  });

  it('chords: a fifth chord is refused, and the last chord can be removed', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm plays'), { target: { value: 'chords' } });
    const add = screen.getByRole('button', { name: 'Add a chord to the progression' });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(add.hasAttribute('disabled')).toBe(true);
    expect(screen.getByLabelText('Chord 4 root')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the last chord' }));
    expect(screen.queryByLabelText('Chord 4 root')).toBeNull();
  });

  it('chords: choosing chords while Drums is selected moves the rhythm to Piano', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm instrument'), { target: { value: 'drums' } });
    fireEvent.change(screen.getByLabelText('Custom rhythm plays'), { target: { value: 'chords' } });
    expect((screen.getByLabelText('Custom rhythm instrument') as HTMLSelectElement).value).toBe('piano');
  });

  it('melody: an empty melody says what to do, and copying names the notes in order', () => {
    const store = makeStore();
    renderPanel(store, 2);
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm plays'), { target: { value: 'melody' } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy my custom rhythm' }));
    expect(screen.getByText('Add at least one note to your melody first.')).toBeTruthy();
    expect(store.announce).not.toHaveBeenCalledWith(expect.stringContaining('Copied my rhythm'));

    // Add G (the fifth of C minor) then C (the tonic).
    const note = screen.getByLabelText('Melody note to add') as HTMLSelectElement;
    fireEvent.change(note, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add this note to the melody' }));
    fireEvent.change(note, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add this note to the melody' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy my custom rhythm' }));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('Melody G, C'));
  });

  it('melody: notes can be removed one at a time or cleared', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    fireEvent.change(screen.getByLabelText('Custom rhythm plays'), { target: { value: 'melody' } });
    const add = screen.getByRole('button', { name: 'Add this note to the melody' });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(screen.getByText(/Melody: C, C\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the last melody note' }));
    expect(screen.getByText(/Melody: C\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear the melody' }));
    expect(screen.getByText(/no notes yet/)).toBeTruthy();
  });

  it('the rhythm tempo moves with the step buttons and stays in range', () => {
    renderPanel(makeStore());
    turnOnArrange();
    fireEvent.click(screen.getByRole('button', { name: 'Make a custom rhythm' }));
    const tempo = screen.getByLabelText('Custom rhythm tempo') as HTMLInputElement;
    expect(tempo.value).toBe('100');
    fireEvent.click(screen.getByRole('button', { name: 'Increase rhythm tempo by 5 BPM' }));
    expect(tempo.value).toBe('105');
    fireEvent.click(screen.getByRole('button', { name: 'Decrease rhythm tempo by 1 BPM' }));
    expect(tempo.value).toBe('104');
  });
});

describe('song tempo typing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('typing a new BPM is not clamped keystroke by keystroke: 1, 2, 0 then Enter gives 120', () => {
    const store = makeStore();
    renderPanel(store);
    turnOnArrange();
    const field = screen.getByLabelText('Tempo in beats per minute') as HTMLInputElement;
    // Each keystroke changes the field; the tempo itself must wait for Enter.
    fireEvent.change(field, { target: { value: '1' } });
    expect(field.value).toBe('1');
    fireEvent.change(field, { target: { value: '12' } });
    fireEvent.change(field, { target: { value: '120' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(store.updateProject).toHaveBeenCalledWith(expect.any(Function), false);
    const calls = vi.mocked(store.updateProject).mock.calls;
    const last = calls[calls.length - 1][0] as unknown as (p: { tempo: number }) => { tempo: number };
    expect(last({ tempo: 100 }).tempo).toBe(120);
  });

  it('a value out of range is clamped on commit, and an empty field reverts', () => {
    const store = makeStore();
    renderPanel(store);
    turnOnArrange();
    const field = screen.getByLabelText('Tempo in beats per minute') as HTMLInputElement;
    fireEvent.change(field, { target: { value: '999' } });
    fireEvent.blur(field);
    const calls = vi.mocked(store.updateProject).mock.calls;
    expect((calls[calls.length - 1][0] as unknown as (p: { tempo: number }) => { tempo: number })({ tempo: 100 }).tempo).toBe(220);
    vi.mocked(store.updateProject).mockClear();
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.blur(field);
    expect(store.updateProject).not.toHaveBeenCalled();
  });
});
