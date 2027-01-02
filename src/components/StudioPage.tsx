import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectStore } from '../store/projectStore';
import { getSharedAudioContext } from '../audio/audioContext';
import { Transport } from './Transport';
import { VoiceEqPanel } from './VoiceEqPanel';
import { Timeline } from './Timeline';
import { studioShortcutFor, isTextEditingTarget, isSpaceControlTarget } from './studioShortcuts';
import { CreateTrackMenu } from './CreateTrackMenu';
import { TrackControls, VocalPanel, HarmonyPanel, RangeEffectsPanel } from './EffectsPanel';
import { AutomationPanel } from './AutomationPanel';
import { RecordPanel } from './RecordPanel';
import { SilencePanel } from './SilencePanel';
import { MergePanel } from './MergePanel';
import { ExportDialog } from './ExportDialog';
import { ArrangeMode } from './ArrangeMode';
import { AccessibleProgress } from './AccessibleProgress';
import { PlaybackEngine, type ScheduledClip } from '../audio/engine';
import { loadAudioData, storeAudioData, cacheAudioData } from '../storage/assets';
import { audioDataToAudioBuffer, decodeAudioFile, extractAudioFromVideo, validateMediaFile } from '../audio/decode';
import { decodeWav } from '../audio/wav';
import { encodeWavBlob } from '../audio/wav';
import { prepareClipData, effectivePitchSemis, harmonyClipFactor } from '../audio/mixdown';
import { needsWidenerDecorrelation, isRegionActive } from '../audio/vocalAutomation';
import { trackFullyLive } from '../audio/realtimeEligibility';
import { sliceAudio } from '../audio/dsp';
import { runDspJob } from '../audio/dspRunner';
import { useDsp } from '../audio/useDsp';
import type { SeparationResult } from '../audio/separation';
import { BackgroundPlaybackMonitor } from '../audio/backgroundMonitor';
import { createJobGate, type JobGate } from '../audio/jobGate';
import type { AudioData, Clip, RangeEffect, Track } from '../types';
import { clamp, formatTime, makeId, projectDuration } from '../types';

export type StudioTab = 'effects' | 'automation' | 'record' | 'silence' | 'merge' | 'arrange';

interface Prepared {
  /**
   * Result of the whole-clip mono test the stereo widener needs. Computed once
   * here because a block-streaming widener cannot decide it per block without
   * disagreeing with the export.
   */
  widenerDecorrelation: boolean;
  key: string;
  buffer: AudioBuffer;
  duration: number;
}

/**
 * Whether this track's committed vocal chain should run live rather than be
 * baked into the clip buffer. See `realtimeEligibility.ts` for why this is
 * all-or-nothing per track.
 */
function usesLiveChain(track: Track): boolean {
  return trackFullyLive(track);
}

function clipKey(track: Track, clip: Clip): string {
  const v = track.vocal;
  const vocalKey = v.enabled
    ? (v.status === 'ready' && v.vocalAssetId
      ? `stems|${v.vocalAssetId}|${v.instrumentalAssetId ?? 'none'}|${v.pitchSemis}|${v.preserveTempo}|${v.vocalVolume}|${v.mixWithAccompaniment}`
      : 'fallback')
    : 'off';
  // A live track's cache key deliberately EXCLUDES its effect settings: the
  // whole point is that moving a slider reaches the running node instead of
  // forcing a re-render. Baking them in would also double-apply them.
  const live = usesLiveChain(track);
  const automationKey = live
    ? 'live'
    : track.automationRegions?.length
      ? JSON.stringify(track.automationRegions)
      : 'no-auto';
  return [
    clip.assetId,
    clip.start,
    effectivePitchSemis(track),
    vocalKey,
    // Pan and echo are baked into the render, so they belong in the key.
    `pan:${track.pan ?? 0}`,
    `delay:${track.delayMs ?? 0}|${track.delayFeedback ?? 0.35}|${track.delayMix ?? 0}`,
    clip.fadeIn,
    clip.fadeOut,
    JSON.stringify(clip.effects),
    clip.sourceStart,
    automationKey,
  ].join('|');
}

export function StudioPage({ store, initialTab = 'effects', onOpenInstruments }: { store: ProjectStore; initialTab?: StudioTab; onOpenInstruments?: () => void }) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab);
  const [selectedAutoRegionId, setSelectedAutoRegionId] = useState<string | null>(null);
  const [prep, setPrep] = useState({ busy: false, progress: 0, message: '' });
  const engineRef = useRef<PlaybackEngine | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const preparedRef = useRef(new Map<string, Prepared>());
  /**
   * The decorrelation verdict per scheduled clip, captured when the clip was
   * prepared. The live update path needs it, and the prepared-cache key is not
   * the clip id, so it is recorded directly rather than searched for.
   */
  const liveDecorrelationRef = useRef(new Map<string, boolean>());
  /**
   * One render job at a time. A second caller (a double Play press, a shortcut
   * during rendering) waits for the running job and then re-checks what is still
   * missing, instead of cancelling it (which surfaced as an "Interrupted" error)
   * or returning silently (which looked like Play did nothing).
   */
  const prepGateRef = useRef<JobGate>(createJobGate());
  const positionRef = useRef(0);
  const fallbackAnnouncedRef = useRef<Set<string>>(new Set());

  const dsp = useDsp();
  const project = store.project;
  const selectedTrack = project.tracks.find((t) => t.id === project.selectedTrackId) ?? project.tracks[0] ?? null;

  const duration = useMemo(() => projectDuration(project, new Map<string, number>()), [project]);
  const durationRef = useRef(duration);
  durationRef.current = duration;

  const getEngine = useCallback(() => {
    if (!engineRef.current) engineRef.current = new PlaybackEngine();
    return engineRef.current;
  }, []);

  const getAudioContext = useCallback((): AudioContext => {
    // The studio plays on the same context as the instrument keyboard, the
    // backing monitor and the decoder. Browsers cap how many a page may hold and
    // suspend the rest, which used to silence a held note as soon as playback
    // started. One context also means one clock for every scheduled sound.
    audioCtxRef.current = getSharedAudioContext();
    return audioCtxRef.current;
  }, []);

  useEffect(() => {
    getEngine().setVolume(store.settings.masterVolume);
  }, [getEngine, store.settings.masterVolume]);

  // Project changed: stop playback, drop cached renders, reset the cursor.
  const projectId = project.id;
  useEffect(() => {
    getEngine().stop();
    setPlaying(false);
    setPaused(false);
    setPosition(0);
    positionRef.current = 0;
    preparedRef.current.clear();
    fallbackAnnouncedRef.current.clear();
  }, [projectId, getEngine]);

  useEffect(() => () => {
    duckReleaseRef.current?.();
    duckReleaseRef.current = null;
    // The shared app context is not ours to close: the instrument keyboard and
    // the backing monitor may still be sounding through it.
    void getEngine().dispose().catch(() => undefined);
    audioCtxRef.current = null;
  }, [getEngine]);

  const toScheduledClip = useCallback((track: Track, clip: Clip, prepared: Prepared): ScheduledClip => {
    const playable = Math.max(0, Math.min(clip.duration, prepared.duration - clip.sourceStart));
    const liveRegion = usesLiveChain(track)
      ? (track.automationRegions ?? []).find((r) => isRegionActive(r) && r.scope === 'whole-track')
      : undefined;
    return {
      id: clip.id,
      buffer: prepared.buffer,
      start: clip.start,
      sourceStart: clip.sourceStart,
      duration: playable,
      gain: track.volume * clip.gain * harmonyClipFactor(track, clip, project.harmonies),
      // Only the effects are live; gain stays where it was, so nothing is
      // amplified twice.
      live: liveRegion
        ? {
            effects: liveRegion.effects,
            decorrelate: prepared.widenerDecorrelation,
            key: clip.id,
          }
        : undefined,
    };
  }, [project.harmonies]);

  /** Render every audible clip through its committed chain (worker, cached), then schedule. */
  const ensurePrepared = useCallback(async (): Promise<ScheduledClip[]> => {
    const audible = (t: Track) => !t.muted && (project.tracks.some((s) => s.solo) ? t.solo : true);
    const collect = () => {
      const wanted: Array<{ track: Track; clip: Clip; key: string }> = [];
      for (const track of project.tracks) {
        if (!audible(track)) continue;
        for (const clip of track.clips) wanted.push({ track, clip, key: clipKey(track, clip) });
      }
      return wanted;
    };
    let wanted = collect();
    // Loop until nothing audible is missing. Joining an in-flight job and then
    // re-checking means no caller ever schedules a clip that is not rendered.
    for (;;) {
      const todo = wanted.filter((w) => preparedRef.current.get(w.key)?.key !== w.key);
      if (!todo.length) break;
      // While another render runs, `run` waits for it and does not start this
      // job; the re-collect below then sees what that render produced.
      await prepGateRef.current.run(async () => {
        setPrep({ busy: true, progress: 0, message: 'Preparing audio' });
        try {
          for (let i = 0; i < todo.length; i++) {
            const { track, clip, key } = todo[i];
            if (track.vocal.enabled && !(track.vocal.status === 'ready' && track.vocal.vocalAssetId)
              && !fallbackAnnouncedRef.current.has(track.id)) {
              fallbackAnnouncedRef.current.add(track.id);
              store.announce(`${track.name}: vocal processing is ON but no stems exist — pitch is applied to the whole track. Run vocal separation for stem-only processing.`);
            }
            setPrep({ busy: true, progress: i / todo.length, message: `Rendering ${clip.name}` });
            const live = usesLiveChain(track);
            const data = await prepareClipData(track, clip, {
              bakeAutomation: !live,
              onProgress: (p, m) => {
                setPrep({ busy: true, progress: (i + p) / todo.length, message: `${m} — ${clip.name}` });
              },
            });
            const buffer = await audioDataToAudioBuffer(getAudioContext(), data);
            // The widener's mono/stereo decision is made once over the whole
            // clip, exactly as `applyStereoWidener` does, and handed to the live
            // chain. A per-block decision would widen a centred vocal live but
            // not in the export.
            const widenerDecorrelation = needsWidenerDecorrelation(
              data.channels[0],
              data.channels[1] ?? data.channels[0],
              data.length,
            );
            preparedRef.current.set(key, { key, buffer, duration: buffer.duration, widenerDecorrelation });
            liveDecorrelationRef.current.set(clip.id, widenerDecorrelation);
          }
        } finally {
          setPrep({ busy: false, progress: 0, message: '' });
        }
      });
      wanted = collect();
    }
    return wanted.map((w) => toScheduledClip(w.track, w.clip, preparedRef.current.get(w.key)!));
  }, [getAudioContext, project, store, toScheduledClip]);

  /**
   * Pushes vocal-effect edits into the running chain, so a slider is audible
   * during playback with no re-render and no restart (requirement 4).
   *
   * Only clips already running through the live chain are touched; anything
   * baked keeps its old behaviour, where the edit lands on the next playback.
   * This effect is deliberately silent: it announces nothing and touches no
   * state that TalkBack reads, because it runs on every slider tick.
   */
  /**
   * The mixer's volume/mute/solo must be audible DURING playback — including a
   * true 0%, which used to do nothing until the next play (the "I cannot
   * decrease volume" bug). Gains are recomputed exactly as `toScheduledClip`
   * bakes them, so the running mix always matches what the next play would do.
   */
  useEffect(() => {
    const engine = getEngine();
    if (!playing) return;
    const anySolo = project.tracks.some((t) => t.solo);
    for (const track of project.tracks) {
      const audible = !track.muted && (anySolo ? track.solo : true);
      for (const clip of track.clips) {
        const gain = audible ? track.volume * clip.gain * harmonyClipFactor(track, clip, project.harmonies) : 0;
        engine.updateClipGain(clip.id, gain);
      }
    }
  }, [getEngine, playing, project.tracks, project.harmonies]);

  useEffect(() => {
    const engine = getEngine();
    if (!playing) return;
    const liveKeys = new Set(engine.liveClipKeys());
    if (liveKeys.size === 0) return;
    for (const track of project.tracks) {
      const region = (track.automationRegions ?? []).find((r) => isRegionActive(r) && r.scope === 'whole-track');
      if (!region) continue;
      for (const clip of track.clips) {
        if (!liveKeys.has(clip.id)) continue;
        engine.updateLiveEffects(
          clip.id,
          region.effects,
          liveDecorrelationRef.current.get(clip.id) ?? false,
        );
      }
    }
  }, [getEngine, playing, project.tracks]);

  // Preview/export audio-focus guard: ducking callbacks stay off for the
  // whole time sound is playing (and are released on stop/ended/unmount).
  const duckReleaseRef = useRef<null | (() => void)>(null);
  const holdAudioFocus = () => {
    if (!duckReleaseRef.current) duckReleaseRef.current = BackgroundPlaybackMonitor.suspendAutoDucking();
  };
  const releaseAudioFocus = () => {
    duckReleaseRef.current?.();
    duckReleaseRef.current = null;
  };

  const startPlayback = useCallback(async (from: number, stopAt?: number) => {
    setError('');
    try {
      const clips = await ensurePrepared();
      const totalDur = Math.max(0, durationRef.current);
      const d = stopAt !== undefined ? clamp(stopAt, from, totalDur) : totalDur;
      if (!clips.length) {
        setError('No audible audio to play. Import or record audio first.');
        return;
      }
      const engine = getEngine();
      holdAudioFocus();
      // Playback may have been stopped, or superseded by a newer play, while
      // clips were rendering; only report "playing" if this call is the one playing.
      await engine.play(clips, from, d, {
        onPosition: (p) => {
          positionRef.current = p;
          setPosition(p);
        },
        onEnded: () => {
          releaseAudioFocus();
          setPlaying(false);
          setPaused(false);
          positionRef.current = d;
          setPosition(d);
          store.announce('Playback finished');
        },
      });
      if (engine.isPlaying()) {
        setPlaying(true);
        setPaused(false);
      }
    } catch (e) {
      releaseAudioFocus();
      setError((e as Error).message);
      setPlaying(false);
      setPaused(false);
    }
  }, [ensurePrepared, getEngine, store]);

  const handlePlay = useCallback(async () => {
    const engine = getEngine();
    if (engine.isPaused()) {
      await engine.resume();
      setPlaying(true);
      setPaused(false);
      store.announce('Resumed');
      return;
    }
    await startPlayback(positionRef.current);
  }, [getEngine, startPlayback, store]);

  const handlePause = useCallback(() => {
    const p = getEngine().pause();
    positionRef.current = p;
    setPosition(p);
    setPlaying(false);
    setPaused(true);
    store.announce(`Paused at ${formatTime(p)}`);
  }, [getEngine, store]);

  const handleStop = useCallback(() => {
    releaseAudioFocus();
    getEngine().stop();
    positionRef.current = 0;
    setPosition(0);
    setPlaying(false);
    setPaused(false);
    store.announce('Stopped');
  }, [getEngine, store]);

  // Keyboard shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo, Space
  // plays or pauses. The rules live in studioShortcuts.ts. A take in progress and
  // audio being prepared block them, so nothing changes under the user.
  const takeActiveRef = useRef(false);
  const shortcutStateRef = useRef({ busy: false, undo: store.undo, redo: store.redo });
  shortcutStateRef.current = { busy: prep.busy || dsp.busy, undo: store.undo, redo: store.redo };
  const playPauseRef = useRef({ play: handlePlay, pause: handlePause, isPlaying: (): boolean => false });
  playPauseRef.current = { play: handlePlay, pause: handlePause, isPlaying: () => getEngine().isPlaying() };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const action = studioShortcutFor(
        { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, repeat: e.repeat },
        {
          editingText: isTextEditingTarget(target),
          focusedControl: e.key === ' ' && isSpaceControlTarget(target),
          blocked: takeActiveRef.current || shortcutStateRef.current.busy,
        },
      );
      if (!action) return;
      e.preventDefault();
      if (action === 'undo') shortcutStateRef.current.undo();
      else if (action === 'redo') shortcutStateRef.current.redo();
      else if (playPauseRef.current.isPlaying()) playPauseRef.current.pause();
      else void playPauseRef.current.play();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  /** Recording takes over the transport: stop playback first so no second copy plays. */
  const handleBeforeRecording = useCallback(() => {
    const engine = getEngine();
    if (engine.isPlaying() || engine.isPaused()) {
      const p = engine.pause();
      positionRef.current = p;
      setPosition(p);
      setPlaying(false);
      setPaused(true);
    }
  }, [getEngine]);

  const handleSeek = useCallback(async (t: number) => {
    const target = clamp(t, 0, durationRef.current);
    positionRef.current = target;
    setPosition(target);
    const engine = getEngine();
    if (engine.isPlaying() || engine.isPaused()) await engine.seek(target);
  }, [getEngine]);

  const handleSkip = useCallback(async (delta: number) => {
    const engine = getEngine();
    let target: number;
    if (engine.isPlaying() || engine.isPaused()) {
      target = await engine.skip(delta, store.settings.skipSeconds);
    } else {
      target = clamp(positionRef.current + delta, 0, durationRef.current);
    }
    positionRef.current = target;
    setPosition(target);
  }, [getEngine, store.settings.skipSeconds]);

  const handleRestart = useCallback(async () => {
    positionRef.current = 0;
    setPosition(0);
    const engine = getEngine();
    if (engine.isPlaying() || engine.isPaused()) await engine.seek(0);
    else await startPlayback(0);
  }, [getEngine, startPlayback]);

  /** Play a single rendered buffer (previews never touch the prepared cache). */
  const playPreview = useCallback(async (label: string, data: AudioData) => {
    try {
      const buffer = await audioDataToAudioBuffer(getAudioContext(), data);
      const engine = getEngine();
      holdAudioFocus();
      await engine.play(
        [{ id: makeId('preview'), buffer, start: 0, sourceStart: 0, duration: buffer.duration, gain: 1 }],
        0,
        buffer.duration,
        {
          onPosition: (p) => { positionRef.current = p; setPosition(p); },
          onEnded: () => { releaseAudioFocus(); setPlaying(false); setPaused(false); },
        },
      );
      setPlaying(true);
      setPaused(false);
      store.announce(`Preview: ${label}`);
    } catch (e) {
      releaseAudioFocus();
      setError((e as Error).message);
    }
  }, [getAudioContext, getEngine, store]);

  const handlePreview = useCallback(async (kind: 'original' | 'vocal' | 'processed') => {
    if (!selectedTrack?.clips.length) { setError('Select a track with audio to preview'); return; }
    setError('');
    try {
      if (kind === 'original') {
        const data = await loadAudioData(selectedTrack.clips[0].assetId);
        await playPreview('original', data);
      } else if (kind === 'vocal') {
        if (!selectedTrack.vocal.vocalAssetId) throw new Error('No vocal stem available yet');
        const data = await loadAudioData(selectedTrack.vocal.vocalAssetId);
        await playPreview('isolated vocal stem', data);
      } else {
        const v = selectedTrack.vocal;
        const original = await loadAudioData(selectedTrack.clips[0].assetId);
        const vocal = v.vocalAssetId ? await loadAudioData(v.vocalAssetId) : null;
        const instrumental = v.instrumentalAssetId ? await loadAudioData(v.instrumentalAssetId) : null;
        if (!v.enabled || !vocal) throw new Error('Turn on Human Voice Processing and run separation first');
        const result = await runDspJob({
          kind: 'voiceOnly',
          original,
          vocal,
          instrumental,
          options: {
            enabled: true,
            semitones: v.pitchSemis,
            preserveTempo: v.preserveTempo,
            vocalVolume: v.vocalVolume,
            mixWithAccompaniment: v.mixWithAccompaniment,
          },
        });
        if (!result.data) throw new Error('Vocal processing produced no audio');
        await playPreview('processed vocals with accompaniment', result.data);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, [playPreview, selectedTrack]);

  /** Preview a whole track, optionally with a temporary pitch (before committing it). */
  const previewTrack = useCallback(async (track: Track, semisOverride?: number, centsOverride?: number) => {
    setError('');
    if (!track.clips.length) { setError(`${track.name} has no audio to preview`); return; }
    try {
      let simulated: Track;
      if (semisOverride === undefined) {
        simulated = track;
      } else if (track.vocal.enabled && track.vocal.status === 'ready' && track.vocal.vocalAssetId) {
        // When preserving human voice, preview should shift HUMAN voice, not master (fixes 12th sounding like master)
        simulated = { ...track, vocal: { ...track.vocal, pitchSemis: semisOverride } };
      } else {
        simulated = { ...track, pitchSemis: semisOverride, pitchFineCents: centsOverride ?? 0 };
      }
      const rendered: ScheduledClip[] = [];
      for (let i = 0; i < track.clips.length; i++) {
        const clip = track.clips[i];
        const data = await prepareClipData(simulated, clip, {
          onProgress: (p, m) => setPrep({ busy: true, progress: (i + p) / track.clips.length, message: `Preview: ${m}` }),
        });
        const buffer = await audioDataToAudioBuffer(getAudioContext(), data);
        const playable = Math.max(0, Math.min(clip.duration, buffer.duration - clip.sourceStart));
        rendered.push({ id: clip.id, buffer, start: clip.start, sourceStart: clip.sourceStart, duration: playable, gain: track.volume * clip.gain });
      }
      const end = Math.max(...rendered.map((c) => c.start + c.duration));
      const engine = getEngine();
      await engine.play(rendered, 0, end, {
        onPosition: (p) => { positionRef.current = p; setPosition(p); },
        onEnded: () => { setPlaying(false); setPaused(false); },
      });
      setPrep({ busy: false, progress: 0, message: '' });
      setPlaying(true);
      setPaused(false);
      const centsLabel = centsOverride ? ` ${centsOverride > 0 ? '+' : ''}${centsOverride} cents` : '';
      store.announce(semisOverride === undefined ? `Preview: ${track.name}` : `Preview: ${track.name} at ${semisOverride >= 0 ? '+' : ''}${semisOverride} semitones${centsLabel} (not applied yet)`);
    } catch (e) {
      setPrep({ busy: false, progress: 0, message: '' });
      setError((e as Error).message);
    }
  }, [getAudioContext, getEngine, store]);

  const handleTrackPitch = useCallback((trackId: string, semitones: number, cents = 0) => {
    const track = project.tracks.find((t) => t.id === trackId);
    // When Human Voice Preserving is ON and stems are ready, Track pitch should control HUMAN voice only
    // so shifting to 12th actually shifts your voice, not the master mix (fixes "sounds like master")
    if (track?.vocal.enabled && track.vocal.status === 'ready' && track.vocal.vocalAssetId) {
      store.setVocalState(trackId, { pitchSemis: semitones });
      store.announce(`${track.name} human voice pitch applied: ${semitones >= 0 ? '+' : ''}${semitones} semitones${cents ? `, ${cents} cents` : ''} (vocal only)`);
    } else {
      store.setTrackPitch(trackId, semitones, cents);
      store.announce(`${(track ?? {}).name ?? 'Track'} pitch applied: ${semitones >= 0 ? '+' : ''}${semitones} semitones${cents ? `, ${cents} cents` : ''}`);
    }
  }, [project.tracks, store]);

  const handleSeparate = useCallback(async () => {
    if (!selectedTrack || !selectedTrack.clips.length) { setError('Select a track with audio to separate'); return; }
    setError('');
    // Choose the clip to separate: selected clip if set, otherwise the longest/most recent recording (fixes duplicate issue)
    let targetClip = selectedTrack.clips[0];
    if (selectedTrack.clips.length > 1) {
      const selected = selectedTrack.clips.find(c => c.id === store.project.selectedClipId);
      if (selected) targetClip = selected;
      else {
        // Pick the longest clip (usually the real 1:07 recording, not the 042 duplicate)
        targetClip = [...selectedTrack.clips].sort((a, b) => b.duration - a.duration)[0];
      }
    }
    // Pre-validate — server now pads <1s to 1.2s, so we ALWAYS try real server (no local shortcut)
    let checkedDur = 0;
    try {
      const checkData = await loadAudioData(targetClip.assetId);
      checkedDur = checkData.length / checkData.sampleRate;
      const hasAudio = checkData.channels.some(ch => ch.some(v => Math.abs(v) > 0.008));
      if (!hasAudio) {
        throw new Error('No audio detected in this clip (silence) — please record again with microphone enabled and speak clearly near the mic.');
      }
    } catch (e) {
      if ((e as Error).message.includes('No audio')) {
        store.setVocalState(selectedTrack.id, { status: 'failed', error: (e as Error).message });
        setError((e as Error).message);
        return;
      }
      // For other errors, continue - will try separation anyway
    }
    store.setVocalState(selectedTrack.id, { status: 'processing', error: undefined, warning: undefined });
    const clip = targetClip;
    const trackId = selectedTrack.id;
    const trackName = selectedTrack.name;
    try {
      // Definite assignment: every path below (server, Cancel, or fallback)
      // fills these through `separateOnDevice` or the server branch before use.
      let vocal!: AudioData;
      let instrumental!: AudioData;
      let meta!: { quality: number; method: 'local-approximate' | 'demucs-server'; message: string; warning?: string };
      const apiUrl = store.settings.separationApiUrl.trim();
      // The free-tier separation service sleeps after ~15 minutes and takes
      // 30–90 s to cold-start. The old three quick probes (~30 s total) always
      // gave up before the service was awake, which is why runs ended in
      // "failed" with "Waking the separation service". Poll patiently for up
      // to two minutes, then fall back to on-device separation rather than
      // failing the user's take over a sleeping server.
      const wakeAndRetry = async (base: string): Promise<boolean> => {
        const startedAt = Date.now();
        let attempt = 0;
        while (Date.now() - startedAt < 120_000) {
          attempt += 1;
          try {
            const h = await fetch(`${base}/health`, { signal: AbortSignal.timeout(8000) });
            if (h.ok) return true;
          } catch {}
          const waitedSec = Math.round((Date.now() - startedAt) / 1000);
          store.setVocalState(trackId, {
            status: 'processing',
            warning: `Waking the separation service… still starting (${waitedSec}s). The first run can take up to a minute — this is normal, please wait.`,
          });
          await new Promise((r) => setTimeout(r, Math.min(12_000, 3_000 + attempt * 1_500)));
        }
        return false;
      };
      // On-device separation — always available and honestly labelled. Used when
      // the user keeps everything on the device and whenever the service is
      // asleep, unreachable or errored.
      const separateOnDevice = async (warning?: string) => {
        const data = await loadAudioData(clip.assetId);
        const outcome = await dsp.run({ kind: 'separate', data });
        const separation = (outcome.result ?? outcome.data) as SeparationResult | undefined;
        if (!separation || !separation.vocal) throw new Error('Vocal separation produced no stems');
        vocal = separation.vocal;
        instrumental = separation.instrumental;
        meta = { quality: separation.quality, method: 'local-approximate', message: separation.message, warning: warning ?? separation.warning };
      };
      if (apiUrl) {
        const base = apiUrl.replace(/\/$/, '');
        // Ask to upload to server BEFORE processing - user clicks OK to use real server
        // No host, port, endpoint or status page is shown to the user: the
        // service is an implementation detail. The confirmation only says what
        // will happen to their audio.
        const serverOk = window.confirm(
          `Upload this clip for vocal separation?\n\n` +
          `Clip: ${checkedDur.toFixed(1)}s (${trackName})\n\n` +
          `OK = upload and separate (best quality)\n` +
          `Cancel = keep everything on this device (lower quality)\n\n` +
          `The service can take up to a minute to wake up the first time.`
        );
        if (!serverOk) {
          // The dialog promises Cancel keeps everything on this device — so do
          // exactly that instead of aborting with an error.
          await separateOnDevice('Kept on this device as you chose — on-device separation (lower quality). Click Run and OK for the best quality.');
        } else {
          const data = await loadAudioData(clip.assetId);
          const blob = encodeWavBlob(data, { bitDepth: 16, channels: data.channels.length >= 2 ? 2 : 1 });
          const form = new FormData();
          form.append('file', blob, 'track.wav');
          let response: Response | null = null;
          let lastErr: unknown = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              store.setVocalState(trackId, { status: 'processing', warning: `Uploading ${checkedDur.toFixed(1)}s for separation…` });
              response = await fetch(`${base}/separate`, { method: 'POST', body: form, signal: AbortSignal.timeout(300_000) });
              break;
            } catch (e) {
              lastErr = e;
              console.warn(`Separation service attempt ${attempt + 1} failed, waking:`, e);
              if (attempt === 0) {
                const woke = await wakeAndRetry(base);
                if (!woke) break; // no point re-posting to a service still asleep
              }
            }
          }
          if (response && response.ok) {
            const result = (await response.json()) as { vocalUrl?: string; instrumentalUrl?: string; quality?: number; message?: string };
            if (!result.vocalUrl || !result.instrumentalUrl) throw new Error('Separation server did not return vocal and accompaniment stems');
            const fetchStem = async (rawUrl: string): Promise<AudioData> => {
              const stemResponse = await fetch(new URL(rawUrl, base).href);
              if (!stemResponse.ok) throw new Error(`Could not download stem: ${stemResponse.status}`);
              const buffer = await stemResponse.arrayBuffer();
              try {
                return decodeWav(buffer);
              } catch {
                const ctx = new AudioContext();
                try {
                  const decoded = await ctx.decodeAudioData(buffer.slice(0));
                  return {
                    channels: Array.from({ length: decoded.numberOfChannels }, (_, c) => new Float32Array(decoded.getChannelData(c))),
                    sampleRate: decoded.sampleRate,
                    length: decoded.length,
                  };
                } finally {
                  if (ctx.state !== 'closed') await ctx.close();
                }
              }
            };
            [vocal, instrumental] = await Promise.all([fetchStem(result.vocalUrl), fetchStem(result.instrumentalUrl)]);
            meta = { quality: result.quality ?? 0.9, method: 'demucs-server', message: 'Separation completed by Demucs server', warning: undefined };
          } else {
            // The service is asleep, unreachable or errored. Never fail the take
            // over a sleeping server — separate on-device and say so honestly.
            const reason = response
              ? `the service replied with an error (${response.status})`
              : 'the service did not wake up in time';
            console.warn('Separation service unavailable, using on-device separation:', lastErr ?? reason);
            await separateOnDevice(`The online service is asleep or busy (${reason}), so this is the on-device separation (lower quality). Run again later for the best quality.`);
          }
        }
      } else {
        await separateOnDevice();
      }
      const vocalAsset = await storeAudioData(vocal, `${trackName} vocals`, 'processed');
      const instAsset = await storeAudioData(instrumental, `${trackName} instrumental`, 'processed');
      cacheAudioData(vocalAsset.id, vocal);
      cacheAudioData(instAsset.id, instrumental);
      // Real human: when Demucs server succeeds, auto-enable preserve so pitch sounds human not chipmunk
      store.setVocalState(trackId, {
        status: 'ready',
        method: meta.method,
        vocalAssetId: vocalAsset.id,
        instrumentalAssetId: instAsset.id,
        separatedFromAssetId: clip.assetId,
        quality: meta.quality,
        qualityMessage: meta.message,
        warning: meta.warning,
        error: undefined,
        // Every successful separation enables the human-voice path, so Track
        // pitch shifts the voice stem only with formant preservation — the
        // user's "pitch my own voice naturally", not a chipmunk master mix.
        enabled: true,
        preserveTempo: true,
      });
      store.announce(`Vocal separation ready (${Math.round(meta.quality * 100)}% confidence) — real human preserved`);
    } catch (e) {
      store.setVocalState(trackId, { status: 'failed', error: (e as Error).message });
      setError((e as Error).message);
    }
  }, [selectedTrack, store, dsp]);

  const handleHarmony = useCallback(async (sourceId: string, targetId: string, semitones: number, vocalsOnly: boolean) => {
    setError('');
    const source = project.tracks.find((t) => t.id === sourceId);
    if (!source || !source.clips.length) { setError('Source track has no audio'); return; }
    // Derive the harmony from the clip the user actually selected on the source
    // track (falling back to its first clip). Pitching the whole asset and
    // dropping it at clips[0] shifted the layer off any other/trimmed clip.
    const sourceClip = (project.selectedClipId
      ? source.clips.find((c) => c.id === project.selectedClipId)
      : undefined) ?? source.clips[0];
    try {
      let data = await loadAudioData(sourceClip.assetId);
      if (vocalsOnly) {
        if (!source.vocal.vocalAssetId) throw new Error('No isolated vocals on the source track — run vocal separation first, or turn off “vocals only”');
        data = await loadAudioData(source.vocal.vocalAssetId);
      }
      // Trimmed clips must keep their own source range: the harmony is processed
      // audio only, it can never move the dry lead or the clip position.
      const available = data.length / data.sampleRate;
      if (sourceClip.sourceStart > 0 || sourceClip.duration < available - 1e-6) {
        data = sliceAudio(
          data,
          sourceClip.sourceStart,
          Math.min(available, sourceClip.sourceStart + sourceClip.duration),
        );
      }
      const outcome = await dsp.run({ kind: 'pitch', data, semitones });
      if (!outcome.data) throw new Error('Harmony rendering produced no audio');
      await store.addHarmony(sourceId, targetId, semitones, outcome.data, sourceClip.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [dsp, project.selectedClipId, project.tracks, store]);

  const findClip = useCallback((clipId: string): { track: Track; clip: Clip } | null => {
    for (const track of project.tracks) {
      const clip = track.clips.find((c) => c.id === clipId);
      if (clip) return { track, clip };
    }
    return null;
  }, [project.tracks]);

  const handleHarmonyPreview = useCallback(async (harmonyId: string) => {
    const layer = project.harmonies.find((h) => h.id === harmonyId);
    if (!layer?.clipId) { setError('Harmony layer has no audio'); return; }
    const found = findClip(layer.clipId);
    if (!found) { setError('Harmony clip not found'); return; }
    setError('');
    try {
      const prepared = preparedRef.current.get(clipKey(found.track, found.clip));
      let buffer: AudioBuffer;
      if (prepared) {
        buffer = prepared.buffer;
      } else {
        const data = await prepareClipData(found.track, found.clip);
        buffer = await audioDataToAudioBuffer(getAudioContext(), data);
      }
      const playable = Math.max(0, Math.min(found.clip.duration, buffer.duration - found.clip.sourceStart));
      const engine = getEngine();
      await engine.play(
        [{ id: found.clip.id, buffer, start: 0, sourceStart: found.clip.sourceStart, duration: playable, gain: 1 }],
        0,
        playable,
        { onEnded: () => { setPlaying(false); setPaused(false); } },
      );
      setPlaying(true);
      setPaused(false);
      store.announce(`Preview: ${layer.name}`);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [findClip, getAudioContext, getEngine, project.harmonies, store]);

  // Range effects — validate against the actual clip, preview before applying.
  const rangeTargetClip = useCallback((): { track: Track; clip: Clip } | null => {
    if (project.selectedClipId) {
      const found = findClip(project.selectedClipId);
      if (found) return found;
    }
    const track = selectedTrack ?? project.tracks[0];
    if (track?.clips.length) return { track, clip: track.clips[0] };
    return null;
  }, [findClip, project.selectedClipId, project.tracks, selectedTrack]);

  const rangeClipDuration = useCallback(async (): Promise<number> => {
    const target = rangeTargetClip();
    if (!target) return 0;
    try {
      const data = await loadAudioData(target.clip.assetId);
      return data.length / data.sampleRate;
    } catch {
      return target.clip.duration;
    }
  }, [rangeTargetClip]);

  const runRangeEffect = useCallback(async (effect: RangeEffect, apply: boolean): Promise<void> => {
    setError('');
    const target = rangeTargetClip();
    if (!target) throw new Error('No clip to apply the effect to — import audio first');
    const data = await loadAudioData(target.clip.assetId);
    const clipSeconds = data.length / data.sampleRate;
    if (effect.start >= effect.end) throw new Error('Start time must be earlier than end time');
    if (effect.start < 0 || effect.end > clipSeconds + 0.001) throw new Error(`Selection must be inside this clip (0 to ${formatTime(clipSeconds)})`);
    const outcome = await dsp.run({ kind: 'range', data, effect });
    if (!outcome.data) throw new Error('Effect produced no audio');
    if (!apply) {
      await playPreview(`${effect.type} on selected range (preview, not applied)`, outcome.data);
      return;
    }
    const asset = await storeAudioData(outcome.data, `${target.clip.name} (${effect.type})`, 'processed');
    cacheAudioData(asset.id, outcome.data);
    store.updateProject((p) => {
      for (const t of p.tracks) {
        const c = t.clips.find((x) => x.id === target.clip.id);
        if (c) {
          c.assetId = asset.id;
          c.duration = outcome.data!.length / outcome.data!.sampleRate;
          break;
        }
      }
      return p;
    });
    store.announce(`${effect.type} applied to ${formatTime(effect.start)}–${formatTime(effect.end)}; original kept for undo`);
  }, [dsp, playPreview, rangeTargetClip, store]);

  const handleRangePreview = useCallback(async (effect: RangeEffect) => {
    try {
      await runRangeEffect(effect, false);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [runRangeEffect]);

  const handleRangeApply = useCallback(async (effect: RangeEffect) => {
    try {
      await runRangeEffect(effect, true);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [runRangeEffect]);

  const handleCreateVoiceTrack = useCallback(() => {
    setError('');
    // The store numbers voice tracks independently of imports/instruments and
    // auto-selects the new track; announce the result exactly once.
    const trackId = store.addTrack(undefined, { silent: true });
    store.selectTrack(trackId);
    setActiveTab('record');
    const created = store.project.tracks.find((t) => t.id === trackId);
    store.announce(`Created dry ${created?.name ?? 'voice'} track (Auto-Pitch and voice effects OFF)`);
  }, [store]);

  const handleImportTrackFile = useCallback(async (file: File) => {
    setError('');
    try {
      const isVideo = file.type.startsWith('video/');
      const check = validateMediaFile(file, isVideo ? 'video' : 'audio', store.settings.maxFileSizeMB);
      if (check) throw new Error(check);
      setPrep({ busy: true, progress: 0.05, message: `Importing ${file.name}` });
      const data = isVideo
        ? await extractAudioFromVideo(file, (p, m) => setPrep({ busy: true, progress: p, message: m }))
        : await decodeAudioFile(file, (p) => setPrep({ busy: true, progress: p, message: `Decoding ${file.name}` }));
      const baseName = file.name.replace(/\.[^.]+$/, '') || file.name;
      // Imported audio never takes a Voice number; the store keeps the filename
      // and only appends a suffix if that name is already used.
      const trackId = store.addTrack(baseName);
      if (isVideo) {
        await store.storeVideoOriginal(file).catch(() => undefined);
      }
      await store.importAudioData(data, file.name, trackId, 0);
      store.selectTrack(trackId);
      const createdName = store.project.tracks.find((t) => t.id === trackId)?.name ?? baseName;
      store.announce(`Imported ${file.name} onto new track ${createdName}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPrep({ busy: false, progress: 0, message: '' });
    }
  }, [store]);

  return (
    <div className="studio">
      <header className="studio-header">
        <h1>Multitrack Studio</h1>
        <div className="row wrap">
          <CreateTrackMenu
            disabled={prep.busy || dsp.busy}
            onVoiceRecording={handleCreateVoiceTrack}
            onImportFile={(file) => void handleImportTrackFile(file)}
            onInstrument={() => onOpenInstruments?.()}
          />
          <button type="button" className="btn" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!store.canUndo || dsp.busy} onClick={store.undo}>Undo</button>
          <button type="button" className="btn" aria-label="Redo" title="Redo (Ctrl+Shift+Z or Ctrl+Y)" disabled={!store.canRedo || dsp.busy} onClick={store.redo}>Redo</button>
          <button type="button" className="btn" aria-label="Save project" onClick={() => store.save().catch(() => undefined)}>Save project</button>
          <button type="button" className="btn btn-primary" aria-label="Export audio" onClick={() => setShowExport(true)}>Export</button>
          <span className="hint" aria-live="off">{formatTime(position)} / {formatTime(duration)}</span>
        </div>
      </header>

      <Transport
        position={position} duration={duration} playing={playing} paused={paused} skipSeconds={store.settings.skipSeconds}
        onPlay={handlePlay} onPause={handlePause} onStop={handleStop}
        onSkipBack={() => handleSkip(-store.settings.skipSeconds)} onSkipForward={() => handleSkip(store.settings.skipSeconds)}
        onSeek={handleSeek} onRestart={handleRestart}
      />

      {prep.busy && <AccessibleProgress progress={prep.progress} message={prep.message} />}

      {dsp.busy && <AccessibleProgress progress={dsp.progress} message={dsp.message} />}

      {error && <div className="error" role="alert">{error}</div>}

      <div className="studio-layout">
        <div className="studio-main">
          <Timeline
            project={project} position={position} duration={duration}
            onSeek={handleSeek}
            onSelectTrack={store.selectTrack}
            onSelectClip={store.selectClip}
            onSelectAutomationRegion={(trackId, regionId) => {
              store.selectTrack(trackId);
              setSelectedAutoRegionId(regionId);
              setActiveTab('automation');
            }}
            onSelection={store.setSelection}
            onSelectionEnd={(sel) => store.announce(sel ? `Selected ${formatTime(sel.start)} to ${formatTime(sel.end)}` : 'Selection cleared')}
            onMoveClip={(id, start) => store.updateClip(id, { start: Math.max(0, start) })}
            onTrimClip={(id, start, dur) => store.trimClip(id, start, dur)}
            onSplitClip={(id, at) => store.splitClip(id, at)}
            onDeleteClip={store.deleteClip}
            onDuplicateClip={store.duplicateClip}
          />
          <div className="zoom-row">
            <button type="button" className="btn btn-xs" aria-label="Zoom timeline in" onClick={() => store.setZoom(project.zoom * 1.25)}>Zoom in</button>
            <button type="button" className="btn btn-xs" aria-label="Zoom timeline out" onClick={() => store.setZoom(project.zoom / 1.25)}>Zoom out</button>
            <span className="hint">Shift+drag on the ruler (or timeline) to select a range</span>
          </div>
        </div>

        <aside className="studio-side" aria-label="Editing panels">
          <div className="tabs" role="tablist" aria-label="Studio panels">
            {(['effects', 'automation', 'record', 'silence', 'merge', 'arrange'] as const).map((tab) => (
              <button key={tab} type="button" role="tab" aria-selected={activeTab === tab} className={`tab ${activeTab === tab ? 'active' : ''}`} onClick={() => setActiveTab(tab)}>{tab === 'automation' ? 'Vocal Automation' : tab === 'arrange' ? 'Arrange' : tab}</button>
            ))}
          </div>

          {activeTab === 'effects' && (
            <>
              {selectedTrack && (
                <>
                  <TrackControls
                    track={selectedTrack}
                    busy={prep.busy || dsp.busy}
                    onPitch={(s, c) => handleTrackPitch(selectedTrack.id, s, c)}
                    onPreviewPitch={(s, c) => previewTrack(selectedTrack, s, c)}
                    onPreviewOriginal={() => previewTrack(selectedTrack)}
                    onVolume={(v) => store.setTrackVolume(selectedTrack.id, v)}
                    onPan={(v) => store.setTrackPan(selectedTrack.id, v)}
                    onDelay={(d) => store.setTrackDelay(selectedTrack.id, d)}
                    onMute={() => store.toggleMute(selectedTrack.id)}
                    onSolo={() => store.toggleSolo(selectedTrack.id)}
                    onRename={(n) => store.renameTrack(selectedTrack.id, n)}
                    onDuplicate={() => store.duplicateTrack(selectedTrack.id)}
                    onDuplicateLR={() => store.duplicateTrackLR(selectedTrack.id)}
                    onDelete={() => store.deleteTrack(selectedTrack.id)}
                    onPolish={() => store.polishVoice(selectedTrack.id)}
                  />
                  <VoiceEqPanel
                    track={selectedTrack}
                    onChange={(gains) => store.setVoiceEq(selectedTrack.id, gains)}
                    onReset={() => store.setVoiceEq(selectedTrack.id, { eqLow: 0, eqMid: 0, eqHigh: 0 })}
                  />
                  <VocalPanel
                    track={selectedTrack}
                    onToggle={(v) => store.setVocalState(selectedTrack.id, { enabled: v })}
                    onPitch={(s) => store.setVocalState(selectedTrack.id, { pitchSemis: s })}
                    onPreserve={(v) => store.setVocalState(selectedTrack.id, { preserveTempo: v })}
                    onVocalVolume={(v) => store.setVocalState(selectedTrack.id, { vocalVolume: v })}
                    onMix={(v) => store.setVocalState(selectedTrack.id, { mixWithAccompaniment: v })}
                    onSeparate={handleSeparate}
                    onPreview={handlePreview}
                    busy={dsp.busy} progress={dsp.progress} message={dsp.message}
                  />
                </>
              )}
              <HarmonyPanel
                tracks={project.tracks}
                harmonies={project.harmonies}
                onCreate={handleHarmony}
                onPreview={handleHarmonyPreview}
                onMute={(id, muted) => store.updateHarmony(id, { muted })}
                onGain={(id, gain) => store.updateHarmony(id, { gain })}
                onRemove={store.removeHarmony}
                onDuplicate={store.duplicateHarmony}
                busy={dsp.busy}
              />
              <RangeEffectsPanel
                duration={duration}
                selection={project.selection}
                clipDuration={rangeClipDuration}
                onSelection={store.setSelection}
                onPreview={handleRangePreview}
                onApply={handleRangeApply}
                busy={dsp.busy} progress={dsp.progress} message={dsp.message}
              />
            </>
          )}
          {activeTab === 'automation' && (
            <AutomationPanel
              store={store}
              track={selectedTrack}
              duration={duration}
              selection={project.selection}
              playing={playing}
              onPlayRange={(start, end) => void startPlayback(start, end)}
              onPlayFull={() => void startPlayback(0)}
              onPause={handlePause}
              onStop={handleStop}
              onSelectRange={(range) => store.setSelection(range)}
              selectedRegionId={selectedAutoRegionId}
              onSelectRegion={setSelectedAutoRegionId}
            />
          )}
          {activeTab === 'record' && (
            <RecordPanel
              store={store}
              position={position}
              onPrepareRecording={handleBeforeRecording}
              onRecordingChange={(active) => { takeActiveRef.current = active; }}
              onSeek={(t) => { void handleSeek(t); }}
            />
          )}
          {activeTab === 'silence' && <SilencePanel store={store} />}
          {activeTab === 'merge' && <MergePanel store={store} />}
          {activeTab === 'arrange' && (
            <ArrangeMode
              store={store}
              position={position}
              playing={playing}
              onPlay={handlePlay}
              onPause={handlePause}
              onSkip={(delta) => { void handleSkip(delta); }}
            />
          )}
        </aside>
      </div>

      {showExport && <ExportDialog store={store} onClose={() => setShowExport(false)} />}
    </div>
  );
}
