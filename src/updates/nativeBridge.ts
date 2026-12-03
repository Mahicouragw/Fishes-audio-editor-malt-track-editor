/**
 * Bridge to the Android shell (`window.WishesNative`).
 *
 * Everywhere else in the app, `undefined` here means "running in a browser" and
 * the update panel simply does not exist. That keeps the web build byte-for-byte
 * the same experience it has always been.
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
  | { state: 'failed'; message: string };

export type NativeReply =
  | { type: 'check'; remote: string | null }
  | { type: 'download-started' }
  | { type: 'download-cancelled' }
  | { type: 'install-settings' }
  | { type: 'save-export'; result: string }
  | { type: 'error'; message: string };

interface AndroidBridge {
  info(): string;
  checkForUpdate(manifestUrl: string): void;
  startUpdate(apkUrl: string): void;
  cancelUpdate(): void;
  openInstallSettings(): void;
  canInstallPackages(): boolean;
  updateState(): string;
  deleteDownloadedUpdate(): boolean;
  requestMicrophone(): void;
  saveExport(base64: string, fileName: string, mimeType: string, requestId: string): void;
}

declare global {
  interface Window {
    WishesNative?: AndroidBridge;
    wishesNativeReply?: (id: string | null, json: string) => void;
  }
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
 * Asks the shell to fetch the manifest.
 *
 * The fetch happens natively rather than with `fetch()` in the page so it works
 * the same even if the page's own network stack is busy with a large decode, and
 * so a 403/404 from a misconfigured release URL is reported as a null rather
 * than an unhandled rejection.
 */
export function fetchManifestNative(manifestUrl: string, timeoutMs = 12_000): Promise<string | null> {
  const bridge = window.WishesNative;
  if (!bridge) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.wishesNativeReply = previous;
      clearTimeout(timer);
      resolve(value);
    };
    const previous = window.wishesNativeReply;
    window.wishesNativeReply = (id, json) => {
      try {
        const reply = JSON.parse(json) as NativeReply;
        if (reply.type === 'check') finish(reply.remote);
        else if (reply.type === 'error') finish(null);
        else previous?.(id, json);
      } catch {
        finish(null);
      }
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      bridge.checkForUpdate(manifestUrl);
    } catch {
      finish(null);
    }
  });
}

export function startNativeUpdate(apkUrl: string): boolean {
  const bridge = window.WishesNative;
  if (!bridge) return false;
  try {
    bridge.startUpdate(apkUrl);
    return true;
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
export function saveExportNative(
  blob: Blob,
  fileName: string,
  mimeType: string,
): Promise<string> {
  const bridge = window.WishesNative;
  if (!bridge) return Promise.reject(new Error('Not running inside the app'));
  return new Promise((resolve, reject) => {
    const id = `save-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const previous = window.wishesNativeReply;
    window.wishesNativeReply = (replyId, json) => {
      try {
        const reply = JSON.parse(json) as NativeReply;
        if (replyId !== id || reply.type !== 'save-export') {
          previous?.(replyId, json);
          return;
        }
        window.wishesNativeReply = previous;
        if (reply.result.startsWith('ok:')) resolve(reply.result.slice(3));
        else reject(new Error(reply.result.replace(/^error:/, '')));
      } catch (e) {
        window.wishesNativeReply = previous;
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    };
    blob.arrayBuffer().then((buffer) => {
      let binary = '';
      const bytes = new Uint8Array(buffer);
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      bridge.saveExport(btoa(binary), fileName, mimeType, id);
    }).catch(reject);
  });
}
