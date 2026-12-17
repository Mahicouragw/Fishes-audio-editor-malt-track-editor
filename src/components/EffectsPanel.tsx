import { useEffect, useState } from 'react';
import type { HarmonyLayer, RangeEffect, Track } from '../types';
import { formatTime, parseTime, makeId } from '../types';
import { AccessibleProgress } from './AccessibleProgress';

export function describeSemis(semis: number): string {
  if (semis === 0) return 'original pitch';
  return `${semis > 0 ? 'plus' : 'minus'} ${Math.abs(semis)} semitones`;
}

export function TrackControls({ track, busy, onPitch, onPreviewPitch, onPreviewOriginal, onVolume, onPan, onDelay, onMute, onSolo, onRename, onDuplicate, onDuplicateLR, onDelete }: {
  track: Track;
  busy: boolean;
  onPitch: (semis: number, cents: number) => void;
  onPreviewPitch: (semis: number, cents: number) => void;
  onPreviewOriginal: () => void;
  onVolume: (v: number) => void;
  onPan?: (v: number) => void;
  onDelay?: (d: { ms?: number; feedback?: number; mix?: number }) => void;
  onMute: () => void; onSolo: () => void; onRename: (n: string) => void; onDuplicate: () => void; onDuplicateLR?: () => void; onDelete: () => void;
}) {
  const [name, setName] = useState(track.name);
  const [pendingSemis, setPendingSemis] = useState(track.pitchSemis);
  const [pendingCents, setPendingCents] = useState(track.pitchFineCents);

  // Sync with the store when it changes outside this panel (undo/redo, apply).
  useEffect(() => {
    setPendingSemis(track.pitchSemis);
    setPendingCents(track.pitchFineCents);
  }, [track.pitchSemis, track.pitchFineCents, track.id]);

  useEffect(() => {
    setName(track.name);
  }, [track.id, track.name]);

  const dirty = pendingSemis !== track.pitchSemis || pendingCents !== track.pitchFineCents;

  return (
    <section className="panel" aria-label={`${track.name} controls`}>
      <h3 className="panel-title">Track: {track.name}</h3>
      <label className="field">
        <span>Track name</span>
        <input type="text" value={name} aria-label={`${track.name} name`} onChange={(e) => setName(e.target.value)} onBlur={() => { if (name !== track.name) onRename(name); }} />
      </label>
      <div className="row">
        <button type="button" className={`btn ${track.muted ? 'btn-active' : ''}`} aria-pressed={track.muted} aria-label={`${track.muted ? 'Unmute' : 'Mute'} ${track.name}`} onClick={onMute}>{track.muted ? 'Unmute' : 'Mute'}</button>
        <button type="button" className={`btn ${track.solo ? 'btn-active' : ''}`} aria-pressed={track.solo} aria-label={`${track.solo ? 'Unsolo' : 'Solo'} ${track.name}`} onClick={onSolo}>Solo</button>
        <button type="button" className="btn" aria-label={`Duplicate ${track.name}`} onClick={onDuplicate}>Duplicate</button>
        <button type="button" className="btn" aria-label={`Duplicate ${track.name} to left and right — original left, copy right`} onClick={() => onDuplicateLR?.()}>Duplicate L/R</button>
        <button type="button" className="btn btn-danger" aria-label={`Delete ${track.name}`} onClick={onDelete}>Delete</button>
      </div>
      <label className="field">
        <span>Volume: {Math.round(track.volume * 100)}%</span>
        <input type="range" min={0} max={2} step={0.01} value={track.volume} aria-label={`${track.name} volume`} aria-valuetext={`${Math.round(track.volume * 100)} percent`} onChange={(e) => onVolume(Number(e.target.value))} />
      </label>
      <label className="field">
        <span>Pan: {(track.pan ?? 0) === 0 ? 'Centre' : (track.pan ?? 0) < 0 ? `Left ${Math.round(-(track.pan ?? 0) * 100)}%` : `Right ${Math.round((track.pan ?? 0) * 100)}%`}</span>
        <input
          type="range"
          min={-1}
          max={1}
          step={0.01}
          value={track.pan ?? 0}
          aria-label={`${track.name} pan, left to right`}
          aria-valuetext={(track.pan ?? 0) === 0 ? 'Centre' : (track.pan ?? 0) < 0 ? `Left ${Math.round(-(track.pan ?? 0) * 100)} percent` : `Right ${Math.round((track.pan ?? 0) * 100)} percent`}
          onChange={(e) => onPan?.(Number(e.target.value))}
        />
      </label>
      <fieldset className="field">
        <legend>Delay (echo)</legend>
        <label className="field">
          <span>Time: {Math.round(track.delayMs ?? 0)} ms</span>
          <input
            type="range"
            min={0}
            max={1000}
            step={5}
            value={track.delayMs ?? 0}
            aria-label={`${track.name} delay time in milliseconds`}
            aria-valuetext={`${Math.round(track.delayMs ?? 0)} milliseconds`}
            onChange={(e) => onDelay?.({ ms: Number(e.target.value) })}
          />
        </label>
        <label className="field">
          <span>Repeat: {Math.round((track.delayFeedback ?? 0.35) * 100)}%</span>
          <input
            type="range"
            min={0}
            max={0.95}
            step={0.05}
            value={track.delayFeedback ?? 0.35}
            aria-label={`${track.name} delay repeat amount`}
            aria-valuetext={`${Math.round((track.delayFeedback ?? 0.35) * 100)} percent`}
            onChange={(e) => onDelay?.({ feedback: Number(e.target.value) })}
          />
        </label>
        <label className="field">
          <span>Mix: {Math.round((track.delayMix ?? 0) * 100)}%</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={track.delayMix ?? 0}
            aria-label={`${track.name} delay mix`}
            aria-valuetext={`${Math.round((track.delayMix ?? 0) * 100)} percent`}
            onChange={(e) => onDelay?.({ mix: Number(e.target.value) })}
          />
        </label>
      </fieldset>
      <div className="field">
        <span>Pitch (preview, then apply): {describeSemis(pendingSemis)}{pendingCents ? `, ${pendingCents > 0 ? '+' : ''}${pendingCents} cents` : ''}</span>
        <div className="row">
          <button type="button" className="btn" aria-label={`Decrease pitch of ${track.name} by one semitone`} disabled={busy || pendingSemis <= -12} onClick={() => setPendingSemis((s) => Math.max(-12, s - 1))}>-1</button>
          <input
            type="range" min={-12} max={12} step={1} value={pendingSemis}
            aria-label={`${track.name} pitch, ${describeSemis(pendingSemis)}`}
            disabled={busy}
            onChange={(e) => setPendingSemis(Number(e.target.value))}
          />
          <button type="button" className="btn" aria-label={`Increase pitch of ${track.name} by one semitone`} disabled={busy || pendingSemis >= 12} onClick={() => setPendingSemis((s) => Math.min(12, s + 1))}>+1</button>
        </div>
        <label className="field">
          <span>Fine tuning (cents): {pendingCents > 0 ? `+${pendingCents}` : pendingCents}</span>
          <input type="range" min={-50} max={50} step={1} value={pendingCents} aria-label={`${track.name} fine tuning`} aria-valuetext={`${pendingCents} cents`} disabled={busy} onChange={(e) => setPendingCents(Number(e.target.value))} />
        </label>
        <div className="row">
          <button type="button" className="btn" aria-label={`Preview ${track.name} at ${describeSemis(pendingSemis)}${pendingCents ? ` ${pendingCents > 0 ? '+' : ''}${pendingCents} cents` : ''}`} disabled={busy} onClick={() => onPreviewPitch(pendingSemis, pendingCents)}>Preview</button>
          <button type="button" className="btn" aria-label={`Preview ${track.name} at original pitch`} disabled={busy} onClick={onPreviewOriginal}>Preview original</button>
          <button type="button" className="btn btn-primary" aria-label={`Apply pitch ${describeSemis(pendingSemis)} to ${track.name}`} disabled={busy || !dirty} onClick={() => onPitch(pendingSemis, pendingCents)}>Apply</button>
          <button type="button" className="btn" aria-label={`Cancel pitch change on ${track.name}`} disabled={busy || !dirty} onClick={() => { setPendingSemis(track.pitchSemis); setPendingCents(track.pitchFineCents); }}>Cancel</button>
          <button type="button" className="btn" aria-label={`Reset pitch of ${track.name} to original`} disabled={busy || (pendingSemis === 0 && pendingCents === 0)} onClick={() => { setPendingSemis(0); setPendingCents(0); }}>Reset</button>
        </div>
        <p className="hint">Pitch is a real tempo-preserving phase-vocoder shift. Applied pitch is committed to the track; Undo restores the previous value.</p>
      </div>
    </section>
  );
}

export function VocalPanel({ track, onToggle, onPitch, onPreserve, onVocalVolume, onMix, onSeparate, onPreview, busy, progress, message }: {
  track: Track;
  onToggle: (v: boolean) => void; onPitch: (s: number) => void; onPreserve: (v: boolean) => void; onVocalVolume: (v: number) => void; onMix: (v: boolean) => void;
  onSeparate: () => void; onPreview: (kind: 'original' | 'vocal' | 'processed') => void;
  busy: boolean; progress: number; message: string;
}) {
  const v = track.vocal;
  return (
    <section className="panel" aria-label="Human voice processing">
      <h3 className="panel-title">Human Voice Processing</h3>
      <button
        type="button" role="switch" aria-checked={v.enabled}
        aria-label={`Human Voice Processing, ${v.enabled ? 'on' : 'off'}`}
        className={`switch ${v.enabled ? 'on' : 'off'}`}
        disabled={busy}
        onClick={() => onToggle(!v.enabled)}
      >
        <span className="switch-track"><span className="switch-thumb" /></span>
        <span>{v.enabled ? 'ON' : 'OFF'}</span>
      </button>
      <p className="hint">When ON, pitch applies to the isolated vocal stem only (stems from real separation). When OFF, processing applies to the whole track. The original audio is never modified in place.</p>
      <div className="status">
        <span>Status: {v.status === 'not-run' ? 'not run' : v.status}</span>
        <span>{v.qualityMessage}</span>
        {v.status === 'ready' && <span>Confidence {(v.quality * 100).toFixed(0)}% · Method: {v.method === 'local-approximate' ? 'local approximate (STFT mask, not a trained model)' : 'Demucs server'}</span>}
        {v.warning && <span className="warning" role="status">{v.warning}</span>}
        {v.error && <span className="error" role="alert">{v.error}</span>}
      </div>
      {busy && <AccessibleProgress progress={progress} message={message} />}
      <div className="row">
        <button type="button" className="btn btn-primary" aria-label="Run vocal separation" onClick={onSeparate} disabled={busy}>
          {busy ? 'Separating…' : 'Run vocal separation'}
        </button>
        <button type="button" className="btn" aria-label="Preview original track audio" onClick={() => onPreview('original')} disabled={busy}>Original</button>
        <button type="button" className="btn" aria-label="Preview isolated vocal stem" onClick={() => onPreview('vocal')} disabled={busy || v.status !== 'ready' || !v.vocalAssetId}>Vocal stem</button>
        <button type="button" className="btn" aria-label="Preview processed vocals mixed with accompaniment" onClick={() => onPreview('processed')} disabled={busy || v.status !== 'ready' || !v.vocalAssetId}>Processed mix</button>
      </div>
      <label className="field">
        <span>Vocal pitch: {describeSemis(v.pitchSemis)}</span>
        <input type="range" min={-12} max={12} step={1} value={v.pitchSemis} aria-label={`Vocal pitch, ${describeSemis(v.pitchSemis)}`} disabled={busy} onChange={(e) => onPitch(Number(e.target.value))} />
      </label>
      <label className="field checkbox">
        <input type="checkbox" checked={v.preserveTempo} aria-label="Preserve tempo when pitch shifting vocals" disabled={busy} onChange={(e) => onPreserve(e.target.checked)} />
        <span>Preserve tempo (phase vocoder; unchecking uses a plain resample that changes speed)</span>
      </label>
      <label className="field">
        <span>Vocal volume: {Math.round(v.vocalVolume * 100)}%</span>
        <input type="range" min={0} max={2} step={0.01} value={v.vocalVolume} aria-label="Vocal volume, percent" disabled={busy} onChange={(e) => onVocalVolume(Number(e.target.value))} />
      </label>
      <label className="field checkbox">
        <input type="checkbox" checked={v.mixWithAccompaniment} aria-label="Mix processed vocals with original accompaniment" disabled={busy} onChange={(e) => onMix(e.target.checked)} />
        <span>Mix processed vocals with original accompaniment</span>
      </label>
      <button type="button" className="btn" aria-label="Restore original audio for this track" onClick={() => { onToggle(false); onPitch(0); }} disabled={busy}>Restore original audio</button>
      <p className="hint">Local separation is an honest approximation (REPET-style background estimate + stereo-centre + harmonic salience mask). Centred or harmonic instruments can remain in the stem. For studio quality, connect a Demucs server in Settings. This is never presented as an EQ trick.</p>
    </section>
  );
}

const HARMONY_PRESETS = [0, 3, 4, 7, -3, -4, -7];

export function HarmonyPanel({ tracks, harmonies, onCreate, onPreview, onMute, onGain, onRemove, onDuplicate, busy }: {
  tracks: Track[];
  harmonies: HarmonyLayer[];
  onCreate: (sourceId: string, targetId: string, semitones: number, vocalsOnly: boolean) => void;
  onPreview: (harmonyId: string) => void;
  onMute: (harmonyId: string, muted: boolean) => void;
  onGain: (harmonyId: string, gain: number) => void;
  onRemove: (harmonyId: string) => void;
  onDuplicate: (harmonyId: string) => void;
  busy: boolean;
}) {
  const [source, setSource] = useState(tracks[0]?.id ?? '');
  const [target, setTarget] = useState(tracks[1]?.id ?? tracks[0]?.id ?? '');
  const [semis, setSemis] = useState(7);
  const [custom, setCustom] = useState('');
  const [vocalsOnly, setVocalsOnly] = useState(false);

  // Keep selectors valid when tracks are added, removed or renamed
  useEffect(() => {
    const ids = new Set(tracks.map((t) => t.id));
    if (!ids.has(source)) setSource(tracks[0]?.id ?? '');
    if (!ids.has(target) || target === source) {
      const next = tracks.find((t) => t.id !== source)?.id ?? '';
      if (next !== target) setTarget(next);
    }
  }, [tracks, source, target]);

  const trackName = (id: string) => tracks.find((t) => t.id === id)?.name ?? 'Unknown track';
  const effectiveTarget = target === source ? (tracks.find((t) => t.id !== source)?.id ?? '') : target;
  const effectiveSemis = Number.isFinite(Number(custom)) && custom.trim() !== '' ? clampInt(Number(custom), -24, 24) : semis;

  return (
    <section className="panel" aria-label="Harmony generator">
      <h3 className="panel-title">Harmony Generator</h3>
      <p className="hint">Each layer is a real pitch-shifted signal (tempo preserved) placed on its own track at the source's start position. Layers are independently previewable, muteable, gain-adjustable, duplicable and removable.</p>
      <label className="field">
        <span>Source track</span>
        <select value={source} aria-label="Harmony source track" onChange={(e) => setSource(e.target.value)}>
          {tracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label className="field">
        <span>Target track</span>
        <select value={effectiveTarget} aria-label="Harmony target track" onChange={(e) => setTarget(e.target.value)}>
          {tracks.filter((t) => t.id !== source).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <div className="field">
        <span>Interval: {effectiveSemis >= 0 ? `+${effectiveSemis}` : effectiveSemis} semitones</span>
        <div className="row wrap">
          {HARMONY_PRESETS.map((p) => (
            <button key={p} type="button" className={`btn btn-xs ${effectiveSemis === p ? 'btn-active' : ''}`} aria-pressed={effectiveSemis === p} aria-label={`Harmony interval ${describeSemis(p)}`} onClick={() => { setSemis(p); setCustom(''); }}>{p >= 0 ? `+${p}` : p}</button>
          ))}
          <input type="number" min={-24} max={24} step={1} value={custom} placeholder="Custom" aria-label="Custom harmony semitones" onChange={(e) => setCustom(e.target.value)} />
        </div>
      </div>
      <label className="field checkbox">
        <input type="checkbox" checked={vocalsOnly} aria-label="Apply harmonization only to isolated human vocals" onChange={(e) => setVocalsOnly(e.target.checked)} />
        <span>Apply only to isolated vocals (requires separation on the source track)</span>
      </label>
      <button type="button" className="btn btn-primary" aria-label={`Create harmony ${describeSemis(effectiveSemis)} from ${trackName(source)} to ${trackName(effectiveTarget)}`} disabled={busy || !source || !effectiveTarget || !effectiveTarget} onClick={() => onCreate(source, effectiveTarget, effectiveSemis, vocalsOnly)}>Create harmony layer</button>

      {harmonies.length > 0 && (
        <ul className="region-list" aria-label="Harmony layers">
          {harmonies.map((h) => (
            <li key={h.id} className="merge-item">
              <span>
                {h.name} · {trackName(h.sourceTrackId)} → {trackName(h.targetTrackId)}
                <span className="hint" style={{ display: 'block' }}>{describeSemis(h.semitones)}{h.vocalsOnly ? ' · vocals only' : ''}</span>
              </span>
              <span className="row">
                <button type="button" className="btn btn-xs" aria-label={`Preview harmony ${h.name}`} onClick={() => onPreview(h.id)} disabled={busy}>Preview</button>
                <button type="button" className={`btn btn-xs ${h.muted ? 'btn-active' : ''}`} aria-pressed={h.muted} aria-label={`${h.muted ? 'Unmute' : 'Mute'} harmony ${h.name}`} onClick={() => onMute(h.id, !h.muted)} disabled={busy}>{h.muted ? 'Unmute' : 'Mute'}</button>
                <label className="clip-field" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span>Gain</span>
                  <input type="range" min={0} max={2} step={0.05} value={h.gain} aria-label={`Harmony ${h.name} gain, ${Math.round(h.gain * 100)} percent`} onChange={(e) => onGain(h.id, Number(e.target.value))} style={{ width: 80 }} />
                </label>
                <button type="button" className="btn btn-xs" aria-label={`Duplicate harmony ${h.name}`} onClick={() => { void onDuplicate(h.id); }} disabled={busy}>Duplicate</button>
                <button type="button" className="btn btn-xs btn-danger" aria-label={`Remove harmony ${h.name}`} onClick={() => onRemove(h.id)} disabled={busy}>Remove</button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function clampInt(v: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, v)));
}

const RANGE_HARMONY_INTERVALS = [0, 3, 4, 7, -3, -4, -7];

export function RangeEffectsPanel({ duration, selection, clipDuration, onSelection, onPreview, onApply, busy, progress, message }: {
  duration: number;
  selection: { start: number; end: number } | null;
  /** Resolves the length (seconds) of the clip this panel would act on. */
  clipDuration: () => Promise<number>;
  onSelection: (s: { start: number; end: number } | null) => void;
  onPreview: (effect: RangeEffect) => void;
  onApply: (effect: RangeEffect) => void;
  busy: boolean;
  progress: number;
  message: string;
}) {
  const [start, setStart] = useState(selection?.start ?? 5);
  const [end, setEnd] = useState(selection?.end ?? Math.min(25, duration || 25));
  const [type, setType] = useState<RangeEffect['type']>('pitch');
  const [semis, setSemis] = useState(4);
  const [intervals, setIntervals] = useState<number[]>([3, 7]);
  const [customInterval, setCustomInterval] = useState('');
  const [harmonyGain, setHarmonyGain] = useState(0.35);
  const [gain, setGain] = useState(1);
  const [reverb, setReverb] = useState(1.2);
  const [reverbMix, setReverbMix] = useState(0.35);
  const [delay, setDelay] = useState(0.25);
  const [echoMix, setEchoMix] = useState(0.3);
  const [eqLow, setEqLow] = useState(0);
  const [eqMid, setEqMid] = useState(0);
  const [eqHigh, setEqHigh] = useState(0);
  const [threshold, setThreshold] = useState(-40);
  const [validation, setValidation] = useState('');

  useEffect(() => {
    if (selection) {
      setStart(selection.start);
      setEnd(selection.end);
      setValidation('');
    }
  }, [selection]);

  const effectFromState = (): RangeEffect => ({
    id: makeId('effect'),
    type,
    start,
    end,
    enabled: true,
    params: {
      semitones: semis,
      intervals: Number.isFinite(Number(customInterval)) && customInterval.trim() !== ''
        ? [...new Set([...intervals, clampInt(Number(customInterval), -24, 24)])]
        : intervals,
      harmonyGain,
      reverbSeconds: reverb,
      reverbMix,
      echoDelay: delay,
      echoFeedback: 0.35,
      echoMix,
      eqLow,
      eqMid,
      eqHigh,
      gain,
      noiseThresholdDb: threshold,
    },
  });

  const validate = async (): Promise<boolean> => {
    if (start >= end) { setValidation('Start time must be earlier than end time.'); return false; }
    if (start < 0 || end < 0) { setValidation('Times must be zero or greater.'); return false; }
    if (end > duration + 0.001) { setValidation(`End time is beyond the project end (${formatTime(duration)}).`); return false; }
    const clipLen = await clipDuration();
    if (clipLen > 0 && (end > clipLen + 0.001 || start >= clipLen)) {
      setValidation(`The selection must fit inside the target clip (0 to ${formatTime(clipLen)}).`);
      return false;
    }
    setValidation('');
    return true;
  };

  const run = async (apply: boolean) => {
    if (busy) return;
    const ok = await validate();
    if (!ok) return;
    const effect = effectFromState();
    onSelection({ start, end });
    if (apply) onApply(effect);
    else onPreview(effect);
  };

  return (
    <section className="panel" aria-label="Time-range effects">
      <h3 className="panel-title">Selected Time-Range Effects</h3>
      <p className="hint">Only the selected range is modified; audio before and after is preserved (wet tails are added, never cut). Example: Start 00:05.000 End 00:25.000.</p>
      <div className="row">
        <label className="field">
          <span>Start</span>
          <input type="text" value={formatTime(start)} aria-label="Selection start time" onChange={(e) => { const v = parseTime(e.target.value); if (v !== null) setStart(v); }} />
          <input type="number" step={0.001} min={0} value={Number(start.toFixed(3))} aria-label="Selection start in seconds (0.001 = 1 millisecond)" onChange={(e) => setStart(Number(e.target.value) || 0)} />
        </label>
        <label className="field">
          <span>End</span>
          <input type="text" value={formatTime(end)} aria-label="Selection end time" onChange={(e) => { const v = parseTime(e.target.value); if (v !== null) setEnd(v); }} />
          <input type="number" step={0.001} min={0} value={Number(end.toFixed(3))} aria-label="Selection end in seconds (0.001 = 1 millisecond)" onChange={(e) => setEnd(Number(e.target.value) || 0)} />
        </label>
      </div>
      <label className="field">
        <span>Effect</span>
        <select value={type} aria-label="Range effect type" onChange={(e) => setType(e.target.value as RangeEffect['type'])}>
          <option value="pitch">Pitch shift</option>
          <option value="harmony">Harmony (layers)</option>
          <option value="reverb">Reverb</option>
          <option value="echo">Echo / Delay</option>
          <option value="eq">Equalization</option>
          <option value="volume">Volume</option>
          <option value="fadeIn">Fade in</option>
          <option value="fadeOut">Fade out</option>
          <option value="noiseReduction">Noise reduction</option>
        </select>
      </label>
      {type === 'pitch' && (
        <label className="field">
          <span>Semitones: {describeSemis(semis)}</span>
          <input type="range" min={-12} max={12} step={1} value={semis} aria-label={`Range pitch, ${describeSemis(semis)}`} onChange={(e) => setSemis(Number(e.target.value))} />
        </label>
      )}
      {type === 'harmony' && (
        <>
          <div className="field">
            <span>Intervals</span>
            <div className="row wrap">
              {RANGE_HARMONY_INTERVALS.map((p) => (
                <button key={p} type="button" className={`btn btn-xs ${intervals.includes(p) ? 'btn-active' : ''}`} aria-pressed={intervals.includes(p)} aria-label={`Interval ${describeSemis(p)}`} onClick={() => setIntervals((prev) => prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p])}>{p >= 0 ? `+${p}` : p}</button>
              ))}
              <input type="number" min={-24} max={24} step={1} value={customInterval} placeholder="Custom" aria-label="Custom harmony interval in semitones" onChange={(e) => setCustomInterval(e.target.value)} />
            </div>
          </div>
          <label className="field">
            <span>Harmony level: {Math.round(harmonyGain * 100)}%</span>
            <input type="range" min={0} max={1} step={0.05} value={harmonyGain} aria-label="Harmony level" onChange={(e) => setHarmonyGain(Number(e.target.value))} />
          </label>
        </>
      )}
      {type === 'volume' && (
        <label className="field">
          <span>Gain: {gain.toFixed(2)}×</span>
          <input type="range" min={0} max={2} step={0.01} value={gain} aria-label="Range volume gain" onChange={(e) => setGain(Number(e.target.value))} />
        </label>
      )}
      {type === 'reverb' && (
        <div className="row">
          <label className="field">
            <span>Reverb size: {reverb.toFixed(2)}s</span>
            <input type="range" min={0.2} max={3} step={0.1} value={reverb} aria-label="Reverb size in seconds" onChange={(e) => setReverb(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>Wet: {Math.round(reverbMix * 100)}%</span>
            <input type="range" min={0} max={1} step={0.05} value={reverbMix} aria-label="Reverb wet mix" onChange={(e) => setReverbMix(Number(e.target.value))} />
          </label>
        </div>
      )}
      {type === 'echo' && (
        <div className="row">
          <label className="field">
            <span>Delay: {delay.toFixed(2)}s</span>
            <input type="range" min={0.05} max={1} step={0.01} value={delay} aria-label="Echo delay in seconds" onChange={(e) => setDelay(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>Mix: {Math.round(echoMix * 100)}%</span>
            <input type="range" min={0} max={1} step={0.01} value={echoMix} aria-label="Echo mix" onChange={(e) => setEchoMix(Number(e.target.value))} />
          </label>
        </div>
      )}
      {type === 'eq' && (
        <div className="row">
          <label className="field"><span>Low {eqLow}dB</span><input type="range" min={-12} max={12} step={1} value={eqLow} aria-label="EQ low shelf gain in decibels" onChange={(e) => setEqLow(Number(e.target.value))} /></label>
          <label className="field"><span>Mid {eqMid}dB</span><input type="range" min={-12} max={12} step={1} value={eqMid} aria-label="EQ mid gain in decibels" onChange={(e) => setEqMid(Number(e.target.value))} /></label>
          <label className="field"><span>High {eqHigh}dB</span><input type="range" min={-12} max={12} step={1} value={eqHigh} aria-label="EQ high shelf gain in decibels" onChange={(e) => setEqHigh(Number(e.target.value))} /></label>
        </div>
      )}
      {type === 'noiseReduction' && (
        <label className="field"><span>Threshold {threshold} dB</span><input type="range" min={-60} max={-10} step={1} value={threshold} aria-label="Noise reduction threshold in decibels" onChange={(e) => setThreshold(Number(e.target.value))} /></label>
      )}
      {validation && <div className="error" role="alert">{validation}</div>}
      {busy && <AccessibleProgress progress={progress} message={message} />}
      <div className="row">
        <button type="button" className="btn btn-primary" aria-label="Apply effect to selected range" disabled={busy} onClick={() => run(true)}>Apply to Selection</button>
        <button type="button" className="btn" aria-label="Preview effect on selected range without applying" disabled={busy} onClick={() => run(false)}>Preview</button>
        <button type="button" className="btn" aria-label="Clear selection" onClick={() => onSelection(null)}>Clear</button>
      </div>
    </section>
  );
}
