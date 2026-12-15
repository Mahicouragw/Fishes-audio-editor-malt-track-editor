import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { InstrumentStudio } from './InstrumentStudio';
import { useProjectStore } from '../store/projectStore';
import { instrumentEngine } from '../audio/instrumentEngine';
import { accompanimentEngine } from '../audio/accompanimentEngine';

/**
 * The progression catalogue shipped in the previous change and nothing could
 * reach it: `progressions.ts` was imported by its own test and no other file.
 *
 * A unit test of `chordsForProgression` would have passed against that state.
 * These tests go through the real screen, because "it exists" and "a player can
 * choose it and hear the right chords" are different claims.
 */

function StudioHarness() {
  const store = useProjectStore({ autosave: false });
  return <InstrumentStudio store={store} />;
}

async function renderStudio() {
  const view = render(<StudioHarness />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  // The picker sits in the arranger row, which is only on screen once the
  // arranger keyboard is switched on — the same gate the mode picker has.
  fireEvent.click(screen.getByRole('switch', { name: /Professional arranger keyboard/i }));
  return view;
}

describe('choosing a chord progression', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    accompanimentEngine.stop();
    accompanimentEngine.setAutoProgression(null);
    instrumentEngine.stopAll();
  });

  it('offers the whole catalogue in the picker', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    await renderStudio();
    const picker = screen.getByLabelText('Chord progression') as HTMLSelectElement;
    // "Mode's own chords" plus every named progression.
    expect(picker.options.length).toBeGreaterThanOrEqual(13);
    const values = Array.from(picker.options).map((o) => o.value);
    expect(values).toContain('I-V-vi-IV');
    expect(values).toContain('ii-V-I');
    expect(values).toContain('i-VI-III-VII');
  });

  it('sends the resolved chords to the engine when one is picked', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const setAuto = vi.spyOn(accompanimentEngine, 'setAutoProgression');
    await renderStudio();

    const picker = screen.getByLabelText('Chord progression') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(picker, { target: { value: 'I-V-vi-IV' } });
    });

    expect(setAuto).toHaveBeenCalled();
    const chords = setAuto.mock.calls[setAuto.mock.calls.length - 1][0];
    expect(chords).not.toBeNull();
    // The default key is C, so I-V-vi-IV must be C G Am F.
    expect(chords!.map((c) => c.root)).toEqual([0, 7, 9, 5]);
    expect(chords!.map((c) => c.type)).toEqual(['major', 'major', 'minor', 'major']);
  });

  it('names the chords rather than leaving them as bare numbers', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const setAuto = vi.spyOn(accompanimentEngine, 'setAutoProgression');
    await renderStudio();
    const picker = screen.getByLabelText('Chord progression') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(picker, { target: { value: 'I-V-vi-IV' } });
    });
    const chords = setAuto.mock.calls[setAuto.mock.calls.length - 1][0]!;
    expect(chords[0].name).toContain('C');
    for (const c of chords) {
      // Every chord has to be showable: a blank name is what a bad degree looks
      // like on screen.
      expect(c.name.length).toBeGreaterThan(1);
      expect(c.name).not.toContain('undefined');
      expect(c.name).not.toContain('NaN');
    }
  });

  it('shows a banner explaining the progression it is playing', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    await renderStudio();
    const picker = screen.getByLabelText('Chord progression') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(picker, { target: { value: 'ii-V-I' } });
    });
    // The progression name also appears in the option list, so this looks for
    // the banner's own sentence rather than any occurrence of the name.
    expect(screen.getByText(/every chord comes from the scale/i)).toBeTruthy();
    const banner = screen.getByText(/every chord comes from the scale/i).closest('.mode-banner');
    expect(banner?.textContent).toContain('ii – V – I');
  });

  it('turning the progression off STOPS the loop — off means off', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const setAuto = vi.spyOn(accompanimentEngine, 'setAutoProgression');
    await renderStudio();
    // Nothing picked, nothing sent: the behaviour before the picker existed.
    expect(setAuto).not.toHaveBeenCalled();

    const picker = screen.getByLabelText('Chord progression') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(picker, { target: { value: 'ii-V-I' } });
    });
    expect(setAuto).toHaveBeenCalled();

    // The defect a player reported: choosing the empty option announced "off"
    // but never told the engine, so the SAME progression kept looping — when
    // the studio was closed, reopened, switched off or on again. Off must send
    // an explicit stop to the engine.
    await act(async () => {
      fireEvent.change(picker, { target: { value: '' } });
    });
    const last = setAuto.mock.calls[setAuto.mock.calls.length - 1];
    expect(last[0]).toBeNull();
    expect(picker.value).toBe('');
    // And the progression banner is gone from the screen.
    expect(screen.queryByText(/every chord comes from the scale/i)).toBeNull();
  });

  it('reopening shows the truth: the picker reflects what the engine is actually running', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const first = await renderStudio();
    const picker = screen.getByLabelText('Chord progression') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(picker, { target: { value: 'ii-V-I' } });
    });
    // Close the studio (the engine outlives it) and reopen a fresh one.
    first.unmount();
    await renderStudio();
    const reopened = screen.getByLabelText('Chord progression') as HTMLSelectElement;
    // Before the fix this showed "" ("off") while the old loop was still armed.
    expect(reopened.value).toBe('ii-V-I');
  });
});
