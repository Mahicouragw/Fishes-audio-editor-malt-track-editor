#!/usr/bin/env node
/**
 * Regenerates `public/version.json` from `app-version.properties`.
 *
 * The manifest is the file every installed app polls. CI calls this after the
 * APK is published so `apk_url` points at a real release asset; locally it
 * writes the same file without the URL override.
 *
 * The changelog lines come from `app-version.properties` too, not from this
 * file and not from the workflow. That duplication was the bug behind 1.5.4
 * shipping the 1.5.3 update text: the workflow carried a hardcoded default that
 * was only updated when someone remembered, so every release inherited it.
 * Version notes now travel with the version number, in the file that already
 * has to change for a release.
 *
 * Usage:
 *   node scripts/write-version-manifest.mjs
 *   node scripts/write-version-manifest.mjs --apk-url https://... --sha256 abc --code 7
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProps, buildChangelog } from './changelog.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const propsPath = join(root, 'app-version.properties');
const outPath = join(root, 'public', 'version.json');

const props = parseProps(readFileSync(propsPath, 'utf8'));

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const versionName = arg('--name') ?? props.versionName;

// The published code is the commit count (the same number CI stamps into the
// APK), so git is the source of truth locally too. Falls back to the
// properties file when git is unavailable, e.g. an exported source zip.
function commitCount() {
  try {
    return Number(
      execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    );
  } catch {
    return 0;
  }
}

// Same rule as the Android workflow (`CODE=$(( FILE_CODE > COUNT ? FILE_CODE : COUNT ))`),
// so the number in the changelog is always the number in the APK.
const derivedCode = Math.max(Number(props.versionCode) || 0, commitCount());
const versionCode = Number(arg('--code') ?? derivedCode);
const apkPath = arg('--apk');

let sha256 = arg('--sha256');
if (!sha256 && apkPath && existsSync(apkPath)) {
  sha256 = createHash('sha256').update(readFileSync(apkPath)).digest('hex');
}

const repo = process.env.GITHUB_REPOSITORY ?? 'Mahicouragw/Fishes-audio-editor-malt-track-editor';
const apkUrl = arg('--apk-url')
  ?? `https://github.com/${repo}/releases/download/v${versionName}/wishes-audio-editor-${versionName}.apk`;

const manifest = {
  version_name: versionName,
  version_code: versionCode,
  title: 'Update to the latest version',
  // The panel shows this text verbatim, so it has to describe THIS version.
  // It comes from app-version.properties, the file a release already has to
  // edit; an explicit --changelog still wins so a manual dispatch can override.
  changelog: arg('--changelog') ?? buildChangelog(props, versionCode),
  apk_url: apkUrl,
  force_update: args.includes('--force'),
  ...(sha256 ? { sha256 } : {}),
};

writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${outPath}`);
console.log(JSON.stringify(manifest, null, 2));
