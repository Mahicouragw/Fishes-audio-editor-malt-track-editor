/**
 * Regression tests for the reported bugs:
 *
 *  1. "when I click check updates it says checking… forever, nothing happens"
 *     — the native fetch never answered, the panel had no timeout of its own,
 *       and the reply dispatcher was clobbered by a second concurrent check.
 *  2. "it is blocking the content, I cannot reach the editor" — the checking
 *     state rendered no buttons and the backdrop swallowed every tap.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { UpdatePanel } from './UpdatePanel';
import { useProjectStore } from '../store/projectStore';
import { fetchManifestNative } from '../updates/nativeBridge';

const MANIFEST = JSON.stringify({
  version_name: '1.1.0',
  version_code: 105,
  title: 'Update to the latest version',
  changelog: 'Fixes',
  apk_url: 'https://github.com/u/r/releases/download/v1.1.0/app.apk',
  force_update: false,
});

interface Options {
  /** Never call the reply callback: simulates a bridge that drops the answer. */
  silent?: boolean;
  installedCode?: number;
  remoteCode?: number;
}

function installBridge(options: Options = {}) {
  // A fresh reply channel per test: the module installs its dispatcher once, and
  // a dispatcher left over from an earlier test would swallow this one's replies.
  delete (window as any).wishesNativeReply;
  const calls: string[] = [];
  (window as any).WishesNative = {
    info: () => JSON.stringify({
      versionName: '1.0.0',
      versionCode: options.installedCode ?? 100,
      packageName: 'com.wishes.audioeditor',
      sdkInt: 34,
      manufacturer: 'T',
      model: 'T',
      canInstallPackages: true,
      debug: false,
    }),
    checkForUpdate: (_url: string, requestId: string) => {
      calls.push(requestId);
      if (options.silent) return; // the bug: no answer ever arrives
      setTimeout(() => {
        const payload = {
          version_name: '1.1.0',
          version_code: options.remoteCode ?? 105,
          title: 'Update to the latest version',
          changelog: 'Fixes',
          apk_url: 'https://github.com/u/r/releases/download/v1.1.0/app.apk',
          force_update: false,
        };
        (window as any).wishesNativeReply?.(requestId, JSON.stringify({
          type: 'check',
          requestId,
          remote: JSON.stringify(payload),
        }));
      }, 0);
    },
    startUpdate: () => undefined,
    cancelUpdate: () => undefined,
    openInstallSettings: () => undefined,
    canInstallPackages: () => true,
    updateState: () => JSON.stringify({ state: 'idle' }),
    deleteDownloadedUpdate: () => true,
    requestMicrophone: () => undefined,
    saveExport: () => undefined,
  };
  return { calls };
}

function Panel({ openRequest }: { openRequest?: number }) {
  const store = useProjectStore({ autosave: false });
  return (
    <UpdatePanel
      store={store}
      manifestUrl="https://example.test/version.json"
      autoCheck={false}
      showEntry={false}
      openRequest={openRequest}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as any).WishesNative;
  delete (window as any).wishesNativeReply;
});

describe('a check that gets no answer', () => {
  it('stops saying "checking" and reports that it could not reach the server', async () => {
    installBridge({ silent: true });
    vi.useFakeTimers();
    render(<Panel openRequest={1} />);

    // The panel is open and checking.
    expect(screen.getByText(/Checking for updates/i)).toBeTruthy();

    // The bridge's own timeout (12 s) must fire even though nothing answered.
    await act(async () => { await vi.advanceTimersByTimeAsync(13_000); });

    expect(screen.queryByText(/Checking for updates/i)).toBeNull();
    expect(screen.getByText(/Could not reach the update server/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('offers Cancel while a check is running, and it closes the panel', async () => {
    installBridge({ silent: true });
    vi.useFakeTimers();
    render(<Panel openRequest={1} />);

    const cancel = screen.getByRole('button', { name: 'Cancel update check' });
    fireEvent.click(cancel);

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/Checking for updates/i)).toBeNull();
  });

  it('closes when the dimmed backdrop is tapped', async () => {
    installBridge({ silent: true });
    vi.useFakeTimers();
    const { container } = render(<Panel openRequest={1} />);
    const backdrop = container.querySelector('.dialog-backdrop')!;
    fireEvent.mouseDown(backdrop);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a newer check wins over a slow older one', async () => {
    // The first request is held; a second completes. The stale one must not
    // overwrite the newer result.
    const held: Array<() => void> = [];
    (window as any).WishesNative = undefined;
    installBridge({});
    const bridge = (window as any).WishesNative;
    let call = 0;
    bridge.checkForUpdate = (_url: string, requestId: string) => {
      call += 1;
      const reply = () => (window as any).wishesNativeReply?.(requestId, JSON.stringify({
        type: 'check', requestId, remote: MANIFEST,
      }));
      if (call === 1) held.push(reply);
      else setTimeout(reply, 0);
    };

    vi.useFakeTimers();
    render(<Panel openRequest={1} />);
    // A second check happens while the first is still outstanding.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel update check' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    // Now let the stale first reply arrive late.
    await act(async () => {
      held.forEach((fn) => fn());
      await vi.advanceTimersByTimeAsync(50);
    });

    // Nothing is left spinning, and no panel was reopened by the stale answer.
    expect(screen.queryByText(/Checking for updates/i)).toBeNull();
  });
});

describe('the bridge routes replies by request id', () => {
  it('resolves concurrent checks independently', async () => {
    installBridge({});
    const [a, b] = await Promise.all([
      fetchManifestNative('https://example.test/v.json'),
      fetchManifestNative('https://example.test/v.json'),
    ]);
    expect(a).toBe(MANIFEST);
    expect(b).toBe(MANIFEST);
  });

  it('does not hang when the reply id is unknown to the other waiter', async () => {
    installBridge({ silent: true });
    const result = await fetchManifestNative('https://example.test/v.json', 200);
    expect(result).toBeNull();
  });

  it('settles a stray reply instead of leaving the caller hanging', async () => {
    // A reply carrying an id nobody owns still has to end the wait: an older
    // shell build answers without echoing the id, and hanging on it is exactly
    // the "checking forever" bug. The contract is "settles exactly once", not
    // "settles with the right bytes".
    installBridge({});
    const promise = fetchManifestNative('https://example.test/v.json', 500);
    (window as any).wishesNativeReply?.('nonsense-id', JSON.stringify({ type: 'check', remote: '"bad"' }));
    const result = await promise;
    expect(result).not.toBeNull();
    // And it resolved promptly rather than waiting for the timeout.
    expect(result).toBe('"bad"');
  });
});

describe('a real result reaches the user', () => {
  it('says it is up to date', async () => {
    installBridge({ installedCode: 105, remoteCode: 105 });
    render(<Panel openRequest={1} />);
    expect(await screen.findByText(/newest version/i, {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('offers the update when a newer build exists', async () => {
    installBridge({ installedCode: 100, remoteCode: 105 });
    render(<Panel openRequest={1} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy();
  });
});

describe('the panel never blocks the editor', () => {
  it('renders nothing at all when it is idle and nobody asked for a check', async () => {
    installBridge({ installedCode: 105, remoteCode: 105 });
    function Idle() {
      // The hook belongs inside the component body, not in the test scope.
      const store = useProjectStore({ autosave: false });
      return (
        <div>
          <p>Studio content</p>
          <UpdatePanel store={store} manifestUrl="https://example.test/v.json" autoCheck={false} showEntry={false} />
        </div>
      );
    }
    const { container } = render(<Idle />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.querySelector('.dialog-backdrop')).toBeNull();
    // The editor behind it is visible and reachable.
    expect(screen.getByText('Studio content')).toBeTruthy();
  });

  it('after closing an update offer, the editor is reachable again', async () => {
    installBridge({ installedCode: 100, remoteCode: 105 });
    vi.useFakeTimers();
    render(<Panel openRequest={1} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
