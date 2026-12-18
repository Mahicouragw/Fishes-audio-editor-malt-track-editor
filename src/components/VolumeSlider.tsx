import { useEffect, useState } from 'react';

/**
 * The volume fader the player asked for.
 *
 * The old sliders snapped in coarse 5% jumps and, on a phone, leapt straight
 * to 0% or 100% — "not like zero or hundred, I want 95, 89, 72, 73". This one:
 *   • slides SLOWLY, one percent at a time (step 1%),
 *   • has −5% / +5% CLICK buttons (100% → 95% on one press),
 *   • and a direct percent box for any exact number (91, 89, 99…).
 * Everything is clamped to the valid range and announced accessibly.
 */
export function VolumeSlider({
  label,
  value,
  max = 1,
  onChange,
  disabled = false,
}: {
  /** Human name for the fader, e.g. "Master" or "Voice 1". */
  label: string;
  /** Current linear value, 0..max. */
  value: number;
  /** Maximum (1 = 100%, 2 = 200% for track/vocal faders). */
  max?: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  const pct = value * 100;
  const shown = Math.round(pct);
  const [draft, setDraft] = useState(String(shown));

  useEffect(() => {
    setDraft(String(shown));
  }, [shown]);

  const clamp = (v: number) => Math.max(0, Math.min(max, v));
  const step = (deltaPct: number) => {
    // Snap to whole percents so repeated presses read 100 → 95 → 90, never 94.99.
    const next = clamp(Math.round(pct + deltaPct) / 100);
    onChange(next);
  };

  const commitDraft = () => {
    const n = Number(draft.replace('%', '').trim());
    if (Number.isFinite(n)) {
      onChange(clamp(Math.round(n) / 100));
    } else {
      setDraft(String(shown));
    }
  };

  return (
    <div className="field" role="group" aria-label={`${label} volume controls`}>
      <span>{label}: {shown}%</span>
      <div className="row" style={{ alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn btn-xs"
          disabled={disabled || value <= 0}
          aria-label={`Decrease ${label} volume by 5 percent`}
          onClick={() => step(-5)}
        >
          −5%
        </button>
        <input
          type="range"
          min={0}
          max={max}
          step={0.01}
          value={value}
          disabled={disabled}
          aria-label={`${label} volume fader`}
          aria-valuetext={`${shown} percent`}
          onChange={(e) => onChange(clamp(Number(e.target.value)))}
          style={{ flex: 1, minWidth: 90 }}
        />
        <button
          type="button"
          className="btn btn-xs"
          disabled={disabled || value >= max}
          aria-label={`Increase ${label} volume by 5 percent`}
          onClick={() => step(5)}
        >
          +5%
        </button>
        <input
          type="number"
          min={0}
          max={max * 100}
          step={1}
          value={draft}
          disabled={disabled}
          aria-label={`${label} volume percent, type an exact value`}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitDraft();
          }}
          style={{ width: 62 }}
        />
        <span aria-hidden="true">%</span>
      </div>
    </div>
  );
}
