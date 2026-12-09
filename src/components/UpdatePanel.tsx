import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectStore } from '../store/projectStore';
import {
  canInstallPackages,
  cancelNativeUpdate,
  fetchManifestNative,
  isNativeShell,
  nativeInfo,
  nativeUpdateState,
  openInstallPermissionSettings,
  discardNativeUpdate,
  hasPendingNativeUpdate,
  openPendingNativeUpdate,
  startNativeUpdate,
} from '../updates/nativeBridge';
import { freshManifestUrl } from '../updates/updateConfig';
import {
  checkManifest,
  percentComplete,
  progressLabel,
  type CheckOutcome,
  type UpdateManifest,
} from '../updates/updateLogic';

export type UpdatePhase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; code: number; name?: string }
  | { kind: 'offline' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'available'; manifest: UpdateManifest }
  | { kind: 'permission'; manifest: UpdateManifest }
  | { kind: 'downloading'; manifest: UpdateManifest; bytes: number; total: number }
  | { kind: 'installing'; manifest: UpdateManifest }
  | {
      kind: 'failed';
      manifest: UpdateManifest | null;
      reason: string;
      /** download / http / size / hash / apk-format / apk-identity / installer / storage */
      stage?: string;
    };

/**
 * The in-app update flow.
 *
 * Deliberately the same shape as the app's other dialogs (`role="dialog"` with a
 * backdrop) and built from the same accessible controls, so TalkBack behaves the
 * way it does everywhere else in the app: focus is trapped in the panel, Escape
 * and the "Later" button close it, and status changes are announced through the
 * existing polite live region rather than a raw alert.
 *
 * It never renders in a browser — `isNativeShell()` gates both the automatic
 * check and the manual entry point, because there is nothing to install there.
 */
export function UpdatePanel({
  store,
  manifestUrl,
  autoCheck = true,
  showEntry = true,
  openRequest,
}: {
  store: ProjectStore;
  /** Where `version.json` is fetched from. Overridable so a fork works unchanged. */
  manifestUrl: string;
  autoCheck?: boolean;
  /**
   * Whether to render the "Check for updates" button next to the panel.
   * Settings turns this off and drives the check itself, so there is exactly one
   * update control in the whole app rather than one floating around every screen.
   */
  showEntry?: boolean;
  /** Opening the panel without the button: a parent can request a check. */
  openRequest?: number;
}) {
  const [phase, setPhase] = useState<UpdatePhase>({ kind: 'idle' });
  const [open, setOpen] = useState(false);
  const [installedCode, setInstalledCode] = useState<number | null>(null);
  const [dismissedCode, setDismissedCode] = useState<number | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<Element | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /**
   * Incremented for every check. Only the newest one may write the phase, so a
   * slow reply from an old request can never replace a newer result — the other
   * half of the "stuck on checking" bug.
   */
  const checkSeq = useRef(0);
  /** Set while a check is running, so the UI can offer Cancel. */
  const [checking, setChecking] = useState(false);

  const native = isNativeShell();

  useEffect(() => {
    setInstalledCode(nativeInfo()?.versionCode ?? null);
  }, [native]);

  const runCheck = useCallback(async (manual: boolean) => {
    if (!native) return;
    const info = nativeInfo();
    if (!info) return;
    const seq = ++checkSeq.current;
    setChecking(true);
    setPhase({ kind: 'checking' });
    let text: string | null = null;
    try {
      // A unique URL per check: the CDN in front of Pages can serve a stale
      // manifest for minutes, which reads exactly like "you are up to date".
      text = await fetchManifestNative(freshManifestUrl(manifestUrl));
    } catch {
      text = null;
    }
    // A newer check started while this one was in flight; its answer wins.
    if (seq !== checkSeq.current) return;
    setChecking(false);
    const outcome: CheckOutcome = checkManifest(text, info.versionCode);
    if (outcome.status === 'available') {
      setPhase({ kind: 'available', manifest: outcome.manifest });
      // A forced update ignores a previous "Later": the whole point is that it
      // cannot be skipped.
      if (outcome.manifest.force_update || dismissedCode !== outcome.manifest.version_code) {
        triggerRef.current = document.activeElement;
        setOpen(true);
      }
      store.announce(`Update ${outcome.manifest.version_name} is available`);
    } else if (outcome.status === 'up-to-date') {
      setPhase({ kind: 'up-to-date', code: outcome.remoteCode, name: outcome.remoteName });
      if (manual) store.announce(`You are on the latest version, ${info.versionName}`);
    } else if (outcome.status === 'offline') {
      setPhase({ kind: 'offline' });
      if (manual) store.announce('Could not check for updates. Check your connection.');
    } else {
      setPhase({ kind: 'invalid', reason: outcome.reason });
      if (manual) store.announce(outcome.reason);
    }
    // Belt and braces: if any branch above threw, the spinner must still stop.
    setChecking(false);
  }, [dismissedCode, manifestUrl, native, store]);

  // Automatic check on launch, once, and only inside the app.
  useEffect(() => {
    // Runs once per mount in the single always-mounted panel. `autoCheck` is
    // false only for a panel a parent opens by itself.
    if (!native || !autoCheck) return;
    const timer = setTimeout(() => { void runCheck(false); }, 1500);
    return () => clearTimeout(timer);
    // Intentionally runs once per mount: re-checking on every render would hammer
    // the server and could re-open a panel the user just dismissed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, autoCheck]);

  // A parent (Settings) can ask for a check without owning the panel's state.
  useEffect(() => {
    if (openRequest === undefined || openRequest === 0) return;
    triggerRef.current = document.activeElement;
    setOpen(true);
    void runCheck(true);
    // Only a change of the request should re-trigger the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  // Focus management: move into the dialog when it opens, restore on close.
  useEffect(() => {
    if (!open) return;
    const node = dialogRef.current;
    // Focus the Cancel/Close control first: if the check hangs, the very first
    // thing the user reaches with a screen reader or Tab is the way out.
    const first = node?.querySelector<HTMLElement>('[data-exit], button, [href], input');
    first?.focus();
    const previous = triggerRef.current as HTMLElement | null;
    return () => {
      previous?.focus?.();
    };
  }, [open]);

  /** Abandons an in-flight check so the panel is never stuck on a spinner. */
  const cancelCheck = useCallback(() => {
    checkSeq.current += 1;
    setChecking(false);
    setPhase({ kind: 'idle' });
    setOpen(false);
    store.announce('Update check cancelled');
  }, [store]);

  const close = useCallback(() => {
    const force = phase.kind === 'available' || phase.kind === 'permission'
      || phase.kind === 'downloading' || phase.kind === 'installing' || phase.kind === 'failed'
      ? (phase as { manifest: UpdateManifest | null }).manifest?.force_update
      : false;
    if (force) return;
    if (phase.kind === 'available' || phase.kind === 'permission') {
      setDismissedCode(phase.manifest.version_code);
    }
    setOpen(false);
  }, [phase]);

  // Track the native download. Polling beats a push channel here: the download
  // runs in a coroutine that survives the activity, and a cancelled download or a
  // process restart both land back on the same `updateState()`.
  const watchDownload = useCallback((manifest: UpdateManifest) => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(() => {
      const state = nativeUpdateState();
      if (!state) return;
      if (state.state === 'downloading') {
        setPhase({ kind: 'downloading', manifest, bytes: state.bytes, total: state.total });
      } else if (state.state === 'verifying' || state.state === 'installing') {
        setPhase({ kind: 'installing', manifest });
        if (pollRef.current) clearInterval(pollRef.current);
      } else if (state.state === 'need-permission') {
        setPhase({ kind: 'permission', manifest });
        if (pollRef.current) clearInterval(pollRef.current);
      } else if (state.state === 'failed') {
        setPhase({ kind: 'failed', manifest, reason: state.message, stage: state.stage });
        if (pollRef.current) clearInterval(pollRef.current);
      } else if (state.state === 'idle') {
        // Either finished or cancelled; leave the panel showing the last message.
        if (pollRef.current) clearInterval(pollRef.current);
      }
    }, 250);
  }, []);

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const beginDownload = useCallback((manifest: UpdateManifest) => {
    if (!canInstallPackages()) {
      // Ask first, download second: a downloaded APK whose install permission
      // arrives later leaves the user staring at a dead installer screen.
      setPhase({ kind: 'permission', manifest });
      openInstallPermissionSettings();
      store.announce('Allow installs from this app, then the download will continue');
      return;
    }
    // A verified APK from a cancelled install is already on disk and already
    // passed every check: re-opening the installer is both faster and avoids a
    // second download that could itself fail.
    if (hasPendingNativeUpdate() && openPendingNativeUpdate()) {
      setPhase({ kind: 'installing', manifest });
      watchDownload(manifest);
      return;
    }
    startNativeUpdate(manifest.apk_url, {
      sha256: manifest.sha256,
      versionCode: manifest.version_code,
    });
    setPhase({ kind: 'downloading', manifest, bytes: 0, total: 0 });
    watchDownload(manifest);
  }, [store, watchDownload]);

  const retry = useCallback(() => {
    const manifest = phase.kind === 'failed' ? phase.manifest : null;
    if (manifest) beginDownload(manifest);
  }, [beginDownload, phase]);

  const cancel = useCallback(() => {
    cancelNativeUpdate();
    setPhase((current) => {
      if (current.kind === 'downloading' || current.kind === 'permission') {
        return { kind: 'available', manifest: current.manifest };
      }
      return current;
    });
    if (pollRef.current) clearInterval(pollRef.current);
    store.announce('Update cancelled');
  }, [store]);

  const heading = phase.kind === 'available' || phase.kind === 'permission'
    || phase.kind === 'downloading' || phase.kind === 'installing' || phase.kind === 'failed'
    ? (phase as { manifest: UpdateManifest | null }).manifest?.title || 'Update to the latest version'
    : 'Update to the latest version';

  const manifest = (phase as { manifest?: UpdateManifest }).manifest ?? null;
  const force = manifest?.force_update === true;

  // Nothing at all in a browser.
  if (!native) return null;

  return (
    <>
      {showEntry && !open && (
        <button
          type="button"
          className="btn btn-xs update-open"
          aria-label="Check for updates"
          onClick={() => {
            triggerRef.current = document.activeElement;
            setOpen(true);
            void runCheck(true);
          }}
        >
          Check for updates
        </button>
      )}

      {open && (
        <div
          className="dialog-backdrop"
          role="presentation"
          // Clicking the dimmed area closes the panel. Previously the backdrop
          // swallowed taps and the only exits were inside the dialog, so a stuck
          // check made the whole editor unreachable.
          onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}
        >
          <div
            ref={dialogRef}
            className="dialog update-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={heading}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                if (checking) cancelCheck();
                else close();
              }
            }}
          >
            <h2>{heading}</h2>

            {(phase.kind === 'idle' || phase.kind === 'checking') && (
              <>
                <p className="hint" role="status">Checking for updates…</p>
                <div className="row">
                  <button type="button" className="btn" data-exit aria-label="Cancel update check" onClick={cancelCheck}>
                    Cancel
                  </button>
                </div>
              </>
            )}

            {phase.kind === 'up-to-date' && (
              <>
                <p role="status">
                  You are on the newest version (version code {phase.code}
                  {phase.name ? `, published as ${phase.name}` : ''}).
                </p>
                <p className="hint">
                  The newest build this app was told about is
                  {phase.name ? ` ${phase.name}` : ` code ${phase.code}`}
                  {installedCode !== null ? `; this copy is code ${installedCode}.` : '.'}
                  {' '}If you know a newer version exists, this page is out of date — tap Check again in a
                  minute, or download the newest APK from the releases page.
                </p>
                <div className="row">
                  <button type="button" className="btn btn-primary" onClick={close}>Close</button>
                  <button type="button" className="btn" onClick={() => void runCheck(true)}>Check again</button>
                </div>
              </>
            )}

            {(phase.kind === 'offline' || phase.kind === 'invalid') && (
              <>
                <p className="warning" role="status">
                  {phase.kind === 'offline'
                    ? 'Could not reach the update server. You can keep working offline and try again later.'
                    : phase.reason}
                </p>
                <div className="row">
                  <button type="button" className="btn btn-primary" onClick={close}>Close</button>
                  <button type="button" className="btn" onClick={() => void runCheck(true)}>Try again</button>
                </div>
              </>
            )}

            {(phase.kind === 'available' || phase.kind === 'permission') && manifest && (
              <>
                {installedCode !== null && (
                  <p className="hint">
                    Installed: version code {installedCode} · Available: version code {manifest.version_code}
                    {manifest.version_name ? ` (${manifest.version_name})` : ''}
                  </p>
                )}
                <div className="update-changelog" aria-label="What is new">
                  {(manifest.changelog || 'Bug fixes and improvements.')
                    .split('\n')
                    .map((line) => line.trim())
                    .filter(Boolean)
                    .map((line) => <p key={line}>{line.replace(/^[-*]\s*/, '')}</p>)}
                </div>
                {phase.kind === 'permission' && (
                  <p className="warning" role="status">
                    Android needs your permission to install the update. Turn on
                    &ldquo;Allow from this source&rdquo;, come back, and press Update again.
                  </p>
                )}
                <div className="row">
                  <button type="button" className="btn btn-primary" onClick={() => beginDownload(manifest)}>
                    Update
                  </button>
                  {phase.kind === 'permission' && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => { openInstallPermissionSettings(); void 0; }}
                    >
                      Open permission settings
                    </button>
                  )}
                  {!force && <button type="button" className="btn" onClick={close}>Later</button>}
                </div>
                {force && <p className="hint">This update is required to keep using the app.</p>}
              </>
            )}

            {phase.kind === 'downloading' && manifest && (
              <>
                <p role="status">{progressLabel(phase.bytes, phase.total)}</p>
                <div className="progress" role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percentComplete(phase.bytes, phase.total) ?? undefined}
                  aria-valuetext={progressLabel(phase.bytes, phase.total)}
                >
                  <div className="progress-bar" style={{ width: `${percentComplete(phase.bytes, phase.total) ?? 15}%` }} />
                </div>
                <p className="hint">Downloaded into the app&rsquo;s private cache. Nothing is left in Downloads.</p>
                <div className="row">
                  <button type="button" className="btn btn-danger" onClick={cancel}>Cancel download</button>
                </div>
              </>
            )}

            {phase.kind === 'installing' && (
              <>
                <p role="status">
                  Download finished. Android&rsquo;s installer is opening — follow the prompt to finish the update.
                </p>
                <p className="hint">
                  The file is kept until the update is actually installed, so you can finish or retry the
                  installer without downloading it again.
                </p>
                <div className="row">
                  <button type="button" className="btn" onClick={close}>Close</button>
                </div>
              </>
            )}

            {phase.kind === 'failed' && (
              <>
                <p className="error" role="alert">{phase.reason}</p>
                <div className="row">
                  <button type="button" className="btn btn-primary" onClick={retry} disabled={!manifest}>Try again</button>
                  <button type="button" className="btn" onClick={() => { discardNativeUpdate(); close(); }}>Close</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
