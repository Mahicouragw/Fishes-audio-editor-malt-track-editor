import { useCallback, useEffect, useRef, useState } from 'react';
import type { Clip, Project } from '../types';
import { formatTime } from '../types';
import { loadAudioData } from '../storage/assets';

function Waveform({ assetId, height = 48 }: { assetId: string; height?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState('');

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const clientWidth = canvas.clientWidth;
    if (clientWidth <= 0) return;
    void (async () => {
      try {
        const data = await loadAudioData(assetId);
        if (!canvasRef.current) return;
        const dpr = window.devicePixelRatio || 1;
        const width = Math.max(1, Math.round(canvasRef.current.clientWidth * dpr));
        const h = Math.max(1, Math.round(height * dpr));
        canvasRef.current.width = width;
        canvasRef.current.height = h;
        const ctx = canvasRef.current.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, width, h);
        const channel = data.channels[0];
        if (!channel || !channel.length) return;
        const mid = h / 2;
        ctx.strokeStyle = '#8b5cf6';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        const step = Math.max(1, Math.floor(channel.length / width));
        for (let x = 0; x < width; x++) {
          const start = Math.floor((x / width) * channel.length);
          let min = 1;
          let max = -1;
          for (let i = start; i < Math.min(channel.length, start + step); i++) {
            const v = channel[i];
            if (v < min) min = v;
            if (v > max) max = v;
          }
          const y1 = mid + min * mid * 0.9;
          const y2 = mid + max * mid * 0.9;
          ctx.moveTo(x, y1);
          ctx.lineTo(x, y2);
        }
        ctx.stroke();
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, [assetId, height]);

  useEffect(() => {
    setError('');
    draw();
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => draw());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [draw]);

  if (error) return <div className="waveform-error" role="alert">Waveform: {error}</div>;
  return <canvas ref={canvasRef} className="waveform" style={{ height }} aria-hidden="true" />;
}

/**
 * Move-by-time presets for clip editing — from a single millisecond up to a
 * full hour, so a clip can be nudged a hair earlier/later or dragged across
 * the whole song. Exact values, never rounded.
 */
export const MOVE_STEP_OPTIONS: Array<{ seconds: number; label: string; spoken: string }> = [
  { seconds: 0.001, label: '1 ms', spoken: '1 millisecond' },
  { seconds: 0.005, label: '5 ms', spoken: '5 milliseconds' },
  { seconds: 0.05, label: '50 ms', spoken: '50 milliseconds' },
  { seconds: 0.1, label: '100 ms', spoken: '100 milliseconds' },
  { seconds: 0.5, label: '500 ms', spoken: '500 milliseconds' },
  { seconds: 1, label: '1 s', spoken: '1 second' },
  { seconds: 3, label: '3 s', spoken: '3 seconds' },
  { seconds: 5, label: '5 s', spoken: '5 seconds' },
  { seconds: 10, label: '10 s', spoken: '10 seconds' },
  { seconds: 30, label: '30 s', spoken: '30 seconds' },
  { seconds: 300, label: '5 min', spoken: '5 minutes' },
  { seconds: 1800, label: '30 min', spoken: '30 minutes' },
  { seconds: 3600, label: '60 min', spoken: '60 minutes' },
];

/** Spoken form of a move step, e.g. "50 milliseconds" / "1 second" / "5 minutes". */
export function spokenStep(seconds: number): string {
  const found = MOVE_STEP_OPTIONS.find((o) => o.seconds === seconds);
  if (found) return found.spoken;
  if (seconds < 1) return `${Math.round(seconds * 1000)} milliseconds`;
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export function Timeline({
  project, position, duration, onSeek, onSelectTrack, onSelectClip, onSelectAutomationRegion, onSelection, onSelectionEnd,
  onMoveClip, onTrimClip, onSplitClip, onDeleteClip, onDuplicateClip,
}: {
  project: Project; position: number; duration: number;
  onSeek: (t: number) => void;
  onSelectTrack: (id: string) => void;
  onSelectClip: (id: string | null) => void;
  onSelectAutomationRegion?: (trackId: string, regionId: string) => void;
  onSelection: (s: { start: number; end: number } | null) => void;
  onSelectionEnd: (s: { start: number; end: number } | null) => void;
  onMoveClip: (clipId: string, start: number) => void;
  onTrimClip: (clipId: string, start: number, duration: number) => void;
  onSplitClip: (clipId: string, at: number) => void;
  onDeleteClip: (clipId: string) => void;
  onDuplicateClip?: (clipId: string) => void;
}) {
  const rulerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ mode: 'seek' | 'select'; anchor: number } | null>(null);
  /** How far one tap of Earlier/Later moves a clip — the musician's choice. */
  const [moveStep, setMoveStep] = useState(0.1);
  /** The exact time, in seconds, for "Split at time" — typed by the user. */
  const [splitTime, setSplitTime] = useState('');
  /** A split time is usable only when it falls strictly inside the clip. */
  const splitAtValid = (clip: Clip): boolean => {
    if (splitTime.trim() === '') return false;
    const t = Number(splitTime);
    return Number.isFinite(t) && t > clip.start && t < clip.start + clip.duration;
  };

  /** Every clip on the timeline, in time order — for Previous/Next navigation. */
  const allClips = project.tracks
    .flatMap((t) => t.clips.map((c) => ({ track: t, clip: c })))
    .sort((a, b) => a.clip.start - b.clip.start || a.clip.id.localeCompare(b.clip.id));

  const goToClip = useCallback((direction: -1 | 1) => {
    if (allClips.length === 0) return;
    const selectedId = project.selectedClipId;
    const index = selectedId ? allClips.findIndex((e) => e.clip.id === selectedId) : -1;
    const next = direction === 1
      ? allClips[Math.min(allClips.length - 1, index + 1)]
      : allClips[Math.max(0, index - 1)];
    if (!next) return;
    onSelectTrack(next.track.id);
    onSelectClip(next.clip.id);
    onSeek(next.clip.start);
  }, [allClips, onSeek, onSelectClip, onSelectTrack, project.selectedClipId]);
  const pixelsPerSecond = Math.max(4, 80 * project.zoom);
  const width = Math.max(600, duration * pixelsPerSecond + 200);

  const timeAtX = useCallback((clientX: number): number => {
    const ruler = rulerRef.current;
    if (!ruler) return 0;
    const rect = ruler.getBoundingClientRect();
    return Math.max(0, (clientX - rect.left) / pixelsPerSecond);
  }, [pixelsPerSecond]);

  const handleRulerPointerDown = (e: React.PointerEvent) => {
    const t = timeAtX(e.clientX);
    if (e.shiftKey) {
      dragRef.current = { mode: 'select', anchor: t };
      onSelection({ start: t, end: t });
    } else {
      dragRef.current = { mode: 'seek', anchor: t };
      onSeek(t);
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handleRulerPointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const t = timeAtX(e.clientX);
    if (drag.mode === 'seek') onSeek(t);
    else onSelection({ start: Math.min(drag.anchor, t), end: Math.max(drag.anchor, t) });
  };

  const handleRulerPointerUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    dragRef.current = null;
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (drag?.mode === 'select') {
      const t = timeAtX(e.clientX);
      const selection = { start: Math.min(drag.anchor, t), end: Math.max(drag.anchor, t) };
      if (selection.end - selection.start < 0.01) {
        onSelection(null);
        onSelectionEnd(null);
      } else {
        onSelection(selection);
        onSelectionEnd(selection);
      }
    }
  };

  const handleRulerKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const delta = (e.key === 'ArrowLeft' ? -1 : 1) * step;
      if (e.shiftKey) {
        // Extend (or start) a selection from the current cursor.
        const base = project.selection ? (delta < 0 ? project.selection.start : project.selection.end) : position;
        const next = Math.max(0, base + delta);
        onSelection({ start: Math.min(base, next), end: Math.max(base, next) });
      } else {
        onSeek(Math.max(0, position + delta));
      }
    } else if (e.key === 'Escape') {
      onSelection(null);
      onSelectionEnd(null);
    }
  };

  return (
    <div className="timeline" role="region" aria-label="Multitrack timeline">
      <div
        ref={rulerRef}
        className="timeline-ruler"
        style={{ width }}
        role="slider"
        tabIndex={0}
        aria-label="Timeline position and range selection. Arrow keys seek, Shift plus arrows selects a range, Escape clears the selection."
        aria-valuemin={0}
        aria-valuemax={Math.max(0.001, duration)}
        aria-valuenow={Math.floor(position)}
        aria-valuetext={project.selection
          ? `Selection ${formatTime(project.selection.start)} to ${formatTime(project.selection.end)}; cursor ${formatTime(Math.floor(position))}`
          : formatTime(Math.floor(position))}
        onPointerDown={handleRulerPointerDown}
        onPointerMove={handleRulerPointerMove}
        onPointerUp={handleRulerPointerUp}
        onKeyDown={handleRulerKeyDown}
      >
        {Array.from({ length: Math.min(240, Math.ceil(duration) + 1) }, (_, i) => (
          <span key={i} className="ruler-mark" style={{ left: i * pixelsPerSecond }}>{formatTime(i)}</span>
        ))}
        {project.selection && (
          <div
            className="selection-range selection-ruler"
            style={{ left: project.selection.start * pixelsPerSecond, width: (project.selection.end - project.selection.start) * pixelsPerSecond }}
            aria-hidden="true"
          />
        )}
        <div className="playhead" style={{ left: position * pixelsPerSecond }} aria-hidden="true" />
      </div>
      <div className="timeline-tracks" role="list" aria-label="Tracks">
        {project.tracks.map((track) => {
          const isSelected = project.selectedTrackId === track.id;
          const isAudible = !track.muted && (project.tracks.some((t) => t.solo) ? track.solo : true);
          return (
            <div
              key={track.id}
              role="listitem"
              className={`track-row ${isSelected ? 'selected' : ''} ${isAudible ? '' : 'muted'}`}
              aria-label={`${track.name}${isSelected ? ', selected' : ''}${track.muted ? ', muted' : ''}${track.solo ? ', solo' : ''}`}
            >
              <button
                type="button"
                className="track-label"
                aria-label={`Select ${track.name}`}
                aria-pressed={isSelected}
                onClick={() => onSelectTrack(track.id)}
              >
                <span className="track-name">{track.name}</span>
                <span className="track-meta">
                  {track.pitchSemis !== 0 || track.pitchFineCents !== 0 ? `Pitch ${track.pitchSemis >= 0 ? '+' : ''}${track.pitchSemis}${track.pitchFineCents ? `.${track.pitchFineCents}` : ''}` : 'Original pitch'} · Vol {Math.round(track.volume * 100)}% · {track.clips.length} clip{track.clips.length === 1 ? '' : 's'}
                  {(track.automationRegions?.length ?? 0) > 0 ? ` · ${track.automationRegions!.length} automation` : ''}
                </span>
              </button>
              <div className="track-lane" style={{ width }} onClick={(e) => e.stopPropagation()}>
                {track.clips.map((clip) => {
                  const left = clip.start * pixelsPerSecond;
                  const w = Math.max(40, clip.duration * pixelsPerSecond);
                  const selected = project.selectedClipId === clip.id;
                  return (
                    <div
                      key={clip.id}
                      className={`clip ${selected ? 'clip-selected' : ''}`}
                      style={{ left, width: w }}
                      role="button"
                      tabIndex={0}
                      aria-label={`${clip.name}, starts at ${formatTime(clip.start)}, duration ${formatTime(clip.duration)}${selected ? ', selected' : ''}`}
                      aria-pressed={selected}
                      onClick={(e) => { e.stopPropagation(); onSelectClip(clip.id); }}
                      onKeyDown={(e) => {
                        // Only keys pressed on the clip itself — typing Backspace in one of
                        // its fields must edit the text, never delete the clip.
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); onDeleteClip(clip.id); }
                        if (e.key === 'Enter') { e.preventDefault(); onSelectClip(clip.id); }
                      }}
                    >
                      <Waveform assetId={clip.assetId} height={44} />
                      <span className="clip-name">{clip.name}</span>
                      <span className="clip-actions">
                        <label className="clip-field">
                          <span>Move by</span>
                          <select
                            value={moveStep}
                            aria-label={`How far to move ${clip.name} with Earlier or Later`}
                            onChange={(e) => setMoveStep(Number(e.target.value))}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {MOVE_STEP_OPTIONS.map((o) => (
                              <option key={o.seconds} value={o.seconds}>{o.label}</option>
                            ))}
                          </select>
                        </label>
                        <button type="button" className="btn btn-xs" aria-label={`Move ${clip.name} earlier by ${spokenStep(moveStep)}`} onClick={(e) => { e.stopPropagation(); onMoveClip(clip.id, Math.max(0, clip.start - moveStep)); }}>Earlier</button>
                        <button type="button" className="btn btn-xs" aria-label={`Move ${clip.name} later by ${spokenStep(moveStep)}`} onClick={(e) => { e.stopPropagation(); onMoveClip(clip.id, clip.start + moveStep); }}>Later</button>
                        <button type="button" className="btn btn-xs" aria-label={`Split ${clip.name} at playhead`} onClick={(e) => { e.stopPropagation(); onSplitClip(clip.id, position); }}>Split</button>
                        <label className="clip-field">
                          <span>Split at (s)</span>
                          <input
                            type="number" step={0.001} min={0} value={splitTime}
                            aria-label={`Split ${clip.name} at this time in seconds`}
                            onChange={(e) => setSplitTime(e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                          />
                        </label>
                        <button type="button" className="btn btn-xs"
                          aria-label={splitAtValid(clip) ? `Split ${clip.name} at ${formatTime(Number(splitTime))}` : `Split ${clip.name} at a time inside the clip`}
                          disabled={!splitAtValid(clip)}
                          onClick={(e) => { e.stopPropagation(); onSplitClip(clip.id, Number(splitTime)); }}>Split at time</button>
                        <button type="button" className="btn btn-xs" aria-label={`Duplicate ${clip.name} to the right`} onClick={(e) => { e.stopPropagation(); onDuplicateClip?.(clip.id); }}>Duplicate</button>
                        <button type="button" className="btn btn-xs" aria-label={`Previous clip`} onClick={(e) => { e.stopPropagation(); goToClip(-1); }}>⏮ Previous</button>
                        <button type="button" className="btn btn-xs" aria-label={`Next clip`} onClick={(e) => { e.stopPropagation(); goToClip(1); }}>Next ⏭</button>
                        <button type="button" className="btn btn-xs btn-danger" aria-label={`Delete ${clip.name}`} onClick={(e) => { e.stopPropagation(); onDeleteClip(clip.id); }}>Delete</button>
                      </span>
                      <label className="clip-field">
                        <span>Start (s, ms precision)</span>
                        <input
                          type="number" step={0.001} min={0} value={Number(clip.start.toFixed(3))}
                          aria-label={`${clip.name} start time in seconds, 0.001 equals one millisecond`}
                          onChange={(e) => onMoveClip(clip.id, Math.max(0, Number(e.target.value) || 0))}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </label>
                      <label className="clip-field">
                        <span>Duration (s)</span>
                        <input
                          type="number" step={0.001} min={0.01} value={Number(clip.duration.toFixed(3))}
                          aria-label={`${clip.name} duration in seconds`}
                          onChange={(e) => onTrimClip(clip.id, clip.start, Math.max(0.01, Number(e.target.value) || clip.duration))}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </label>
                    </div>
                  );
                })}
                {duration > 0 && <div className="playhead-line" style={{ left: position * pixelsPerSecond }} aria-hidden="true" />}
                {(track.automationRegions ?? []).map((region) => {
                  const left = region.scope === 'whole-track' ? 0 : region.start * pixelsPerSecond;
                  const regionWidth = region.scope === 'whole-track'
                    ? Math.max(80, duration * pixelsPerSecond)
                    : Math.max(48, (region.end - region.start) * pixelsPerSecond);
                  const rangeLabel = region.scope === 'whole-track'
                    ? 'Whole track'
                    : `${formatTime(region.start)} to ${formatTime(region.end)}`;
                  return (
                    <button
                      key={region.id}
                      type="button"
                      className={`automation-marker ${region.enabled ? 'enabled' : 'disabled'}`}
                      style={{ left, width: regionWidth }}
                      aria-label={`Edit automation ${region.name} on ${track.name}, ${rangeLabel}, ${region.enabled ? 'active' : 'disabled'}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectAutomationRegion?.(track.id, region.id);
                      }}
                    >
                      <span className="automation-marker-label">{region.name}</span>
                    </button>
                  );
                })}
                {project.selection && (
                  <div
                    className="selection-range"
                    style={{ left: project.selection.start * pixelsPerSecond, width: (project.selection.end - project.selection.start) * pixelsPerSecond }}
                    aria-hidden="true"
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
