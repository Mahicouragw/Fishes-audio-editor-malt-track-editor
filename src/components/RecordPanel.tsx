import { useEffect, useMemo, useRef, useState } from 'react';
import { PcmRecorder } from '../audio/recorder';
import {
  BackgroundPlaybackMonitor,
  collectAudibleBackgroundClips,
  DEFAULT_RECORDING_DUCK_LEVEL,
} from '../audio/backgroundMonitor';
import type { ProjectStore } from '../store/projectStore';
import { formatTime } from '../types';

export function RecordPanel({ store, position }: { store: ProjectStore; position: number }) {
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

  const getMonitor = () => {
    if (!monitorRef.current) monitorRef.current = new BackgroundPlaybackMonitor();
    return monitorRef.current;
  };

  useEffect(() => {
    PcmRecorder.listInputDevices().then(setDevices).catch(() => setDevices([]));
  }, []);

  const targetTrackId = store.project.selectedTrackId ?? store.project.tracks[0]?.id ?? '';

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

  const handleBgMonitorChange = (value: number) => {
    setBgMonitorLevel(value);
    monitorRef.current?.setMonitorLevel(value);
  };

  const start = async () => {
    setError('');
    const recorder = new PcmRecorder();
    recorderRef.current = recorder;
    setStatus(countIn > 0 ? `Count-in ${countIn}s` : 'Requesting microphone');
    try {
      await recorder.start({
        deviceId: deviceId || undefined,
        countInSeconds: countIn,
        monitoring,
        onCountIn: (remaining) => setStatus(`Count-in ${remaining.toFixed(1)}s`),
      });

      // Automatically play existing recorded tracks in background, ducked to ~38% (user-adjustable)
      // without ever mutating original track volumes in the project.
      let playingTracks = 0;
      if (playBackground && availableBackingCount > 0) {
        const monResult = await getMonitor().start(store.project, {
          startAt: startPosition,
          duckLevel: bgMonitorLevel,
          excludeTrackId: replaceTake ? targetTrackId || undefined : undefined,
        });
        if (monResult.started) {
          playingTracks = monResult.trackCount;
        }
      }
      setBgActiveTracks(playingTracks);
      setRecording(true);
      setPaused(false);
      setStatus(
        playingTracks > 0
          ? `Recording (background ducked to ${Math.round(bgMonitorLevel * 100)}%)`
          : 'Recording (dry)',
      );
      store.announce(
        playingTracks > 0
          ? `Recording started with ${playingTracks} background track${playingTracks > 1 ? 's' : ''} ducked to ${Math.round(bgMonitorLevel * 100)} percent`
          : 'Recording started',
      );
      timerRef.current = setInterval(() => {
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
    if (timerRef.current) clearInterval(timerRef.current);
    // Stop ducked background monitoring immediately; original track volumes were never modified.
    monitorRef.current?.stop();
    setBgActiveTracks(0);
    setSaving(true);
    setStatus('Saving recording');
    try {
      const result = await recorder.stop();
      setRecording(false);
      setPaused(false);
      setElapsed(0);
      setLevel(0);
      if (save) {
        const target = store.project.selectedTrackId ?? store.project.tracks[0]?.id;
        if (!target) throw new Error('No track selected for recording');
        // Compensate estimated input latency first so both the search and the
        // insertion use the same latency-corrected timeline position.
        const at = Math.max(0, startPosition - result.latencySeconds);
        if (replaceTake) {
          for (const take of store.project.recordings) {
            if (take.trackId === target && Math.abs(take.start - at) < 0.05) {
              store.deleteClip(take.id);
            }
          }
        }
        await store.importAudioData(result.data, `Take ${new Date().toLocaleTimeString()}`, target, at, { recording: true });
        store.announce(`Recording saved at ${formatTime(at)}: ${formatTime(result.duration)}. Background tracks restored to original volume.`);
        setStatus(`Saved ${formatTime(result.duration)} at ${formatTime(at)}`);
      } else {
        setStatus('Take discarded');
        store.announce('Take discarded');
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
      setPaused(false);
      setStatus('Recording');
    } else {
      r.pause();
      monitorRef.current?.stop();
      setPaused(true);
      setStatus('Paused');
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
        Clean dry capture by default (Auto-Pitch &amp; voice effects OFF). Existing tracks automatically play in sync during recording, ducked to {Math.round(bgMonitorLevel * 100)}%, and remain at their original volumes when stopped.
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

      {/* Automatic background playback & adjustable ducked monitor volume */}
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
          <span>Background monitor volume (ducked): {Math.round(bgMonitorLevel * 100)}%</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={bgMonitorLevel}
            aria-label="Background monitor volume while recording"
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
      <label className="field checkbox">
        <input type="checkbox" checked={monitoring} aria-label="Headphone monitoring" onChange={(e) => { setMonitoring(e.target.checked); recorderRef.current?.setMonitoring(e.target.checked); }} />
        <span>Microphone headphone monitoring (OFF avoids feedback)</span>
      </label>
      <div className="level-meter" aria-label={`Input level ${Math.round(Math.min(1, level * 4) * 100)} percent`} role="progressbar" aria-valuenow={Math.round(Math.min(1, level * 4) * 100)} aria-valuemin={0} aria-valuemax={100}>
        <div className="level-fill" style={{ width: `${Math.min(100, level * 400)}%` }} />
      </div>
      <div className="timer" aria-live="polite">{formatTime(elapsed)} {status ? `· ${status}` : ''}</div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row">
        {!recording ? (
          <button type="button" className="btn btn-primary" aria-label="Start recording" onClick={start} disabled={saving}>Start recording</button>
        ) : (
          <>
            <button type="button" className="btn" aria-label={paused ? 'Resume recording' : 'Pause recording'} onClick={togglePause}>{paused ? 'Resume' : 'Pause'}</button>
            <button type="button" className="btn btn-primary" aria-label="Stop and save recording" onClick={() => stop(true)} disabled={saving}>Stop and save</button>
            <button type="button" className="btn btn-danger" aria-label="Stop and discard take" onClick={() => stop(false)} disabled={saving}>Discard take</button>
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
