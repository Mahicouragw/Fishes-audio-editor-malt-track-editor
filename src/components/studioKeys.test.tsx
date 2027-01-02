import { describe, expect, it, afterEach } from 'vitest';
import { cleanup, render, act, fireEvent } from '@testing-library/react';
import { StudioPage } from './StudioPage';
import { useProjectStore } from '../store/projectStore';

function Harness({ onStore }: { onStore: (s: ReturnType<typeof useProjectStore>) => void }) {
  const store = useProjectStore({ autosave: false });
  onStore(store);
  return <StudioPage store={store} />;
}

/** Let the store finish loading before the test ends, so no startup work outlives it. */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
}

afterEach(() => cleanup());

describe('studio keyboard: undo', () => {
  it('Ctrl+Z on the page undoes the last change, and Ctrl+Shift+Z redoes it', async () => {
    let store!: ReturnType<typeof useProjectStore>;
    render(<Harness onStore={(s) => { store = s; }} />);
    await settle();
    const trackId = store.project.tracks[0].id;
    act(() => { store.setTrackPitch(trackId, 4); });
    expect(store.project.tracks[0].pitchSemis).toBe(4);
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(store.project.tracks[0].pitchSemis).toBe(0);
    fireEvent.keyDown(document.body, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(store.project.tracks[0].pitchSemis).toBe(4);
  });

  it('Ctrl+Z inside a text field is left to the field, so the project does not change', async () => {
    let store!: ReturnType<typeof useProjectStore>;
    const { container } = render(<Harness onStore={(s) => { store = s; }} />);
    await settle();
    const trackId = store.project.tracks[0].id;
    act(() => { store.setTrackPitch(trackId, 4); });
    const field = container.querySelector('input[type="text"], input[type="number"]') as HTMLInputElement | null;
    expect(field).not.toBeNull();
    field!.focus();
    fireEvent.keyDown(field!, { key: 'z', ctrlKey: true });
    expect(store.project.tracks[0].pitchSemis).toBe(4);
  });
});
