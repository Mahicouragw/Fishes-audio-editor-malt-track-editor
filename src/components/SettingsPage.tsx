import { useState } from 'react';
import type { ProjectStore } from '../store/projectStore';
import { storageEstimate, clearAll } from '../storage/db';
import { APP_VERSION, APP_VERSION_CODE } from '../updates/updateConfig';
import { isNativeShell, nativeInfo } from '../updates/nativeBridge';

export function SettingsPage({
  store,
  onCheckForUpdates,
}: {
  store: ProjectStore;
  /** Present only inside the Android shell; there is nothing to install in a browser. */
  onCheckForUpdates?: () => void;
}) {
  const [storageStatus, setStorageStatus] = useState('');
  const native = isNativeShell() ? nativeInfo() : null;
  return (
    <div className="settings">
      <h1>Settings</h1>

      <section className="panel" aria-label="Audio preferences">
        <h2>Audio preferences</h2>
        <label className="field">
          <span>Playback skip interval: {store.settings.skipSeconds}s</span>
          <input type="range" min={1} max={30} step={1} value={store.settings.skipSeconds} aria-label={`Skip interval ${store.settings.skipSeconds} seconds`} onChange={(e) => store.updateSettings({ skipSeconds: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span>Master volume: {Math.round(store.settings.masterVolume * 100)}%</span>
          <input type="range" min={0} max={1} step={0.01} value={store.settings.masterVolume} aria-label={`Master volume ${Math.round(store.settings.masterVolume * 100)} percent`} onChange={(e) => store.updateSettings({ masterVolume: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span>Maximum file size: {store.settings.maxFileSizeMB} MB</span>
          <input type="range" min={25} max={500} step={25} value={store.settings.maxFileSizeMB} aria-label={`Maximum file size ${store.settings.maxFileSizeMB} megabytes`} onChange={(e) => store.updateSettings({ maxFileSizeMB: Number(e.target.value) })} />
        </label>
      </section>

      <section className="panel" aria-label="Default export settings">
        <h2>Default export settings</h2>
        <p className="hint">These defaults are applied to new projects.</p>
        <div className="row">
          <label className="field">
            <span>Format</span>
            <select value={store.settings.defaultExport.format} aria-label="Default export format" onChange={(e) => store.updateSettings({ defaultExport: { ...store.settings.defaultExport, format: e.target.value as 'wav' | 'mp3' | 'm4a' } })}>
              <option value="wav">WAV</option>
              <option value="mp3">MP3</option>
              <option value="m4a">AAC/M4A</option>
            </select>
          </label>
          <label className="field">
            <span>Sample rate</span>
            <select value={store.settings.defaultExport.sampleRate} aria-label="Default sample rate" onChange={(e) => store.updateSettings({ defaultExport: { ...store.settings.defaultExport, sampleRate: Number(e.target.value) as 44100 | 48000 | 96000 } })}>
              <option value={44100}>44100</option>
              <option value={48000}>48000</option>
              <option value={96000}>96000</option>
            </select>
          </label>
        </div>
      </section>

      {/*
        The Demucs server URL, its /health, /docs and /jobs endpoints and the
        Render dashboard are deliberately NOT shown. They are infrastructure, not
        a user setting: exposing them invited users to poke a status page, and it
        made the app look unfinished. Separation still runs against the
        configured server; `store.settings.separationApiUrl` is unchanged and
        the pipeline is untouched - only the developer surface is gone.
      */}
      <section className="panel" aria-label="Vocal separation">
        <h2>Vocal separation</h2>
        <p className="hint">
          Removing the singer from a backing track runs on the app's own
          separation service. Pick a track in the studio and choose
          <strong> Separate vocals</strong>. The first run of the day can take up
          to a minute while the service wakes up; the progress panel shows what is
          happening, and your audio is deleted from the service once the stems are
          returned.
        </p>
      </section>

      <section className="panel" aria-label="Theme and accessibility">
        <h2>Theme and accessibility</h2>
        <label className="field">
          <span>Theme</span>
          <select value={store.settings.theme} aria-label="Theme" onChange={(e) => store.updateSettings({ theme: e.target.value as 'dark' | 'light' | 'system' })}>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
            <option value="system">System</option>
          </select>
        </label>
        <label className="field checkbox">
          <input type="checkbox" checked={store.settings.highContrast} aria-label="High contrast" onChange={(e) => store.updateSettings({ highContrast: e.target.checked })} />
          <span>High contrast</span>
        </label>
        <label className="field checkbox">
          <input type="checkbox" checked={store.settings.reduceMotion} aria-label="Reduce motion" onChange={(e) => store.updateSettings({ reduceMotion: e.target.checked })} />
          <span>Reduce motion</span>
        </label>
        <label className="field checkbox">
          <input type="checkbox" checked={store.settings.announcements} aria-label="Enable live announcements" onChange={(e) => store.updateSettings({ announcements: e.target.checked })} />
          <span>Live announcements for processing progress</span>
        </label>
        <p className="hint">Every control has an accessible name, accurate state, predictable focus order, and a touch target of at least 44px. Waveform animation does not steal focus.</p>
      </section>

      <section className="panel" aria-label="Storage management">
        <h2>Storage management</h2>
        <button type="button" className="btn" aria-label="Check storage usage" onClick={async () => {
          try {
            const estimate = await storageEstimate();
            setStorageStatus(`Storage: ${(estimate.usage / 1024 / 1024).toFixed(1)} MB used of ${(estimate.quota / 1024 / 1024).toFixed(1)} MB available.`);
          } catch {
            setStorageStatus('Storage usage could not be measured in this browser.');
          }
        }}>Check storage usage</button>
        {storageStatus && <p className="hint" role="status">{storageStatus}</p>}
        <button type="button" className="btn btn-danger" aria-label="Clear all local projects and audio" onClick={async () => {
          if (!confirm('Delete all local projects and audio? This cannot be undone.')) return;
          await clearAll();
          location.reload();
        }}>Clear all data</button>
        <p className="hint">Large projects may hit browser storage limits. Save and export regularly.</p>
      </section>

      <section className="panel" aria-label="About and updates">
        <h2>About</h2>
        <p>Wishes Audio Editor — a multitrack audio and vocal editor with real DSP, vocal isolation and an accessible transport.</p>
        <dl className="version-list">
          <div>
            <dt>Version</dt>
            <dd aria-label={`Version ${APP_VERSION}`}>{APP_VERSION}</dd>
          </div>
          <div>
            <dt>Build</dt>
            <dd aria-label={`Build number ${native?.versionCode ?? APP_VERSION_CODE}`}>
              {native?.versionCode ?? APP_VERSION_CODE}
            </dd>
          </div>
          <div>
            <dt>Platform</dt>
            <dd>{native ? 'Android app' : 'Web'}</dd>
          </div>
        </dl>
        {onCheckForUpdates && (
          <div className="row">
            <button type="button" className="btn btn-primary" aria-label="Check for updates" onClick={onCheckForUpdates}>
              Check for updates
            </button>
          </div>
        )}
        <p className="hint">
          {onCheckForUpdates
            ? 'Updates install over the top of this app and keep every project, take and style on this device.'
            : 'You are using the browser build. Updates arrive automatically when you reload.'}
        </p>
      </section>

      <section className="panel" aria-label="Privacy Policy">
        <h2 role="heading">Privacy Policy</h2>
        <p>Audio files you upload are decoded locally in this browser. They are stored in IndexedDB on this device and are not uploaded to a server unless you configure a Demucs separation server. When a separation server is configured, the current track's audio is uploaded to that server for processing and is deleted according to that server's retention policy (see server/README.md). Microphone access is requested only when you start recording, and recordings are stored locally like other audio. No analytics, advertising, or third-party tracking is included in this build. If you connect additional services, update this policy to describe them accurately.</p>
        <p>We do not claim encryption at rest, zero retention, or specific deletion guarantees beyond what the configured server documents.</p>
      </section>

      <section className="panel" aria-label="Terms and Conditions">
        <h2>Terms and Conditions</h2>
        <p>Use this editor only with audio you have the right to edit. You are responsible for complying with copyright and licensing for uploaded songs, samples, and recordings. The vocal-separation and pitch-shifting features use real signal processing and open-source libraries under their own licenses (see package.json and server requirements). No warranty is provided; use at your own risk. These terms are accessible from Settings.</p>
      </section>
    </div>
  );
}
