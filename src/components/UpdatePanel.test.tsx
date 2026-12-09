/**
 * The update panel, exercised through the real bridge contract.
 *
 * `window.WishesNative` is faked here exactly as the Android shell exposes it, so
 * these tests fail if the web side ever stops matching the native side.
 */
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, act, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { UpdatePanel } from './UpdatePanel';
import { useProjectStore, type ProjectStore } from '../store/projectStore';

const manifest = {
  version_name: '1.0.2',
  version_code: 3,
  title: 'Update to the latest version',
  changelog: '- Bug fixes\n- Faster performance',
  apk_url: 'https://github.com/u/r/releases/download/v1.0.2/app-release.apk',
  force_update: false,
};

interface FakeState {
  state: 'idle' | 'downloading' | 'verifying' | 'installing' | 'need-permission' | 'failed';
  bytes?: number;
  total?: number;
  message?: string;
}

function installFakeBridge(options: {
  installedCode?: number;
  remote?: string | null;
  installAllowed?: boolean;
  state?: FakeState;
} = {}) {
  const calls = {
    check: [] as string[],
    start: [] as string[],
    cancel: 0,
    settings: 0,
  };
  let state: FakeState = options.state ?? { state: 'idle' };
  let installAllowed = options.installAllowed ?? true;

  (window as any).WishesNative = {
    info: () => JSON.stringify({
      versionName: '1.0.1',
      versionCode: options.installedCode ?? 2,
      packageName: 'com.wishes.audioeditor',
      sdkInt: 34,
      manufacturer: 'Test',
      model: 'Test',
      canInstallPackages: installAllowed,
      debug: false,
    }),
    checkForUpdate: (url: string) => {
      calls.check.push(url);
      // Reply asynchronously, like the real bridge does.
      setTimeout(() => {
        // `remote: null` must mean "no response", so an explicit check is used
        // rather than `??`, which would silently fall back to the manifest.
        const remote = 'remote' in options ? options.remote : JSON.stringify(manifest);
        (window as any).wishesNativeReply?.(null, JSON.stringify({ type: 'check', remote }));
      }, 0);
    },
    startUpdate: (url: string) => { calls.start.push(url); },
    cancelUpdate: () => { calls.cancel += 1; },
    openInstallSettings: () => { calls.settings += 1; },
    canInstallPackages: () => installAllowed,
    updateState: () => JSON.stringify(state),
    deleteDownloadedUpdate: () => true,
    requestMicrophone: () => undefined,
    saveExport: () => undefined,
  };

  return {
    calls,
    setState(next: FakeState) { state = next; },
    setInstallAllowed(next: boolean) { installAllowed = next; },
  };
}

function Harness({ storeSink }: { storeSink: (s: ProjectStore) => void }) {
  const store = useProjectStore({ autosave: false });
  storeSink(store);
  return <UpdatePanel store={store} manifestUrl="https://example.test/version.json" autoCheck />;
}

async function renderPanel(opts: Parameters<typeof installFakeBridge>[0] = {}) {
  const fake = installFakeBridge(opts);
  let store!: ProjectStore;
  render(<Harness storeSink={(s) => { store = s; }} />);
  await waitFor(() => expect(store).toBeTruthy());
  return { fake, store: () => store };
}

afterEach(() => {
  cleanup();
  delete (window as any).WishesNative;
  delete (window as any).wishesNativeReply;
});

beforeEach(() => {
  vi.useRealTimers();
});

describe('automatic check on launch', () => {
  it('opens the panel when a newer version exists', async () => {
    await renderPanel();
    const dialog = await screen.findByRole('dialog', { name: 'Update to the latest version' }, { timeout: 4000 });
    expect(dialog).toBeTruthy();
    expect(screen.getByText(/Bug fixes/)).toBeTruthy();
    expect(screen.getByText(/Faster performance/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy();
  });

  it('stays quiet when the installed build is already current', async () => {
    await renderPanel({ installedCode: 3, remote: JSON.stringify(manifest) });
    await new Promise((r) => setTimeout(r, 2200));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not crash or nag when the network is unavailable', async () => {
    await renderPanel({ remote: null });
    await new Promise((r) => setTimeout(r, 2200));
    expect(screen.queryByRole('dialog')).toBeNull();
    // The manual entry point still exists and reports the failure on demand.
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(/Could not reach the update server/i, {}, { timeout: 4000 })).toBeTruthy();
  });

  it('reports being up to date when asked manually', async () => {
    await renderPanel({ installedCode: 3 });
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(/newest version/i, {}, { timeout: 4000 })).toBeTruthy();
  });
});

describe('downloading', () => {
  it('asks for the install permission BEFORE downloading anything', async () => {
    const { fake } = await renderPanel({ installAllowed: false });
    await screen.findByRole('dialog', {}, { timeout: 4000 });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    // The permission screen opens and no download is started.
    expect(fake.calls.settings).toBe(1);
    expect(fake.calls.start).toEqual([]);
    expect(await screen.findByText(/needs your permission to install/i)).toBeTruthy();
  });

  it('shows real progress and hands off to the installer', async () => {
    const { fake } = await renderPanel();
    await screen.findByRole('dialog', {}, { timeout: 4000 });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(fake.calls.start).toEqual([manifest.apk_url]);

    fake.setState({ state: 'downloading', bytes: 5 * 1024 * 1024, total: 10 * 1024 * 1024 });
    // The panel polls the shell every 250 ms. Waiting a fixed 400 ms raced that
    // poll: on a loaded CI runner the assertion ran first and the test failed
    // while passing locally. Wait for the value the poll produces.
    expect(await screen.findByText(/50% · 5.0 of 10.0 MB/, {}, { timeout: 5000 })).toBeTruthy();
    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('50');

    fake.setState({ state: 'installing', bytes: 10 * 1024 * 1024, total: 10 * 1024 * 1024 });
    expect(await screen.findByText(/installer is opening/i, {}, { timeout: 5000 })).toBeTruthy();
  });

  it('offers a retry after a failure instead of dying', async () => {
    const { fake } = await renderPanel();
    await screen.findByRole('dialog', {}, { timeout: 4000 });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    fake.setState({ state: 'failed', message: 'The download stopped early (12 of 40 bytes). Please try again.' });
    expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText(/download stopped early/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(fake.calls.start).toHaveLength(2);
  });

  it('cancels a download on request', async () => {
    const { fake } = await renderPanel();
    await screen.findByRole('dialog', {}, { timeout: 4000 });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    fake.setState({ state: 'downloading', bytes: 100, total: 1000 });
    await screen.findByRole('button', { name: 'Cancel download' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel download' }));
    expect(fake.calls.cancel).toBe(1);
    expect(await screen.findByRole('button', { name: 'Update' })).toBeTruthy();
  });
});

describe('forced updates', () => {
  it('removes Later and cannot be dismissed', async () => {
    await renderPanel({ remote: JSON.stringify({ ...manifest, force_update: true }) });
    await screen.findByRole('dialog', {}, { timeout: 4000 });
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull();
    expect(screen.getByText(/required to keep using the app/i)).toBeTruthy();

    // Escape must not close it either.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeTruthy();
  });
});

describe('while the user keeps working', () => {
  it('is absent in a plain browser', () => {
    delete (window as any).WishesNative;
    function BrowserHarness() {
      const store = useProjectStore({ autosave: false });
      return <UpdatePanel store={store} manifestUrl="https://example.test/version.json" />;
    }
    const { container } = render(<BrowserHarness />);
    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull();
    expect(container.innerHTML).toBe('');
  });
});
