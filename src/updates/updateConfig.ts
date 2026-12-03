/**
 * Where published builds are announced.
 *
 * Kept in one place so the app has a single update endpoint and a fork has a
 * single line to change. Nothing else in the UI needs to know this URL: the
 * version is read from the bundle, and the Check for updates button lives in
 * Settings.
 */
export const MANIFEST_URL = 'https://mahicouragw.github.io/Fishes-audio-editor-malt-track-editor/version.json';

/** Display name of this build, injected from app-version.properties at build time. */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '1.0.0';
export const APP_VERSION_CODE: number = typeof __APP_VERSION_CODE__ === 'number' ? __APP_VERSION_CODE__ : 1;

declare global {
  // Replaced by Vite's `define` at build time.
  const __APP_VERSION__: string;
  const __APP_VERSION_CODE__: number;
}
