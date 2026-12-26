import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Timeline } from './Timeline';
import type { Clip, Project } from '../types';

vi.mock('../storage/assets', () => ({
  loadAudioData: vi.fn(async () => null),
}));

function clip(id: string, start: number, duration: number): Clip {
  return { id, assetId: `asset-${id}`, name: `Take ${id}`, start, sourceStart: 0, duration, gain: 1, effects: [] } as unknown as Clip;
}

function projectWith(clips: Clip[]): Project {
  return {
    id: 'p', title: 'T', createdAt: 0, updatedAt: 0, harmonies: [], selection: null,
    selectedTrackId: 'tr-1', selectedClipId: null, zoom: 1, recordings: [], media: [], tempo: 100, exportSettings: {},
    tracks: [{ id: 'tr-1', name: 'Voice 1', volume: 1, pan: 0, delayMs: 0, delayFeedback: 0.35, delayMix: 0, muted: false, solo: false, pitchSemis: 0, pitchFineCents: 0, clips, vocal: {} }],
  } as unknown as Project;
}

function renderTimeline(clips: Clip[], handlers: Partial<Record<'onSplitClip' | 'onDeleteClip' | 'onMoveClip' | 'onDuplicateClip', ReturnType<typeof vi.fn>>> = {}) {
  const fns = {
    onSplitClip: vi.fn(), onDeleteClip: vi.fn(), onMoveClip: vi.fn(), onDuplicateClip: vi.fn(),
    ...handlers,
  };
  render(
    <Timeline
      project={projectWith(clips)} position={0} duration={60}
      onSeek={() => {}} onSelectTrack={() => {}} onSelectClip={() => {}}
      onSelection={() => {}} onSelectionEnd={() => {}} onTrimClip={() => {}}
      onMoveClip={fns.onMoveClip} onSplitClip={fns.onSplitClip} onDeleteClip={fns.onDeleteClip} onDuplicateClip={fns.onDuplicateClip}
    />,
  );
  return fns;
}

afterEach(cleanup);

describe('Timeline clip editing', () => {
  it('splits a clip at the exact time typed, only when that time is inside the clip', () => {
    const fns = renderTimeline([clip('a', 2, 4)]);
    const split = screen.getByRole('button', { name: 'Split Take a at a time inside the clip' }) as HTMLButtonElement;
    expect(split.disabled).toBe(true);
    const field = screen.getByLabelText('Split Take a at this time in seconds');
    fireEvent.change(field, { target: { value: '3.125' } });
    const ready = screen.getByRole('button', { name: /^Split Take a at \d/ }) as HTMLButtonElement;
    expect(ready.disabled).toBe(false);
    fireEvent.click(ready);
    expect(fns.onSplitClip).toHaveBeenCalledWith('a', 3.125);
  });

  it('refuses a split time outside the clip', () => {
    renderTimeline([clip('a', 2, 4)]);
    fireEvent.change(screen.getByLabelText('Split Take a at this time in seconds'), { target: { value: '9' } });
    expect((screen.getByRole('button', { name: 'Split Take a at a time inside the clip' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('typing Backspace in a clip field edits the text and never deletes the clip', () => {
    const fns = renderTimeline([clip('a', 2, 4)]);
    const field = screen.getByLabelText('Split Take a at this time in seconds');
    fireEvent.keyDown(field, { key: 'Backspace' });
    fireEvent.keyDown(field, { key: 'Delete' });
    expect(fns.onDeleteClip).not.toHaveBeenCalled();
  });

  it('the clip itself still deletes with Delete or Backspace', () => {
    const fns = renderTimeline([clip('a', 2, 4)]);
    const block = screen.getByRole('button', { name: /Take a, starts at/ });
    fireEvent.keyDown(block, { key: 'Backspace' });
    expect(fns.onDeleteClip).toHaveBeenCalledWith('a');
  });

  it('moves earlier and later by the chosen preset, and duplicates to the right', () => {
    const fns = renderTimeline([clip('a', 5, 4)]);
    const picker = screen.getByLabelText('How far to move Take a with Earlier or Later') as HTMLSelectElement;
    expect(Array.from(picker.options).map((o) => o.textContent)).toEqual(
      ['1 ms', '5 ms', '50 ms', '100 ms', '500 ms', '1 s', '3 s', '5 s', '10 s', '30 s', '5 min', '30 min', '60 min'],
    );
    fireEvent.change(picker, { target: { value: '0.001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move Take a later by 1 millisecond' }));
    expect(fns.onMoveClip).toHaveBeenCalledWith('a', 5 + 0.001);
    fireEvent.change(picker, { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move Take a earlier by 5 minutes' }));
    expect(fns.onMoveClip).toHaveBeenLastCalledWith('a', 0);
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate Take a to the right' }));
    expect(fns.onDuplicateClip).toHaveBeenCalledWith('a');
  });
});
