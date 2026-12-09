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
import { buildScaleKeyLayout } from '../audio/scales';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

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
  /**
   * Which key each active pointer is currently sounding.
   *
   * A real keyboard is played by dragging across it: on touch you cannot lift and
   * re-press fast enough for a run, and a glissando is a single continuous
   * gesture. Keys capture the pointer (so the gesture is never stolen by the
   * horizontal scroll frame), and the pointermove stream is mapped back to the
   * key underneath it. Without this, dragging across the keyboard is silent
   * because every move event still targets the first key.
   */
  const pointerKeyRef = useRef<Map<number, number>>(new Map());

  const resolvedOctave = octave ?? startOctave ?? 3;
  const resolvedCount = octaveCount ?? octaves ?? 2;
  const safeOctave = Math.max(2, Math.min(5, resolvedOctave));
  // Up to five octaves on screen. The old cap of `6 - safeOctave` quietly
  // turned "5 octaves" into four, which is exactly the span the user asked for.
  const safeCount = Math.max(1, Math.min(7 - safeOctave, 5, resolvedCount));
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

  /** Resolves the key under a pointer, including keys the pointer is not capturing. */
  const keyAtPoint = useCallback((x: number, y: number): number | null => {
    if (typeof document === 'undefined') return null;
    // Not every environment implements hit testing (older engines, jsdom); a
    // glissando that cannot resolve a key must simply not retrigger anything.
    if (typeof document.elementFromPoint !== 'function') return null;
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const host = el?.closest?.('[data-midi]') as HTMLElement | null;
    if (!host) return null;
    const midi = Number(host.dataset.midi);
    if (!Number.isFinite(midi)) return null;
    if (host.getAttribute('aria-disabled') === 'true' || (host as HTMLButtonElement).disabled) return null;
    return midi;
  }, []);

  /**
   * Starts a note for this pointer. Holding a second pointer on a different key
   * adds to the chord; sliding onto another key releases the old one and sounds
   * the new one, so a drag plays a run in one gesture.
   */
  /** Keys sounding per pointer; a set so a shared pointerId still forms a chord. */
  const pointerKeysRef = useRef<Map<number, Set<number>>>(new Map());

  const pointerDown = useCallback((pointerId: number, midi: number, velocity = 0.85) => {
    const keys = pointerKeysRef.current.get(pointerId) ?? new Set<number>();
    if (keys.has(midi)) return;
    keys.add(midi);
    pointerKeysRef.current.set(pointerId, keys);
    pointerKeyRef.current.set(pointerId, midi);
    triggerNoteOn(midi, velocity);
  }, [triggerNoteOn]);

  const pointerMove = useCallback((pointerId: number, x: number, y: number) => {
    if (!pointerKeyRef.current.has(pointerId)) return;
    const current = pointerKeyRef.current.get(pointerId)!;
    const next = keyAtPoint(x, y);
    if (next === null || next === current) return;
    if (!drawnNotesRef.current.has(next)) return; // slid onto a key that is not on screen
    pointerKeyRef.current.set(pointerId, next);
    triggerNoteOff(current);
    triggerNoteOn(next, 0.85);
  }, [keyAtPoint, startMidi, endMidi, triggerNoteOff, triggerNoteOn]);

  /**
   * Releases whatever this pointer was sounding. The `fallbackMidi` covers the
   * case where the pointer-down handler never ran (assistive tech, an injected
   * pointer event, a re-render between down and up): the key itself knows its
   * pitch, so the note is still released instead of hanging.
   */
  const pointerUp = useCallback((pointerId: number, fallbackMidi?: number) => {
    const keys = pointerKeysRef.current.get(pointerId);
    const last = pointerKeyRef.current.get(pointerId);
    const target = fallbackMidi ?? last;
    if (keys && target !== undefined && keys.has(target)) {
      keys.delete(target);
      if (keys.size === 0) pointerKeysRef.current.delete(pointerId);
      else pointerKeyRef.current.set(pointerId, [...keys][keys.size - 1]);
      triggerNoteOff(target);
      return;
    }
    pointerKeyRef.current.delete(pointerId);
    if (target !== undefined) triggerNoteOff(target);
  }, [triggerNoteOff]);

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

  // With a scale selected, the keyboard is the scale: only its notes, each key
  // the next note after the previous one. Foreign sharps/flats are not drawn and
  // cannot be played, which is what makes the keyboard playable for a beginner.
  const layout = buildScaleKeyLayout(
    scaleContext?.key ?? 'C',
    scaleContext?.scale ?? 'chromatic',
    startMidi,
    endMidi,
  );

  const keys = layout.map((entry) => ({
    ...entry,
    tablaBol: isTabla ? TABLA_MIDI_LABELS[entry.midi] : undefined,
    inScale: highlightScale,
  }));

  /** Notes actually drawn; a drag may only land on these. */
  const drawnNotesRef = useRef<Set<number>>(new Set());
  drawnNotesRef.current = new Set(keys.map((k) => k.midi));

  const whiteKeys = keys.filter((k) => !k.isBlack);
  const topOctave = Math.floor(endMidi / 12) - 1;

  /** Shared pointer + keyboard wiring for a piano key. */
  const keyHandlers = (midi: number, stopAtBubble = false) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      if (stopAtBubble) e.stopPropagation();
      // Capture keeps the whole drag on this key's handler, where pointermove
      // re-maps to the key actually under the finger.
      e.currentTarget.setPointerCapture?.(e.pointerId);
      pointerDown(e.pointerId, midi, 0.85);
    },
    onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (stopAtBubble) e.stopPropagation();
      pointerMove(e.pointerId, e.clientX, e.clientY);
    },
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (stopAtBubble) e.stopPropagation();
      pointerUp(e.pointerId, midi);
    },
    onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (stopAtBubble) e.stopPropagation();
      pointerUp(e.pointerId, midi);
    },
    onLostPointerCapture: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (stopAtBubble) e.stopPropagation();
      pointerUp(e.pointerId, midi);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
        e.preventDefault();
        if (stopAtBubble) e.stopPropagation();
        triggerNoteOn(midi, 0.85);
      }
    },
    onKeyUp: (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (stopAtBubble) e.stopPropagation();
        triggerNoteOff(midi);
      }
    },
  });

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
        {highlightScale ? (
          /* Scale-only keyboard: one key per scale note, in order. Every key is
             the next note of the key; no foreign sharps or flats are drawn. */
          <div className="piano-keyboard scale-layout" style={{ '--white-count': keys.length } as React.CSSProperties}>
            {keys.map((entry) => {
              const isActive = active.has(entry.midi);
              return (
                <div key={entry.midi} className="piano-key-slot">
                  <button
                    type="button"
                    className={[
                      'piano-scale-key',
                      entry.isBlack ? 'tone-dark' : 'tone-light',
                      entry.isRoot ? 'scale-root' : '',
                      isActive ? 'active' : '',
                    ].filter(Boolean).join(' ')}
                    aria-label={`Piano key ${entry.noteName}${entry.tablaBol ? `, Tabla ${entry.tablaBol}` : ''}, degree ${entry.degree}${entry.isRoot ? ', scale root' : ''}`}
                    aria-pressed={isActive}
                    disabled={disabled}
                    data-midi={entry.midi}
                    {...keyHandlers(entry.midi)}
                  >
                    <span className="scale-degree" aria-hidden="true">{entry.degree}</span>
                    {entry.tablaBol && <span className="piano-bol-label">{entry.tablaBol}</span>}
                    <span className="piano-note-label">{entry.shortName}</span>
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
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
                      isActive ? 'active' : '',
                    ].filter(Boolean).join(' ')}
                    aria-label={`Piano key ${wk.noteName}${wk.tablaBol ? `, Tabla ${wk.tablaBol}` : ''}`}
                    aria-pressed={isActive}
                    disabled={disabled}
                    data-midi={wk.midi}
                    {...keyHandlers(wk.midi)}
                  >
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
                        nextBlackActive ? 'active' : '',
                      ].filter(Boolean).join(' ')}
                      aria-label={`Piano key ${nextBlack.noteName}`}
                      aria-pressed={nextBlackActive}
                      disabled={disabled}
                      data-midi={nextBlack.midi}
                      {...keyHandlers(nextBlack.midi, true)}
                    >
                      <span className="piano-black-label">{nextBlack.shortName}</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {highlightScale && (
        <p className="kb-range-caption">
          {`${scaleContext?.key} ${scaleContext?.scale.replace(/-/g, ' ')} — ${keys.length} keys only, degree 1 at every ${scaleContext?.key}${Math.floor(keys[0]?.midi / 12) - 1}`}
        </p>
      )}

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
