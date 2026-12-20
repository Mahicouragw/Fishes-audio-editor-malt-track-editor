import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ExportDialog } from './ExportDialog';
import { audioData } from '../audio/dsp';
import { defaultExportSettings, defaultVocalState, type Project } from '../types';
import type { ProjectStore } from '../store/projectStore';
import { downloadExportNative, shareExportNative, saveExportNative } from '../updates/nativeBridge';

vi.mock('../audio/mixdown', () => ({
  prepareClipData: vi.fn(async () => audioData([new Float32Array(2205).fill(0.2)], 44100)),
  mixEntries: vi.fn(() => audioData([new Float32Array(4410).fill(0.3), new Float32Array(4410).fill(0.3)], 44100)),
  harmonyClipFactor: vi.fn(() => 1),
  effectivePitchSemis: vi.fn(() => 0),
  applyPan: vi.fn((d) => d),
}));

vi.mock('../audio/wav', () => ({
  encodeWavBlob: vi.fn(async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' })),
}));

vi.mock('../audio/encoders', () => ({
  encodeMp3Blob: vi.fn(async () => new Blob([new Uint8Array([1])], { type: 'audio/mpeg' })),
  encodeAacBlob: vi.fn(async () => new Blob([new Uint8Array([1])], { type: 'audio/mp4' })),
  aacEncoderAvailable: vi.fn(() => false),
  aacUnavailableReason: vi.fn(() => 'not available'),
}));

vi.mock('../updates/nativeBridge', () => ({
  isNativeShell: vi.fn(() => true),
  saveExportNative: vi.fn(async () => 'song.wav'),
  downloadExportNative: vi.fn(async () => 'song.wav'),
  shareExportNative: vi.fn(async () => undefined),
  canShareFiles: vi.fn(() => true),
}));

function makeStore(): ProjectStore {
  const project = {
    id: 'p1',
    name: 'Test',
    tracks: [{
      id: 't1',
      name: 'Vocal',
      clips: [{ id: 'c1', name: 'take', assetId: 'a1', start: 0, sourceStart: 0, duration: 0.5, gain: 1 }],
      volume: 1,
      muted: false,
      solo: false,
      pan: 0,
      pitchSemis: 0,
      pitchFineCents: 0,
      harmonies: [],
      effects: {},
      vocal: defaultVocalState(),
      automationRegions: [],
    }],
    recordings: [],
    harmonies: [],
    selection: null,
    exportSettings: defaultExportSettings(),
  } as unknown as Project;
  return {
    project,
    updateProject: vi.fn((fn: (p: Project) => Project) => { fn(project); return project; }),
    announce: vi.fn(),
  } as unknown as ProjectStore;
}

describe('Export dialog — Download downloads to the device, Share shares', () => {
  beforeEach(() => {
    (URL.createObjectURL as unknown) = vi.fn(() => 'blob:mock-url');
    (URL.revokeObjectURL as unknown) = vi.fn();
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('offers BOTH Download and Share for the exported file; Download never opens a share menu', async () => {
    const store = makeStore();
    render(<ExportDialog store={store} onClose={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: 'Export audio' }));
    await waitFor(() => expect(screen.getByLabelText(/Download wishes-mix\.wav to this device/)).toBeTruthy());

    // Download -> the native DOWNLOAD path (MediaStore Downloads), not the share sheet.
    fireEvent.click(screen.getByLabelText(/Download wishes-mix\.wav to this device/));
    await waitFor(() => expect(downloadExportNative).toHaveBeenCalledTimes(1));
    expect(saveExportNative).not.toHaveBeenCalled();
    expect(shareExportNative).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText(/Download wishes-mix\.wav to this device/).textContent).toContain('Downloaded'));
    expect(store.announce).toHaveBeenCalledWith(expect.stringContaining('downloaded to your device'));

    // Share -> the explicit share sheet only.
    fireEvent.click(screen.getByLabelText('Share wishes-mix.wav'));
    await waitFor(() => expect(shareExportNative).toHaveBeenCalledTimes(1));
    expect(downloadExportNative).toHaveBeenCalledTimes(1);
  });

  it('explains where the file goes', async () => {
    render(<ExportDialog store={makeStore()} onClose={() => {}} />);
    expect(screen.getByText(/Downloads folder/i)).toBeTruthy();
  });
});
