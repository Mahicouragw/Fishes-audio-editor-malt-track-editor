/**
 * Bridge to the Android shell (`window.WishesNative`).
 *
 * Everywhere else in the app, `undefined` here means "running in a browser" and
 * the update panel simply does not exist. That keeps the web build byte-for-byte
 * the same experience it has always been.
 *
 * ## Why replies are routed by request id
 *
 * The native side answers through a single global callback,
 * `window.wishesNativeReply(id, json)`. An earlier version *replaced* that global
 * for every pending request and put the previous one back afterwards, so two
 * concurrent calls (the launch check plus a manual one, or two mounted panels)
 * overwrote each other and a reply could resolve the wrong promise — or nothing
 * at all. That is what left "Checking for updates…" on screen forever.
 *
 * Now there is exactly one dispatcher, installed once, that hands each reply to
 * the callback registered under its id. An id that nobody is waiting for is
 * ignored instead of being misrouted.
 */

export interface NativeInfo {
  versionName: string;
  versionCode: number;
  packageName: string;
  sdkInt: number;
  manufacturer: string;
  model: string;
  canInstallPackages: boolean;
  debug: boolean;
}

export type NativeUpdateState =
  | { state: 'idle' }
  | { state: 'downloading'; bytes: number; total: number; percent: number }
  | { state: 'verifying' }
  | { state: 'installing' }
  | { state: 'need-permission' }
  | {
      state: 'failed';
      message: string;
      /**
       * Which stage failed: download, http, size, hash, apk-format,
       * apk-identity, permission, installer or storage. Shown to the user as a
       * short qualifier so "the update failed" becomes actionable, and included
       * in the log a bug report can quote.
       */
      stage?: string;
    };

export type NativeReply =
  | { type: 'check'; requestId?: string; remote: string | null }
  | { type: 'download-started' }
  | { type: 'download-cancelled' }
  | { type: 'install-settings' }
  | { type: 'save-export'; result: string }
  | { type: 'download-export'; result: string }
  | { type: 'error'; message: string };

interface AndroidBridge {
  info(): string;
  checkForUpdate(manifestUrl: string, requestId: string): void;
  /**
   * `sha256` and `versionCode` come from the release manifest. Without them the
   * native side can only check the byte count, so a well-sized but wrong file
   * would still reach Android's installer.
   */
  startUpdate(apkUrl: string, sha256?: string | null, versionCode?: number): void;
  cancelUpdate(): void;
  openInstallSettings(): void;
  canInstallPackages(): boolean;
  updateState(): string;
  deleteDownloadedUpdate(): boolean;
  /** True when a verified APK is already on disk and Retry needs no download. */
  hasPendingUpdate?(): boolean;
  /** Re-opens the installer for the pending APK after a cancelled install. */
  openPendingUpdate?(): boolean;
  requestMicrophone(): void;
  saveExport(base64: string, fileName: string, mimeType: string, requestId: string): void;
  /** Saves the file straight into the device's Downloads folder (no share sheet). */
  downloadExport(base64: string, fileName: string, mimeType: string, requestId: string): void;
}

declare global {
  interface Window {
    WishesNative?: AndroidBridge;
    wishesNativeReply?: (id: string | null, json: string) => void;
    /** Installed by sharedFile.ts; the shell calls it with files shared INTO the app. */
    wishesReceiveSharedFile?: (name: string, mime: string, base64: string) => void;
  }
}

/** Pending callbacks, keyed by the id the native side echoes back. */
const pending = new Map<string, (reply: NativeReply | null) => void>();
let dispatcherInstalled = false;
let sequence = 0;

function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${sequence}`;
}

/**
 * Installs the single global reply dispatcher. Safe to call repeatedly; it only
 * ever replaces its own dispatcher, never somebody else's handler.
 */
function ensureDispatcher(): void {
  if (typeof window === 'undefined') return;
  // Re-install when the global was removed (a test, or a page reset): a stale
  // flag would otherwise leave replies with nowhere to land.
  if (dispatcherInstalled && typeof window.wishesNativeReply === 'function') return;
  dispatcherInstalled = true;
  window.wishesNativeReply = (id: string | null, json: string) => {
    let reply: NativeReply | null = null;
    try {
      reply = JSON.parse(json) as NativeReply;
    } catch {
      reply = null;
    }
    // Prefer the id argument; fall back to the id inside the payload.
    const key = id ?? (reply && 'requestId' in reply ? (reply as { requestId?: string }).requestId : undefined);
    if (key && pending.has(key)) {
      const settle = pending.get(key)!;
      pending.delete(key);
      settle(reply);
      return;
    }
    // No owner: tell every waiter so none of them hangs. This happens when the
    // native side answers without echoing an id (older build of the shell).
    for (const [waitingKey, settle] of pending) {
      pending.delete(waitingKey);
      settle(reply);
    }
  };
}

/**
 * Registers a waiter and guarantees it settles exactly once: either the native
 * reply arrives, or the timeout fires and resolves with `null`.
 */
function request<T>(
  prefix: string,
  send: (id: string) => void,
  map: (reply: NativeReply) => T | undefined,
  timeoutMs: number,
  onTimeout: () => T,
): Promise<T> {
  ensureDispatcher();
  const id = nextId(prefix);
  return new Promise<T>((resolve) => {
    let settled = false;
    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      pending.delete(id);
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(onTimeout()), timeoutMs);
    pending.set(id, (reply) => {
      if (!reply) return finish(onTimeout());
      const mapped = map(reply);
      finish(mapped === undefined ? onTimeout() : mapped);
    });
    try {
      send(id);
    } catch {
      finish(onTimeout());
    }
  });
}

export function isNativeShell(): boolean {
  return typeof window !== 'undefined' && typeof window.WishesNative !== 'undefined';
}

export function nativeInfo(): NativeInfo | null {
  const bridge = window.WishesNative;
  if (!bridge) return null;
  try {
    return JSON.parse(bridge.info()) as NativeInfo;
  } catch {
    return null;
  }
}

/** Version code installed on the device, or null outside the shell. */
export function installedVersionCode(): number | null {
  const info = nativeInfo();
  return info ? info.versionCode : null;
}

export function nativeUpdateState(): NativeUpdateState | null {
  const bridge = window.WishesNative;
  if (!bridge) return null;
  try {
    return JSON.parse(bridge.updateState()) as NativeUpdateState;
  } catch {
    return null;
  }
}

/**
 * Asks the shell to fetch the manifest. Resolves to the raw JSON text, or to
 * `null` if the request failed or timed out — never leaves the caller waiting.
 */
export function fetchManifestNative(manifestUrl: string, timeoutMs = 12_000): Promise<string | null> {
  if (!window.WishesNative) return Promise.resolve(null);
  return request<string | null>(
    'check',
    // Read the bridge at call time, never from a captured reference: the shell
    // object can be replaced (and is, by tests and by a page reload).
    (id) => window.WishesNative!.checkForUpdate(manifestUrl, id),
    (reply) => (reply.type === 'check' ? (reply.remote ?? null) : undefined),
    timeoutMs,
    () => null,
  );
}

/**
 * Starts the native download of `apkUrl`.
 *
 * The published hash and version code are passed through so the native side can
 * reject a file that is the right size but the wrong bytes — the only checks it
 * could do on its own are structural.
 */
export function startNativeUpdate(
  apkUrl: string,
  options: { sha256?: string | null; versionCode?: number } = {},
): boolean {
  const bridge = window.WishesNative;
  if (!bridge) return false;
  try {
    bridge.startUpdate(apkUrl, options.sha256 ?? null, options.versionCode);
    return true;
  } catch {
    return false;
  }
}

/** Whether a verified APK is already on disk, so Retry can skip the download. */
export function hasPendingNativeUpdate(): boolean {
  try {
    return window.WishesNative?.hasPendingUpdate?.() ?? false;
  } catch {
    return false;
  }
}

/**
 * Deletes the pending APK because the user dismissed the panel.
 *
 * Only an explicit dismissal removes a hand-off: a *failed* or cancelled
 * install keeps the file so Retry does not need the network again.
 */
export function discardNativeUpdate(): boolean {
  try {
    return window.WishesNative?.deleteDownloadedUpdate() ?? false;
  } catch {
    return false;
  }
}

/** Re-opens the installer for the pending APK. */
export function openPendingNativeUpdate(): boolean {
  try {
    return window.WishesNative?.openPendingUpdate?.() ?? false;
  } catch {
    return false;
  }
}

export function cancelNativeUpdate(): void {
  window.WishesNative?.cancelUpdate();
}

export function openInstallPermissionSettings(): void {
  window.WishesNative?.openInstallSettings();
}

export function canInstallPackages(): boolean {
  return window.WishesNative?.canInstallPackages() ?? true;
}

export function requestNativeMicrophone(): void {
  window.WishesNative?.requestMicrophone();
}

/**
 * Passes an exported file to the shell so it lands in a real file the user can
 * keep — a WebView silently ignores `<a download>`.
 */
/**
 * Downloads an exported file INTO THE DEVICE — the public Downloads folder on
 * Android, no share sheet involved. This is what the Download button uses;
 * `saveExportNative` (the system share/save sheet) is kept for the explicit
 * Share button only.
 */
/**
 * Blob -> base64. `Blob.arrayBuffer` is missing on older Android WebViews (and
 * in jsdom), so fall back to FileReader there — an export must never die on a
 * missing helper.
 */
function blobToBase64(blob: Blob): Promise<string> {
  const toBase64 = (buffer: ArrayBuffer): string => {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  };
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer().then(toBase64);
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(toBase64(fr.result as ArrayBuffer));
    fr.onerror = () => reject(fr.error ?? new Error('could not read the file'));
    fr.readAsArrayBuffer(blob);
  });
}

export function downloadExportNative(blob: Blob, fileName: string, mimeType: string): Promise<string> {
  if (!window.WishesNative) return Promise.reject(new Error('Not running inside the app'));
  return blobToBase64(blob).then((encoded) => new Promise<string>((resolve, reject) => {
    request<string>(
      'download',
      (id) => window.WishesNative!.downloadExport(encoded, fileName, mimeType, id),
      (reply) => (reply.type === 'download-export' ? reply.result : undefined),
      // Large exports take a while to write; give the shell time, then fail.
      60_000,
      () => 'error:the download could not finish in time',
    ).then((result) => {
      if (result.startsWith('ok')) resolve(result.slice(result.indexOf(':') + 1));
      else reject(new Error(result.replace(/^error:/, '') || 'the file could not be downloaded'));
    }).catch(reject);
  }));
}

/** True when the platform can offer a native share sheet from the page. */
export function canShareFiles(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

/**
 * Explicit Share: the system share sheet for one exported file. Uses the
 * native shell inside the app (the file needs a real URI), the Web Share API
 * in a mobile browser. Never called automatically — only from the Share button.
 */
export async function shareExportNative(blob: Blob, fileName: string, mimeType: string): Promise<void> {
  if (window.WishesNative) {
    await saveExportNative(blob, fileName, mimeType);
    return;
  }
  if (!canShareFiles()) throw new Error('Sharing is not available on this device');
  const file = new File([blob], fileName, { type: mimeType });
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (nav.canShare && !nav.canShare({ files: [file] })) throw new Error('This file cannot be shared from the browser');
  await navigator.share({ files: [file], title: fileName });
}

export function saveExportNative(blob: Blob, fileName: string, mimeType: string): Promise<string> {
  if (!window.WishesNative) return Promise.reject(new Error('Not running inside the app'));
  return blobToBase64(blob).then((encoded) => new Promise<string>((resolve, reject) => {
    request<string>(
      'save',
      (id) => window.WishesNative!.saveExport(encoded, fileName, mimeType, id),
      (reply) => (reply.type === 'save-export' ? reply.result : undefined),
      // Large exports take a while to write; give the shell time, then fail.
      60_000,
      () => 'error:the file could not be saved in time',
    ).then((result) => {
      if (result.startsWith('ok:')) resolve(result.slice(3));
      else reject(new Error(result.replace(/^error:/, '') || 'the file could not be saved'));
    }).catch(reject);
  }));
}
