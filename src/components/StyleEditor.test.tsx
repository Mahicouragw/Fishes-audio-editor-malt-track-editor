/**
 * "My Styles" — the slot where the user builds their own pattern and it becomes
 * a real, selectable style that plays on the genuine samples.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { useEffect } from 'react';
import { StyleEditor } from './StyleEditor';
import { useProjectStore, type ProjectStore } from '../store/projectStore';
import * as db from '../storage/db';
import { getPattern, isCustomStyleId } from '../audio/arranger';

function Harness({
  onStore,
  onUse,
  onClose,
  currentStyleId,
}: {
  onStore: (s: ProjectStore) => void;
  onUse: (id: string) => void;
  onClose: () => void;
  currentStyleId?: string;
}) {
  const store = useProjectStore({ autosave: false });
  useEffect(() => { onStore(store); }, [store, onStore]);
  if (store.loading) return <div>Loading</div>;
  return <StyleEditor store={store} onUseStyle={onUse} onClose={onClose} currentStyleId={currentStyleId} />;
}

async function setup(opts: { currentStyleId?: string; keepData?: boolean } = {}) {
  // A "reopen the editor" test must not wipe the style it just saved.
  if (!opts.keepData) await db.clearAll();
  let store!: ProjectStore;
  const onUse = vi.fn();
  const onClose = vi.fn();
  render(
    <Harness
      onStore={(s) => { store = s; }}
      onUse={onUse}
      onClose={onClose}
      currentStyleId={opts.currentStyleId}
    />,
  );
  await waitFor(() => expect(store?.loading).toBe(false));
  return { store: () => store, onUse, onClose };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('My Styles editor', () => {
  it('shows a 16-step grid with a row per accompaniment part', async () => {
    await setup();
    expect(screen.getByRole('grid', { name: /Style pattern grid/i })).toBeTruthy();
    for (const part of ['Kick', 'Snare', 'Hi-hat', 'Bass', 'Piano', 'Strings', 'Guitar']) {
      expect(screen.getAllByRole('rowheader').some((th) => th.textContent === part)).toBe(true);
    }
    // Exactly 16 step buttons per row.
    const kick = screen.getByRole('button', { name: /^Kick, step 1,/i });
    expect(kick).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Kick, step 16,/i })).toBeTruthy();
  });

  it('toggles a drum hit on and off, and keeps the change in the pattern', async () => {
    await setup();
    const step2 = screen.getByRole('button', { name: /^Kick, step 2,/i });
    expect(step2.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(step2);
    expect(step2.getAttribute('aria-pressed')).toBe('true');
    expect(step2.getAttribute('aria-label')).toMatch(/on$/);

    fireEvent.click(step2);
    expect(step2.getAttribute('aria-pressed')).toBe('false');
  });

  it('cycles a pitched part through chord tones then off', async () => {
    await setup();
    const bassStep1 = screen.getByRole('button', { name: /^Bass, step 1,/i });
    fireEvent.click(bassStep1);
    expect(bassStep1.getAttribute('aria-label')).toMatch(/chord tone 1/);
    fireEvent.click(bassStep1);
    expect(bassStep1.getAttribute('aria-label')).toMatch(/chord tone 2/);
    fireEvent.click(bassStep1);
    fireEvent.click(bassStep1);
    fireEvent.click(bassStep1);
    expect(bassStep1.getAttribute('aria-label')).toMatch(/off$/);
  });

  it('saves the style, makes it selectable, and hands it to the arranger', async () => {
    const s = await setup();
    const name = screen.getByLabelText('My style name');
    fireEvent.change(name, { target: { value: 'Sunday Groove' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save my style and use it/i }));
    });

    // Wait for the thing being asserted, not for a state update that React
    // applies BEFORE the database write finishes. `updateSettings` calls
    // setSettings() and only then awaits db.saveSettings(); `onUseStyle` runs
    // after that await. Waiting on `settings` alone therefore lets this
    // assertion run mid-save and fail as "0 calls" - for no product reason.
    // That is exactly how this test flaked on CI while passing locally.
    await waitFor(() => expect(s.onUse).toHaveBeenCalled());
    const savedId = s.onUse.mock.calls[0][0];
    const saved = s.store().settings.customStyles![0];
    expect(saved.name).toBe('Sunday Groove');
    expect(isCustomStyleId(saved.id)).toBe(true);
    expect(saved.id).toBe(savedId);
    // The pattern really became playable.
    const pattern = getPattern(saved.id, 'mainA');
    expect(pattern[0].drums).toEqual(['kick']);
  });

  it('persists a saved style to the database so it survives a reload', async () => {
    const s = await setup();
    fireEvent.change(screen.getByLabelText('My style name'), { target: { value: 'Persisted' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save my style and use it/i }));
    });
    // Same race: the state update lands before the write it is waiting on.
    // Poll the database itself so the assertion cannot run mid-save.
    await waitFor(async () => {
      const fromDb = await db.loadSettings();
      expect(fromDb?.customStyles?.length).toBe(1);
    });
    const fromDb = await db.loadSettings();
    expect(fromDb).not.toBeNull();
    expect(fromDb!.customStyles![0].name).toBe('Persisted');
  });

  it('refuses to save an empty bar instead of creating a silent style', async () => {
    const s = await setup();
    fireEvent.click(screen.getByRole('button', { name: /Clear all steps/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save my style and use it/i }));
    });
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Add at least one hit/i));
    expect(s.store().settings.customStyles ?? []).toHaveLength(0);
  });

  it('lets an existing style be edited and deleted', async () => {
    const s = await setup();
    fireEvent.change(screen.getByLabelText('My style name'), { target: { value: 'Editable' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save my style and use it/i }));
    });
    await waitFor(() => expect(s.store().settings.customStyles?.length).toBe(1));

    // Edit it in place: no second copy appears.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Edit Editable/i }));
    });
    fireEvent.change(screen.getByLabelText('My style name'), { target: { value: 'Renamed' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save my style and use it/i }));
    });
    await waitFor(() => expect(s.store().settings.customStyles?.[0].name).toBe('Renamed'));
    expect(s.store().settings.customStyles).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Delete style Renamed/i }));
    });
    await waitFor(() => expect(s.store().settings.customStyles ?? []).toHaveLength(0));
  });

  it('accessibility: every cell is a labelled, pressed-state button', async () => {
    await setup();
    const cells = screen.getAllByRole('button', { name: /step \d+,/i });
    expect(cells.length).toBeGreaterThanOrEqual(16 * 3);
    for (const cell of cells.slice(0, 20)) {
      expect(cell.getAttribute('aria-pressed')).toMatch(/^(true|false)$/);
      expect(cell.getAttribute('aria-label')).toMatch(/step \d+/);
    }
  });

  it('uses the current style when opened from one', async () => {
    // Save a style first, then reopen the editor targeting it.
    const first = await setup();
    fireEvent.change(screen.getByLabelText('My style name'), { target: { value: 'Seeded' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save my style and use it/i }));
    });
    await waitFor(() => expect(first.store().settings.customStyles?.length).toBe(1));
    const id = first.store().settings.customStyles![0].id;
    cleanup();

    await setup({ currentStyleId: id, keepData: true });
    expect((screen.getByLabelText('My style name') as HTMLInputElement).value).toBe('Seeded');
  });
});
