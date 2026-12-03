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

export type View = 'home' | 'studio' | 'library' | 'settings' | 'instruments';

export default function App() {
  const store = useProjectStore();
  const [view, setView] = useState<View>('home');
  const [studioTab, setStudioTab] = useState<StudioTab>('effects');

  useEffect(() => {
    const theme = store.settings.theme === 'system'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : store.settings.theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.highContrast = String(store.settings.highContrast);
    document.documentElement.dataset.reduceMotion = String(store.settings.reduceMotion);
  }, [store.settings.theme, store.settings.highContrast, store.settings.reduceMotion]);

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
        {view === 'settings' && <SettingsPage store={store} />}
        {view === 'instruments' && <InstrumentStudio store={store} onBack={() => setView('studio')} />}
      </main>
      {/* Only renders inside the Android shell; a browser has nothing to install. */}
      {isNativeShell() && (
        <UpdatePanel
          store={store}
          manifestUrl="https://mahicouragw.github.io/Fishes-audio-editor-malt-track-editor/version.json"
        />
      )}
      <div className="live-region" role="status" aria-live="polite" aria-atomic="true">
        {store.settings.announcements ? store.announcement : ''}
      </div>
    </div>
  );
}
