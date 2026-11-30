import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PcmRecorder } from '../audio/recorder';
import {
  BackgroundPlaybackMonitor,
  collectAudibleBackgroundClips,
  DEFAULT_RECORDING_DUCK_LEVEL,
} from '../audio/backgroundMonitor';
import { computeRecordingAlignment, trimAudioHead } from '../audio/recordingSync';
import type { ProjectStore } from '../store/projectStore';
import { formatTime } from '../types';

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
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [recording, setRecording] = useState(false);
  const [paused, setPaused] = useState(false);
  const [startPosition, setStartPosition] = useState(0);
  const [replaceTake, setReplaceTake] = useState(true);
  const [saving, setSaving] = useState(false);
  const recorderRef = useRef<PcmRecorder | null>(null);
  const monitorRef = useRef<BackgroundPlaybackMonitor | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopButtonRef = useRef<HTMLButtonElement>(null);
  const startButtonRef = useRef<HTMLButtonElement>(null);
  const focusMovedRef = useRef(false);
  const hadActiveTakeRef = useRef(false);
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

  const targetTrackId = store.project.selectedTrackId ?? store.project.tracks[0]?.id ?? '';
  const calibrationMs = store.settings.recordingLatencyOffsetMs ?? 0;

  const availableBackingCount = useMemo(() => {
    const items = collectAudibleBackgroundClips(
      store.project,
      replaceTake ? targetTrackId || undefined : undefined,
    );
    return new Set(items.map((i) => i.track.id)).size;
  }, [store.project, replaceTake, targetTrackId]);

  // Keep "place at playhead" in sync unless the user typed a custom value.
  const [positionTouched, setPositionTouched] = useState(false);
  useEffect(() => {
    if (!positionTouched && !recording) setStartPosition(Number(position.toFixed(3)));
  }, [position, positionTouched, recording]);

  /**
   * Move accessibility focus to the (stable, timer-free) Stop button once the
   * recording UI is on screen. Guarded by a ref so timer/level/volume updates
   * can never steal focus again; nothing else is focused during recording.
   */
  useLayoutEffect(() => {
    if (!recording) return;
    hadActiveTakeRef.current = true;
    if (focusMovedRef.current) return;
    focusMovedRef.current = true;
    stopButtonRef.current?.focus({ preventScroll: true });
  }, [recording]);

  // When recording ends the Stop button disappears; give focus back to Start
  // instead of leaving TalkBack on the document body.
  useLayoutEffect(() => {
    if (recording || saving) return;
    if (!hadActiveTakeRef.current) return;
    hadActiveTakeRef.current = false;
    focusMovedRef.current = false;
    const active = typeof document === 'undefined' ? null : document.activeElement;
    if (!active || active === document.body) startButtonRef.current?.focus({ preventScroll: true });
  }, [recording, saving]);

  const handleBgMonitorChange = (value: number) => {
    setBgMonitorLevel(value);
    monitorRef.current?.setMonitorLevel(value);
  };

  const start = async () => {
    setError('');
    onPrepareRecording?.();
    const recorder = new PcmRecorder();
    recorderRef.current = recorder;
    const intendedStart = Math.max(0, Number(startPosition.toFixed(3)) || 0);
    intendedStartRef.current = intendedStart;
    targetTrackRef.current = targetTrackId;
    playbackOriginRef.current = null;
    playbackTimelineStartRef.current = null;
    focusMovedRef.current = false;
    if (countIn > 0) {
      setStatus(`Count-in ${countIn}s`);
      store.announce(`Count-in ${countIn} seconds.`);
    } else {
      setStatus('Starting microphone');
    }
    try {
      await recorder.start({
        deviceId: deviceId || undefined,
        countInSeconds: countIn,
        monitoring,
        // Visual-only countdown update (never inside an aria-live region)
        onCountIn: (remaining) => setStatus(`Count-in ${remaining.toFixed(1)}s`),
      });

      // Automatically play existing recorded tracks in background, ducked to ~38% (user-adjustable)
      // without ever mutating original track volumes in the project.
      // The monitor runs on the recorder's AudioContext so capture and playback
      // share one clock and can be aligned from measured timestamps.
      let playingTracks = 0;
      if (playBackground && availableBackingCount > 0) {
        const monResult = await getMonitor().start(store.project, {
          startAt: intendedStart,
          duckLevel: bgMonitorLevel,
          excludeTrackId: replaceTake ? targetTrackId || undefined : undefined,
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
      // Announce ONCE at recording start (never repeat ducking percentage or timer ticks)
      store.announce(
        playingTracks > 0
          ? 'Recording started. Background music is playing.'
          : 'Recording started.',
      );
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
    }
  };

  const stop = async (save: boolean) => {
    const recorder = recorderRef.current;
    if (!recorder) return;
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
    if (save) {
      store.announce('Recording stopped. Saving your take.');
    }
    try {
      const result = await recorder.stop();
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
        });
        const data = trimAudioHead(result.data, alignment.trimStartSeconds);
        const at = alignment.clipStart;
        if (replaceTake) {
          for (const take of store.project.recordings) {
            if (take.trackId === target && Math.abs(take.start - at) < 0.2) {
              store.deleteClip(take.id);
            }
          }
        }
        const savedDuration = data.length / data.sampleRate;
        await store.importAudioData(data, `Take ${new Date().toLocaleTimeString()}`, target, at, { recording: true });
        store.announce('Recording saved.');
        setStatus(`Saved ${formatTime(savedDuration)} at ${formatTime(at)}`);
      } else {
        setStatus('Take discarded');
        store.announce('Recording stopped. Take discarded.');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      recorderRef.current = null;
      setSaving(false);
    }
  };

  const togglePause = () => {
    const r = recorderRef.current;
    if (!r) return;
    if (paused) {
      r.resume();
      void monitorRef.current?.resume().catch(() => undefined);
      setPaused(false);
      setStatus(bgActiveTracks > 0 ? 'Recording with background playback' : 'Recording');
      store.announce('Recording resumed.');
    } else {
      r.pause();
      monitorRef.current?.pause();
      setPaused(true);
      setStatus('Paused');
      store.announce('Recording paused.');
    }
  };

  useEffect(() => () => {
    if (timerRef.current) clearInterval(timerRef.current);
    const recorder = recorderRef.current;
    if (recorder) void recorder.stop().catch(() => undefined);
    if (monitorRef.current) void monitorRef.current.dispose().catch(() => undefined);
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
        Clean dry capture by default (Auto-Pitch &amp; voice effects OFF). Existing tracks automatically play in sync during recording at reduced monitor volume and remain at their original volumes when stopped.
      </p>
      <label className="field">
        <span>Input device</span>
        <select value={deviceId} aria-label="Microphone input device" onChange={(e) => setDeviceId(e.target.value)} disabled={recording}>
          <option value="">System default</option>
          {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${d.deviceId.slice(0, 6)}`}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Target track</span>
        <select value={targetTrackId} aria-label="Recording target track" onChange={(e) => store.selectTrack(e.target.value)} disabled={recording}>
          {store.project.tracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>

      {/* Automatic background playback & adjustable monitor volume (accessible on focus, never spams live regions) */}
      <label className="field checkbox">
        <input
          type="checkbox"
          checked={playBackground}
          aria-label="Play existing tracks in background while recording"
          onChange={(e) => setPlayBackground(e.target.checked)}
          disabled={recording}
        />
        <span>
          Auto-play background tracks ({availableBackingCount} ready)
          {bgActiveTracks > 0 ? ` · Playing ${bgActiveTracks}` : ''}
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
            onChange={(e) => handleBgMonitorChange(Number(e.target.value))}
          />
        </label>
      )}

      <label className="field">
        <span>Record start position (seconds) — playhead: {formatTime(position)}</span>
        <input type="number" step={0.001} min={0} value={Number(startPosition.toFixed(3))} aria-label="Recording start position in seconds" onChange={(e) => { setPositionTouched(true); setStartPosition(Number(e.target.value) || 0); }} disabled={recording} />
      </label>
      <label className="field checkbox">
        <input type="checkbox" checked={replaceTake} aria-label="Replace previous take at this position" onChange={(e) => setReplaceTake(e.target.checked)} disabled={recording} />
        <span>Replace previous take at this position (retake)</span>
      </label>
      <label className="field">
        <span>Count-in (seconds): {countIn}</span>
        <input type="number" min={0} max={8} step={0.5} value={countIn} aria-label="Count-in duration in seconds" onChange={(e) => setCountIn(Number(e.target.value) || 0)} disabled={recording} />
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
          disabled={recording}
        />
      </label>
      <p className="hint">
        Takes are placed from measured capture and playback timestamps, so 0 ms applies no fixed compensation. Only raise this if you have measured your own device&apos;s microphone delay.
      </p>
      <label className="field checkbox">
        <input type="checkbox" checked={monitoring} aria-label="Headphone monitoring" onChange={(e) => { setMonitoring(e.target.checked); recorderRef.current?.setMonitoring(e.target.checked); }} />
        <span>Microphone headphone monitoring (OFF avoids feedback)</span>
      </label>

      {/* Decorative visual input level meter — hidden from screen readers so 80ms updates never interrupt singing */}
      <div className="level-meter" aria-hidden="true">
        <div className="level-fill" style={{ width: `${Math.min(100, level * 400)}%` }} />
      </div>

      {/* Visual-only recording timer & status — NEVER an aria-live region (discrete events announce via store.announce) */}
      <div className="timer" aria-live="off">
        <span aria-hidden="true">{formatTime(elapsed)}</span>
        {status ? <span> · {status}</span> : null}
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      <div className="row">
        {!recording ? (
          <button ref={startButtonRef} type="button" className="btn btn-primary" aria-label="Start recording" onClick={start} disabled={saving}>Start recording</button>
        ) : (
          <>
            <button type="button" className="btn" aria-label={paused ? 'Resume recording' : 'Pause recording'} onClick={togglePause}>{paused ? 'Resume' : 'Pause'}</button>
            <button ref={stopButtonRef} type="button" className="btn btn-primary" aria-label="Stop and save recording" onClick={() => stop(true)} disabled={saving}>Stop and save</button>
            <button type="button" className="btn btn-danger" aria-label="Discard take" onClick={() => stop(false)} disabled={saving}>Discard take</button>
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
                  <button type="button" className="btn btn-xs" aria-label={`Delete take ${take.name}`} onClick={() => store.deleteClip(take.id)} disabled={recording}>Delete</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
