/**
 * Playable drum pads.
 *
 * Every pad is a real `<button>` so it is reachable with TalkBack, switch access
 * and a hardware keyboard, and so it fires on Enter/Space for free. There is no
 * canvas anywhere in this component: a blind player must be able to do
 * everything here without seeing it.
 *
 * Deliberate accessibility choices:
 *   - The pad's accessible name carries its instrument AND its live state
 *     (volume, mute, solo, pan), because TalkBack users get no colour cue.
 *   - Hitting a pad does NOT announce anything. A drum pad is played
 *     repeatedly; a screen reader speaking on every hit would be unusable.
 *     Only an error is announced.
 *   - The per-pad mixer controls are real range inputs / checkboxes with
 *     labels, not drag handles.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { instrumentEngine } from '../audio/instrumentEngine';
import {
  DEFAULT_PAD_MIX,
  drumKitOptions,
  padsForKitId,
  effectivePadGain,
  velocityFromHit,
  padAriaLabel,
  type DrumPad,
  type PadMix,
} from '../audio/drumPads';

export interface DrumPadsProps {
  /** Which kit is being played. */
  kitId: string;
  /** Defaults to `drumKitOptions()[0]`. */
  onKitChange: (kitId: string) => void;
  /** Announces a one-off message (kit changed, error). Never per-hit. */
  announce?: (message: string) => void;
}

export function DrumPads({ kitId, onKitChange, announce }: DrumPadsProps) {
  const kits = useMemo(() => drumKitOptions(), []);
  const pads = useMemo(() => padsForKitId(kitId), [kitId]);
  const [mix, setMix] = useState<Record<string, PadMix>>({});
  const [editingPad, setEditingPad] = useState<string | null>(null);
  const [error, setError] = useState('');
  /**
   * The last failure already announced.
   *
   * Hitting the same dead pad repeatedly must not speak the same sentence
   * repeatedly; one announcement per distinct failure is enough, and a
   * different pad failing later still gets heard.
   */
  const announcedErrorRef = useRef('');

  // A mixer edit must not be lost when the kit changes and comes back, but a
  // pad id means different things in different kits ('kick' vs 'dha'), so the
  // state is keyed by kit as well as pad.
  const mixKey = useCallback((padId: string) => `${kitId}:${padId}`, [kitId]);
  const mixFor = useCallback(
    (padId: string): PadMix => mix[mixKey(padId)] ?? DEFAULT_PAD_MIX,
    [mix, mixKey],
  );
  const kitMix = useMemo(() => {
    const out: Record<string, PadMix> = {};
    for (const pad of pads) out[pad.id] = mixFor(pad.id);
    return out;
  }, [pads, mixFor]);

  const updatePad = useCallback(
    (padId: string, patch: Partial<PadMix>) => {
      setMix((prev) => {
        const key = mixKey(padId);
        const current = prev[key] ?? DEFAULT_PAD_MIX;
        return { ...prev, [key]: { ...current, ...patch } };
      });
    },
    [mixKey],
  );

  const hitPad = useCallback(
    (pad: DrumPad, velocity: number) => {
      const gain = effectivePadGain(pad.id, kitMix);
      if (gain <= 0) return; // muted or not soloed: silent by design
      const state = mixFor(pad.id);
      setError('');
      announcedErrorRef.current = '';
      instrumentEngine
        .playNote(pad.midi, Math.max(0.05, velocity * gain), kitId, {
          channel: 'drum-pads',
          pan: state.pan,
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          if (message === announcedErrorRef.current) return;
          announcedErrorRef.current = message;
          announce?.(`Could not play ${pad.description}. ${message}`);
        });
    },
    [kitId, kitMix, mixFor, announce],
  );

  // Hardware keyboard shortcuts, so a pad can be hit without a pointer at all.
  const shortcuts = useMemo(() => {
    const map = new Map<string, DrumPad>();
    for (const pad of pads) if (pad.shortcut) map.set(pad.shortcut, pad);
    return map;
  }, [pads]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      // Never steal a keystroke from a text field or a select.
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const pad = shortcuts.get(e.key.toLowerCase());
      if (!pad) return;
      e.preventDefault();
      hitPad(pad, 0.85);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcuts, hitPad]);

  const editing = editingPad ? pads.find((p) => p.id === editingPad) ?? null : null;

  return (
    <section className="drum-pads" aria-label="Drum pads">
      <div className="control-row">
        <label className="field">
          <span>Drum kit</span>
          <select
            aria-label="Select drum kit"
            value={kitId}
            onChange={(e) => {
              onKitChange(e.target.value);
              const kit = kits.find((k) => k.id === e.target.value);
              if (kit) announce?.(`Drum kit ${kit.name}`);
            }}
          >
            {kits.map((kit) => (
              <option key={kit.id} value={kit.id}>{kit.name}</option>
            ))}
          </select>
        </label>
        {error && (
          <p className="hint" role="alert">Drum sample unavailable: {error}</p>
        )}
      </div>

      <div className="drum-pad-grid" role="group" aria-label={`${pads.length} drum pads`}>
        {pads.map((pad) => {
          const state = mixFor(pad.id);
          const silent = effectivePadGain(pad.id, kitMix) <= 0;
          return (
            <div className="drum-pad-cell" key={pad.id}>
              <button
                type="button"
                className={`drum-pad${silent ? ' is-silent' : ''}`}
                aria-label={`Play ${padAriaLabel(pad, state)}`}
                aria-describedby={pad.shortcut ? `pad-key-${kitId}-${pad.id}` : undefined}
                // Touch position sets velocity; a keyboard press uses a firm
                // default, because a keyboard has no "where did you hit".
                onPointerDown={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const y = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
                  hitPad(pad, velocityFromHit(y));
                }}
                onClick={(e) => {
                  // Keyboard-triggered clicks report detail 0; pointer clicks are
                  // already handled on pointerdown and must not double-fire.
                  if (e.detail === 0) hitPad(pad, 0.85);
                }}
              >
                <span className="drum-pad-name">{pad.name}</span>
                {pad.shortcut && (
                  <span className="drum-pad-key" id={`pad-key-${kitId}-${pad.id}`} aria-hidden="true">
                    {pad.shortcut.toUpperCase()}
                  </span>
                )}
              </button>
              <button
                type="button"
                className="btn btn-xs"
                aria-label={`Mixer for ${pad.description}`}
                aria-expanded={editingPad === pad.id}
                onClick={() => setEditingPad(editingPad === pad.id ? null : pad.id)}
              >
                Mix
              </button>
            </div>
          );
        })}
      </div>

      {editing && (
        <div className="subpanel stack" role="group" aria-label={`Mixer for ${editing.description}`}>
          <strong>{editing.description}</strong>
          <label className="field">
            Volume {Math.round(mixFor(editing.id).volume * 100)}%
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(mixFor(editing.id).volume * 100)}
              aria-label={`${editing.description} volume`}
              aria-valuetext={`${Math.round(mixFor(editing.id).volume * 100)} percent`}
              onChange={(e) => updatePad(editing.id, { volume: Number(e.target.value) / 100 })}
            />
          </label>
          <label className="field">
            Pan {Math.round(mixFor(editing.id).pan * 100)}
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              value={Math.round(mixFor(editing.id).pan * 100)}
              aria-label={`${editing.description} pan`}
              aria-valuetext={
                mixFor(editing.id).pan === 0
                  ? 'centre'
                  : `${Math.abs(Math.round(mixFor(editing.id).pan * 100))} percent ${
                      mixFor(editing.id).pan < 0 ? 'left' : 'right'
                    }`
              }
              onChange={(e) => updatePad(editing.id, { pan: Number(e.target.value) / 100 })}
            />
          </label>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={mixFor(editing.id).muted}
              aria-label={`Mute ${editing.description}`}
              onChange={(e) => updatePad(editing.id, { muted: e.target.checked })}
            />
            Mute
          </label>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={mixFor(editing.id).soloed}
              aria-label={`Solo ${editing.description}`}
              onChange={(e) => updatePad(editing.id, { soloed: e.target.checked })}
            />
            Solo
          </label>
          <button
            type="button"
            className="btn btn-xs"
            aria-label={`Preview ${editing.description}`}
            onClick={() => hitPad(editing, 0.9)}
          >
            Preview
          </button>
        </div>
      )}
    </section>
  );
}
