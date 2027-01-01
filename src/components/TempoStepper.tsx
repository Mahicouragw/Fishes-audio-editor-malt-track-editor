import { TEMPO_STEPS, stepTempo } from '../audio/tempo';

/**
 * Step buttons for a tempo: −5, −1, +1, +5 BPM. Each button is named for
 * speech ("Increase song tempo by 5 BPM"), and a button that cannot move
 * further is disabled, so a blind user hears the limit rather than a no-op.
 */
export function TempoStepper({ value, label, min, max, onChange }: {
  value: number;
  label: string;
  min: number;
  max: number;
  onChange: (next: number) => void;
}) {
  return (
    <div className="row wrap" role="group" aria-label={`${label} step buttons`}>
      {TEMPO_STEPS.map((delta) => {
        const atLimit = delta < 0 ? value <= min : value >= max;
        const amount = Math.abs(delta);
        return (
          <button
            key={delta}
            type="button"
            className="btn btn-xs"
            aria-label={`${delta > 0 ? 'Increase' : 'Decrease'} ${label} by ${amount} BPM`}
            disabled={atLimit}
            onClick={() => onChange(stepTempo(value, delta, min, max))}
          >
            {delta > 0 ? `+${amount}` : `−${amount}`}
          </button>
        );
      })}
    </div>
  );
}
