import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { InstrumentStudio } from './InstrumentStudio';
import { useProjectStore } from '../store/projectStore';
import { instrumentEngine } from '../audio/instrumentEngine';
import { accompanimentEngine } from '../audio/accompanimentEngine';

function StudioHarness() {
  const store = useProjectStore({ autosave: false });
  return <InstrumentStudio store={store} />;
}

/**
 * The store loads the project list and settings asynchronously on mount. A test
 * that unmounts before that settles leaves a setState running against a torn
 * down DOM, which vitest reports as an unhandled `window is not defined` and
 * which fails the whole run on CI. Letting the initial load finish keeps every
 * test isolated to what it is actually asserting.
 */
async function renderStudio() {
  const view = render(<StudioHarness />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
}

describe('accompaniment modes', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    accompanimentEngine.stop();
    accompanimentEngine.setAutoProgression(null);
    instrumentEngine.stopAll();
  });

  it('turns a Telugu mode on in one tap and makes the keyboard a Telugu instrument', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const view = await renderStudio();

    // Arranger off: no mode picker yet, so nothing can misfire.
    expect(screen.queryByRole('combobox', { name: /Accompaniment mode/i })).not.toBeInTheDocument();

    // Turning arranger on reveals the mode picker.
    fireEvent.click(screen.getByRole('switch', { name: /Professional arranger keyboard/i }));
    const picker = screen.getByRole('combobox', { name: /Accompaniment mode/i });

    // The Telugu tradition is offered by name, not hidden behind "worship".
    expect(screen.getByRole('option', { name: /Telugu Christian/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Telugu Slow/i })).toBeInTheDocument();

    fireEvent.change(picker, { target: { value: 'telugu' } });
    // The banner tells them what happened and what to do next.
    expect(screen.getByRole('status').textContent).toMatch(/Telugu Christian/i);
    expect(screen.getByRole('status').textContent).toMatch(/one key/i);

    // And the keyboard really is the rag: five notes per octave, no fourth, no
    // seventh, so a wrong note cannot be played.
    // D Mohanam: D E F# A B — five keys to the octave, nothing else. The mode
    // puts the left hand at octave 3 so the bass is under the fingers.
    expect(screen.getByRole('button', { name: /Left hand piano key D3, degree 1, scale root/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Left hand piano key F#3, degree 3/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /piano key G3\b/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /piano key C#4\b/i })).not.toBeInTheDocument();

    await act(async () => {});
    view.unmount();
  });

  it('goes back to the player’s own chords when the mode is turned off', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const view = await renderStudio();
    fireEvent.click(screen.getByRole('switch', { name: /Professional arranger keyboard/i }));
    const picker = screen.getByRole('combobox', { name: /Accompaniment mode/i });

    fireEvent.change(picker, { target: { value: 'telugu' } });
    expect(screen.getByRole('button', { name: /Left hand piano key D3, degree 1/i })).toBeInTheDocument();

    fireEvent.change(picker, { target: { value: 'off' } });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    // The engine follows the player's own chords again instead of walking a
    // progression; the key and rag the mode chose are the player's to keep or
    // change from the Key & Scale panel.
    expect(screen.getByRole('combobox', { name: /Accompaniment mode/i })).toHaveValue('off');
    expect(accompanimentEngine.getAutoProgressionChord()).toBeNull();

    await act(async () => {});
    view.unmount();
  });
});
