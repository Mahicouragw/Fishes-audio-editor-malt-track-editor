import { useCallback, useEffect, useRef, useState } from 'react';
import type { AudioData, AutoPitchConfig, MusicalKey } from '../types';
import {
  defaultAppSettings, defaultExportSettings, defaultVocalState, makeId,
  type AppSettings, type AutomationPreset, type CustomStyle, type AutomationRegion, type Clip, type HarmonyLayer, type Project, type RecordingTake, type Track, type VocalState, type StoredCinematicPreset,
} from '../types';
import { autoPitchPresetPatch, createAutomationRegion, duplicateAutomationRegion as cloneAutomationRegion } from '../audio/automationPresets';
import { applyVoicePolishToEffects } from '../audio/voicePolish';
import { VoiceKeyAnalyzer } from '../audio/vocalAutomation';
import { detectVoiceScaleLikeArrange } from '../audio/songDetect';
import * as db from '../storage/db';
import { cacheAudioData, evictAudioData, loadAudioData, storeAudioData, storeBlob } from '../storage/assets';
import { audioData } from '../audio/dsp';
import { audioDataToWavBlob } from '../audio/decode';

export function createEmptyProject(title = 'Untitled Project'): Project {
  return {
    id: makeId('project'),
    title,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    tracks: [
      { id: makeId('track'), name: 'Voice 1', volume: 1, pan: 0, delayMs: 0, delayFeedback: 0.35, delayMix: 0, muted: false, solo: false, pitchSemis: 0, pitchFineCents: 0, clips: [], vocal: defaultVocalState() },
      { id: makeId('track'), name: 'Voice 2', volume: 1, pan: 0, delayMs: 0, delayFeedback: 0.35, delayMix: 0, muted: false, solo: false, pitchSemis: 0, pitchFineCents: 0, clips: [], vocal: defaultVocalState() },
    ],
    harmonies: [],
    selection: null,
    selectedTrackId: null,
    selectedClipId: null,
    zoom: 1,
    tempo: 100,
    recordings: [],
    media: [],
    exportSettings: defaultExportSettings(),
  };
}

function cloneProject(project: Project): Project {
  return JSON.parse(JSON.stringify(project)) as Project;
}

export function makeTrack(name: string): Track {
  return {
    id: makeId('track'),
    name,
    volume: 1,
    pan: 0,
    delayMs: 0,
    delayFeedback: 0.35,
    delayMix: 0,
    muted: false,
    solo: false,
    pitchSemis: 0,
    pitchFineCents: 0,
    clips: [],
    vocal: defaultVocalState(),
  };
}

/**
 * Tracks created by "Create New Track → Voice Recording" (and the two tracks
 * every new project starts with) are named `Voice N`. Only these tracks take
 * part in voice numbering — imported audio and instrument tracks never do.
 */
const VOICE_TRACK_NAME = /^voice\s+(\d+)$/i;

export function isVoiceTrackName(name: string): boolean {
  return VOICE_TRACK_NAME.test(name.trim());
}

/**
 * Next free number in the Voice sequence.
 *
 * Voice numbering is independent of imported audio and instrument tracks: they
 * never consume a number. Renaming a voice track away from `Voice N` frees its
 * number again, and deleting a voice track does too, so the sequence is always
 * handed out as Voice 1, 2, 3, 4 with no holes:
 *   `Voice 1, Voice 2` → 3   `Voice 1, Voice 3` → 2   `Karaoke` → 1
 */
export function nextVoiceTrackNumber(tracks: Array<Pick<Track, 'name'>>): number {
  const used = new Set<number>();
  for (const track of tracks) {
    const match = track.name?.trim().match(VOICE_TRACK_NAME);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > 0) used.add(value);
  }
  let next = 1;
  while (used.has(next)) next++;
  return next;
}

/**
 * A file imported onto a track gives that track the file's own name, which is
 * what makes a project readable: the karaoke track says `karaoke.mp3` and the
 * voice tracks stay `Voice 1 … N`.
 */
export function importedTrackName(fileName: string): string {
  const base = fileName.trim().replace(/\.[a-z0-9]{1,5}$/i, '').trim();
  return base || fileName.trim() || 'Imported audio';
}

export function nextVoiceTrackName(tracks: Array<Pick<Track, 'name'>>): string {
  return `Voice ${nextVoiceTrackNumber(tracks)}`;
}

/** Appends " (2)", " (3)"… until the name is not already used by a track. */
export function uniqueTrackName(tracks: Array<Pick<Track, 'name'>>, desired: string): string {
  const base = desired.trim() || 'Track';
  const taken = new Set(tracks.map((track) => track.name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const candidate = `${base} (${suffix})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (${Date.now()})`;
}

export function makeClip(assetId: string, name: string, start: number, duration: number): Clip {
  return {
    id: makeId('clip'),
    assetId,
    name,
    start,
    sourceStart: 0,
    duration,
    gain: 1,
    fadeIn: 0,
    fadeOut: 0,
    effects: [],
  };
}

export interface UseProjectOptions {
  autosave?: boolean;
}

export type AutoKeyStatusEntry =
  | { state: 'analyzing' }
  | { state: 'detected'; key: MusicalKey; scale: 'major' | 'minor'; cents: number; confidence: number }
  | { state: 'no-key'; reason: string; hint: string };

export function useProjectStore(options: UseProjectOptions = {}) {
  const [project, setProjectState] = useState<Project>(() => createEmptyProject());
  const [settings, setSettings] = useState<AppSettings>(defaultAppSettings());
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [announcement, setAnnouncement] = useState('');
  const history = useRef<Project[]>([]);
  const future = useRef<Project[]>([]);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAnnouncementRef = useRef<string>('');
  const mountedRef = useRef<boolean>(true);
  const projectRef = useRef(project);
  /** Always-current settings, for the store getter and event handlers. */
  const settingsRef = useRef(settings);

  // Keep the ref in sync so event handlers always see the latest project
  // without stale closures — and history is pushed OUTSIDE of setState
  // updaters (StrictMode calls updaters twice; side effects there corrupt
  // undo history).
  const commit = useCallback((next: Project) => {
    projectRef.current = next;
    setProjectState(next);
  }, []);

  const refreshProjects = useCallback(async () => {
    const all = await db.listProjects().catch(() => [] as Project[]);
    setProjects(all);
  }, []);

  const refreshSettings = useCallback(async () => {
    const loaded = await db.loadSettings().catch(() => null);
    if (loaded) {
      // Auto-migrate old installs that had empty URL to the live Render server
      if (!loaded.separationApiUrl) {
        loaded.separationApiUrl = defaultAppSettings().separationApiUrl;
        await db.saveSettings(loaded).catch(() => {});
      }
      settingsRef.current = loaded;
      setSettings(loaded);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await Promise.all([refreshProjects(), refreshSettings()]);
      setLoading(false);
    })();
  }, [refreshProjects, refreshSettings]);

  const announce = useCallback((message: string) => {
    if (!mountedRef.current) return;
    const trimmed = message.trim();
    if (!trimmed) return;
    // Prevent duplicate back-to-back announcements while the same message is still active
    if (trimmed === lastAnnouncementRef.current && announceTimer.current !== null) {
      return;
    }
    if (announceTimer.current !== null) {
      clearTimeout(announceTimer.current);
      announceTimer.current = null;
    }
    lastAnnouncementRef.current = trimmed;
    setAnnouncement(trimmed);
    // Clear cleanly after TalkBack has read the event so future discrete events re-announce
    announceTimer.current = setTimeout(() => {
      announceTimer.current = null;
      lastAnnouncementRef.current = '';
      if (mountedRef.current) setAnnouncement('');
    }, 1200);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (announceTimer.current !== null) {
        clearTimeout(announceTimer.current);
        announceTimer.current = null;
      }
      if (autosaveTimer.current !== null) {
        clearTimeout(autosaveTimer.current);
        autosaveTimer.current = null;
      }
    };
  }, []);

  const pushHistory = useCallback((previous: Project) => {
    history.current.push(cloneProject(previous));
    if (history.current.length > 60) history.current.shift();
    future.current = [];
  }, []);

  const scheduleAutosave = useCallback((next: Project) => {
    if (options.autosave === false) return;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      db.saveProject(next)
        .then(() => refreshProjects())
        .catch(() => announce('Autosave failed — storage may be full. Export or delete projects to free space.'));
    }, 900);
  }, [announce, options.autosave, refreshProjects]);

  const updateProject = useCallback((updater: (p: Project) => Project, saveHistory = true) => {
    const prev = projectRef.current;
    const next = updater(cloneProject(prev));
    // An updater that changes nothing must not add an undo step: otherwise the
    // first Undo after a no-op appears to do nothing.
    const changed = saveHistory && JSON.stringify(next) !== JSON.stringify(prev);
    next.updatedAt = Date.now();
    if (changed) pushHistory(prev);
    commit(next);
    scheduleAutosave(next);
    return next;
  }, [commit, pushHistory, scheduleAutosave]);

  // View-only changes (selection, zoom, track selection) don't create history
  // entries and don't autosave on their own.
  const updateView = useCallback((patch: Partial<Project>) => {
    const prev = projectRef.current;
    commit({ ...prev, ...patch });
  }, [commit]);

  const save = useCallback(async () => {
    const current = projectRef.current;
    try {
      await db.saveProject(current);
    } catch (error) {
      announce(isQuotaError(error) ? 'Save failed: browser storage is full.' : `Save failed: ${(error as Error).message}`);
      throw error;
    }
    await refreshProjects();
    announce(`Project ${current.title} saved`);
  }, [announce, refreshProjects]);

  const saveAs = useCallback(async (title: string) => {
    const next: Project = { ...cloneProject(projectRef.current), id: makeId('project'), title, createdAt: Date.now(), updatedAt: Date.now() };
    await db.saveProject(next);
    commit(next);
    await refreshProjects();
    announce(`Saved as ${title}`);
  }, [announce, commit, refreshProjects]);

  const openProject = useCallback(async (id: string) => {
    const found = await db.getProject(id);
    if (!found) throw new Error('Project not found');
    // Projects saved before pan/delay existed carry no such fields; fill the
    // defaults so every track always has a defined mix position.
    for (const t of found.tracks) {
      const track = t as Partial<Track> & Track;
      track.pan ??= 0;
      track.delayMs ??= 0;
      track.delayFeedback ??= 0.35;
      track.delayMix ??= 0;
    }
    history.current = [];
    future.current = [];
    commit(found);
    announce(`Opened ${found.title}`);
  }, [announce, commit]);

  const newProject = useCallback(async (title?: string) => {
    const next = createEmptyProject(title);
    history.current = [];
    future.current = [];
    commit(next);
    await db.saveProject(next);
    await refreshProjects();
    announce(`Created ${next.title}`);
    return next.id;
  }, [announce, commit, refreshProjects]);

  const deleteProject = useCallback(async (id: string) => {
    await db.deleteProject(id);
    await refreshProjects();
    announce('Project deleted');
  }, [announce, refreshProjects]);

  const renameProject = useCallback(async (id: string, title: string) => {
    const found = await db.getProject(id);
    if (!found) throw new Error('Project not found');
    const next: Project = { ...cloneProject(found), title: title.trim() || found.title, updatedAt: Date.now() };
    await db.saveProject(next);
    if (projectRef.current.id === id) commit(next);
    await refreshProjects();
    announce(`Renamed to ${next.title}`);
  }, [announce, commit, refreshProjects]);

  const duplicateProject = useCallback(async (id: string) => {
    const copy = await db.duplicateProject(id, `${(await db.getProject(id))?.title ?? 'Project'} copy`);
    await refreshProjects();
    announce(`Duplicated as ${copy.title}`);
    return copy.id;
  }, [announce, refreshProjects]);

  // Undo reverts editing state but preserves the current view (selection,
  // selected track/clip, zoom) — like a DAW, undo does not jump your cursor.
  const restoreKeepingView = (restored: Project) => {
    const current = projectRef.current;
    return {
      ...restored,
      selection: current.selection,
      selectedTrackId: current.selectedTrackId,
      selectedClipId: current.selectedClipId,
      zoom: current.zoom,
    };
  };

  const undo = useCallback(() => {
    const previous = history.current.pop();
    if (!previous) return;
    const current = projectRef.current;
    future.current.push(cloneProject(current));
    const restored = restoreKeepingView(previous);
    commit(restored);
    // Undo is an edit: save it, or a reload brings the undone change back.
    scheduleAutosave(restored);
    announce('Undone');
  }, [announce, commit, scheduleAutosave]);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    const current = projectRef.current;
    history.current.push(cloneProject(current));
    const restored = restoreKeepingView(next);
    commit(restored);
    scheduleAutosave(restored);
    announce('Redone');
  }, [announce, commit, scheduleAutosave]);

  const canUndo = history.current.length > 0;
  const canRedo = future.current.length > 0;

  // Track helpers
  const addTrack = useCallback((name?: string, opts?: { silent?: boolean; select?: boolean }): string => {
    let newTrackId = '';
    updateProject((p) => {
      // Voice numbering counts ONLY voice tracks. Imported audio and instrument
      // tracks must never consume a Voice number (previously
      // `p.tracks.length + 1`, which turned Voice 2 into Voice 4 after imports).
      const desired = name ?? nextVoiceTrackName(p.tracks);
      const track = makeTrack(uniqueTrackName(p.tracks, desired));
      newTrackId = track.id;
      p.tracks.push(track);
      return p;
    });
    // Auto-select the new track so karaoke / recording lands where the user expects.
    // Callers that add a track only as a destination (imports, instrument takes)
    // pass `select: false` so the recording target is untouched.
    if (newTrackId && opts?.select !== false) updateView({ selectedTrackId: newTrackId });
    if (!opts?.silent) announce('Track added');
    return newTrackId;
  }, [announce, updateProject, updateView]);

  const renameTrack = useCallback((trackId: string, name: string) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (track) track.name = name.trim() || track.name;
      return p;
    });
  }, [updateProject]);

  const duplicateTrack = useCallback((trackId: string) => {
    updateProject((p) => {
      const index = p.tracks.findIndex((t) => t.id === trackId);
      if (index < 0) return p;
      const source = p.tracks[index];
      const copy = cloneProject(source as unknown as Project) as unknown as Track;
      copy.id = makeId('track');
      copy.name = `${source.name} copy`;
      // Deep-clone clips so editing effects on the duplicate never mutates the original
      copy.clips = source.clips.map((c) => ({
        ...c,
        id: makeId('clip'),
        effects: c.effects.map((e) => ({ ...e, params: { ...e.params } })),
      }));
      copy.automationRegions = (source.automationRegions ?? []).map((r) => ({
        ...JSON.parse(JSON.stringify(r)) as AutomationRegion,
        id: makeId('auto'),
      }));
      // Duplicate should NOT share vocal separation - needs real separation for new track (fixes "duplicate duplicate issue I want real")
      copy.vocal = { ...copy.vocal, status: 'not-run', vocalAssetId: undefined, instrumentalAssetId: undefined, separatedFromAssetId: undefined, quality: 0, qualityMessage: 'Duplicated track — run separation again for real stems.', error: undefined, warning: undefined };
      p.tracks.splice(index + 1, 0, copy);
      return p;
    });
    announce('Track duplicated');
  }, [announce, updateProject]);

  const deleteTrack = useCallback((trackId: string) => {
    updateProject((p) => {
      const removed = p.tracks.find((t) => t.id === trackId);
      p.tracks = p.tracks.filter((t) => t.id !== trackId);
      if (p.selectedTrackId === trackId) p.selectedTrackId = p.tracks[0]?.id ?? null;
      const removedClipIds = new Set(p.harmonies.filter((h) => h.sourceTrackId === trackId || h.targetTrackId === trackId).map((h) => h.clipId).filter(Boolean));
      p.harmonies = p.harmonies.filter((h) => h.sourceTrackId !== trackId && h.targetTrackId !== trackId);
      for (const track of p.tracks) {
        track.clips = track.clips.filter((c) => !removedClipIds.has(c.id));
      }
      // Never leave a take pointing at a track that no longer exists: the
      // recordings list drives the take list and retake logic, so a stale entry
      // could later delete an unrelated clip.
      if (removed) {
        const goneClipIds = new Set(removed.clips.map((c) => c.id));
        p.recordings = p.recordings.filter((r) => r.trackId !== trackId && !goneClipIds.has(r.id));
      }
      return p;
    });
    announce('Track deleted');
  }, [announce, updateProject]);

  /**
   * Removes a take that was just saved, together with the track(s) that were
   * created for it.
   *
   * This is the undo a player actually wants after recording: pressing undo must
   * throw away *this* take, not the accident that happened three edits earlier.
   * The take is named and its tracks are known, so it can be removed exactly —
   * and an empty track is removed with it, while a track that already holds
   * other clips is kept and only loses this take's clip.
   *
   * Returns true when something was removed, so the caller can say so.
   */
  const discardTakes = useCallback((take: { trackIds: string[]; clipIds?: string[]; assetIds?: string[]; name?: string }): boolean => {
    const ids = new Set([...(take.clipIds ?? []), ...(take.assetIds ?? [])]);
    if (take.trackIds.length === 0 && ids.size === 0 && take.name === undefined) return false;
    let removed = false;
    updateProject((p) => {
      const clipIds = ids;
      const trackIds = new Set(take.trackIds);

      // Drop the clips that belong to this take only.
      for (const track of p.tracks) {
        track.clips = track.clips.filter((c) => {
          // `importAudioData` hands back the asset id, not the clip id, so a
          // caller that only has one of them must still match the right clip.
          const isThisTake =
            clipIds.has(c.id) ||
            clipIds.has(c.assetId) ||
            (take.name !== undefined && c.name === take.name && take.trackIds.includes(track.id));
          if (isThisTake) removed = true;
          return !isThisTake;
        });
      }

      // Tracks that existed only for this take go too. A track with other
      // material left on it stays exactly where it is.
      const keep = new Set<string>();
      for (const track of p.tracks) {
        if (trackIds.has(track.id) && track.clips.length === 0) continue;
        keep.add(track.id);
      }
      const removedIds = p.tracks.filter((t) => !keep.has(t.id)).map((t) => t.id);
      if (removedIds.length > 0) {
        p.tracks = p.tracks.filter((t) => keep.has(t.id));
        const gone = new Set(removedIds);
        p.recordings = p.recordings.filter((r) => !gone.has(r.trackId));
        p.harmonies = p.harmonies.filter((h) => !gone.has(h.sourceTrackId) && !gone.has(h.targetTrackId));
        if (p.selectedTrackId && gone.has(p.selectedTrackId)) {
          p.selectedTrackId = p.tracks[0]?.id ?? null;
          p.selectedClipId = null;
        }
        if (p.selectedClipId && clipIds.has(p.selectedClipId)) p.selectedClipId = null;
      }
      return p;
    });
    return removed;
  }, [updateProject]);

  /**
   * One tap: reduce the background noise (traffic, fans, hiss) and add clarity
   * to every clip of the track — without touching the singing itself. The
   * chain rides on clip effects, so playback and export hear the same polish.
   */
  const polishVoice = useCallback((trackId: string) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track) return p;
      for (const clip of track.clips) {
        clip.effects = applyVoicePolishToEffects(clip.effects, clip.duration);
      }
      return p;
    });
    announce('Voice polished: background noise reduced, clarity added. Your singing is untouched.');
  }, [updateProject, announce]);

  /**
   * Voice EQ in decibels: low shelf, mid and high, each −12…+12 dB in half-dB
   * steps. The gains live on every clip of the voice track as one `eq` effect,
   * so playback and export hear the same EQ. Noise reduction and every other
   * effect are left exactly as they were. Moving a slider is silent; the panel
   * speaks the value as the user adjusts it.
   */
  const setVoiceEq = useCallback((trackId: string, gains: { eqLow?: number; eqMid?: number; eqHigh?: number }) => {
    const clampDb = (v: number | undefined) => {
      if (v === undefined || !Number.isFinite(v)) return undefined;
      return Math.max(-12, Math.min(12, Math.round(v * 2) / 2));
    };
    const next = {
      eqLow: clampDb(gains.eqLow),
      eqMid: clampDb(gains.eqMid),
      eqHigh: clampDb(gains.eqHigh),
    };
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track) return p;
      for (const clip of track.clips) {
        const existing = clip.effects.find((e) => e.type === 'eq');
        if (existing) {
          existing.params = { ...existing.params, ...Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) };
          existing.enabled = true;
        } else {
          clip.effects = [
            ...clip.effects,
            {
              id: makeId('effect'),
              type: 'eq',
              start: 0,
              end: clip.duration,
              params: { eqLow: next.eqLow ?? 0, eqMid: next.eqMid ?? 0, eqHigh: next.eqHigh ?? 0 },
              enabled: true,
            },
          ];
        }
      }
      return p;
    }, false);
  }, [updateProject]);

  const setTrackVolume = useCallback((trackId: string, volume: number) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (track) track.volume = volume;
      return p;
    }, false);
  }, [updateProject]);

  const setTrackPan = useCallback((trackId: string, pan: number) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (track) track.pan = Math.max(-1, Math.min(1, pan));
      return p;
    }, false);
  }, [updateProject]);

  const setTrackDelay = useCallback((trackId: string, delay: { ms?: number; feedback?: number; mix?: number }) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (track) {
        if (delay.ms !== undefined) track.delayMs = Math.round(Math.max(0, Math.min(2000, delay.ms)));
        if (delay.feedback !== undefined) track.delayFeedback = Math.max(0, Math.min(0.95, delay.feedback));
        if (delay.mix !== undefined) track.delayMix = Math.max(0, Math.min(1, delay.mix));
      }
      return p;
    }, false);
  }, [updateProject]);

  /**
   * "One left, one right": duplicates the track and places the original hard
   * LEFT and the copy hard RIGHT, so the two play as a wide pair. One atomic
   * project update — the copy and both pan positions land together.
   */
  const duplicateTrackLR = useCallback((trackId: string) => {
    updateProject((p) => {
      const index = p.tracks.findIndex((t) => t.id === trackId);
      if (index < 0) return p;
      const source = p.tracks[index];
      const copy = cloneProject(source as unknown as Project) as unknown as Track;
      copy.id = makeId('track');
      copy.clips = source.clips.map((c) => ({
        ...c,
        id: makeId('clip'),
        effects: c.effects.map((e) => ({ ...e, params: { ...e.params } })),
      }));
      copy.automationRegions = (source.automationRegions ?? []).map((r) => ({
        ...JSON.parse(JSON.stringify(r)) as AutomationRegion,
        id: makeId('auto'),
      }));
      copy.vocal = { ...copy.vocal, status: 'not-run', vocalAssetId: undefined, instrumentalAssetId: undefined, separatedFromAssetId: undefined, quality: 0, qualityMessage: 'Duplicated track — run separation again for real stems.', error: undefined, warning: undefined };
      const base = source.name.replace(/ (L|R)$/, '');
      source.name = `${base} L`;
      copy.name = `${base} R`;
      source.pan = -1;
      copy.pan = 1;
      p.tracks.splice(index + 1, 0, copy);
      return p;
    }, false);
    announce('Duplicated: original left, copy right');
  }, [updateProject, announce]);

  const toggleMute = useCallback((trackId: string) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (track) track.muted = !track.muted;
      return p;
    });
  }, [updateProject]);

  const toggleSolo = useCallback((trackId: string) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (track) track.solo = !track.solo;
      return p;
    });
  }, [updateProject]);

  const selectTrack = useCallback((trackId: string) => {
    updateView({ selectedTrackId: trackId });
    const track = projectRef.current.tracks.find((t) => t.id === trackId);
    if (track) announce(`Selected ${track.name}`);
  }, [announce, updateView]);

  const selectClip = useCallback((clipId: string | null) => {
    updateView({ selectedClipId: clipId });
  }, [updateView]);

  const setTrackPitch = useCallback((trackId: string, semitones: number, cents = 0) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (track) { track.pitchSemis = semitones; track.pitchFineCents = cents; }
      return p;
    });
  }, [updateProject]);

  // ---- Auto-key status per track — shown at the recording panel, so the
  // singer always SEES which key their voice was measured in.
  const [autoKeyStatus, setAutoKeyStatus] = useState<Record<string, AutoKeyStatusEntry>>({});
  const autoKeyAnnouncedRef = useRef(new Set<string>());
  const ensureAutoKeyTokenRef = useRef(0);

  /**
   * AUTO-KEY: measure the singer's key and switch auto-pitch ON at that key.
   *
   * What is measured is ONLY the singer's own voice — the separated vocal stem
   * when one exists, otherwise the recorded takes. Imported karaoke/instrument
   * clips are never analyzed: their intro music drowned the singing and the
   * key could never be measured (the "it only looks at the start" bug). A few
   * seconds of singing is enough — never a full song, never manual tuning.
   *
   * The manual override always wins, and when the key cannot be measured
   * honestly NOTHING is guessed: the status says why, once, calmly.
   */
  const ensureAutoKey = useCallback(async (trackId: string) => {
    const token = ++ensureAutoKeyTokenRef.current;
    const current = projectRef.current;
    const track = current.tracks.find((t) => t.id === trackId);
    if (!track) return;
    const manual = (track.automationRegions ?? []).some(
      (r) => r.autoPitch?.enabled && r.autoPitch.keyMode === 'manual',
    );
    if (manual) return;

    const recordingIds = new Set(
      current.recordings.filter((r) => r.trackId === trackId).map((r) => r.id),
    );
    const voiceClips = track.clips.filter((c) => recordingIds.has(c.id));
    const sources: AudioData[] = [];
    try {
      if (track.vocal.enabled && track.vocal.vocalAssetId) {
        sources.push(await loadAudioData(track.vocal.vocalAssetId));
      } else {
        for (const clip of voiceClips) sources.push(await loadAudioData(clip.assetId));
      }
    } catch {
      // fall through to the honest status below
    }
    if (sources.length === 0) {
      setAutoKeyStatus((s) => ({
        ...s,
        [trackId]: {
          state: 'no-key',
          reason: 'no recorded voice on this track yet',
          hint: 'Record a take (or run vocal separation) — your key appears here automatically.',
        },
      }));
      return;
    }
    setAutoKeyStatus((s) => ({ ...s, [trackId]: { state: 'analyzing' } }));
    const analyzer = new VoiceKeyAnalyzer();
    for (const data of sources) analyzer.update(data);
    if (token !== ensureAutoKeyTokenRef.current) return; // a newer analysis took over
    const result = analyzer.result();
    if (result.status === 'detected') {
      // The key and scale come from the SAME detector Arrange Mode uses, run on
      // the singer's own audio. A wrong scale makes the correction snap notes
      // to the wrong degrees — that is the robotic "cut-cut" sound. The voice
      // analyzer still supplies the tuning offset and confidence.
      const arrangeScale = detectVoiceScaleLikeArrange(sources);
      const finalKey = arrangeScale?.key ?? result.key;
      const finalScale = arrangeScale?.scale ?? result.scale;
      updateProject((p) => {
        const t = p.tracks.find((x) => x.id === trackId);
        if (!t) return p;
        const regions = t.automationRegions ?? [];
        let region = regions.find((r) => r.scope === 'whole-track');
        if (!region) {
          region = createAutomationRegion({ scope: 'whole-track', name: 'Auto key' });
          t.automationRegions = [...regions, region];
        }
        const studioPreset =
          region.autoPitch.preset === undefined ? autoPitchPresetPatch() : {};
        region.autoPitch = {
          ...region.autoPitch,
          enabled: true,
          keyMode: 'auto',
          key: finalKey,
          scale: finalScale,
          centsOffset: result.centsOffset,
          detectedConfidence: result.confidence,
          preserveFormants: true,
          ...studioPreset,
        };
        return p;
      });
      const cents = result.centsOffset ? ` ${result.centsOffset > 0 ? '+' : ''}${result.centsOffset} cents` : '';
      setAutoKeyStatus((s) => ({
        ...s,
        [trackId]: { state: 'detected', key: finalKey, scale: finalScale, cents: result.centsOffset, confidence: result.confidence },
      }));
      // Speak the GOOD news once per measured key ("you are in E Major").
      // Failures are NEVER spoken ("no garbage errors"): the calm hint in
      // the record panel carries them instead.
      const announceKey = `${trackId}:${finalKey}:${finalScale}:${result.centsOffset}`;
      if (!autoKeyAnnouncedRef.current.has(announceKey)) {
        autoKeyAnnouncedRef.current.add(announceKey);
        announce(`Auto-pitch on: your voice is in ${finalKey} ${finalScale}${cents} — correction tuned to your natural voice.`);
      }
    } else {
      setAutoKeyStatus((s) => ({
        ...s,
        [trackId]: {
          state: 'no-key',
          reason: result.reason,
          hint: 'Sing a few clear seconds and it measures itself — or set the key by hand in Auto-Pitch.',
        },
      }));
    }
  }, [updateProject, announce]);

  /** Record a key-measurement status for a track (used by live monitoring too). */
  const setAutoKeyStatusEntry = useCallback((trackId: string, entry: AutoKeyStatusEntry) => {
    setAutoKeyStatus((s) => ({ ...s, [trackId]: entry }));
  }, []);

  /** Patch the auto-pitch config on the track's whole-track region (created if needed). */
  const setTrackAutoPitch = useCallback((trackId: string, patch: Partial<AutoPitchConfig>) => {
    updateProject((p) => {
      const t = p.tracks.find((x) => x.id === trackId);
      if (!t) return p;
      const regions = t.automationRegions ?? [];
      let region = regions.find((r) => r.scope === 'whole-track');
      if (!region) {
        region = createAutomationRegion({ scope: 'whole-track', name: 'Auto key' });
        t.automationRegions = [...regions, region];
      }
      region.autoPitch = { ...region.autoPitch, ...patch };
      return p;
    }, false);
  }, [updateProject]);

  /**
   * A project that already holds takes must measure them on open too —
   * "already sung or about to sing, track it and detect the key automatically."
   */
  useEffect(() => {
    for (const t of projectRef.current.tracks) {
      const hasVoice =
        projectRef.current.recordings.some((r) => r.trackId === t.id) ||
        Boolean(t.vocal.enabled && t.vocal.vocalAssetId);
      if (hasVoice) void ensureAutoKey(t.id);
    }
    // Re-measure when a different project is opened; per-save triggers cover takes.
  }, [project.id, ensureAutoKey]);

  const setVocalState = useCallback((trackId: string, patch: Partial<VocalState>) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (track) track.vocal = { ...track.vocal, ...patch };
      return p;
    }, patch.enabled === undefined); // toggling the switch alone is not an undo step
    // Vocals ON -> detect the key and auto-apply correction right away.
    if (patch.enabled === true) void ensureAutoKey(trackId);
  }, [updateProject, ensureAutoKey]);

  // Vocal Automation Region CRUD (per track, fully independent per region)
  const addAutomationRegion = useCallback((trackId: string, region: AutomationRegion): string | null => {
    const cloned = JSON.parse(JSON.stringify(region)) as AutomationRegion;
    let added = false;
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track) return p;
      track.automationRegions = [...(track.automationRegions ?? []), cloned];
      added = true;
      return p;
    });
    if (!added) {
      // Never hand back an id for a region that was not stored: the panel would
      // then select it and show an empty editor for a moment.
      return null;
    }
    announce(`Added automation region ${cloned.name}`);
    return cloned.id;
  }, [announce, updateProject]);

  const updateAutomationRegion = useCallback((
    trackId: string,
    regionId: string,
    updater: (region: AutomationRegion) => AutomationRegion,
    recordHistory = true,
  ) => {
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track || !track.automationRegions) return p;
      track.automationRegions = track.automationRegions.map((r) =>
        r.id === regionId ? updater(JSON.parse(JSON.stringify(r)) as AutomationRegion) : r,
      );
      return p;
    }, recordHistory);
  }, [updateProject]);

  const deleteAutomationRegion = useCallback((trackId: string, regionId: string) => {
    let removedName = 'automation region';
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track || !track.automationRegions) return p;
      const found = track.automationRegions.find((r) => r.id === regionId);
      if (found) removedName = found.name;
      track.automationRegions = track.automationRegions.filter((r) => r.id !== regionId);
      return p;
    });
    announce(`Deleted ${removedName}`);
  }, [announce, updateProject]);

  /**
   * Duplicates a region on the SAME track, directly after it.
   *
   * Two root causes were fixed here:
   *  1. The copy used to be shifted by a value the caller passed
   *     (`max(5, length)`), so a 25→40 s region produced 40→53 s — a copy that
   *     started where it should have ended and was the wrong length. The store
   *     now owns the rule: a duplicate continues the original exactly.
   *  2. The id was captured from a clone made inside the updater and handed back
   *     even when the updater found no source region, so callers could select a
   *     region that was never created. The id is only returned when the region
   *     really exists afterwards.
   */
  const duplicateAutomationRegionOnTrack = useCallback((trackId: string, regionId: string): string | null => {
    let createdId: string | null = null;
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      const source = track?.automationRegions?.find((r) => r.id === regionId);
      if (!track || !source) return p;

      const length = Math.max(0.5, source.end - source.start);
      // Continue immediately after the original. If something already occupies
      // that space, slide past it instead of stacking two regions on one moment.
      let nextStart = source.end;
      const existing = track.automationRegions ?? [];
      const others = existing.filter((r) => r.id !== source.id);
      for (let guard = 0; guard < 64; guard++) {
        const clash = others.find(
          (r) => nextStart < r.end - 1e-6 && nextStart + length > r.start + 1e-6,
        );
        if (!clash) break;
        nextStart = clash.end;
      }

      const copy = cloneAutomationRegion(source, nextStart - source.start);
      copy.start = nextStart;
      copy.end = nextStart + length;
      copy.name = `${source.name} copy`;
      createdId = copy.id;
      track.automationRegions = [...existing, copy];
      return p;
    });
    if (createdId) {
      announce('Automation region duplicated');
      return createdId;
    }
    return null;
  }, [announce, updateProject]);

  const moveAutomationRegion = useCallback((trackId: string, regionId: string, start: number, end: number) => {
    const safeStart = Math.max(0, start);
    const safeEnd = Math.max(safeStart + 0.1, end);
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track || !track.automationRegions) return p;
      track.automationRegions = track.automationRegions.map((r) =>
        r.id === regionId ? { ...r, start: safeStart, end: safeEnd } : r,
      );
      return p;
    });
    announce('Updated automation range');
  }, [announce, updateProject]);

  // Clip helpers
  const addClip = useCallback(async (
    trackId: string,
    data: AudioData,
    name: string,
    start?: number,
    opts: { recording?: boolean; silent?: boolean } = {},
  ): Promise<string> => {
    const asset = await storeAudioData(data, name, opts.recording ? 'recording' : 'audio');
    cacheAudioData(asset.id, data);
    let clipId = '';
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track) return p;
      const duration = data.length / data.sampleRate;
      const at = start ?? p.tracks.flatMap((t) => t.clips.map((c) => c.start + c.duration)).reduce((m, v) => Math.max(m, v), 0);
      const clip = makeClip(asset.id, name, at, duration);
      clipId = clip.id;
      track.clips.push(clip);
      p.media.push({ assetId: asset.id, name, mime: asset.mime, size: asset.size, kind: opts.recording ? 'recording' : 'audio', createdAt: Date.now() });
      // Adding a new real recording invalidates old vocal separation - need fresh separation for new 1:07 clip
      if (track.clips.length > 1) {
        track.vocal = { ...track.vocal, status: 'not-run', vocalAssetId: undefined, instrumentalAssetId: undefined, separatedFromAssetId: undefined, quality: 0, qualityMessage: 'New recording added — run separation again for this track.', error: undefined, warning: undefined };
      }
      if (opts.recording) {
        // The take id doubles as the clip id so takes can be deleted cleanly.
        const take: RecordingTake = {
          id: clip.id,
          assetId: asset.id,
          name,
          trackId,
          start: at,
          duration,
          createdAt: Date.now(),
        };
        p.recordings.push(take);
      }
      return p;
    });
    // The recording flow must never speak mid-take or while saving a take; it
    // passes `silent`. Every other caller keeps its announcement.
    if (!opts.silent) announce(`Added ${name}`);
    return asset.id;
  }, [announce, updateProject]);

  /**
   * Punch-in re-record: replaces one timeline window of an existing take and
   * keeps everything on either side of it.
   *
   * `from` and `to` are timeline seconds. The old take is split at those two
   * points; the new material covers `[from, to)` and the surviving head and tail
   * keep their original asset offsets, so no audio is moved, duplicated or
   * re-rendered. A punch-in that is cancelled or fails leaves the take intact
   * because nothing is removed until this function is actually called with data.
   *
   * Clips that merely overlap the window (an imported backing bed the user
   * recorded over) are treated the same way: only the overlapping part is
   * replaced, which is what punching in on a vocal track means.
   */
  const punchInRecording = useCallback(async (
    trackId: string,
    data: AudioData,
    name: string,
    from: number,
    to: number,
    opts: { silent?: boolean } = {},
  ): Promise<{ assetId: string; clipId: string; replacedClipIds: string[] }> => {
    const startAt = Math.max(0, Math.min(from, to));
    const requestedEnd = Math.max(startAt, Math.max(from, to));
    const takeDuration = data.length / data.sampleRate;
    // Only the audio that was actually recorded is replaced. If the singer
    // stopped early inside the punch window, the rest of the old take stays
    // exactly where it was: replacing the whole window would either punch a
    // silent hole or throw away audio they never re-recorded.
    const endAt = Math.min(requestedEnd, startAt + takeDuration);
    const asset = await storeAudioData(data, name, 'recording');
    cacheAudioData(asset.id, data);

    const replacedClipIds: string[] = [];
    let clipId = '';
    updateProject((p) => {
      const track = p.tracks.find((t) => t.id === trackId);
      if (!track) return p;

      // Splitting must not disturb a clip that merely touches the window at a
      // single point; a real overlap needs `> 0` on both ends.
      const kept: Clip[] = [];
      for (const clip of track.clips) {
        const clipEnd = clip.start + clip.duration;
        const overlaps = clip.start < endAt - 1e-6 && clipEnd > startAt + 1e-6;
        if (!overlaps) {
          kept.push(clip);
          continue;
        }
        // Head: the part of the take before the punch starts.
        const headEnd = Math.min(clipEnd, startAt);
        if (headEnd > clip.start + 1e-6) {
          kept.push({
            ...clip,
            id: makeId('clip'),
            name: `${clip.name} (head)`,
            duration: headEnd - clip.start,
          });
        }
        // Tail: the part of the take after the punch ends.
        const tailStart = Math.max(clip.start, endAt);
        if (clipEnd > tailStart + 1e-6) {
          kept.push({
            ...clip,
            id: makeId('clip'),
            name: `${clip.name} (tail)`,
            start: tailStart,
            sourceStart: clip.sourceStart + (tailStart - clip.start),
            duration: clipEnd - tailStart,
          });
        }
        replacedClipIds.push(clip.id);
        if (p.selectedClipId === clip.id) p.selectedClipId = null;
      }

      // The new material is trimmed to the punched window: a singer who holds a
      // note past the out-point does not gain a longer take than they asked for.
      const insert = makeClip(asset.id, name, startAt, endAt - startAt);
      clipId = insert.id;
      kept.push(insert);
      kept.sort((a, b) => a.start - b.start);
      track.clips = kept;

      p.media.push({
        assetId: asset.id,
        name,
        mime: asset.mime,
        size: asset.size,
        kind: 'recording',
        createdAt: Date.now(),
      });
      // A punch-in changes this track's audio, so any old separation is stale.
      track.vocal = {
        ...track.vocal,
        status: 'not-run',
        vocalAssetId: undefined,
        instrumentalAssetId: undefined,
        separatedFromAssetId: undefined,
        quality: 0,
        qualityMessage: 'Punch-in recording added — run separation again for this track.',
        error: undefined,
        warning: undefined,
      };
      // Harmony voices that were attached to a clip the punch replaced would
      // otherwise point at nothing.
      const replaced = new Set(replacedClipIds);
      p.harmonies = p.harmonies.filter((h) => !h.clipId || !replaced.has(h.clipId));
      if (p.selectedClipId && replaced.has(p.selectedClipId)) p.selectedClipId = null;
      // The punch-in window supersedes any take record it overlapped.
      p.recordings = p.recordings.filter(
        (take) => !(take.trackId === trackId && take.start < endAt - 1e-6 && take.start + take.duration > startAt + 1e-6),
      );
      p.recordings.push({
        id: insert.id,
        assetId: asset.id,
        name,
        trackId,
        start: startAt,
        duration: insert.duration,
        createdAt: Date.now(),
      });
      return p;
    });
    if (!opts.silent) announce(`Punched in ${name}`);
    return { assetId: asset.id, clipId, replacedClipIds };
  }, [announce, updateProject]);

  /**
   * Saves a microphone take onto a specific track, so a recording can never land
   * on a track that merely happened to be selected when it finished.
   *
   * `replaceTake` removes *only* earlier recordings of this same track starting
   * at the same position. Imported audio (a karaoke file, an instrument take)
   * is never treated as a previous take, and no other track is ever touched.
   */
  const addRecording = useCallback(async (
    trackId: string,
    data: AudioData,
    name: string,
    start: number,
    opts: { replaceTake?: boolean; silent?: boolean } = {},
  ): Promise<{ assetId: string; replacedTakeIds: string[] }> => {
    const replacedTakeIds: string[] = [];
    if (opts.replaceTake) {
      for (const take of projectRef.current.recordings) {
        if (take.trackId === trackId && Math.abs(take.start - start) < 0.2) replacedTakeIds.push(take.id);
      }
      if (replacedTakeIds.length) {
        updateProject((p) => {
          const ids = new Set(replacedTakeIds);
          for (const track of p.tracks) track.clips = track.clips.filter((c) => !ids.has(c.id));
          p.harmonies = p.harmonies.filter((h) => !h.clipId || !ids.has(h.clipId));
          p.recordings = p.recordings.filter((r) => !ids.has(r.id));
          if (p.selectedClipId && ids.has(p.selectedClipId)) p.selectedClipId = null;
          return p;
        }, false);
      }
    }
    const assetId = await addClip(trackId, data, name, start, {
      recording: true,
      silent: opts.silent ?? true,
    });
    return { assetId, replacedTakeIds };
  }, [addClip, updateProject]);

  const updateClip = useCallback((clipId: string, patch: Partial<Clip>) => {
    updateProject((p) => {
      for (const track of p.tracks) {
        const clip = track.clips.find((c) => c.id === clipId);
        if (clip) { Object.assign(clip, patch); break; }
      }
      return p;
    });
  }, [updateProject]);

  const deleteClip = useCallback((clipId: string) => {
    updateProject((p) => {
      for (const track of p.tracks) track.clips = track.clips.filter((c) => c.id !== clipId);
      p.harmonies = p.harmonies.filter((h) => h.clipId !== clipId);
      p.recordings = p.recordings.filter((r) => r.id !== clipId);
      if (p.selectedClipId === clipId) p.selectedClipId = null;
      return p;
    });
    announce('Clip deleted');
  }, [announce, updateProject]);

  /**
   * Removes several takes in one update and says nothing. Used when a new take
   * replaces earlier ones: the save itself is the announcement, so the singer
   * is not told about each removed take.
   */
  const removeRecordings = useCallback((clipIds: string[]) => {
    const ids = new Set(clipIds);
    if (ids.size === 0) return;
    updateProject((p) => {
      for (const track of p.tracks) track.clips = track.clips.filter((c) => !ids.has(c.id));
      p.harmonies = p.harmonies.filter((h) => !h.clipId || !ids.has(h.clipId));
      p.recordings = p.recordings.filter((r) => !ids.has(r.id));
      if (p.selectedClipId && ids.has(p.selectedClipId)) p.selectedClipId = null;
      return p;
    });
  }, [updateProject]);

  const splitClip = useCallback((clipId: string, atSeconds: number) => {
    updateProject((p) => {
      for (const track of p.tracks) {
        const index = track.clips.findIndex((c) => c.id === clipId);
        if (index < 0) continue;
        const clip = track.clips[index];
        const offset = atSeconds - clip.start;
        if (offset <= 0.01 || offset >= clip.duration - 0.01) return p;
        const left: Clip = { ...clip, duration: offset };
        const right: Clip = { ...clip, id: makeId('clip'), start: clip.start + offset, sourceStart: clip.sourceStart + offset, duration: clip.duration - offset };
        track.clips.splice(index, 1, left, right);
        break;
      }
      return p;
    });
    announce('Clip split');
  }, [announce, updateProject]);

  /**
   * Duplicate a clip to its right (left-to-right): the copy sits immediately
   * after the original, same asset, same length, same effects — and becomes
   * the selected clip so the singer can move it straight away. The original
   * is never touched.
   */
  const duplicateClip = useCallback((clipId: string) => {
    let copyId: string | null = null;
    let copyName = '';
    updateProject((p) => {
      for (const track of p.tracks) {
        const index = track.clips.findIndex((c) => c.id === clipId);
        if (index < 0) continue;
        const clip = track.clips[index];
        const copy: Clip = {
          ...clip,
          id: makeId('clip'),
          start: clip.start + clip.duration,
          effects: clip.effects.map((e) => ({ ...e, id: makeId('effect'), params: { ...e.params } })),
        };
        copyId = copy.id;
        copyName = copy.name;
        track.clips.splice(index + 1, 0, copy);
        break;
      }
      return p;
    });
    if (copyId) {
      updateView({ selectedClipId: copyId });
      announce(`Duplicated ${copyName} to the right`);
    }
  }, [announce, updateProject, updateView]);

  const trimClip = useCallback((clipId: string, start: number, duration: number) => {
    updateProject((p) => {
      for (const track of p.tracks) {
        const clip = track.clips.find((c) => c.id === clipId);
        if (clip) {
          const delta = start - clip.start;
          clip.start = Math.max(0, start);
          clip.sourceStart = Math.max(0, clip.sourceStart + delta);
          clip.duration = Math.max(0.01, duration);
          break;
        }
      }
      return p;
    });
  }, [updateProject]);

  // Harmony — real shifted-signal layers managed independently
  const addHarmony = useCallback(async (
    sourceTrackId: string,
    targetTrackId: string,
    semitones: number,
    data: AudioData,
    /** The source clip the harmony belongs to — defaults to the track's first clip. */
    sourceClipId?: string,
  ) => {
    const asset = await storeAudioData(data, `Harmony ${semitones >= 0 ? '+' : ''}${semitones}`, 'processed');
    cacheAudioData(asset.id, data);
    let harmonyId = '';
    updateProject((p) => {
      const target = p.tracks.find((t) => t.id === targetTrackId);
      if (!target) return p;
      const source = p.tracks.find((t) => t.id === sourceTrackId);
      // The layer must sit exactly on the clip it was derived from: the dry lead
      // keeps its position, and the harmony never lands on a different clip.
      const sourceClip = source?.clips.find((c) => c.id === sourceClipId) ?? source?.clips[0];
      const clip = makeClip(asset.id, `Harmony ${semitones >= 0 ? '+' : ''}${semitones}`, sourceClip?.start ?? 0, data.length / data.sampleRate);
      target.clips.push(clip);
      p.media.push({ assetId: asset.id, name: clip.name, mime: asset.mime, size: asset.size, kind: 'processed', createdAt: Date.now() });
      const harmony: HarmonyLayer = {
        id: makeId('harmony'),
        name: clip.name,
        sourceTrackId,
        targetTrackId,
        clipId: clip.id,
        semitones,
        gain: 0.9,
        muted: false,
        vocalsOnly: false,
      };
      harmonyId = harmony.id;
      p.harmonies.push(harmony);
      return p;
    });
    announce(`Harmony ${semitones >= 0 ? '+' : ''}${semitones} created`);
    return harmonyId;
  }, [announce, updateProject]);

  const updateHarmony = useCallback((harmonyId: string, patch: Partial<Pick<HarmonyLayer, 'muted' | 'gain' | 'name'>>) => {
    updateProject((p) => {
      const layer = p.harmonies.find((h) => h.id === harmonyId);
      if (layer) Object.assign(layer, patch);
      return p;
    }, patch.muted === undefined && patch.gain === undefined);
  }, [updateProject]);

  const removeHarmony = useCallback((harmonyId: string) => {
    updateProject((p) => {
      const layer = p.harmonies.find((h) => h.id === harmonyId);
      if (!layer) return p;
      // Cache entries are keyed by ASSET id, not clip id — evicting by clip id
      // silently kept the rendered harmony audio in memory forever.
      const assetId = layer.clipId
        ? p.tracks.flatMap((t) => t.clips).find((c) => c.id === layer.clipId)?.assetId
        : undefined;
      for (const track of p.tracks) track.clips = track.clips.filter((c) => c.id !== layer.clipId);
      p.harmonies = p.harmonies.filter((h) => h.id !== harmonyId);
      if (assetId) evictAudioData(assetId);
      return p;
    });
    announce('Harmony layer removed');
  }, [announce, updateProject]);

  const duplicateHarmony = useCallback(async (harmonyId: string) => {
    const project = projectRef.current;
    const layer = project.harmonies.find((h) => h.id === harmonyId);
    if (!layer || !layer.clipId) throw new Error('Harmony layer not found');
    const sourceClip = project.tracks.find((t) => t.clips.some((c) => c.id === layer.clipId))?.clips.find((c) => c.id === layer.clipId);
    if (!sourceClip) throw new Error('Harmony clip not found');
    const data = await loadAudioData(sourceClip.assetId);
    const asset = await storeAudioData(data, `${layer.name} (copy)`, 'processed');
    cacheAudioData(asset.id, data);
    updateProject((p) => {
      const target = p.tracks.find((t) => t.id === layer.targetTrackId);
      if (!target) return p;
      const clip = makeClip(asset.id, `${layer.name} (copy)`, sourceClip.start, sourceClip.duration);
      target.clips.push(clip);
      p.media.push({ assetId: asset.id, name: clip.name, mime: asset.mime, size: asset.size, kind: 'processed', createdAt: Date.now() });
      p.harmonies.push({ ...layer, id: makeId('harmony'), name: `${layer.name} (copy)`, clipId: clip.id });
      return p;
    });
    announce('Harmony layer duplicated');
  }, [announce, updateProject, projectRef]);

  // Import helpers
  const importAudioData = useCallback(async (data: AudioData, name: string, trackId?: string, start?: number, opts: { recording?: boolean; silent?: boolean } = {}): Promise<string> => {
    const targetId = trackId ?? projectRef.current.tracks[0]?.id;
    if (!targetId) throw new Error('No track available to import into');
    return addClip(targetId, data, name, start, opts);
  }, [addClip]);

  /**
   * Imports audio onto a brand-new track (never onto an existing recording).
   *
   * The new track is named after the file itself and is *not* selected, so
   * importing karaoke can never change which Voice track the next take records
   * to. Voice numbering ignores it entirely.
   */
  const importWithNewTrack = useCallback(async (
    data: AudioData,
    fileName: string,
    opts: { start?: number } = {},
  ): Promise<{ trackId: string; assetId: string }> => {
    const trackId = addTrack(importedTrackName(fileName), { silent: true, select: false });
    const assetId = await importAudioData(data, fileName, trackId, opts.start ?? 0, { silent: true });
    return { trackId, assetId };
  }, [addTrack, importAudioData]);

  const setSelection = useCallback((selection: { start: number; end: number } | null) => {
    updateView({ selection });
  }, [updateView]);

  const setZoom = useCallback((zoom: number) => {
    updateView({ zoom: Math.max(0.25, Math.min(4, zoom)) });
  }, [updateView]);

  const loadAssetLengths = useCallback(async () => {
    const current = projectRef.current;
    const seen = new Set<string>();
    for (const track of current.tracks) {
      for (const clip of track.clips) {
        if (seen.has(clip.assetId)) continue;
        seen.add(clip.assetId);
        try {
          const data = await loadAudioData(clip.assetId);
          const length = data.length / data.sampleRate;
          // Correct placeholder durations left by imports that could not be
          // measured immediately.
          //
          // Only a clip whose duration EXCEEDS its asset is wrong: it would run
          // past the end of the recording. A clip shorter than its asset is
          // normal and must be left alone — every punch-in, split and trim
          // produces one.
          //
          // The old check compared against the full asset length both ways and
          // then clamped to `length`, so a split clip was "corrected" back to
          // the full asset length on every pass. That write changed
          // `project.tracks`, which re-ran this effect, which corrected it
          // again: an endless render loop that froze the editor the moment a
          // take was punched into or split.
          if (clip.duration > length + 0.02) {
            updateProject((p) => {
              for (const t of p.tracks) {
                const c = t.clips.find((x) => x.id === clip.id);
                if (c && c.duration > length) c.duration = length;
              }
              return p;
            }, false);
          }
        } catch { /* asset missing — surfaces at render time with a clear error */ }
      }
    }
  }, [updateProject]);

  useEffect(() => {
    void loadAssetLengths();
  }, [loadAssetLengths, project.tracks]);

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    await db.saveSettings(next);
  }, []);

  const storeVideoOriginal = useCallback(async (file: File) => {
    const asset = await storeBlob(file, file.name, 'video-original');
    updateProject((p) => {
      p.media.push({ assetId: asset.id, name: file.name, mime: file.type || 'video/*', size: file.size, kind: 'video-original', createdAt: Date.now() });
      return p;
    }, false);
    return asset;
  }, [updateProject]);

  /**
   * Saves (or replaces) a user "Cinematic Ambience" preset.
   *
   * Kept separate from `saveAutomationPreset`: that one stores a whole region
   * recipe (key, harmony, pan), while this one stores only the effect chain so
   * it can be dropped onto a region without disturbing the rest.
   */
  const saveCinematicPreset = useCallback(async (preset: StoredCinematicPreset) => {
    const current = settings.customCinematicPresets ?? [];
    const exists = current.some((p) => p.id === preset.id);
    const next = exists
      ? current.map((p) => (p.id === preset.id ? preset : p))
      : [...current, preset];
    await updateSettings({ customCinematicPresets: next });
    announce(`Saved preset ${preset.name}`);
  }, [announce, settings.customCinematicPresets, updateSettings]);

  const saveAutomationPreset = useCallback(async (preset: AutomationPreset) => {
    const current = settings.customAutomationPresets ?? [];
    const exists = current.some((p) => p.id === preset.id);
    const next = exists
      ? current.map((p) => (p.id === preset.id ? preset : p))
      : [...current, preset];
    await updateSettings({ customAutomationPresets: next });
    announce(`Saved preset ${preset.name}`);
  }, [announce, settings.customAutomationPresets, updateSettings]);

  /**
   * Saves (or replaces) one of the user's own accompaniment styles.
   *
   * Styles live in settings, not in the project, so a user can build a style
   * once and keep it across every song. The id is preserved, so saving an edited
   * style updates it in place instead of piling up copies.
   */
  const saveCustomStyle = useCallback(async (style: CustomStyle) => {
    const current = settings.customStyles ?? [];
    const exists = current.some((existing) => existing.id === style.id);
    const next = exists
      ? current.map((existing) => (existing.id === style.id ? style : existing))
      : [...current, style];
    await updateSettings({ customStyles: next });
    announce(`Saved style ${style.name}`);
  }, [announce, settings.customStyles, updateSettings]);

  const deleteCustomStyle = useCallback(async (styleId: string) => {
    const current = settings.customStyles ?? [];
    const removed = current.find((style) => style.id === styleId);
    const next = current.filter((style) => style.id !== styleId);
    await updateSettings({ customStyles: next });
    if (removed) announce(`Deleted style ${removed.name}`);
  }, [announce, settings.customStyles, updateSettings]);

  const renameAutomationPreset = useCallback(async (presetId: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const current = settings.customAutomationPresets ?? [];
    const next = current.map((p) => (p.id === presetId ? { ...p, name: trimmed } : p));
    await updateSettings({ customAutomationPresets: next });
    announce(`Renamed preset to ${trimmed}`);
  }, [announce, settings.customAutomationPresets, updateSettings]);

  const deleteAutomationPreset = useCallback(async (presetId: string) => {
    const current = settings.customAutomationPresets ?? [];
    const next = current.filter((p) => p.id !== presetId);
    await updateSettings({ customAutomationPresets: next });
    announce('Deleted custom preset');
  }, [announce, settings.customAutomationPresets, updateSettings]);

  const store = {
    project,
    setProject: commit,
    updateProject,
    updateView,
    projects,
    settings,
    loading,
    announcement,
    announce,
    refreshProjects,
    save,
    saveAs,
    openProject,
    newProject,
    deleteProject,
    renameProject,
    duplicateProject,
    undo,
    redo,
    canUndo,
    canRedo,
    addTrack,
    renameTrack,
    duplicateTrack,
    deleteTrack,
    discardTakes,
    setTrackVolume,
    polishVoice,
    setVoiceEq,
    setTrackPan,
    setTrackDelay,
    duplicateTrackLR,
    toggleMute,
    toggleSolo,
    selectTrack,
    selectClip,
    setTrackPitch,
    setVocalState,
    ensureAutoKey,
    setAutoKeyStatusEntry,
    setTrackAutoPitch,
    autoKeyStatus,
    addAutomationRegion,
    updateAutomationRegion,
    deleteAutomationRegion,
    duplicateAutomationRegionOnTrack,
    moveAutomationRegion,
    saveCustomStyle,
    deleteCustomStyle,
    saveAutomationPreset,
    saveCinematicPreset,
    renameAutomationPreset,
    deleteAutomationPreset,
    addClip,
    addRecording,
    updateClip,
    deleteClip,
    removeRecordings,
    splitClip,
    duplicateClip,
    trimClip,
    addHarmony,
    updateHarmony,
    removeHarmony,
    duplicateHarmony,
    importAudioData,
    punchInRecording,
    importWithNewTrack,
    storeVideoOriginal,
    setSelection,
    setZoom,
    updateSettings,
    createWavAsset: async (data: AudioData, name: string) => {
      const blob = audioDataToWavBlob(data);
      const asset = await storeBlob(blob, name, 'processed');
      cacheAudioData(asset.id, data);
      return asset;
    },
  };

  // `project` and `settings` are exposed through LIVE getters.
  //
  // The hook builds a fresh object on every render, but callers routinely keep a
  // reference to it (an onClick closure captured earlier, a component that
  // compares identity, a caller that reads `store.project` after calling two
  // mutations). With plain properties such a reference keeps pointing at the
  // project of the render that created it, so `store.project` reads STALE data
  // even though every mutation succeeded against the ref. That is exactly how
  // "Duplicate" appeared to create nothing and how a copy could seem to land on
  // the wrong track.
  Object.defineProperties(store, {
    project: { get: () => projectRef.current, enumerable: true, configurable: true },
    settings: { get: () => settingsRef.current, enumerable: true, configurable: true },
  });

  return store;
}

export function isQuotaError(error: unknown): boolean {
  const name = (error as { name?: string })?.name ?? '';
  const message = (error as { message?: string })?.message ?? '';
  return name === 'QuotaExceededError' || /quota|storage.*full|NoSpace/i.test(message);
}

export type ProjectStore = ReturnType<typeof useProjectStore>;
