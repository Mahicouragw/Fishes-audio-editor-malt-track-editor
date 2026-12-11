import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { InstrumentStudio } from './InstrumentStudio';
import { useProjectStore } from '../store/projectStore';
import { instrumentEngine } from '../audio/instrumentEngine';

function StudioHarness() {
  const store = useProjectStore();
  return <InstrumentStudio store={store} />;
}

describe('octave span selector', () => {
  it('offers one to five octaves and rebuilds the keyboard at the new span', async () => {
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const view = render(<StudioHarness />);
    // Let the store finish loading its project and settings before asserting,
    // so nothing is still writing state when the test tears the DOM down.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Default is C major over 3 octaves (C3-C6) since the range rework, so the
    // keyboard is the scale itself and starts on the root at degree 1. This was
    // 2 octaves (C3-C5) before; the directive asked for C3-C6.
    expect(screen.getByRole('button', { name: /^Piano key C3, degree 1, scale root$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Piano key C6, degree 1, scale root$/i })).toBeInTheDocument();

    // The user asked for three, four and five octaves; each is one tap.
    for (const count of [1, 2, 3, 4, 5]) {
      expect(
        screen.getByRole('button', { name: new RegExp(`Show ${count} octave`, 'i') }),
      ).toBeInTheDocument();
    }

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Show 5 octaves of keys/i }));
    });
    // Five octaves from C3 reaches C8, but the engine tops out at C7 (96), so
    // the span is trimmed to four octaves and stops at C7. A C8 key is never
    // drawn: it has no sample in any bank and would be silent.
    expect(screen.getByRole('button', { name: /^Piano key C3, degree 1, scale root$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Piano key C7, degree 1, scale root$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Piano key C8/i })).not.toBeInTheDocument();

    // Shrinking the span keeps the start where the user left it.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Show 1 octave of keys/i }));
    });
    expect(screen.getByRole('button', { name: /^Piano key C3, degree 1, scale root$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Piano key C5, degree 1/i })).not.toBeInTheDocument();

    // Let the preload effect settle before the environment is torn down.
    await act(async () => {});
    view.unmount();
  });

  it('says on screen what a selected scale does to the keyboard', async () => {
    // The update landed but looked like nothing had changed: with the default
    // C major every scale note is a white key, so a scale-only keyboard is
    // pixel-for-pixel the old one. The screen now states the rule instead of
    // leaving the player to notice it.
    vi.spyOn(instrumentEngine, 'preloadNotes').mockResolvedValue();
    const view = render(<StudioHarness />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The Key & Scale panel is collapsible and starts closed, so open it the
    // way a player would.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Key and Scale panel/i }));
    });
    expect(screen.getByText(/Only the notes of/i)).toBeInTheDocument();

    // "All 12 notes" is one tap away, so nobody is stuck in a scale view.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Show all twelve notes/i }));
    });
    expect(screen.getByText(/All twelve notes are shown/i)).toBeInTheDocument();
    await act(async () => {});
    view.unmount();
  });
});
