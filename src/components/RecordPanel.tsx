import { useEffect, useMemo, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { PcmRecorder } from '../audio/recorder';
import {
  BackgroundPlaybackMonitor,
  collectAudibleBackgroundClips,
  DEFAULT_RECORDING_DUCK_LEVEL,
} from '../audio/backgroundMonitor';
import { computeRecordingAlignment, trimAudioHead } from '../audio/recordingSync';
import type { ProjectStore } from '../store/projectStore';
import { formatTime } from '../types';

/** How long an armed start waits for the clock before giving up (ms). */
const ARM_TIMEOUT_MS = 2500;

/**
 * Voice recorder.
 *
 * One single `Record` button does everything: the same DOM node starts the
 * take, the second press stops and saves it. Its visible text and accessible
 * name never change, it is never unmounted, and focus is never moved. While
 * recording, nothing announces — no start, no stop, no timer, no level, no
 * backing-track status — so a screen reader can never talk over a performance.
 *
 * Timing is measured, never guessed. The microphone graph is built first, the
 * AudioContext clock is held while the backing clips are decoded, then capture
 * and backing playback are armed on one shared AudioContext timestamp. The take
 * is placed from the captured first-frame timestamp against that origin.
 */
export function RecordPanel({
  store,
  position,
  onPrepareRecording,
}: {
  store: ProjectStore;
  position: number;
  /** Called before the mic opens so the transport can stop a second playback copy. */
  onPrepareRecording?: () => void;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [monitoring, setMonitoring] = useState(false);
  const [playBackground, setPlayBackground] = useState(true);
  const [bgMonitorLevel, setBgMonitorLevel] = useState(DEFAULT_RECORDING_DUCK_LEVEL);
  const [bgActiveTracks, setBgActiveTracks] = useState(0);
  const [countIn, setCountIn] = useState(0);
  const [countInRemaining, setCountInRemaining] = useState(0);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [recording, setRecording] = useState(false);
  const [startPosition, setStartPosition] = useState(0);
  const [replaceTake, setReplaceTake] = useState(true);
  const [targetTrackId, setTargetTrackId] = useState('');
  const [busy, setBusy] = useState(false);
  const [armState, setArmState] = useState<'idle' | 'arming' | 'count-in' | 'recording'>('idle');
  /** Last measured capture round-trip for this device, in seconds (null = unknown). */
  const [measuredCaptureLatency, setMeasuredCaptureLatency] = useState<number | null>(null);
  const measuredLatencyRef = useRef<number | null>(null);
  const recorderRef = useRef<PcmRecorder | null>(null);
  /** AudioContext created for one take; closed again when the take ends. */
  const takeContextRef = useRef<AudioContext | null>(null);
  const monitorRef = useRef<BackgroundPlaybackMonitor | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Guards double activation of the single Record button. */
  const stateRef = useRef<'idle' | 'starting' | 'recording' | 'saving'>('idle');
  // Everything the take needs to be placed is frozen when recording starts.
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

  const projectTracks = store.project.tracks;
  // The recording target is a local, per-panel choice. It never depends on the
  // track list merely being re-ordered, and a track deleted elsewhere falls
  // back to the first track rather than saving onto a stale id.
  const effectiveTargetId = useMemo(() => {
    if (targetTrackId && projectTracks.some((t) => t.id === targetTrackId)) return targetTrackId;
    const selected = store.project.selectedTrackId;
    if (selected && projectTracks.some((t) => t.id === selected)) return selected;
    return projectTracks[0]?.id ?? '';
  }, [projectTracks, store.project.selectedTrackId, targetTrackId]);

  const calibrationMs = store.settings.recordingLatencyOffsetMs ?? 0;

  /**
   * Backing tracks are "everything else": the target track is excluded only
   * when retakes replace a previous take there. Imported karaoke audio on any
   * other track always stays in the backing bed.
   */
  const availableBackingCount = useMemo(() => {
    const items = collectAudibleBackgroundClips(
      store.project,
      replaceTake ? effectiveTargetId || undefined : undefined,
    );
    return new Set(items.map((i) => i.track.id)).size;
  }, [store.project, replaceTake, effectiveTargetId]);

  // Keep "place at playhead" in sync unless the user typed a custom value.
  const [positionTouched, setPositionTouched] = useState(false);
  useEffect(() => {
    if (!positionTouched && !recording) setStartPosition(Number(position.toFixed(3)));
  }, [position, positionTouched, recording]);

  const clearTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const start = async () => {
    if (stateRef.current !== 'idle') return;
    stateRef.current = 'starting';
    setError('');
    setBusy(true);
    setStatus('');
    onPrepareRecording?.();

    // One shared AudioContext for this take: capture timestamps and backing
    // playback must live on the same clock for measured placement to be valid.
    let sharedRecordingContext: AudioContext | null = null;
    if (typeof window !== 'undefined' && 'AudioContext' in window) {
      try {
        sharedRecordingContext = new AudioContext();
      } catch {
        sharedRecordingContext = null;
      }
    }
    const recorder = new PcmRecorder();
    recorderRef.current = recorder;
    const intendedStart = Math.max(0, Number(startPosition.toFixed(3)) || 0);
    intendedStartRef.current = intendedStart;
    const targetId = effectiveTargetId;
    targetTrackRef.current = targetId;
    playbackOriginRef.current = null;
    playbackTimelineStartRef.current = null;
    setArmState('arming');

    const hasBacking = playBackground && availableBackingCount > 0;
    try {
      // 1. Build the microphone graph and load the capture worklet. Nothing is
      //    captured yet: this is pure preparation and can take as long as the
      //    device needs.
      const monitor = getMonitor();
      await recorder.start({
        deviceId: deviceId || undefined,
        monitoring,
        deferCapture: true,
        context: sharedRecordingContext ?? monitor.getContext() ?? undefined,
      });
      const recordingContext = recorder.audioContext;
      takeContextRef.current = recordingContext;

      // 2. Decode the backing audio on the recording clock *before* the
      //    window opens: decoding here can take a second on a phone, and doing
      //    it inside the timed start is exactly what pushed the music late.
      if (hasBacking) {
        await monitor.prepare(store.project, {
          excludeTrackId: replaceTake ? targetId || undefined : undefined,
          context: recordingContext ?? undefined,
        });
      }

      // 3. Measure this device's real capture round-trip (speaker -> air ->
      //    microphone -> browser) before the recording window opens. This runs
      //    *after* preparation so the calibration click shares the output with
      //    nothing else, and before arming so not one of its frames can enter
      //    the take. It is the measured value, not a constant, that moves the
      //    vocal onto the beat.
      try {
        const measured = await recorder.measureCaptureLatency(700);
        measuredLatencyRef.current = measured;
        setMeasuredCaptureLatency(measured);
      } catch {
        measuredLatencyRef.current = null;
      }

      // 4. Arm capture and backing playback together at one shared timestamp.
      //    Any count-in ends exactly on that timestamp so the first beat of the
      //    song lands with the last click and nothing of it enters the take.
      const countInSeconds = Math.max(0, Math.min(8, countIn));
      const armAt = (recordingContext?.currentTime ?? 0) + recorder.armLeadTime + countInSeconds;
      if (countInSeconds > 0) {
        recorder.startCountIn(countInSeconds, armAt, (remaining) => setCountInRemaining(remaining));
        setArmState('count-in');
      }
      recorder.begin();
      let playingTracks = 0;
      if (hasBacking) {
        const result = await monitor.start(store.project, {
          startAt: intendedStart,
          duckLevel: bgMonitorLevel,
          excludeTrackId: replaceTake ? targetId || undefined : undefined,
          context: recordingContext ?? undefined,
          startAtContextTime: recordingContext ? armAt : undefined,
        });
        if (result.started) {
          playingTracks = result.trackCount;
          playbackOriginRef.current = result.playbackOriginContextTime ?? null;
          playbackTimelineStartRef.current = result.timelineStart ?? intendedStart;
        }
      }

      setCountInRemaining(0);
      setBgActiveTracks(playingTracks);
      stateRef.current = 'recording';
      setRecording(true);
      setArmState('recording');
      setStatus(playingTracks > 0 ? 'Recording with backing tracks' : 'Recording');
      timerRef.current = setInterval(() => {
        // Visual-only updates: no live regions, no accessible-name changes.
        setElapsed(recorder.elapsed);
        setLevel(recorder.level);
      }, 80);
    } catch (e) {
      monitorRef.current?.stop();
      monitorRef.current?.clearPrepared();
      void recorder.stop().catch(() => undefined);
      recorderRef.current = null;
      stateRef.current = 'idle';
      setBgActiveTracks(0);
      setArmState('idle');
      setError((e as Error).message);
      setStatus('');
      await closeTakeContext();
    } finally {
      setBusy(false);
    }
  };

  const stopAndSave = async () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    stateRef.current = 'saving';
    clearTimer();
    // Stop the backing bed immediately; project volumes were never modified.
    monitorRef.current?.stop();
    setBgActiveTracks(0);
    setBusy(true);
    setStatus('Saving take');
    try {
      const result = await recorder.stop();
      monitorRef.current?.clearPrepared();
      setRecording(false);
      setElapsed(0);
      setLevel(0);
      setArmState('idle');

      const frozenTarget = targetTrackRef.current;
      const target = frozenTarget && store.project.tracks.some((t) => t.id === frozenTarget)
        ? frozenTarget
        : effectiveTargetId || store.project.tracks[0]?.id;
      if (!target) throw new Error('No track selected for recording');

      // Only trust the playback origin if monitoring really ran on the
      // recorder's AudioContext — otherwise the two timestamps are not comparable.
      const monitor = monitorRef.current;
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
        calibrationOffsetSeconds: calibrationMs / 1000,
        // The same AudioContext the backing track was scheduled on. `outputLatency`
        // is how long after the audio clock leaves this device actually plays
        // sound; without it the vocal is exactly that much late on the timeline.
        outputLatencySeconds: sharedClock && recorder.audioContext
          ? reportedOutputLatency(recorder.audioContext)
          : 0,
        // Only the part of the capture delay that the browser-reported output
        // latency does not already account for, when it was measured.
        captureLatencySeconds: measuredLatencyRef.current !== null && sharedClock
          ? Math.max(
            0,
            measuredLatencyRef.current - reportedOutputLatency(recorder.audioContext),
          )
          : 0,
      });
      const data = trimAudioHead(result.data, alignment.trimStartSeconds);
      const at = alignment.clipStart;
      // The track keeps its own name: recording never renames the track the
      // user is singing on, and never changes Voice numbering.
      await store.addRecording(target, data, `Take ${new Date().toLocaleTimeString()}`, at, {
        replaceTake,
        silent: true,
      });
      // Visual-only summary (aria-live="off"): shows the measured alignment so
      // a user can confirm the take landed where the music was.
      const latencyMs = Math.round(alignment.latencyCompensationSeconds * 1000);
      setStatus(
        `Saved ${formatTime(data.length / data.sampleRate)} at ${formatTime(at)}`
        + (latencyMs > 0 ? ` · aligned for ${latencyMs} ms device latency` : '')
        + (alignment.usedMeasuredTiming ? '' : ' · playhead only'),
      );
    } catch (e) {
      setError((e as Error).message);
      setStatus('');
      setRecording(false);
      setArmState('idle');
    } finally {
      recorderRef.current = null;
      stateRef.current = 'idle';
      setBusy(false);
      await closeTakeContext();
    }
  };

  /**
   * Closes the AudioContext created for a take. Waiting here (after the clip is
   * saved) means every captured frame has been read before the clock is torn
   * down, and a long session never accumulates suspended contexts.
   */
  const closeTakeContext = async () => {
    const context = takeContextRef.current;
    takeContextRef.current = null;
    if (!context || typeof context.close !== 'function') return;
    try {
      if (context.state !== 'closed') await context.close();
    } catch {
      // Already closed by the browser (tab backgrounded / device change).
    }
  };

  /**
   * `outputLatency` is how long after the audio clock sound actually leaves this
   * device. It is the one browser-reported number that explains a late vocal, so
   * it is worth telling the user when a browser does not expose it.
   */
  const outputLatencyUnknown = typeof window !== 'undefined'
    && 'AudioContext' in window
    && !(('outputLatency' in AudioContext.prototype));

  const handleRecordClick = () => {
    if (stateRef.current === 'recording') void stopAndSave();
    else void start();
  };

  useEffect(() => () => {
    clearTimer();
    const recorder = recorderRef.current;
    if (recorder) void recorder.stop().catch(() => undefined);
    if (monitorRef.current) void monitorRef.current.dispose().catch(() => undefined);
    const context = takeContextRef.current;
    takeContextRef.current = null;
    if (context && context.state !== 'closed' && typeof context.close === 'function') {
      void context.close().catch(() => undefined);
    }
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
        One Record button: press it to start, press the same button to stop and save. Clean dry capture
        (Auto-Pitch &amp; voice effects OFF). Backing tracks play in sync at monitor volume during the take
        and keep their original volumes afterwards.
      </p>
      <label className="field">
        <span>Input device</span>
        <select value={deviceId} aria-label="Microphone input device" onChange={(e) => setDeviceId(e.target.value)} disabled={recording || busy}>
          <option value="">System default</option>
          {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${d.deviceId.slice(0, 6)}`}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Record onto track</span>
        <select
          value={effectiveTargetId}
          aria-label="Recording target track"
          onChange={(e) => setTargetTrackId(e.target.value)}
          disabled={recording || busy}
        >
          {projectTracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <p className="hint">
        Voice takes always stay on the track shown here. Imported audio keeps its own file name and never
        takes a Voice number; the next voice track is the next free Voice 1, 2, 3, 4…
      </p>

      <label className="field checkbox">
        <input
          type="checkbox"
          checked={playBackground}
          aria-label="Play existing tracks in background while recording"
          onChange={(e) => setPlayBackground(e.target.checked)}
          disabled={recording || busy}
        />
        <span>
          Play backing tracks during recording ({availableBackingCount} ready)
          {bgActiveTracks > 0 ? ` · playing ${bgActiveTracks}` : ''}
        </span>
      </label>
      {playBackground && (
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
            onChange={(e) => {
              const value = Number(e.target.value);
              setBgMonitorLevel(value);
              monitorRef.current?.setMonitorLevel(value);
            }}
            disabled={busy && !recording}
          />
        </label>
      )}

      <label className="field">
        <span>Record start position (seconds) — playhead: {formatTime(position)}</span>
        <input type="number" step={0.001} min={0} value={Number(startPosition.toFixed(3))} aria-label="Recording start position in seconds" onChange={(e) => { setPositionTouched(true); setStartPosition(Number(e.target.value) || 0); }} disabled={recording || busy} />
      </label>
      <label className="field checkbox">
        <input type="checkbox" checked={replaceTake} aria-label="Replace previous take at this position" onChange={(e) => setReplaceTake(e.target.checked)} disabled={recording || busy} />
        <span>Replace a previous take on this same track and position (never touches imported audio)</span>
      </label>
      <label className="field">
        <span>Count-in (seconds): {countIn}</span>
        <input
          type="number"
          min={0}
          max={8}
          step={0.5}
          value={countIn}
          aria-label="Count-in duration in seconds"
          onChange={(e) => setCountIn(Number(e.target.value) || 0)}
          disabled={recording || busy}
        />
      </label>
      <label className="field">
        <span>Input latency calibration: {calibrationMs} ms</span>
        <input
          type="number"
          min={0}
          max={400}
          step={1}
          value={calibrationMs}
          aria-label="Microphone input latency calibration in milliseconds"
          onChange={(e) => {
            const value = Math.max(0, Math.min(400, Math.round(Number(e.target.value) || 0)));
            void store.updateSettings({ recordingLatencyOffsetMs: value });
          }}
          disabled={recording || busy}
        />
      </label>
      <p className="hint">
        Each take is aligned from measured audio-clock timestamps plus the latency this device reports
        ({measuredCaptureLatency !== null
          ? `${Math.round(measuredCaptureLatency * 1000)} ms measured round-trip`
          : 'no round-trip measurement yet'}). Use the field above only for an extra correction you
        measured yourself.
      </p>
      <label className="field checkbox">
        <input type="checkbox" checked={monitoring} aria-label="Headphone monitoring" onChange={(e) => { setMonitoring(e.target.checked); recorderRef.current?.setMonitoring(e.target.checked); }} />
        <span>Microphone headphone monitoring (OFF avoids feedback)</span>
      </label>

      {/* Decorative visual input level meter — hidden from screen readers. */}
      <div className="level-meter" aria-hidden="true">
        <div className="level-fill" style={{ width: `${Math.min(100, level * 400)}%` }} />
      </div>

      {/* Visual-only timing/status. Not a live region; never announced. */}
      <div className="timer" aria-live="off">
        <span aria-hidden="true">{formatTime(elapsed)}</span>
        {status ? <span aria-hidden="true"> · {status}</span> : null}
      </div>

      {outputLatencyUnknown && !recording && (
        <p className="hint">
          This browser does not report speaker latency, so a small timing difference can remain.
          If your voice still sounds late after recording, measure the difference once and put it in
          the calibration field above, or use Chrome on Android where it is reported automatically.
        </p>
      )}
      {error && <div className="error" role="alert">{error}</div>}

      <div className="row">
        {/*
          The one and only Record control.
          - Same element before, during and after a take (never unmounted).
          - Visible text and accessible name are always exactly "Record".
          - Never disabled while recording, so accessible focus can never leave it.
          - No aria-live, no aria-pressed, no changing name: activating it while
            recording must not make a screen reader speak.
        */}
        <button
          type="button"
          className={`btn ${recording ? 'btn-danger' : 'btn-primary'} btn-record`}
          onClick={handleRecordClick}
          disabled={stateRef.current === 'saving' || (busy && !recording)}
          aria-describedby="record-help"
        >
          <Square size={16} aria-hidden="true" />
          <span>Record</span>
        </button>
        <span id="record-help" className="sr-only">
          Press once to start recording, press the same button again to stop and save the take.
        </span>
        {recording && <span className="hint" aria-live="off">Recording · press Record to stop and save</span>}
        {!recording && armState === 'arming' && <span className="hint" aria-live="off">Getting the microphone ready…</span>}
        {!recording && armState === 'count-in' && (
          <span className="hint" aria-live="off" aria-hidden="true">
            Count-in {Math.ceil(countInRemaining)}…
          </span>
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
                  <button type="button" className="btn btn-xs" aria-label={`Delete take ${take.name}`} onClick={() => store.deleteClip(take.id)} disabled={recording || busy}>Delete</button>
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
