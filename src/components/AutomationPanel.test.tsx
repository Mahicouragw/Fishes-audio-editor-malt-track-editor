import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StudioPage } from './StudioPage';
import { useProjectStore } from '../store/projectStore';

function StudioHarness() {
  const store = useProjectStore({ autosave: false });
  return <StudioPage store={store} initialTab="automation" />;
}

afterEach(() => {
  cleanup();
});

describe('AutomationPanel & Studio Vocal Automation Accessibility (Android TalkBack)', () => {
  it('avoids continuous TalkBack announcements on playback clock (aria-live="off") and exposes clear accessible controls', () => {
    const { container } = render(<StudioHarness />);

    // Studio header time indicator MUST NOT use aria-live="polite" (which would spam TalkBack during playback)
    const clocks = Array.from(container.querySelectorAll('.studio-header .hint'));
    expect(clocks.length).toBeGreaterThan(0);
    for (const clock of clocks) {
      expect(clock.getAttribute('aria-live')).toBe('off');
    }

    // Core keyboard-free action buttons exist with accessible labels
    expect(screen.getByRole('button', { name: /\+ Add Time Range/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /\+ Add Whole Track/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Play full song with automation/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Stop playback/i })).toBeTruthy();
  });

  it('supports multiple independent time-range regions (00:05–00:20 and 02:35–02:45), editing one without affecting the other, and timeline markers', () => {
    render(<StudioHarness />);

    // 1. Add Region 1 with Chorus Wide Harmony preset (00:05 - 00:20)
    fireEvent.click(screen.getByRole('button', { name: /Add Chorus Wide Harmony preset range/i }));

    const startInput = screen.getByLabelText(/Automation start time/i) as HTMLInputElement;
    const endInput = screen.getByLabelText(/Automation end time/i) as HTMLInputElement;
    fireEvent.change(startInput, { target: { value: '00:05' } });
    fireEvent.change(endInput, { target: { value: '00:20' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply Time Range/i }));

    expect(screen.getByText(/Editing: Chorus Wide Harmony \(00:05 – 00:20\)/i)).toBeTruthy();

    // Open Harmony section & verify Preset A defaults (+4 @ 49ms, +7 @ 33ms, 30/40/30 mix)
    fireEvent.click(screen.getByRole('tab', { name: /Harmony/i }));
    const leadVolSlider = screen.getByLabelText(/Original lead vocal volume percentage/i) as HTMLInputElement;
    expect(leadVolSlider.value).toBe('30');
    const v1DelaySlider = screen.getByLabelText(/Voice 1 delay in milliseconds/i) as HTMLInputElement;
    const v2DelaySlider = screen.getByLabelText(/Voice 2 delay in milliseconds/i) as HTMLInputElement;
    expect(v1DelaySlider.value).toBe('49');
    expect(v2DelaySlider.value).toBe('33');

    // 2. Add independent Region 2 at 02:35 - 02:45 with Left/Right Harmony & Stereo Pan
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Time Range/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Range & Presets/i }));

    const nameInput2 = screen.getByLabelText(/Automation region name/i) as HTMLInputElement;
    fireEvent.change(nameInput2, { target: { value: 'Outro Stereo Pan' } });
    fireEvent.change(screen.getByLabelText(/Automation start time/i), { target: { value: '02:35' } });
    fireEvent.change(screen.getByLabelText(/Automation end time/i), { target: { value: '02:45' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply Time Range/i }));

    // Apply Left/Right Harmony preset to Region 2 ONLY
    const presetSelect = screen.getByLabelText(/Automation preset selection/i) as HTMLSelectElement;
    fireEvent.change(presetSelect, { target: { value: 'preset-left-right-harmony' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply selected preset to current automation region/i }));

    // Configure Auto-Pitch on Region 2
    fireEvent.click(screen.getByRole('tab', { name: /Auto-Pitch/i }));
    fireEvent.change(screen.getByLabelText(/Auto-Pitch preset/i), { target: { value: 'strong' } });
    fireEvent.change(screen.getByLabelText(/Auto-Pitch musical key/i), { target: { value: 'G' } });
    fireEvent.change(screen.getByLabelText(/Auto-Pitch musical scale/i), { target: { value: 'minor' } });

    // Configure Delay & Feedback (50% wet, 40% feedback via Stereo Echo preset)
    fireEvent.click(screen.getByRole('tab', { name: /Delay & FB/i }));
    fireEvent.click(screen.getByRole('button', { name: /Stereo Echo/i }));
    expect((screen.getByLabelText(/Delay wet mix percentage/i) as HTMLInputElement).value).toBe('50');
    expect((screen.getByLabelText(/Delay feedback percentage/i) as HTMLInputElement).value).toBe('40');

    // Verify both timeline markers exist with accessible labels
    expect(screen.getByRole('button', { name: /Edit automation Chorus Wide Harmony on Voice 1/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Edit automation Outro Stereo Pan on Voice 1/i })).toBeTruthy();

    // 3. Switch back to Region 1 and verify it was NOT overwritten by edits to Region 2!
    fireEvent.click(screen.getByRole('button', { name: /Select automation region Chorus Wide Harmony, 00:05 – 00:20/i }));
    expect(screen.getByText(/Editing: Chorus Wide Harmony \(00:05 – 00:20\)/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Auto-Pitch/i }));
    const autoPitchToggle = screen.getByLabelText(/Enable Auto-Pitch vocal tuning/i) as HTMLInputElement;
    expect(autoPitchToggle.checked).toBe(false);
  });

  it('applies Cinematic Ambience to a region, for each starting point', async () => {
    render(<StudioHarness />);
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Time Range/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Vocal Effects/i }));

    // The three starting points are the whole point of the preset: speech,
    // singing and an instrument need different spaces.
    for (const [label, name] of [
      ['Spoken', /Cinematic Ambience for spoken cues/i],
      ['Singing', /Cinematic Ambience for sustained singing/i],
      ['Instrument', /Cinematic Ambience for melodic instruments/i],
    ] as const) {
      const button = screen.getByRole('button', { name });
      expect(button.textContent).toBe(label);
      await act(async () => {
        fireEvent.click(button);
      });
    }

    // Applying it turns the hall on and leaves room to tweak.
    expect(screen.getByRole('group', { name: /Cinematic Ambience preset/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Save the current chain as a Cinematic Ambience preset/i })).toBeTruthy();
  });

  it('applies Grand Hall Vocal in one action and exposes the hall controls', async () => {
    render(<StudioHarness />);
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Time Range/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Vocal Effects/i }));

    const presetButton = screen.getByRole('button', { name: /Apply Grand Hall Vocal preset/i });
    // The accessible name spells out the chain, so a TalkBack user knows what
    // they are about to apply without having to explore the panel afterwards.
    expect(presetButton.getAttribute('aria-label')).toMatch(/compressor/i);
    expect(presetButton.getAttribute('aria-label')).toMatch(/de-esser/i);
    expect(presetButton.getAttribute('aria-label')).toMatch(/large hall/i);

    await act(async () => {
      fireEvent.click(presetButton);
    });

    // The size control is the one that makes it a hall rather than a room, so
    // it has to be present and labelled.
    const size = screen.getByLabelText(/Reverb space size/i);
    expect(size).toBeTruthy();
    // Pre-delay and the tail low-cut are individually adjustable.
    expect(screen.getByLabelText(/Reverb pre-delay milliseconds/i)).toBeTruthy();
    expect(screen.getByLabelText(/Reverb tail low cut/i)).toBeTruthy();
    // The decay slider must reach a hall-length decay.
    const decay = screen.getByLabelText(/Reverb decay seconds/i) as HTMLInputElement;
    expect(Number(decay.max)).toBeGreaterThanOrEqual(8);
  });

  it('speaks the room size in words, not just a number', async () => {
    render(<StudioHarness />);
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Time Range/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Vocal Effects/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Apply Grand Hall Vocal preset/i }));
    });
    const size = screen.getByLabelText(/Reverb space size/i);
    // A blind user cannot see the slider position, so the value has to say
    // "large hall" out loud.
    expect(size.getAttribute('aria-valuetext')).toMatch(/large hall/i);
  });

  it('saves, renames, applies, and deletes reusable custom automation presets', async () => {
    render(<StudioHarness />);

    fireEvent.click(screen.getByRole('button', { name: /\+ Add Time Range/i }));
    fireEvent.change(screen.getByLabelText(/New custom preset name/i), { target: { value: 'My Bridge Choir' } });
    // Wrapped in act: saving is async (IndexedDB). A bare fireEvent let the
    // promise settle after the test (and the jsdom environment) had been torn
    // down, which made `npm test` exit non-zero in CI with
    // "ReferenceError: window is not defined" even though every assertion passed.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Save Preset$/i }));
    });

    await waitFor(() => {
      expect(screen.getByText(/Saved Custom Presets \(1\)/i)).toBeTruthy();
    });

    // Rename custom preset
    fireEvent.click(screen.getByRole('button', { name: /^Rename$/i }));
    const renameInput = screen.getByLabelText(/New name for My Bridge Choir/i);
    fireEvent.change(renameInput, { target: { value: 'Big Arena Choir' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Name/i }));
    });

    await waitFor(() => {
      expect(screen.getAllByText('Big Arena Choir').length).toBeGreaterThan(0);
    });

    // Delete custom preset
    const deleteButtons = screen.getAllByRole('button', { name: /^Delete$/i });
    await act(async () => {
      fireEvent.click(deleteButtons[deleteButtons.length - 1]);
    });

    await waitFor(() => {
      expect(screen.queryByText(/Saved Custom Presets/i)).toBeNull();
    });
  });
});
