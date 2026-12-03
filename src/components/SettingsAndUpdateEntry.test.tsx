/**
 * Two guarantees this round introduced:
 *  - the version is visible, and the ONLY "Check for updates" control lives in
 *    Settings (never floating on every screen);
 *  - no backend endpoint, host or admin link is shown to a user.
 */
import { describe, expect, it, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { SettingsPage } from './SettingsPage';
import { UpdatePanel } from './UpdatePanel';
import { useProjectStore, type ProjectStore } from '../store/projectStore';
import { MANIFEST_URL } from '../updates/updateConfig';

function bridge(installedCode = 2, remoteCode = 2) {
  (window as any).WishesNative = {
    info: () => JSON.stringify({
      versionName: '1.0.0', versionCode: installedCode, packageName: 'com.wishes.audioeditor',
      sdkInt: 34, manufacturer: 'T', model: 'T', canInstallPackages: true, debug: false,
    }),
    checkForUpdate: () => {
      setTimeout(() => {
        (window as any).wishesNativeReply?.(null, JSON.stringify({
          type: 'check',
          remote: JSON.stringify({
            version_name: '1.0.0', version_code: remoteCode, title: 'Update to the latest version',
            changelog: 'Fixes', apk_url: 'https://github.com/x/y.apk', force_update: false,
          }),
        }));
      }, 0);
    },
    startUpdate: () => undefined, cancelUpdate: () => undefined,
    openInstallSettings: () => undefined, canInstallPackages: () => true,
    updateState: () => JSON.stringify({ state: 'idle' }),
    deleteDownloadedUpdate: () => true, requestMicrophone: () => undefined,
    saveExport: () => undefined,
  };
}

function Harness({ onCheck }: { onCheck?: () => void }) {
  const store = useProjectStore({ autosave: false });
  return <SettingsPage store={store} onCheckForUpdates={onCheck} />;
}

afterEach(() => {
  cleanup();
  delete (window as any).WishesNative;
  delete (window as any).wishesNativeReply;
});

describe('Settings shows the version', () => {
  it('shows version and build number in the app', () => {
    bridge(7);
    render(<Harness onCheck={() => undefined} />);
    expect(screen.getByLabelText(/^Version /)).toBeTruthy();
    expect(screen.getByLabelText(/^Build number 7$/)).toBeTruthy();
    expect(screen.getByText('Android app')).toBeTruthy();
  });

  it('says "Web" in a browser and offers no update button', () => {
    render(<Harness />);
    expect(screen.getByText('Web')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull();
  });

  it('offers exactly one Check for updates button inside the app', () => {
    bridge();
    const onCheck = vi.fn();
    render(<Harness onCheck={onCheck} />);
    const buttons = screen.getAllByRole('button', { name: 'Check for updates' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(onCheck).toHaveBeenCalledTimes(1);
  });
});

describe('the panel does not float a button around the app', () => {
  it('renders no entry button when showEntry is false', () => {
    bridge();
    function PanelOnly() {
      const store = useProjectStore({ autosave: false });
      return <UpdatePanel store={store} manifestUrl={MANIFEST_URL} autoCheck={false} showEntry={false} />;
    }
    const { container } = render(<PanelOnly />);
    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull();
    expect(container.innerHTML).toBe('');
  });

  it('opens and checks when a parent bumps openRequest', async () => {
    bridge(2, 9);
    function PanelOnly() {
      const store = useProjectStore({ autosave: false });
      return <UpdatePanel store={store} manifestUrl={MANIFEST_URL} autoCheck={false} showEntry={false} openRequest={1} />;
    }
    render(<PanelOnly />);
    // The check resolves asynchronously, so wait for the offer itself rather
    // than for the (immediately rendered) dialog shell.
    const updateButton = await screen.findByRole('button', { name: 'Update' }, { timeout: 3000 });
    expect(updateButton).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Update to the latest version' })).toBeTruthy();
  });
});

describe('no infrastructure is exposed to the user', () => {
  it('shows no server host, endpoint or admin link', () => {
    bridge();
    const { container } = render(<Harness onCheck={() => undefined} />);
    const text = container.textContent ?? '';
    for (const leak of ['onrender', 'render.com', '/health', '/jobs', '/docs', 'fishes-audio-editor-malt-track', 'dashboard']) {
      expect(text.toLowerCase()).not.toContain(leak.toLowerCase());
    }
    // And no anchors pointing off-site at all.
    const links = Array.from(container.querySelectorAll('a[href]')) as HTMLAnchorElement[];
    expect(links.filter((a) => /^https?:/i.test(a.getAttribute('href') ?? ''))).toHaveLength(0);
  });

  it('keeps separation honest without naming the service', () => {
    render(<Harness onCheck={() => undefined} />);
    const section = screen.getByRole('region', { name: 'Vocal separation' });
    expect(within(section).queryByRole('textbox')).toBeNull();
    expect(section.textContent ?? '').not.toMatch(/https?:|onrender/i);
  });
});
