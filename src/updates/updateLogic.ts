/**
 * The parts of the update system that are pure logic, so they can be tested
 * without Android, without a network and without a WebView.
 */

export interface UpdateManifest {
  version_name: string;
  version_code: number;
  title?: string;
  changelog?: string;
  apk_url: string;
  force_update?: boolean;
  sha256?: string;
}

export type CheckOutcome =
  | { status: 'available'; manifest: UpdateManifest }
  | {
      status: 'up-to-date';
      remoteCode: number;
      /**
       * The version name the update server last published, when it says one.
       *
       * Without this the panel could only say "you are on the newest version
       * (code 127)" while the server was actually announcing 1.5.0 — the
       * numbers agreed because the server was still serving an old manifest.
       * Showing the published name makes a stale manifest visible instead of
       * looking like a correct answer.
       */
      remoteName?: string;
    }
  | { status: 'offline' }
  | { status: 'invalid'; reason: string };

/** Minimum shape a manifest must have to be trusted at all. */
export function parseManifest(text: string | null): { ok: true; manifest: UpdateManifest } | { ok: false; reason: string } {
  if (!text) return { ok: false, reason: 'Could not reach the update server. Check your connection and try again.' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'The update information could not be read. It may be a broken download page.' };
  }
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, reason: 'The update information was not in the expected format.' };
  }
  const obj = raw as Record<string, unknown>;
  const code = Number(obj.version_code);
  if (!Number.isFinite(code) || code <= 0) {
    return { ok: false, reason: 'The update information has no usable version number.' };
  }
  const url = typeof obj.apk_url === 'string' ? obj.apk_url.trim() : '';
  if (!/^https:\/\//i.test(url)) {
    return { ok: false, reason: 'The update information does not point at a secure download.' };
  }
  return {
    ok: true,
    manifest: {
      version_name: typeof obj.version_name === 'string' && obj.version_name.trim()
        ? obj.version_name.trim()
        : String(code),
      version_code: Math.floor(code),
      title: typeof obj.title === 'string' ? obj.title : undefined,
      changelog: typeof obj.changelog === 'string' ? obj.changelog : undefined,
      apk_url: url,
      force_update: obj.force_update === true,
      sha256: typeof obj.sha256 === 'string' ? obj.sha256 : undefined,
    },
  };
}

/**
 * Decides whether the remote manifest is newer than what is installed.
 *
 * `version_code` decides, never the displayed name: "1.10.0" sorts before
 * "1.9.0" as a string, and users have been stuck on old builds because of it.
 * The name is only a fallback for a manifest that has no code at all.
 */
export function compareVersions(installedCode: number, manifest: UpdateManifest): CheckOutcome {
  if (manifest.version_code > installedCode) {
    return { status: 'available', manifest };
  }
  return {
    status: 'up-to-date',
    remoteCode: manifest.version_code,
    remoteName: manifest.version_name,
  };
}

export function checkManifest(text: string | null, installedCode: number): CheckOutcome {
  const parsed = parseManifest(text);
  if (!parsed.ok) {
    // A missing response and a malformed one are different problems for the user.
    return text === null ? { status: 'offline' } : { status: 'invalid', reason: parsed.reason };
  }
  return compareVersions(installedCode, parsed.manifest);
}

/**
 * `"1.4.2"` → `[1, 4, 2]`. Unparseable parts become 0 so a weird tag can never
 * make the comparison throw.
 */
export function versionParts(name: string): number[] {
  return name
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

export function compareVersionNames(a: string, b: string): number {
  const pa = versionParts(a);
  const pb = versionParts(b);
  const length = Math.max(pa.length, pb.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Human progress for the download panel. A server that sends no
 * `Content-Length` gets a spinner rather than a fake number.
 */
export function progressLabel(bytes: number, total: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Starting download';
  const mb = (bytes / (1024 * 1024)).toFixed(1);
  if (!Number.isFinite(total) || total <= 0) return `${mb} MB downloaded`;
  const percent = Math.min(100, Math.floor((bytes / total) * 100));
  const totalMb = (total / (1024 * 1024)).toFixed(1);
  return `${percent}% · ${mb} of ${totalMb} MB`;
}

export function percentComplete(bytes: number, total: number): number | null {
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((bytes / total) * 100)));
}
