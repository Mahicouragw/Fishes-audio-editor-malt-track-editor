import { describe, expect, it } from 'vitest';
import {
  checkManifest,
  compareVersionNames,
  parseManifest,
  percentComplete,
  progressLabel,
  versionParts,
} from './updateLogic';
import { freshManifestUrl } from './updateConfig';

const valid = {
  version_name: '1.0.2',
  version_code: 3,
  title: 'Update to the latest version',
  changelog: 'Bug fixes, faster performance, and improvements.',
  apk_url: 'https://github.com/u/r/releases/download/v1.0.2/app-release.apk',
  force_update: false,
};

describe('cache-proof manifest URL', () => {
  it('adds a unique query so a CDN cannot answer with an old manifest', () => {
    const base = 'https://example.github.io/app/version.json';
    const a = freshManifestUrl(base, 1000);
    const b = freshManifestUrl(base, 2000);
    expect(a).toBe(`${base}?v=1000`);
    expect(b).toBe(`${base}?v=2000`);
    expect(a).not.toBe(b);
    // An existing query string is respected rather than replaced.
    expect(freshManifestUrl(`${base}?x=1`, 5)).toBe(`${base}?x=1&v=5`);
  });
});

describe('stale manifest', () => {
  it('still reports the published name when the server says the app is current', () => {
    // The real failure: Pages kept serving the 1.4.0 manifest (code 127) after
    // 1.5.0 (code 133) had shipped, so "you are on the newest version" was
    // technically true of a stale answer. The name travels with the outcome so
    // the panel can show what the server actually claims to have published.
    const manifest = {
      version_name: '1.4.0',
      version_code: 127,
      apk_url: 'https://example.com/a.apk',
    };
    const outcome = checkManifest(JSON.stringify(manifest), 127);
    expect(outcome.status).toBe('up-to-date');
    if (outcome.status === 'up-to-date') {
      expect(outcome.remoteCode).toBe(127);
      expect(outcome.remoteName).toBe('1.4.0');
    }
  });

  it('offers a newer manifest even when only the code moved', () => {
    const manifest = { version_name: '1.5.0', version_code: 133, apk_url: 'https://example.com/a.apk' };
    const outcome = checkManifest(JSON.stringify(manifest), 127);
    expect(outcome.status).toBe('available');
  });
});

describe('manifest parsing', () => {
  it('accepts the documented format', () => {
    const parsed = parseManifest(JSON.stringify(valid));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.manifest.version_code).toBe(3);
      expect(parsed.manifest.force_update).toBe(false);
    }
  });

  it('refuses a manifest with no usable version code', () => {
    // A manifest with a missing or zero code would otherwise make every launch
    // pop an update panel that can never be satisfied.
    const parsed = parseManifest(JSON.stringify({ ...valid, version_code: 0 }));
    expect(parsed.ok).toBe(false);
  });

  it('refuses a non-https download, so an update cannot arrive over plain http', () => {
    const parsed = parseManifest(JSON.stringify({ ...valid, apk_url: 'http://example.com/a.apk' }));
    expect(parsed.ok).toBe(false);
  });

  it('treats a missing response as offline, not as an error', () => {
    expect(checkManifest(null, 1)).toEqual({ status: 'offline' });
  });

  it('treats a broken page as invalid with a readable reason', () => {
    const outcome = checkManifest('<html>not json</html>', 1);
    expect(outcome.status).toBe('invalid');
    if (outcome.status === 'invalid') expect(outcome.reason).toMatch(/could not be read/i);
  });
});

describe('version comparison', () => {
  it('uses version_code, not the version name', () => {
    // "1.10.0" < "1.9.0" as a string; the user must still be offered the update.
    const outcome = checkManifest(
      JSON.stringify({ ...valid, version_name: '1.9.0', version_code: 10 }),
      9,
    );
    expect(outcome.status).toBe('available');
  });

  it('does not offer the same version twice', () => {
    expect(checkManifest(JSON.stringify(valid), 3).status).toBe('up-to-date');
  });

  it('does not downgrade when the manifest is older than the install', () => {
    expect(checkManifest(JSON.stringify(valid), 99).status).toBe('up-to-date');
  });

  it('sorts version names numerically for release tags', () => {
    expect(compareVersionNames('1.10.0', '1.9.0')).toBe(1);
    expect(compareVersionNames('v2.0.0', '2.0.0')).toBe(0);
    expect(compareVersionNames('1.0.1', '1.0.2')).toBe(-1);
    expect(versionParts('weird')).toEqual([0]);
  });
});

describe('download progress', () => {
  it('reports a real percentage when the server sends a length', () => {
    expect(percentComplete(5 * 1024 * 1024, 10 * 1024 * 1024)).toBe(50);
    expect(progressLabel(5 * 1024 * 1024, 10 * 1024 * 1024)).toBe('50% · 5.0 of 10.0 MB');
  });

  it('never invents a percentage when the length is unknown', () => {
    expect(percentComplete(1000, 0)).toBeNull();
    expect(progressLabel(1000, 0)).toBe('0.0 MB downloaded');
  });

  it('clamps a server that over-reports its length', () => {
    expect(percentComplete(20, 10)).toBe(100);
  });

  it('never says a negative amount', () => {
    expect(progressLabel(-5, 100)).toBe('Starting download');
  });
});
