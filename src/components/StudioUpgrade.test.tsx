import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import { StudioPage } from './StudioPage';
import { useProjectStore } from '../store/projectStore';
import { prepareClipData } from '../audio/mixdown';
import { audioData } from '../audio/dsp';
import { createAutomationRegion } from '../audio/automationPresets';
import { defaultExportSettings, defaultVocalState, type Project } from '../types';

function StudioTestHarness({
  onStoreReady,
  onOpenInstruments,
}: {
  onStoreReady?: (store: ReturnType<typeof useProjectStore>) => void;
  onOpenInstruments?: () => void;
}) {
  const store = useProjectStore({ autosave: false });
  onStoreReady?.(store);
  return <StudioPage store={store} onOpenInstruments={onOpenInstruments} />;
}

describe('Create New Track Menu, Auto-Pitch Default OFF, Background Recording UI & Legacy Project Compatibility', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('Create New Track opens a compact 3-option menu without immediately creating a track', () => {
    let latestStore!: ReturnType<typeof useProjectStore>;
    const openInstruments = vi.fn();
    render(
      <StudioTestHarness
        onStoreReady={(s) => { latestStore = s; }}
        onOpenInstruments={openInstruments}
      />,
    );

    const initialTracks = latestStore.project.tracks.length;
    const trigger = screen.getByRole('button', { name: /^Create New Track$/i });

    // Opening the menu must NOT create a track immediately
    fireEvent.click(trigger);
    expect(latestStore.project.tracks.length).toBe(initialTracks);

    // Menu must contain ONLY the 3 required options
    const items = screen.getAllByRole('menuitem');
    expect(items.length).toBe(3);
    expect(items[0].textContent).toContain('Voice Recording');
    expect(items[1].textContent).toContain('Import Audio / File');
    expect(items[2].textContent).toContain('Instrument');

    // Selecting "Instrument" opens Instrument Studio without adding an empty track
    fireEvent.click(items[2]);
    expect(openInstruments).toHaveBeenCalledTimes(1);
    expect(latestStore.project.tracks.length).toBe(initialTracks);
  });

  it('Voice Recording option creates a completely dry track (Auto-Pitch & all effects OFF by default) and manual enable affects only the chosen track', async () => {
    let latestStore!: ReturnType<typeof useProjectStore>;
    render(<StudioTestHarness onStoreReady={(s) => { latestStore = s; }} />);

    const initialTracks = latestStore.project.tracks.length;
    fireEvent.click(screen.getByRole('button', { name: /^Create New Track$/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Voice Recording/i }));

    expect(latestStore.project.tracks.length).toBe(initialTracks + 1);
    const newVoiceTrack = latestStore.project.tracks[latestStore.project.tracks.length - 1];

    // Strictly dry by default: Auto-Pitch OFF, Harmonization OFF, Vocal Processing OFF, zero effects
    expect(newVoiceTrack.vocal.enabled).toBe(false);
    expect(newVoiceTrack.pitchSemis).toBe(0);
    expect(newVoiceTrack.pitchFineCents).toBe(0);
    expect(newVoiceTrack.automationRegions ?? []).toEqual([]);

    // RecordPanel opens automatically with auto-ducked 38% background monitor volume control
    expect(screen.getByRole('slider', { name: /Background monitor volume while recording/i })).toHaveValue('0.38');

    // Add raw vocal signal to the new dry track and verify prepareClipData outputs completely untouched dry PCM
    const raw = new Float32Array(4410);
    for (let i = 0; i < raw.length; i++) raw[i] = 0.35 * Math.sin((2 * Math.PI * 220 * i) / 44100);
    await act(async () => {
      await latestStore.addClip(newVoiceTrack.id, audioData([raw], 44100), 'Dry Vocal Take', 0, { recording: true });
    });

    const refreshedTrack = latestStore.project.tracks.find((t) => t.id === newVoiceTrack.id)!;
    const renderedDry = await prepareClipData(refreshedTrack, refreshedTrack.clips[0]);
    for (let i = 0; i < raw.length; i += 37) {
      expect(renderedDry.channels[0][i]).toBeCloseTo(raw[i], 5);
    }

    // Manually enabling Auto-Pitch on ONLY the new voice track leaves track 0 completely untouched
    const autoRegion = createAutomationRegion({ start: 0, end: 0.1, name: 'Manual Auto-Pitch' });
    autoRegion.autoPitch.enabled = true;
    await act(async () => {
      latestStore.addAutomationRegion(newVoiceTrack.id, autoRegion);
    });
    expect(latestStore.project.tracks[0].automationRegions ?? []).toEqual([]);
    expect(latestStore.project.tracks.find((t) => t.id === newVoiceTrack.id)?.automationRegions?.length).toBe(1);
  });

  it('preserves backward compatibility when loading legacy saved projects without automationRegions', async () => {
    let latestStore!: ReturnType<typeof useProjectStore>;
    render(<StudioTestHarness onStoreReady={(s) => { latestStore = s; }} />);

    // Simulate a legacy project created before this upgrade (no automationRegions field on tracks)
    const legacyProject: Project = {
      id: 'legacy-proj-42',
      title: 'Saved Worship Song',
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      tracks: [
        {
          id: 'legacy-track-1',
          name: 'Original Vocal',
          volume: 0.88,
          muted: false,
          solo: false,
          pitchSemis: 0,
          pitchFineCents: 0,
          vocal: defaultVocalState(),
          clips: [
            {
              id: 'legacy-clip-1',
              assetId: 'legacy-asset-1',
              name: 'Verse 1',
              start: 0,
              sourceStart: 0,
              duration: 12.5,
              gain: 1,
              fadeIn: 0,
              fadeOut: 0,
              effects: [],
            },
          ],
        },
      ],
      harmonies: [],
      selection: null,
      selectedTrackId: 'legacy-track-1',
      selectedClipId: null,
      zoom: 1,
      recordings: [],
      media: [],
      exportSettings: defaultExportSettings(),
    };

    await act(async () => {
      latestStore.setProject(legacyProject);
    });

    expect(latestStore.project.id).toBe('legacy-proj-42');
    expect(latestStore.project.title).toBe('Saved Worship Song');
    expect(latestStore.project.tracks[0].name).toBe('Original Vocal');
    expect(latestStore.project.tracks[0].volume).toBe(0.88);
    expect(latestStore.project.tracks[0].clips[0].duration).toBe(12.5);
  });
});
