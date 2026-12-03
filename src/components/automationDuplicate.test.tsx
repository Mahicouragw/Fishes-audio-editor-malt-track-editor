/**
 * Reproduces the reported bug: duplicating a 25→40 s automation region creates
 * an extra region far away (reported: 40→53 s), and the copy lands on the wrong
 * track/section context.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { StudioPage } from './StudioPage';
import { useProjectStore, type ProjectStore } from '../store/projectStore';
import * as db from '../storage/db';
import { createAutomationRegion } from '../audio/automationPresets';

function Harness({ onStore }: { onStore: (s: ProjectStore) => void }) {
  const store = useProjectStore({ autosave: false });
  React.useEffect(() => { onStore(store); }, [store, onStore]);
  if (store.loading) return <div>Loading</div>;
  return <StudioPage store={store} initialTab="automation" />;
}
import React from 'react';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('duplicating an automation region', () => {
  it('places the copy immediately after the original, never 13 s away', async () => {
    await db.clearAll();
    let store!: ProjectStore;
    render(<Harness onStore={(s) => { store = s; }} />);
    await waitFor(() => expect(store?.loading).toBe(false));

    const track = store.project.tracks[0];
    let regionId: string | null = null;
    act(() => {
      regionId = store.addAutomationRegion(
        track.id,
        createAutomationRegion({ name: 'Verse', start: 25, end: 40 }),
      );
    });
    expect(regionId).not.toBeNull();

    const duplicated = store.duplicateAutomationRegionOnTrack(track.id, regionId!);
    expect(duplicated).not.toBeNull();

    const regions = store.project.tracks[0].automationRegions ?? [];
    expect(regions).toHaveLength(2);
    const copy = regions.find((r) => r.id === duplicated)!;
    // A duplicate must continue from the original, not jump a gap.
    expect(copy.start).toBeCloseTo(40, 3);
    expect(copy.end).toBeCloseTo(55, 3);
    // …and it must stay on the same track, leaving every other track alone.
    expect(store.project.tracks.slice(1).every((t) => (t.automationRegions ?? []).length === 0)).toBe(true);
  });

  it('keeps the duplicate the same length as the original', async () => {
    await db.clearAll();
    let store!: ProjectStore;
    render(<Harness onStore={(s) => { store = s; }} />);
    await waitFor(() => expect(store?.loading).toBe(false));
    const track = store.project.tracks[0];
    let id: string | null = null;
    act(() => {
      id = store.addAutomationRegion(track.id, createAutomationRegion({ name: 'Short', start: 2, end: 4.5 }));
    });
    const copyId = store.duplicateAutomationRegionOnTrack(track.id, id!)!;
    const copy = (store.project.tracks[0].automationRegions ?? []).find((r) => r.id === copyId)!;
    expect(copy.end - copy.start).toBeCloseTo(2.5, 3);
    expect(copy.start).toBeCloseTo(4.5, 3);
  });

  it('never puts the copy on top of the original', async () => {
    await db.clearAll();
    let store!: ProjectStore;
    render(<Harness onStore={(s) => { store = s; }} />);
    await waitFor(() => expect(store?.loading).toBe(false));
    const track = store.project.tracks[0];
    let id: string | null = null;
    act(() => {
      id = store.addAutomationRegion(track.id, createAutomationRegion({ name: 'Overlap', start: 10, end: 20 }));
    });
    const copyId = store.duplicateAutomationRegionOnTrack(track.id, id!)!;
    const all = store.project.tracks[0].automationRegions ?? [];
    const copy = all.find((r) => r.id === copyId)!;
    const original = all.find((r) => r.id === id)!;
    expect(copy.start).toBeGreaterThanOrEqual(original.end);
  });
});
