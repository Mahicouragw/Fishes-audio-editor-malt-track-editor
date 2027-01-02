import { useEffect, useMemo, useRef, useState } from 'react';
import { AUTO_PITCH_PRESETS, autoPitchPresetPatch } from '../audio/automationPresets';
import { PcmRecorder } from '../audio/recorder';
import { LivePitchMonitor, LIVE_PITCH_LATENCY_SAMPLES } from '../audio/livePitchMonitor';
import {
  BackgroundPlaybackMonitor,
  collectAudibleBackgroundClips,
  DEFAULT_RECORDING_DUCK_LEVEL,
} from '../audio/backgroundMonitor';
import { computeRecordingAlignment, trimAudioHead } from '../audio/recordingSync';
import type { ProjectStore } from '../store/projectStore';
import { formatTime, type AutoPitchPresetId } from '../types';

/** Natural spoken time — "5 seconds", "1 minute 3 seconds" — never a raw timestamp. */
function spokenTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} second${total === 1 ? '' : 's'}`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (rest === 0) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return `${minutes} minute${minutes === 1 ? '' : 's'} ${rest} second${rest === 1 ? '' : 's'}`;
}

/**
 * Voice recording panel.
 *
 * There is exactly ONE primary control: a persistent button whose visible text
 * and accessible name are always `Record`. Pressing it starts a take; pressing
 * the same button again stops, saves and returns to idle. Pausing and
 * discarding are optional secondary controls that only exist while a take is
 * running. Nothing in this flow moves focus, updates a live region, or speaks:
 * a singer using TalkBack must never be interrupted mid-performance.
 */
export function RecordPanel({
  store,
  position,
  onPrepareRecording,
  onRecordingChange,
  onSeek,
}: {
  store: ProjectStore;
  position: number;
  /** True while a take is being recorded, so the studio shortcuts stay out of it. */
  onRecordingChange?: (recording: boolean) => void;
  /** Called before the mic opens so the transport can stop a second playback copy. */
  onPrepareRecording?: () => void;
  /** Moves the transport playhead (used by Rewind so the next take starts there). */
  onSeek?: (seconds: number) => void;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [monitoring, setMonitoring] = useState(false);
  const [livePitch, setLivePitch] = useState(false);
  const liveRef = useRef<LivePitchMonitor | null>(null);
  const [playBackground, setPlayBackground] = useState(true);
  const [bgMonitorLevel, setBgMonitorLevel] = useState(DEFAULT_RECORDING_DUCK_LEVEL);
  const [bgActiveTracks, setBgActiveTracks] = useState(0);
  const [countIn, setCountIn] = useState(0);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [recording, setRecording] = useState(false);
  const onRecordingChangeRef = useRef(onRecordingChange);
  onRecordingChangeRef.current = onRecordingChange;
  useEffect(() => {
    onRecordingChangeRef.current?.(recording);
  }, [recording]);
  // Leaving the tab (unmount) mid-take must not leave shortcuts blocked.
  useEffect(() => () => onRecordingChangeRef.current?.(false), []);
  const [paused, setPaused] = useState(false);
  const [startPosition, setStartPosition] = useState(0);
  /**
   * OFF by default: every take the singer makes is KEPT. A recording is only
   * ever deleted when the user turns this on themselves — never silently.
   * (The old default silently deleted the previous take whenever a new one
   * landed within 0.2 s of it, which singers experienced as "my recording
   * disappeared".)
   */
  const [replaceTake, setReplaceTake] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  /**
   * Punch-in: record over one window of an existing take and keep the rest.
   * `punchFrom`/`punchTo` are timeline seconds; `punchArmed` is what the singer
   * sees. Off by default so ordinary recording is unchanged.
   */
  const [punchIn, setPunchIn] = useState(false);
  const [punchFrom, setPunchFrom] = useState(0);
  const [punchTo, setPunchTo] = useState(10);
  const [rewindSeconds, setRewindSeconds] = useState(5);
  const punchRef = useRef<{ from: number; to: number; trackId: string } | null>(null);
  const recorderRef = useRef<PcmRecorder | null>(null);
  const monitorRef = useRef<BackgroundPlaybackMonitor | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const busyRef = useRef(false);
  // Everything the take needs to be placed must be frozen when recording starts.
  const intendedStartRef = useRef(0);
  const targetTrackRef = useRef('');
  const playbackOriginRef = useRef<number | null>(null);
  const playbackTimelineStartRef = useRef<number | null>(null);

  const getMonitor = () => {
    if (!monitorRef.current) monitorRef.current = new BackgroundPlaybackMonitor();
    return monitorRef.current;
  };

  useEffect(() => {
    PcmRecorder.listInputDevices().then(setDevices).catch(() => setDevices([]));
  }, []);

  const [measuredCaptureLatency, setMeasuredCaptureLatency] = useState<number | null>(null);
  const [latencyUnreported, setLatencyUnreported] = useState(false);

  /**
   * Recording is a long async pipeline (microphone permission, count-in, device
   * latency measurement, save). If the panel unmounts part-way through — a tab
   * change, a project switch, or the end of a test — every later setState would
   * run against a torn-down React root. Guard them; do not assume the panel is
   * still there when an await resolves.
   */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const measuredLatencyRef = useRef<number | null>(null);

  /**
   * The recording target is an explicit, visible choice.
   *
   * It defaults to the selected track but is frozen when a take starts, so a
   * selection change elsewhere (an import finishing, a different track clicked)
   * can never move the saved take to another track.
   */
  const [chosenTargetId, setChosenTargetId] = useState('');
  const targetTrackId = useMemo(() => {
    const tracks = store.project.tracks;
    if (chosenTargetId && tracks.some((t) => t.id === chosenTargetId)) return chosenTargetId;
    const selected = store.project.selectedTrackId;
    if (selected && tracks.some((t) => t.id === selected)) return selected;
    return tracks[0]?.id ?? '';
  }, [store.project.tracks, store.project.selectedTrackId, chosenTargetId]);
  const calibrationMs = store.settings.recordingLatencyOffsetMs ?? 0;
  // Auto-pitch + measured key for the recording target (whole-track region).
  const keyStatus = store.autoKeyStatus[targetTrackId];
  const currentAutoPitch = store.project.tracks
    .find((t) => t.id === targetTrackId)
    ?.automationRegions?.find((r) => r.scope === 'whole-track')?.autoPitch;

  /**
   * Earlier vocal TAKES on the target track — these are muted out of the
   * background monitor so a singer never hears their old takes while recording.
   * Imported audio (the song itself!) is NEVER excluded: even when the song
   * sits on the recording track, the singer hears it from the chosen position.
   */
  const targetTakeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const take of store.project.recordings) {
      if (take.trackId === targetTrackId) ids.add(take.id);
    }
    return ids;
  }, [store.project.recordings, targetTrackId]);

  const availableBackingCount = useMemo(() => {
    const items = collectAudibleBackgroundClips(
      store.project,
      replaceTake ? targetTrackId || undefined : undefined,
      targetTakeIds,
    );
    return new Set(items.map((i) => i.track.id)).size;
  }, [store.project, replaceTake, targetTakeIds, targetTrackId]);

  // Keep "place at playhead" in sync unless the user typed a custom value.
  const [positionTouched, setPositionTouched] = useState(false);
  useEffect(() => {
    if (!positionTouched && !recording) setStartPosition(Number(position.toFixed(3)));
  }, [position, positionTouched, recording]);

  const handleBgMonitorChange = (value: number) => {
    setBgMonitorLevel(value);
    monitorRef.current?.setMonitorLevel(value);
  };

  /** Start BandLab-style live auto-pitch on the recorder's microphone. */
  const beginLive = async (recorder: PcmRecorder) => {
    const mon = new LivePitchMonitor({
      onKeyDetected: (d) => {
        const trackId = targetTrackRef.current;
        if (!trackId) return;
        const existing = store.project.tracks
          .find((t) => t.id === trackId)
          ?.automationRegions?.find((r) => r.scope === 'whole-track')?.autoPitch;
        store.setTrackAutoPitch(trackId, {
          enabled: true,
          keyMode: 'auto',
          key: d.key,
          scale: d.scale,
          centsOffset: d.centsOffset,
          detectedConfidence: d.confidence,
          preserveFormants: true,
          ...(existing?.preset === undefined ? autoPitchPresetPatch() : {}),
        });
        store.setAutoKeyStatusEntry(trackId, {
          state: 'detected',
          key: d.key,
          scale: d.scale,
          cents: d.centsOffset,
          confidence: d.confidence,
        });
      },
      announce: (msg) => store.announce(msg),
    });
    liveRef.current = mon;
    await mon.attachRecorder(recorder);
    mon.setIntensity(currentAutoPitch?.strength ?? 45);
    mon.setGlideMs(currentAutoPitch?.retuneSpeedMs ?? 80);
    mon.setHumanize(currentAutoPitch?.humanize ?? 70);
    if (currentAutoPitch?.keyMode === 'manual') {
      mon.setManualKey(currentAutoPitch.key, currentAutoPitch.scale, currentAutoPitch.centsOffset ?? 0);
    } else {
      mon.useAutoKey();
    }
  };

  // Live auto-pitch follows the intensity slider, the preset's glide and the
  // key source seamlessly while you sing — and the manual key always wins.
  const liveStrength = currentAutoPitch?.strength;
  const liveGlide = currentAutoPitch?.retuneSpeedMs;
  const liveKeyMode = currentAutoPitch?.keyMode ?? 'auto';
  const liveKey = currentAutoPitch?.key;
  const liveScale = currentAutoPitch?.scale;
  const liveCents = currentAutoPitch?.centsOffset;
  const liveHumanize = currentAutoPitch?.humanize;
  useEffect(() => {
    const mon = liveRef.current;
    if (!mon) return;
    mon.setIntensity(liveStrength ?? 45);
    mon.setGlideMs(liveGlide ?? 80);
    mon.setHumanize(liveHumanize ?? 70);
    if (liveKeyMode === 'manual' && liveKey && liveScale) {
      mon.setManualKey(liveKey, liveScale, liveCents ?? 0);
    } else {
      mon.useAutoKey();
    }
  }, [liveStrength, liveGlide, liveKeyMode, liveKey, liveScale, liveCents, liveHumanize]);

  const start = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError('');
    setSavedNotice('');
    onPrepareRecording?.();
    const recorder = new PcmRecorder();
    recorderRef.current = recorder;
    // A punch-in always starts at its in-point, on the track it will punch, and
    // its out-point is frozen here so a mid-take slider move cannot change what
    // gets replaced.
    const punch = punchIn && punchFrom < punchTo
      ? { from: Math.max(0, punchFrom), to: Math.max(0, punchTo), trackId: targetTrackId }
      : null;
    punchRef.current = punch;
    const intendedStart = punch
      ? Math.max(0, punch.from)
      : Math.max(0, Number(startPosition.toFixed(3)) || 0);
    // The transport playhead visibly jumps to the chosen start time, so the
    // singer can SEE that recording begins there — never at the beginning.
    onSeek?.(intendedStart);
    intendedStartRef.current = intendedStart;
    targetTrackRef.current = targetTrackId;
    playbackOriginRef.current = null;
    playbackTimelineStartRef.current = null;
    setStatus(countIn > 0 ? `Count-in ${countIn}s` : 'Starting microphone');
    try {
      await recorder.start({
        deviceId: deviceId || undefined,
        countInSeconds: countIn,
        monitoring: monitoring || livePitch,
        // Visual-only countdown update (never inside an aria-live region)
        onCountIn: (remaining) => setStatus(`Count-in ${remaining.toFixed(1)}s`),
      });

      if (!mountedRef.current) { void recorder.stop().catch(() => undefined); return; }

      if (livePitch) {
        // Never block the take: if the live worklet cannot start, say so once
        // and keep recording — the raw monitor still works.
        try {
          await beginLive(recorder);
          recorder.setMonitoring(true);
          setMonitoring(true);
        } catch (err) {
          setLivePitch(false);
          setError(`Live auto-pitch could not start: ${(err as Error).message}`);
        }
      }

      // Measure this device's real capture round trip (speaker -> air ->
      // microphone -> browser) before the recording window opens. This is what
      // moves the vocal onto the beat; a constant would not be the same on any
      // two phones. The click can never enter the take.
      try {
        measuredLatencyRef.current = await recorder.measureCaptureLatency(700);
        if (mountedRef.current) setMeasuredCaptureLatency(measuredLatencyRef.current);
      } catch {
        measuredLatencyRef.current = null;
      }
      if (!mountedRef.current) {
        monitorRef.current?.stop();
        void recorder.stop().catch(() => undefined);
        return;
      }

      // Existing tracks play in the background, ducked to ~38% (user-adjustable)
      // without ever mutating original track volumes in the project. The monitor
      // runs on the recorder's AudioContext so capture and playback share one
      // clock and the take can be placed from measured timestamps.
      let playingTracks = 0;
      if (playBackground && availableBackingCount > 0) {
        const monResult = await getMonitor().start(store.project, {
          startAt: intendedStart,
          duckLevel: bgMonitorLevel,
          excludeTrackId: replaceTake ? targetTrackId || undefined : undefined,
          // Earlier vocal takes never mask the song; the song itself always plays.
          excludeClipIds: targetTakeIds,
          context: recorder.audioContext ?? undefined,
        });
        if (monResult.started) {
          playingTracks = monResult.trackCount;
          playbackOriginRef.current = monResult.playbackOriginContextTime ?? null;
          playbackTimelineStartRef.current = monResult.timelineStart ?? intendedStart;
        }
      }
      setBgActiveTracks(playingTracks);
      setRecording(true);
      setPaused(false);
      setStatus(playingTracks > 0 ? 'Recording with background playback' : 'Recording');
      timerRef.current = setInterval(() => {
        // Visual-only updates: no live regions, no accessible name changes.
        setElapsed(recorder.elapsed);
        setLevel(recorder.level);
      }, 80);
    } catch (e) {
      monitorRef.current?.stop();
      setBgActiveTracks(0);
      setError((e as Error).message);
      setStatus('');
      recorderRef.current = null;
      // The microphone may already be open when a later step fails. Stop the
      // recorder so its stream is released; a recorder with nothing captured
      // rejects, and that is expected here.
      void recorder.stop().catch(() => undefined);
    } finally {
      busyRef.current = false;
    }
  };

  const stop = async (save: boolean) => {
    liveRef.current?.stop();
    liveRef.current = null;
    const recorder = recorderRef.current;
    if (!recorder || busyRef.current) return;
    busyRef.current = true;
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    // Stop ducked background monitoring immediately; original track volumes were never modified.
    const monitor = monitorRef.current;
    monitor?.stop();
    setBgActiveTracks(0);
    setSaving(true);
    setStatus(save ? 'Saving take' : 'Discarding take');
    try {
      let result: Awaited<ReturnType<PcmRecorder['stop']>>;
      try {
        result = await recorder.stop();
      } catch (captureError) {
        if (save) throw captureError;
        // Discarding a take that captured nothing (stopped during count-in, or
        // before the first frame) is still just a discard: no error, and the
        // panel must not stay in recording mode.
        if (mountedRef.current) {
          setRecording(false);
          setPaused(false);
          setElapsed(0);
          setLevel(0);
          setStatus('');
          setSavedNotice('Take discarded');
          store.announce('Take discarded');
        }
        return;
      }
      if (!mountedRef.current) return;
      setRecording(false);
      setPaused(false);
      setElapsed(0);
      setLevel(0);
      if (save) {
        const target = targetTrackRef.current || store.project.selectedTrackId || store.project.tracks[0]?.id;
        if (!target) throw new Error('No track selected for recording');
        // Only trust the playback origin when monitoring really ran on the
        // recorder's AudioContext — otherwise the timestamps are not comparable.
        const sharedClock = Boolean(
          result.captureStartContextTime != null
          && monitor?.getContext()
          && recorder.audioContext
          && monitor.getContext() === recorder.audioContext,
        );
        const alignment = computeRecordingAlignment({
          timelineStart: intendedStartRef.current,
          captureStartContextTime: result.captureStartContextTime ?? null,
          playbackOriginContextTime: sharedClock ? playbackOriginRef.current : null,
          playbackTimelineStart: playbackTimelineStartRef.current ?? intendedStartRef.current,
          calibrationOffsetSeconds: (store.settings.recordingLatencyOffsetMs ?? 0) / 1000,
          // The backing track is scheduled on the audio clock but leaves the
          // speaker `outputLatency` later, while a microphone frame stamped at
          // that same clock value already holds the room. Without this the take
          // is saved late by exactly the device's output latency (40-200 ms on
          // Android) — the reported "voice comes in late" bug.
          outputLatencySeconds: sharedClock && recorder.audioContext
            ? reportedOutputLatency(recorder.audioContext)
            : 0,
          // Only the part of the measured round trip that the browser-reported
          // output latency does not already account for.
          captureLatencySeconds: measuredLatencyRef.current !== null && sharedClock
            ? Math.max(0, measuredLatencyRef.current - reportedOutputLatency(recorder.audioContext))
            : 0,
        });
        const data = trimAudioHead(result.data, alignment.trimStartSeconds);
        const at = alignment.clipStart;
        const punch = punchRef.current;
        punchRef.current = null;
        if (punch) {
          // Punch-in: replace exactly that window of the existing take and keep
          // everything else. `at` is the take's MEASURED start on the timeline,
          // so the window is applied where the audio really landed rather than
          // where the singer was told it would land.
          const punchTo = punch.to;
          const result2 = await store.punchInRecording(
            target,
            data,
            `Punch ${new Date().toLocaleTimeString()}`,
            at,
            punchTo,
            { silent: true },
          );
          if (!mountedRef.current) return;
          setStatus('');
          const latencyMs = Math.round(alignment.latencyCompensationSeconds * 1000);
          setSavedNotice(
            `Punched in ${formatTime(result2 ? Math.max(0, punchTo - at) : 0)} at ${formatTime(at)}`
            + ` · ${formatTime(punch.from)}–${formatTime(punchTo)}`
            + (latencyMs > 0 ? ` · aligned for ${latencyMs} ms device latency` : ''),
          );
          // The take is on the track now — measure its key immediately.
          void store.ensureAutoKey(target);
          return;
        }
        // Only when the user explicitly asked to replace: previous takes on the
        // target track at the same position. Imported karaoke clips are never in
        // `recordings`, so they are never touched. They are listed BEFORE the new
        // take is saved and removed only AFTER it is safely saved, so a failed
        // save never costs the singer the take they were replacing.
        const replacedIds = replaceTake
          ? store.project.recordings
            .filter((take) => take.trackId === target && Math.abs(take.start - at) < 0.2)
            .map((take) => take.id)
          : [];
        const savedDuration = data.length / data.sampleRate;
        const latencyMs = Math.round(alignment.latencyCompensationSeconds * 1000);
        // Tell the truth when this browser cannot report speaker latency and the
        // take therefore has no device correction: the singer can then use the
        // calibration field with a value they measured themselves.
        setLatencyUnreported(
          sharedClock
          && reportedOutputLatency(recorder.audioContext) === 0
          && measuredLatencyRef.current === null,
        );
        // `silent`: the recording flow never announces, so a save cannot
        // interrupt a singer still wearing headphones.
        await store.importAudioData(data, `Take ${new Date().toLocaleTimeString()}`, target, at, { recording: true, silent: true });
        if (!mountedRef.current) return;
        // One silent update: no per-take "Clip deleted" announcement mid-save.
        const replacedCount = replacedIds.length;
        if (replacedCount > 0) store.removeRecordings(replacedIds);
        setStatus('');
        setSavedNotice(
          `Saved ${formatTime(savedDuration)} at ${formatTime(at)}`
          + (latencyMs > 0 ? ` · aligned for ${latencyMs} ms device latency` : '')
          + (alignment.usedMeasuredTiming ? '' : ' · playhead only'),
        );
        // ONE calm confirmation after the take is safely on the timeline, so a
        // singer using TalkBack KNOWS the recording was kept — silence after
        // saving felt like the recording had been thrown away.
        store.announce(
          `Take saved, ${spokenTime(savedDuration)}, at ${spokenTime(at)}`
          + (replacedCount > 0 ? `. Replaced ${replacedCount} earlier take${replacedCount === 1 ? '' : 's'} at the same time` : ''),
        );
        // The take is on the track now — measure its key immediately.
        void store.ensureAutoKey(target);
      } else {
        setStatus('');
        setSavedNotice('Take discarded');
        store.announce('Take discarded');
      }
    } catch (e) {
      if (!mountedRef.current) return;
      setError((e as Error).message);
      setStatus('');
      setRecording(false);
      setPaused(false);
      setElapsed(0);
      setLevel(0);
    } finally {
      recorderRef.current = null;
      setSaving(false);
      busyRef.current = false;
    }
  };

  /** One persistent control: start a take, or stop and save the running take. */
  const handleRecordActivation = () => {
    if (busyRef.current) return;
    if (recording && recorderRef.current) {
      void stop(true);
      return;
    }
    void start();
  };

  const togglePause = () => {
    const r = recorderRef.current;
    if (!r || busyRef.current) return;
    if (paused) {
      r.resume();
      void monitorRef.current?.resume().catch(() => undefined);
      setPaused(false);
      setStatus(bgActiveTracks > 0 ? 'Recording with background playback' : 'Recording');
    } else {
      r.pause();
      monitorRef.current?.pause();
      setPaused(true);
      setStatus('Paused');
    }
  };

  useEffect(() => () => {
    // Synchronous teardown only: releasing timers, playback and capture never
    // needs to touch React state, and firing promises from an unmount cleanup
    // let their continuations run after the component (and its environment) was
    // gone.
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    liveRef.current?.stop();
    liveRef.current = null;
    monitorRef.current?.stop();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder) void recorder.stop().catch(() => undefined);
    void monitorRef.current?.dispose().catch(() => undefined);
  }, []);

  if (!PcmRecorder.supported) {
    return (
      <section className="panel" aria-label="Recording">
        <h3 className="panel-title">Record Voice</h3>
        <p className="error" role="alert">Recording is not supported in this browser.</p>
      </section>
    );
  }

  return (
    <section className="panel" aria-label="Recording studio">
      <h3 className="panel-title">Voice Recording</h3>
      <p className="hint">
        Each take is aligned from measured audio-clock timestamps plus the speaker latency this device
        reports ({measuredCaptureLatency !== null
          ? `${Math.round(measuredCaptureLatency * 1000)} ms measured round-trip`
          : 'no round-trip measurement yet'}), so the voice lands on the beat you heard. Use the field
        above only for an extra correction you measured yourself.
      </p>
      <label className="field">
        <span>Record onto track</span>
        <select
          value={targetTrackId}
          aria-label="Recording target track"
          onChange={(e) => setChosenTargetId(e.target.value)}
          disabled={recording}
        >
          {store.project.tracks.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Background monitor volume: {Math.round(bgMonitorLevel * 100)}%</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.02}
          value={bgMonitorLevel}
          aria-label="Background monitor volume"
          aria-valuetext={`${Math.round(bgMonitorLevel * 100)} percent`}
          onChange={(e) => handleBgMonitorChange(Number(e.target.value))}
        />
      </label>
      <label className="field checkbox">
        <input type="checkbox" checked={monitoring} aria-label="Headphone monitoring" onChange={(e) => { setMonitoring(e.target.checked); recorderRef.current?.setMonitoring(e.target.checked); }} />
        <span>Microphone headphone monitoring (OFF avoids feedback)</span>
      </label>

      <label className="checkbox">
        <input
          type="checkbox"
          checked={livePitch}
          aria-label="Live auto-pitch monitoring"
          onChange={async (e) => {
            const on = e.target.checked;
            setLivePitch(on);
            const recorder = recorderRef.current;
            if (!recorder) return; // takes effect on the next take
            if (on) {
              try {
                await beginLive(recorder);
                recorder.setMonitoring(true);
                setMonitoring(true);
              } catch (err) {
                setLivePitch(false);
                setError(`Live auto-pitch could not start: ${(err as Error).message}`);
              }
            } else {
              liveRef.current?.stop();
              liveRef.current = null;
              recorder.setLivePitchNode(null);
            }
          }}
        />
        <span>
          Live auto-pitch — hear your voice tuned in your headphones while you sing (fixed latency ≈
          {Math.round((LIVE_PITCH_LATENCY_SAMPLES / 48000) * 1000)}–{Math.round((LIVE_PITCH_LATENCY_SAMPLES / 44100) * 1000)} ms)
        </span>
      </label>

      {/* Auto-pitch at the recording itself: the key of YOUR voice, detected
          automatically from your takes (karaoke instrumentals are never
          analyzed), applied to every take on this track. Presets in one menu;
          intensity and stereo are yours to adjust. */}
      {targetTrackId && (
        <div className="stack" role="group" aria-label="Auto-pitch for this recording">
          <div className="row space-between" style={{ flexWrap: 'wrap' }}>
            <strong>Auto-Pitch (key of your voice)</strong>
            {keyStatus?.state === 'detected' && (
              <span className="hint" role="status" aria-live="polite">
                {'\uD83C\uDFB5 '}Your key: {keyStatus.key}{' '}
                {keyStatus.scale === 'major' ? 'Major' : 'Minor'}
                {keyStatus.cents ? ` ${keyStatus.cents > 0 ? '+' : ''}${keyStatus.cents}\u00A2` : ''}{' '}
                — auto-pitch ON
              </span>
            )}
            {keyStatus?.state === 'analyzing' && (
              <span className="hint" role="status" aria-live="polite">Listening to your voice…</span>
            )}
            {keyStatus?.state === 'no-key' && (
              <span className="hint">{keyStatus.hint}</span>
            )}
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <label className="field">
              <span>Preset</span>
              <select
                aria-label="Auto-pitch preset"
                value={currentAutoPitch?.preset ?? 'natural'}
                onChange={(e) => {
                  const id = e.target.value as AutoPitchPresetId;
                  if (id === 'custom') {
                    store.setTrackAutoPitch(targetTrackId, { preset: 'custom', enabled: true });
                  } else {
                    const preset = AUTO_PITCH_PRESETS[id];
                    store.setTrackAutoPitch(targetTrackId, {
                      enabled: true,
                      preset: id,
                      strength: preset.strength,
                      speed: preset.speed,
                      retuneSpeedMs: preset.retuneSpeedMs,
                      humanize: preset.humanize,
                    });
                  }
                  store.announce(`Auto-pitch preset ${id}`);
                }}
              >
                {(Object.keys(AUTO_PITCH_PRESETS) as Exclude<AutoPitchPresetId, 'custom'>[]).map((id) => (
                  <option key={id} value={id}>{AUTO_PITCH_PRESETS[id].label}</option>
                ))}
                <option value="custom">Custom</option>
              </select>
            </label>
            <label className="field" style={{ flex: 1, minWidth: 140 }}>
              <span>Intensity: {currentAutoPitch?.strength ?? 45}%</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={currentAutoPitch?.strength ?? 45}
                aria-label="Auto-pitch intensity"
                aria-valuetext={`${currentAutoPitch?.strength ?? 45} percent`}
                onChange={(e) => store.setTrackAutoPitch(targetTrackId, { strength: Number(e.target.value), enabled: true, preset: 'custom' })}
              />
            </label>
          </div>
        </div>
      )}

      {/* Decorative visual input level meter — hidden from screen readers so 80ms updates never interrupt singing */}
      <div className="level-meter" aria-hidden="true" aria-live="off">
        <div className="level-fill" style={{ width: `${Math.min(100, level * 400)}%` }} />
      </div>

      {/* Visual-only recording timer & status — never a live region and never
          readable by a screen reader during a take. */}
      <div className="timer" aria-hidden="true" aria-live="off">
        <span>{formatTime(elapsed)}</span>
        {status ? <span> · {status}</span> : null}
      </div>

      {error && <div className="error" role="alert">{error}</div>}
      {/* Post-take confirmation is visual only; the takes list below is the
          durable, navigable source of truth. */}
      {savedNotice && <div className="hint" aria-live="off">{savedNotice}</div>}
      {/* Honest limitation, visual only (no live region during or after a take). */}
      {latencyUnreported && (
        <p className="hint" aria-live="off">
          This browser does not report speaker latency and the round-trip measurement did not
          complete, so this take was placed from the audio clock alone. On Chrome for Android it is
          reported automatically; otherwise enter a value you measured in the calibration field above.
        </p>
      )}

      {/* Where recording begins — an exact, visible, editable number. The
          singer can type "5" and the song, the take and the playhead all start
          at exactly 5 seconds. */}
      <div className="punch-row" role="group" aria-label="Recording start position">
        <label className="field">
          <span>Record from (seconds)</span>
          <input
            type="number"
            min={0}
            step={0.001}
            value={startPosition}
            aria-label="Record from time in seconds, 0.001 equals one millisecond"
            disabled={recording || punchIn}
            onChange={(e) => {
              const v = Math.max(0, Number(e.target.value) || 0);
              setStartPosition(v);
              setPositionTouched(true);
              onSeek?.(v);
            }}
          />
        </label>
        <button
          type="button"
          className="btn"
          aria-label="Use the playhead position for recording"
          disabled={recording}
          onClick={() => {
            setStartPosition(Number(position.toFixed(3)));
            setPositionTouched(false);
            store.announce(`Recording will start at ${spokenTime(position)}`);
          }}
        >
          Use playhead
        </button>
        <label className="field checkbox">
          <input
            type="checkbox"
            checked={replaceTake}
            aria-label="Replace an earlier take at the same time"
            disabled={recording}
            onChange={(e) => {
              const on = e.target.checked;
              setReplaceTake(on);
              store.announce(on
                ? 'Replace is on: a new take at the same time replaces the earlier one'
                : 'Replace is off: every take you record is kept');
            }}
          />
          <span>Replace my earlier take at the same time (off = every take is kept)</span>
        </label>
        <p className="hint">
          Recording starts at the time above — the song plays from there and your take is saved exactly
          there. Every take is kept unless you turn replace on yourself.
        </p>
      </div>

      {/* Punch-in window and the rewind that puts the playhead in it. */}
      <div className="punch-row" role="group" aria-label="Punch-in recording">
        <label className="field checkbox">
          <input
            type="checkbox"
            checked={punchIn}
            aria-label="Punch in over part of the take"
            onChange={(e) => {
              setPunchIn(e.target.checked);
              if (e.target.checked) {
                setStartPosition(Number(punchFrom.toFixed(3)));
                setPositionTouched(true);
              }
            }}
            disabled={recording}
          />
          <span>Punch in (re-record one part, keep the rest)</span>
        </label>
        {punchIn && (
          <div className="row">
            <label className="field">
              <span>In (s)</span>
              <input
                type="number"
                min={0}
                step={0.1}
                value={punchFrom}
                aria-label="Punch-in start time in seconds"
                disabled={recording}
                onChange={(e) => {
                  const v = Math.max(0, Number(e.target.value) || 0);
                  setPunchFrom(v);
                  setPunchTo((t) => Math.max(v + 0.2, t));
                  setStartPosition(v);
                  setPositionTouched(true);
                  onSeek?.(v);
                }}
              />
            </label>
            <label className="field">
              <span>Out (s)</span>
              <input
                type="number"
                min={0}
                step={0.1}
                value={punchTo}
                aria-label="Punch-in end time in seconds"
                disabled={recording}
                onChange={(e) => setPunchTo(Math.max(punchFrom + 0.2, Number(e.target.value) || 0))}
              />
            </label>
          </div>
        )}
        <label className="field">
          <span>Rewind by (s)</span>
          <input
            type="number"
            min={0.5}
            step={0.5}
            value={rewindSeconds}
            aria-label="Rewind amount in seconds"
            disabled={recording}
            onChange={(e) => setRewindSeconds(Math.max(0.5, Number(e.target.value) || 5))}
          />
        </label>
      </div>

      <div className="row">
        <button
          type="button"
          className="btn"
          aria-label="Rewind"
          aria-disabled={saving || undefined}
          onClick={() => {
            // Move the transport back so the singer can come in before the line.
            // Punch-in mode also moves the punch window with the playhead, so
            // Rewind → Record really does start where they are listening.
            if (saving) return;
            const target = Math.max(0, position - rewindSeconds);
            if (punchIn) {
              const length = Math.max(0.2, punchTo - punchFrom);
              setPunchFrom(target);
              setPunchTo(target + length);
              setStartPosition(Number(target.toFixed(3)));
            }
            onSeek?.(target);
            setSavedNotice('');
          }}
        >
          Rewind
        </button>
        <button
          type="button"
          className="btn btn-primary record-toggle"
          aria-disabled={saving || undefined}
          onClick={handleRecordActivation}
        >
          Record
        </button>
        {recording && (
          <>
            <button type="button" className="btn" aria-label={paused ? 'Resume take' : 'Pause take'} onClick={togglePause}>{paused ? 'Resume' : 'Pause'}</button>
            <button type="button" className="btn btn-danger" onClick={() => void stop(false)}>Discard</button>
          </>
        )}
      </div>
      {store.project.recordings.length > 0 && (
        <div className="field">
          <span>Takes ({store.project.recordings.length})</span>
          <ul className="region-list" aria-label="Recorded takes">
            {store.project.recordings.map((take) => (
              <li key={take.id} className="merge-item">
                <span>{take.name} · {formatTime(take.start)} · {formatTime(take.duration)}</span>
                <span className="row">
                  <button type="button" className="btn btn-xs" aria-label={`Delete take ${take.name}`} onClick={() => store.deleteClip(take.id)} disabled={recording || saving}>Delete</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * `outputLatency` is how long after the audio clock sound actually leaves this
 * device. It is the one browser-reported number that explains a vocal arriving
 * late with respect to the backing track the singer was following.
 */
function reportedOutputLatency(context: AudioContext | null): number {
  if (!context) return 0;
  const value = (context as AudioContext & { outputLatency?: number }).outputLatency;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}
