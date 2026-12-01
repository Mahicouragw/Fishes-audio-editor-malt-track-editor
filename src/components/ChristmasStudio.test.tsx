import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, act, waitFor } from '@testing-library/react';
import { InstrumentStudio } from './InstrumentStudio';
import { useProjectStore, type ProjectStore } from '../store/projectStore';
import { instrumentEngine } from '../audio/instrumentEngine';
import { accompanimentEngine } from '../audio/accompanimentEngine';
import { audioData } from '../audio/dsp';
import * as db from '../storage/db';

function Harness({ onStore }: { onStore: (s: ProjectStore) => void }) {
  const store = useProjectStore({ autosave: false });
  onStore(store);
  if (store.loading) return <div>Loading</div>;
  return <InstrumentStudio store={store} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

async function openArranger(onStore?: (s: ProjectStore) => void) {
  await db.clearAll();
  vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue(undefined);
  let latest!: ProjectStore;
  render(<Harness onStore={(s) => { latest = s; onStore?.(s); }} />);
  await waitFor(() => expect(latest?.loading).toBe(false));
  fireEvent.click(screen.getByRole('switch', { name: /Professional arranger keyboard/i }));
  // Open the arranger style drawer.
  fireEvent.click(screen.getByRole('button', { name: 'Toggle arranger style settings' }));
  return { getStore: () => latest };
}

describe('Christmas style in the instrument studio', () => {
  it('lists Christmas and Jingle Bells styles with accessible names', async () => {
    await openArranger();
    const select = await screen.findByRole('combobox', { name: 'Accompaniment style' });
    const options = Array.from(select.querySelectorAll('option'));
    const christmas = options.find((o) => (o as HTMLOptionElement).value === 'christmas');
    const jingle = options.find((o) => (o as HTMLOptionElement).value === 'jingle-bells');
    expect(christmas?.textContent).toMatch(/Christmas/);
    expect(jingle?.textContent).toMatch(/Jingle Bells/);
    expect(jingle?.textContent).toMatch(/108bpm/);
  });

  it('applies the Christmas preset with its own tempo and volume control', async () => {
    const s = await openArranger();
    const christmasPreset = await screen.findByRole('button', { name: /Christmas.*preset|preset.*Christmas/i });
    await act(async () => {
      fireEvent.click(christmasPreset!);
    });
    const styleSelect = screen.getByRole('combobox', { name: 'Accompaniment style' }) as HTMLSelectElement;
    expect(styleSelect.value).toBe('christmas');
    expect(screen.getByText(/Christmas preset/)).toBeInTheDocument();
    // The bells part has its own volume slider, like every other accompaniment part.
    expect(screen.getByRole('slider', { name: 'bells volume' })).toBeInTheDocument();
    expect(s.getStore().project.tracks).toHaveLength(2);
  });

  it('renders the Jingle Bells carol onto its own track without changing Voice numbering', async () => {
    const renderSpy = vi
      .spyOn(accompanimentEngine, 'renderCarolsToAudioData')
      .mockResolvedValue(audioData([new Float32Array(44100 * 2).fill(0.05)], 44100));
    const s = await openArranger();
    const voicesBefore = s.getStore().project.tracks.map((t) => t.name);
    const button = screen.getByRole('button', { name: 'Add Jingle Bells carol as a backing track' });

    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(s.getStore().project.tracks.length).toBe(3));

    const project = s.getStore().project;
    const carol = project.tracks[2];
    expect(carol.name).toBe('Jingle Bells carol');
    expect(carol.clips).toHaveLength(1);
    expect(carol.clips[0].start).toBe(0);
    // Default Voice tracks kept their names and the carol takes no Voice number.
    expect(project.tracks.slice(0, 2).map((t) => t.name)).toEqual(voicesBefore);
    // The carol is not selected, so the next recording still targets the same voice track.
    expect(project.selectedTrackId).toBeNull();
  });

  it('keeps the carol tempo tied to the selected Jingle Bells style', async () => {
    const renderSpy = vi
      .spyOn(accompanimentEngine, 'renderCarolsToAudioData')
      .mockResolvedValue(audioData([new Float32Array(4410)], 44100));
    await openArranger();
    const styleSelect = screen.getByRole('combobox', { name: 'Accompaniment style' }) as HTMLSelectElement;
    fireEvent.change(styleSelect, { target: { value: 'jingle-bells' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Jingle Bells carol as a backing track' }));
    });
    await waitFor(() => expect(renderSpy).toHaveBeenCalled());
    // The carol is rendered at the arranger's live tempo, not a hardcoded one.
    const tempoSlider = screen.getByRole('slider', { name: /Tempo \d+ beats per minute/ });
    const liveTempo = Number(tempoSlider.getAttribute('aria-label')!.match(/\d+/)![0]);
    expect(renderSpy.mock.calls[0][1]).toBe(liveTempo);
  });
});
