import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DrumPads } from './DrumPads';

// The pad component talks to the real sample engine; a browser-less test must
// not try to fetch audio. Every playNote call is recorded so the test can assert
// what was played rather than that something happened.
const played: Array<{ midi: number; velocity: number; kit: string; opts?: Record<string, unknown> }> = [];
vi.mock('../audio/instrumentEngine', () => ({
  instrumentEngine: {
    playNote: (midi: number, velocity: number, kit: string, opts?: Record<string, unknown>) => {
      played.push({ midi, velocity, kit, opts });
      return Promise.resolve({ token: 0, midi, instrumentId: kit, channel: 'drum-pads', stop: () => {} });
    },
  },
}));

afterEach(() => {
  cleanup();
  played.length = 0;
});

const kit = (id: string) => render(<DrumPads kitId={id} onKitChange={() => {}} />);

describe('Drum pads (TalkBack usability)', () => {
  it('gives every pad a button whose name is the instrument', () => {
    kit('acoustic-kit');
    // A blind player finds the pads by name, so the name has to be the drum.
    expect(screen.getByRole('button', { name: /Play Kick drum/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Play Snare drum/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Play Floor tom/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Play Ride cymbal/i })).toBeTruthy();
  });

  it('names Indian strokes correctly for an Indian kit', () => {
    kit('tabla');
    expect(screen.getByRole('button', { name: /Play Bayan bass stroke \(Ge\)/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Play Dayan ringing stroke \(Tin\)/i })).toBeTruthy();
    // A tabla has no kick drum: that name must not leak into the Indian kit.
    expect(screen.queryByRole('button', { name: /Play Kick drum/i })).toBeNull();
  });

  it('plays the right MIDI note for the right pad', async () => {
    kit('acoustic-kit');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Play Kick drum/i }));
    });
    expect(played).toHaveLength(1);
    expect(played[0].midi).toBe(36);
    expect(played[0].kit).toBe('acoustic-kit');
  });

  it('triggers on the keyboard as well as a click', async () => {
    kit('acoustic-kit');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'q' });
    });
    expect(played).toHaveLength(1);
    expect(played[0].midi).toBe(36);
  });

  it('does not steal a keystroke typed into a text field', async () => {
    render(
      <>
        <input aria-label="Song title" />
        <DrumPads kitId="acoustic-kit" onKitChange={() => {}} />
      </>,
    );
    const input = screen.getByLabelText('Song title');
    input.focus();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'q' });
    });
    expect(played).toHaveLength(0);
  });

  it('exposes per-pad volume, pan, mute and solo as real labelled controls', async () => {
    kit('acoustic-kit');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Mixer for Snare drum/i }));
    });
    const panel = screen.getByRole('group', { name: /Mixer for Snare drum/i });
    expect(within(panel).getByLabelText(/Snare drum volume/i)).toBeTruthy();
    expect(within(panel).getByLabelText(/Snare drum pan/i)).toBeTruthy();
    expect(within(panel).getByLabelText(/Mute Snare drum/i)).toBeTruthy();
    expect(within(panel).getByLabelText(/Solo Snare drum/i)).toBeTruthy();
    expect(within(panel).getByRole('button', { name: /Preview Snare drum/i })).toBeTruthy();
  });

  it('announces pan as left/right words, not as a bare number', async () => {
    kit('acoustic-kit');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Mixer for Kick drum/i }));
    });
    const pan = screen.getByLabelText(/Kick drum pan/i);
    await act(async () => {
      fireEvent.change(pan, { target: { value: '-40' } });
    });
    // A TalkBack user cannot see which way a slider leans, so it must be spoken.
    expect(pan.getAttribute('aria-valuetext')).toMatch(/40 percent left/i);
  });

  it('a muted pad makes no sound and says so in its name', async () => {
    kit('acoustic-kit');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Mixer for Kick drum/i }));
    });
    const mute = screen.getByLabelText(/Mute Kick drum/i);
    await act(async () => {
      fireEvent.click(mute);
    });
    const pad = screen.getByRole('button', { name: /Play Kick drum/i });
    expect(pad.getAttribute('aria-label')).toMatch(/muted/i);
    await act(async () => {
      fireEvent.click(pad);
    });
    expect(played).toHaveLength(0);
  });

  it('soloing one pad silences the others', async () => {
    kit('acoustic-kit');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Mixer for Snare drum/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText(/Solo Snare drum/i));
    });
    // Kick is now silent...
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Play Kick drum/i }));
    });
    expect(played).toHaveLength(0);
    // ...the soloed snare still speaks.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Play Snare drum/i }));
    });
    expect(played).toHaveLength(1);
    expect(played[0].midi).toBe(38);
  });

  it('offers a kit selector labelled for TalkBack', () => {
    kit('acoustic-kit');
    const select = screen.getByLabelText(/Select drum kit/i) as HTMLSelectElement;
    expect(select.value).toBe('acoustic-kit');
    // Every kit that can be played is offered, Indian kits included.
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toContain('tabla');
    expect(values).toContain('dholak');
    expect(values).toContain('dhol');
    expect(values).toContain('percussion');
  });

  it('reports a missing sample instead of failing silently', async () => {
    const announce = vi.fn();
    const failing = vi.spyOn(
      (await import('../audio/instrumentEngine')).instrumentEngine,
      'playNote',
    );
    failing.mockImplementationOnce(() => Promise.reject(new Error('404')) as never);
    render(<DrumPads kitId="acoustic-kit" onKitChange={() => {}} announce={announce} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Play Kick drum/i }));
    });
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/could not play kick drum/i));
    failing.mockRestore();
  });
});
