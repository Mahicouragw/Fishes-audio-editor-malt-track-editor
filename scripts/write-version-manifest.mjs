#!/usr/bin/env node
/**
 * Regenerates `public/version.json` from `app-version.properties`.
 *
 * The manifest is the file every installed app polls. CI calls this after the
 * APK is published so `apk_url` points at a real release asset; locally it
 * writes the same file without the URL override.
 *
 * Usage:
 *   node scripts/write-version-manifest.mjs
 *   node scripts/write-version-manifest.mjs --apk-url https://... --sha256 abc --code 7
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const propsPath = join(root, 'app-version.properties');
const outPath = join(root, 'public', 'version.json');

const props = Object.fromEntries(
  readFileSync(propsPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }),
);

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const versionName = arg('--name') ?? props.versionName;
const versionCode = Number(arg('--code') ?? props.versionCode);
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
  // The panel shows this text, so it is worth naming the actual change: a
  // generic line gives the user no reason to expect the update to work now.
  changelog: arg('--changelog') ?? [
    '- In-app updates are now verified before Android is asked to install them',
    '- The update file is kept until the install finishes, so a slow installer can be retried without downloading again',
    '- A failed update now says which step failed instead of a generic message',
  ].join('\n'),
  apk_url: apkUrl,
  force_update: args.includes('--force'),
  ...(sha256 ? { sha256 } : {}),
};

writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${outPath}`);
console.log(JSON.stringify(manifest, null, 2));
