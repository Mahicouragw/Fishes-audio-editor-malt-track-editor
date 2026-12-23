import { useState, useEffect } from 'react';
import { Navigation } from './components/Navigation';
import { HomePage } from './components/HomePage';
import { StudioPage, type StudioTab } from './components/StudioPage';
import { LibraryPage } from './components/LibraryPage';
import { SettingsPage } from './components/SettingsPage';
import { InstrumentStudio } from './components/InstrumentStudio';
import { UpdatePanel } from './components/UpdatePanel';
import { useProjectStore } from './store/projectStore';
import { isNativeShell } from './updates/nativeBridge';
import { installSharedFileReceiver } from './updates/sharedFile';
import { decodeAudioFile, validateMediaFile } from './audio/decode';
import { MANIFEST_URL } from './updates/updateConfig';

export type View = 'home' | 'studio' | 'library' | 'settings' | 'instruments';

export default function App() {
  const store = useProjectStore();
  const [view, setView] = useState<View>('home');
  const [studioTab, setStudioTab] = useState<StudioTab>('effects');
  // Bumped by Settings when the user asks for an update check; the update panel
  // watches the number, so the check button never has to live outside Settings.
  const [updateRequest, setUpdateRequest] = useState(0);

  useEffect(() => {
    const theme = store.settings.theme === 'system'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : store.settings.theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.highContrast = String(store.settings.highContrast);
    document.documentElement.dataset.reduceMotion = String(store.settings.reduceMotion);
  }, [store.settings.theme, store.settings.highContrast, store.settings.reduceMotion]);

  // Files shared INTO the app (system share sheet → Wishes Audio Editor):
  // import each one on its own track and open Arrange mode, where the user
  // wanted to work on them.
  useEffect(() => {
    installSharedFileReceiver(async (file) => {
      try {
        const validation = validateMediaFile(file, 'audio', store.settings.maxFileSizeMB);
        if (validation) {
          store.announce(validation);
          return;
        }
        const data = await decodeAudioFile(file);
        await store.importWithNewTrack(data, file.name);
        setStudioTab('arrange');
        setView('studio');
        store.announce(`${file.name} came in from sharing — it is ready in Arrange mode.`);
      } catch (e) {
        store.announce((e as Error).message || 'The shared file could not be imported.');
      }
    });
    const tooLarge = (event: Event) => {
      const detail = (event as CustomEvent<{ name?: string }>).detail;
      store.announce(`${detail?.name ?? 'The shared file'} is too large — the limit is 64 MB.`);
    };
    window.addEventListener('wishes:shared-file-too-large', tooLarge);
    return () => window.removeEventListener('wishes:shared-file-too-large', tooLarge);
  }, [store]);

  if (store.loading) return <div className="loading" role="status" aria-live="polite">Loading Wishes Audio Editor…</div>;

  const titles: Record<View, string> = { home: 'Home', studio: store.project.title, library: 'Library', settings: 'Settings', instruments: 'Create Instrument Track' };

  return (
    <div className="app">
      <a href="#main" className="skip-link">Skip to content</a>
      <Navigation view={view} onView={setView} title={titles[view]} />
      <main id="main" className="main">
        {view === 'home' && <HomePage store={store} onOpenStudio={(tab) => { if (tab) setStudioTab(tab); setView('studio'); }} onOpenInstruments={() => setView('instruments')} />}
        {view === 'studio' && <StudioPage key={store.project.id} store={store} initialTab={studioTab} onOpenInstruments={() => setView('instruments')} />}
        {view === 'library' && <LibraryPage store={store} onOpen={() => setView('studio')} />}
        {view === 'settings' && (
          <SettingsPage store={store} onCheckForUpdates={() => setUpdateRequest((n) => n + 1)} />
        )}
        {view === 'instruments' && <InstrumentStudio store={store} onBack={() => setView('studio')} />}
      </main>
      {/*
        One update surface. The panel lives here, outside <main>, so its dialog
        can cover the app — but it only ever appears when there is something to
        say: a newer build was published, or Settings asked for a check. It never
        renders a "Check for updates" button of its own (that is in Settings), and
        it renders nothing at all while idle, so it cannot sit on top of the
        editor and block Studio, Instruments or anything else.
      */}
      {isNativeShell() && (
        <UpdatePanel
          store={store}
          manifestUrl={MANIFEST_URL}
          showEntry={false}
          openRequest={updateRequest}
        />
      )}
      <div className="live-region" role="status" aria-live="polite" aria-atomic="true">
        {store.settings.announcements ? store.announcement : ''}
      </div>
    </div>
  );
}
