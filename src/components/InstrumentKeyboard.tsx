/**
 * Compact Professional Piano Keyboard (BandLab-inspired clean usability, zero BandLab assets).
 * - Realistic white & black keys with clear note names (C, D, E, F, G, A, B, C)
 * - Selectable Octaves 2–6 (e.g. Oct 3–5, Oct 2–6, or single/multi-octave zoom)
 * - Key & Scale visual guidance (root note badge + scale degree highlight)
 * - Full multi-touch polyphony & clean independent note release
 * - Sustain pedal & computer keyboard shortcuts
 * - Authentic Tabla bol labels when Tabla is selected
 * - Full TalkBack accessibility labels & keyboard navigation
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScaleContext } from '../audio/arranger';
import { isMidiInScale, isMidiScaleRoot } from '../audio/scales';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK_SET = new Set([1, 3, 6, 8, 10]);

const TABLA_MIDI_LABELS: Record<number, string> = {
  60: 'Dha',
  62: 'Dhin',
  64: 'Ge',
  65: 'Na',
  67: 'Tin',
  69: 'Tun',
  71: 'Te',
  72: 'Ke',
};

// Computer keyboard bindings mapped to 1 octave + upper C starting at computerOctave
const COMPUTER_KEYS: Record<string, number> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12,
};

export interface InstrumentKeyboardProps {
  /** Starting octave (2..5, e.g. 3 for C3, or 2 for C2). */
  octave?: number;
  /** Alias for `octave` (backward compatibility). */
  startOctave?: number;
  /** Number of octaves displayed (1..4, e.g. 2 = 2 octaves + top C, 4 = C2..C6). */
  octaveCount?: number;
  /** Alias for `octaveCount` (backward compatibility). */
  octaves?: number;
  /** Active instrument ID (used for Tabla bol display & accessible descriptions). */
  instrumentId?: string;
  /** Active Key & Scale for non-destructive keyboard highlighting. */
  scaleContext?: ScaleContext;
  /** Sustain pedal state (controlled or internal). */
  sustain?: boolean;
  onSustainChange?: (sustain: boolean) => void;
  onNoteOn: (midi: number, velocity: number) => void;
  onNoteOff: (midi: number) => void;
  activeNotes?: Set<number>;
  disabled?: boolean;
}

export function InstrumentKeyboard({
  octave,
  startOctave,
  octaveCount,
  octaves,
  instrumentId = 'grand-piano',
  scaleContext,
  sustain: controlledSustain,
  onSustainChange,
  onNoteOn,
  onNoteOff,
  activeNotes,
  disabled = false,
}: InstrumentKeyboardProps) {
  const [internalActive, setInternalActive] = useState<Set<number>>(new Set());
  const [internalSustain, setInternalSustain] = useState(false);
  const sustain = controlledSustain ?? internalSustain;

  const heldRef = useRef<Set<number>>(new Set());
  const sustainedRef = useRef<Set<number>>(new Set());
  const sustainRef = useRef(sustain);
  sustainRef.current = sustain;

  const resolvedOctave = octave ?? startOctave ?? 3;
  const resolvedCount = octaveCount ?? octaves ?? 2;
  const safeOctave = Math.max(2, Math.min(5, resolvedOctave));
  const safeCount = Math.max(1, Math.min(6 - safeOctave, resolvedCount));
  const startMidi = (safeOctave + 1) * 12; // octave 2 -> C2 (36), octave 3 -> C3 (48)
  const endMidi = Math.min(96, startMidi + safeCount * 12); // inclusive top C (e.g. C6 = 84)

  const active = activeNotes ?? internalActive;

  const triggerNoteOn = useCallback((midi: number, velocity = 0.85) => {
    if (disabled || heldRef.current.has(midi)) return;
    heldRef.current.add(midi);
    sustainedRef.current.delete(midi);
    setInternalActive(new Set(heldRef.current));
    onNoteOn(midi, velocity);
  }, [disabled, onNoteOn]);

  const triggerNoteOff = useCallback((midi: number) => {
    if (!heldRef.current.has(midi)) return;
    heldRef.current.delete(midi);
    setInternalActive(new Set(heldRef.current));
    if (sustainRef.current) {
      sustainedRef.current.add(midi);
    } else {
      onNoteOff(midi);
    }
  }, [onNoteOff]);

  // When sustain turns off, release all sustained notes that are no longer physically held
  useEffect(() => {
    if (!sustain && sustainedRef.current.size > 0) {
      sustainedRef.current.forEach((m) => {
        if (!heldRef.current.has(m)) onNoteOff(m);
      });
      sustainedRef.current.clear();
    }
  }, [sustain, onNoteOff]);

  // Computer keyboard support
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.repeat || disabled) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') return;
      const offset = COMPUTER_KEYS[e.key.toLowerCase()];
      if (offset !== undefined) {
        triggerNoteOn(startMidi + offset, 0.85);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      const offset = COMPUTER_KEYS[e.key.toLowerCase()];
      if (offset !== undefined) {
        triggerNoteOff(startMidi + offset);
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [startMidi, triggerNoteOn, triggerNoteOff, disabled]);

  // Cleanup any held/sustained notes on unmount
  useEffect(() => {
    const held = heldRef.current;
    const sus = sustainedRef.current;
    return () => {
      held.forEach((m) => onNoteOff(m));
      sus.forEach((m) => onNoteOff(m));
      held.clear();
      sus.clear();
    };
  }, [onNoteOff]);

  const highlightScale = Boolean(scaleContext && scaleContext.scale !== 'chromatic');
  const isTabla = instrumentId === 'tabla';

  const keys: Array<{
    midi: number;
    noteName: string;
    shortName: string;
    tablaBol?: string;
    isBlack: boolean;
    inScale: boolean;
    isRoot: boolean;
  }> = [];

  for (let m = startMidi; m <= endMidi; m++) {
    const pc = m % 12;
    const oct = Math.floor(m / 12) - 1;
    keys.push({
      midi: m,
      noteName: `${NOTE_NAMES[pc]}${oct}`,
      shortName: NOTE_NAMES[pc],
      tablaBol: isTabla ? TABLA_MIDI_LABELS[m] : undefined,
      isBlack: BLACK_SET.has(pc),
      inScale: highlightScale && scaleContext ? isMidiInScale(m, scaleContext.key, scaleContext.scale) : false,
      isRoot: highlightScale && scaleContext ? isMidiScaleRoot(m, scaleContext.key) : false,
    });
  }

  const whiteKeys = keys.filter((k) => !k.isBlack);
  const topOctave = Math.floor(endMidi / 12) - 1;

  const toggleSustain = () => {
    const next = !sustain;
    if (onSustainChange) onSustainChange(next);
    else setInternalSustain(next);
  };

  return (
    <div className="piano-kb-wrapper">
      <div
        className="piano-scroll-frame"
        role="group"
        aria-label={`Piano keyboard, Octaves ${safeOctave} to ${topOctave}`}
      >
        <div className="piano-keyboard" style={{ '--white-count': whiteKeys.length } as React.CSSProperties}>
          {whiteKeys.map((wk) => {
            const isActive = active.has(wk.midi);
            const nextBlack = keys.find((k) => k.isBlack && k.midi === wk.midi + 1);
            const nextBlackActive = nextBlack ? active.has(nextBlack.midi) : false;

            return (
              <div key={wk.midi} className="piano-key-slot">
                <button
                  type="button"
                  className={[
                    'piano-white',
                    wk.inScale ? 'in-scale' : '',
                    wk.isRoot ? 'scale-root' : '',
                    isActive ? 'active' : '',
                  ].filter(Boolean).join(' ')}
                  aria-label={`Piano key ${wk.noteName}${wk.tablaBol ? `, Tabla ${wk.tablaBol}` : ''}${wk.isRoot ? ' (scale root)' : wk.inScale ? ' (in scale)' : ''}`}
                  aria-pressed={isActive}
                  disabled={disabled}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    triggerNoteOn(wk.midi, 0.85);
                  }}
                  onPointerUp={() => triggerNoteOff(wk.midi)}
                  onPointerCancel={() => triggerNoteOff(wk.midi)}
                  onLostPointerCapture={() => triggerNoteOff(wk.midi)}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                      e.preventDefault();
                      triggerNoteOn(wk.midi, 0.85);
                    }
                  }}
                  onKeyUp={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      triggerNoteOff(wk.midi);
                    }
                  }}
                >
                  {wk.inScale && <span className={`scale-dot ${wk.isRoot ? 'root' : ''}`} aria-hidden="true" />}
                  {wk.tablaBol && <span className="piano-bol-label">{wk.tablaBol}</span>}
                  <span className="piano-note-label">
                    {wk.shortName === 'C' ? wk.noteName : wk.shortName}
                  </span>
                </button>

                {nextBlack && (
                  <button
                    type="button"
                    className={[
                      'piano-black',
                      nextBlack.inScale ? 'in-scale' : '',
                      nextBlack.isRoot ? 'scale-root' : '',
                      nextBlackActive ? 'active' : '',
                    ].filter(Boolean).join(' ')}
                    aria-label={`Piano key ${nextBlack.noteName}${nextBlack.isRoot ? ' (scale root)' : nextBlack.inScale ? ' (in scale)' : ''}`}
                    aria-pressed={nextBlackActive}
                    disabled={disabled}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture?.(e.pointerId);
                      triggerNoteOn(nextBlack.midi, 0.85);
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      triggerNoteOff(nextBlack.midi);
                    }}
                    onPointerCancel={(e) => {
                      e.stopPropagation();
                      triggerNoteOff(nextBlack.midi);
                    }}
                    onLostPointerCapture={(e) => {
                      e.stopPropagation();
                      triggerNoteOff(nextBlack.midi);
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                        e.preventDefault();
                        e.stopPropagation();
                        triggerNoteOn(nextBlack.midi, 0.85);
                      }
                    }}
                    onKeyUp={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        triggerNoteOff(nextBlack.midi);
                      }
                    }}
                  >
                    {nextBlack.inScale && <span className={`scale-dot ${nextBlack.isRoot ? 'root' : ''}`} aria-hidden="true" />}
                    <span className="piano-black-label">{nextBlack.shortName}</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Optional compact inline sustain button only if caller did not manage sustain externally */}
      {onSustainChange === undefined && (
        <div className="piano-footer-row">
          <button
            type="button"
            role="switch"
            aria-checked={sustain}
            className={`compact-chip ${sustain ? 'active' : ''}`}
            aria-label="Sustain pedal"
            onClick={toggleSustain}
          >
            Sustain: {sustain ? 'ON' : 'OFF'}
          </button>
        </div>
      )}
    </div>
  );
}
