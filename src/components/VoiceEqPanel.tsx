import type { Track } from '../types';

/** Voice EQ band limits, in decibels. Half-dB steps for fine control. */
export const VOICE_EQ_MIN_DB = -12;
export const VOICE_EQ_MAX_DB = 12;
export const VOICE_EQ_STEP_DB = 0.5;

export interface VoiceEqGains {
  eqLow: number;
  eqMid: number;
  eqHigh: number;
}

/** The voice's current EQ, read from its first clip (every clip carries the same gains). */
export function voiceEqGains(track: Track): VoiceEqGains {
  for (const clip of track.clips) {
    const eq = clip.effects.find((e) => e.type === 'eq');
    if (eq) {
      return {
        eqLow: eq.params.eqLow ?? 0,
        eqMid: eq.params.eqMid ?? 0,
        eqHigh: eq.params.eqHigh ?? 0,
      };
    }
  }
  return { eqLow: 0, eqMid: 0, eqHigh: 0 };
}

/** "+2.5 dB", "−3 dB", "0 dB" — the way the number is spoken. */
export function formatDb(value: number): string {
  if (value === 0) return '0 dB';
  const sign = value > 0 ? '+' : '−';
  const abs = Math.abs(value);
  return `${sign}${Number.isInteger(abs) ? abs : abs.toFixed(1)} dB`;
}

export function VoiceEqPanel({
  track,
  onChange,
  onReset,
}: {
  track: Track;
  onChange: (gains: Partial<VoiceEqGains>) => void;
  onReset: () => void;
}) {
  const gains = voiceEqGains(track);
  const bands: Array<{ key: keyof VoiceEqGains; label: string; description: string }> = [
    { key: 'eqLow', label: 'Low', description: 'Low shelf: body and warmth' },
    { key: 'eqMid', label: 'Mid', description: 'Mid: voice presence' },
    { key: 'eqHigh', label: 'High', description: 'High shelf: air and clarity' },
  ];
  const flat = gains.eqLow === 0 && gains.eqMid === 0 && gains.eqHigh === 0;

  return (
    <section className="panel" aria-label="Voice EQ">
      <h3>Voice EQ</h3>
      <p className="hint">Adjust each band in decibels, from −12 to +12. Applies to every part of this voice, in playback and export. Noise reduction and the singing itself are not changed.</p>
      {bands.map((band) => (
        <label key={band.key} className="field">
          <span>{band.label}: {formatDb(gains[band.key])}</span>
          <input
            type="range"
            min={VOICE_EQ_MIN_DB}
            max={VOICE_EQ_MAX_DB}
            step={VOICE_EQ_STEP_DB}
            value={gains[band.key]}
            aria-label={`Voice EQ ${band.label.toLowerCase()} in decibels. ${band.description}`}
            aria-valuetext={formatDb(gains[band.key])}
            onChange={(e) => onChange({ [band.key]: Number(e.target.value) })}
          />
        </label>
      ))}
      <div className="row">
        <button type="button" className="btn" aria-label="Reset voice EQ to flat" disabled={flat} onClick={onReset}>
          Reset EQ to flat
        </button>
      </div>
    </section>
  );
}
