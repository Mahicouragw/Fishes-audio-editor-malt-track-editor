/**
 * Split Arranger Piano Keyboard:
 * - Left Hand (below split point): Plays real polyphonic piano/instrument notes (individual bass notes & chords)
 *   WITH smooth independent note release AND simultaneously detects chords (key/scale-aware) for accompaniment!
 * - Right Hand (split point & above): Plays real polyphonic melody notes.
 * - Supports selectable Octaves 2–6, Key/Scale visual guidance, realistic white & black keys,
 *   multi-touch pointer handling for Android tablets & mobile Chrome, and full TalkBack labels.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { detectChord, type DetectedChord, type ScaleContext } from '../audio/arranger';
import { isMidiInScale, isMidiScaleRoot } from '../audio/scales';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK_SET = new Set([1, 3, 6, 8, 10]);

export interface ArrangerKeyboardProps {
  splitPoint: number; // MIDI note (default 60 = C4)
  startOctave?: number; // Default 2 (C2)
  octaveCount?: number; // Default 4 (C2..B5) or up to 5 (C2..C6)
  singleFingerMode: boolean;
  scaleContext?: ScaleContext;
  onLeftChord: (chord: DetectedChord | null, heldNotes: number[]) => void;
  onLeftNoteOn?: (midi: number, velocity: number) => void;
  onLeftNoteOff?: (midi: number) => void;
  onRightNoteOn: (midi: number, velocity: number) => void;
  onRightNoteOff: (midi: number) => void;
  currentChord: DetectedChord | null;
  disabled?: boolean;
}

export function ArrangerKeyboard({
  splitPoint = 60,
  startOctave = 2,
  octaveCount = 4,
  singleFingerMode = true,
  scaleContext,
  onLeftChord,
  onLeftNoteOn,
  onLeftNoteOff,
  onRightNoteOn,
  onRightNoteOff,
  currentChord,
  disabled = false,
}: ArrangerKeyboardProps) {
  const [leftActive, setLeftActive] = useState<Set<number>>(new Set());
  const [rightActive, setRightActive] = useState<Set<number>>(new Set());
  const leftHeldRef = useRef<Set<number>>(new Set());
  const rightHeldRef = useRef<Set<number>>(new Set());

  const safeStartOct = Math.max(2, Math.min(5, startOctave));
  const safeOctCount = Math.max(1, Math.min(6 - safeStartOct + 1, octaveCount));
  const minMidi = (safeStartOct + 1) * 12; // e.g., octave 2 -> C2 (36)
  const maxMidi = Math.min(96, minMidi + safeOctCount * 12); // inclusive top C (e.g. C6 = 84 or up to C7)

  const handleLeftDown = useCallback((midi: number) => {
    if (disabled || leftHeldRef.current.has(midi)) return;
    leftHeldRef.current.add(midi);
    setLeftActive(new Set(leftHeldRef.current));

    // Play the actual selected instrument/piano note for every left-hand key!
    if (onLeftNoteOn) {
      onLeftNoteOn(midi, 0.8);
    } else {
      onRightNoteOn(midi, 0.8);
    }

    // Simultaneously detect chord (single-finger key/scale-aware or multi-finger) for accompaniment
    const held = Array.from(leftHeldRef.current);
    const chord = detectChord(held, singleFingerMode, scaleContext);
    if (chord) {
      onLeftChord(chord, held);
    }
  }, [disabled, onLeftNoteOn, onRightNoteOn, singleFingerMode, scaleContext, onLeftChord]);

  const handleLeftUp = useCallback((midi: number) => {
    if (!leftHeldRef.current.has(midi)) return;
    leftHeldRef.current.delete(midi);
    setLeftActive(new Set(leftHeldRef.current));

    // Release ONLY this specific note smoothly (preserves all other held polyphonic notes)
    if (onLeftNoteOff) {
      onLeftNoteOff(midi);
    } else {
      onRightNoteOff(midi);
    }
  }, [onLeftNoteOff, onRightNoteOff]);

  const handleRightDown = useCallback((midi: number) => {
    if (disabled || rightHeldRef.current.has(midi)) return;
    rightHeldRef.current.add(midi);
    setRightActive(new Set(rightHeldRef.current));
    onRightNoteOn(midi, 0.85);
  }, [disabled, onRightNoteOn]);

  const handleRightUp = useCallback((midi: number) => {
    if (!rightHeldRef.current.has(midi)) return;
    rightHeldRef.current.delete(midi);
    setRightActive(new Set(rightHeldRef.current));
    onRightNoteOff(midi);
  }, [onRightNoteOff]);

  /**
   * Glissando / drag-play. Each pointer remembers which key it is sounding so a
   * finger dragged across the keyboard plays a continuous run instead of staying
   * silent on the key it first touched (keys capture the pointer).
   */
  const pointerKeyRef = useRef<Map<number, number>>(new Map());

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

  const pressKey = useCallback((midi: number) => {
    if (midi < splitPoint) handleLeftDown(midi);
    else handleRightDown(midi);
  }, [splitPoint, handleLeftDown, handleRightDown]);

  const releaseKey = useCallback((midi: number) => {
    if (midi < splitPoint) handleLeftUp(midi);
    else handleRightUp(midi);
  }, [splitPoint, handleLeftUp, handleRightUp]);

  /**
   * Every key currently sounding, grouped by the pointer that started it.
   * A set (not a single pitch) so two `pointerdown` events that share a
   * pointerId — as synthetic events and some assistive paths do — form a real
   * chord instead of the second overwriting the first.
   */
  const pointerKeysRef = useRef<Map<number, Set<number>>>(new Map());

  const pointerDown = useCallback((pointerId: number, midi: number) => {
    const keys = pointerKeysRef.current.get(pointerId) ?? new Set<number>();
    if (keys.has(midi)) return;
    keys.add(midi);
    pointerKeysRef.current.set(pointerId, keys);
    pointerKeyRef.current.set(pointerId, midi);
    pressKey(midi);
  }, [pressKey]);

  const pointerMove = useCallback((pointerId: number, x: number, y: number) => {
    const current = pointerKeyRef.current.get(pointerId);
    if (current === undefined) return;
    const next = keyAtPoint(x, y);
    if (next === null || next === current) return;
    if (next < minMidi || next > maxMidi) return;
    pointerKeyRef.current.set(pointerId, next);
    releaseKey(current);
    pressKey(next);
  }, [keyAtPoint, minMidi, maxMidi, releaseKey, pressKey]);

  /**
   * Releases only the key that was lifted. Other keys held by the same pointer
   * (or by another finger) keep sounding, and `fallbackMidi` releases a note
   * whose pointer-down was never seen.
   */
  const pointerUp = useCallback((pointerId: number, fallbackMidi?: number) => {
    const keys = pointerKeysRef.current.get(pointerId);
    const last = pointerKeyRef.current.get(pointerId);
    const target = fallbackMidi ?? last;
    if (keys && target !== undefined && keys.has(target)) {
      keys.delete(target);
      if (keys.size === 0) pointerKeysRef.current.delete(pointerId);
      else pointerKeyRef.current.set(pointerId, [...keys][keys.size - 1]);
      releaseKey(target);
      return;
    }
    pointerKeyRef.current.delete(pointerId);
    if (target !== undefined) releaseKey(target);
  }, [releaseKey]);

  // Release any stuck notes if component unmounts
  useEffect(() => {
    const leftSet = leftHeldRef.current;
    const rightSet = rightHeldRef.current;
    return () => {
      leftSet.forEach((m) => (onLeftNoteOff ?? onRightNoteOff)(m));
      rightSet.forEach((m) => onRightNoteOff(m));
      leftSet.clear();
      rightSet.clear();
    };
  }, [onLeftNoteOff, onRightNoteOff]);

  // Build keys from minMidi..maxMidi inclusive so top octave finishes on C
  const keys: Array<{
    midi: number;
    noteName: string;
    shortName: string;
    isBlack: boolean;
    isLeft: boolean;
    inScale: boolean;
    isRoot: boolean;
  }> = [];

  const highlightScale = scaleContext && scaleContext.scale !== 'chromatic';
  for (let m = minMidi; m <= maxMidi; m++) {
    const pc = m % 12;
    const octave = Math.floor(m / 12) - 1;
    keys.push({
      midi: m,
      noteName: `${NOTE_NAMES[pc]}${octave}`,
      shortName: NOTE_NAMES[pc],
      isBlack: BLACK_SET.has(pc),
      isLeft: m < splitPoint,
      inScale: highlightScale ? isMidiInScale(m, scaleContext.key, scaleContext.scale) : false,
      isRoot: highlightScale ? isMidiScaleRoot(m, scaleContext.key) : false,
    });
  }

  const whiteKeys = keys.filter((k) => !k.isBlack);
  const splitWhiteIndex = whiteKeys.findIndex((k) => k.midi >= splitPoint);

  return (
    <div className="arranger-kb-container">
      <div className="arranger-kb-header">
        <span className="arranger-zone-badge left">
          LH Chords + Notes · {currentChord ? currentChord.name : 'Play bass/chord'}
        </span>
        <span className="arranger-zone-badge right">
          RH Melody · Split {NOTE_NAMES[splitPoint % 12]}{Math.floor(splitPoint / 12) - 1}
        </span>
      </div>

      <div
        className="piano-scroll-frame"
        role="group"
        aria-label={`Split Arranger Piano Keyboard, Octaves ${safeStartOct} to ${Math.floor(maxMidi / 12) - 1}`}
      >
        <div className="piano-keyboard arranger-piano" style={{ '--white-count': whiteKeys.length } as React.CSSProperties}>
          {whiteKeys.map((wk, idx) => {
            const isActive = wk.isLeft ? leftActive.has(wk.midi) : rightActive.has(wk.midi);
            const nextBlack = keys.find((k) => k.isBlack && k.midi === wk.midi + 1);
            const nextBlackActive = nextBlack
              ? (nextBlack.isLeft ? leftActive.has(nextBlack.midi) : rightActive.has(nextBlack.midi))
              : false;
            const showSplitEdge = idx === splitWhiteIndex && splitWhiteIndex > 0;

            return (
              <div
                key={wk.midi}
                className={`piano-key-slot ${showSplitEdge ? 'split-edge' : ''}`}
              >
                <button
                  type="button"
                  className={[
                    'piano-white',
                    wk.isLeft ? 'zone-left' : 'zone-right',
                    wk.inScale ? 'in-scale' : '',
                    wk.isRoot ? 'scale-root' : '',
                    isActive ? 'active' : '',
                  ].filter(Boolean).join(' ')}
                  aria-label={`${wk.isLeft ? 'Left hand' : 'Right hand'} piano key ${wk.noteName}${wk.isRoot ? ' (scale root)' : wk.inScale ? ' (in scale)' : ''}`}
                  aria-pressed={isActive}
                  disabled={disabled}
                  data-midi={wk.midi}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    pointerDown(e.pointerId, wk.midi);
                  }}
                  onPointerMove={(e) => pointerMove(e.pointerId, e.clientX, e.clientY)}
                  onPointerUp={(e) => pointerUp(e.pointerId, wk.midi)}
                  onPointerCancel={(e) => pointerUp(e.pointerId, wk.midi)}
                  onLostPointerCapture={(e) => pointerUp(e.pointerId, wk.midi)}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                      e.preventDefault();
                      if (wk.isLeft) handleLeftDown(wk.midi);
                      else handleRightDown(wk.midi);
                    }
                  }}
                  onKeyUp={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (wk.isLeft) handleLeftUp(wk.midi);
                      else handleRightUp(wk.midi);
                    }
                  }}
                >
                  {wk.inScale && <span className={`scale-dot ${wk.isRoot ? 'root' : ''}`} aria-hidden="true" />}
                  <span className="piano-note-label">
                    {wk.shortName === 'C' ? wk.noteName : wk.shortName}
                  </span>
                </button>

                {nextBlack && (
                  <button
                    type="button"
                    className={[
                      'piano-black',
                      nextBlack.isLeft ? 'zone-left' : 'zone-right',
                      nextBlack.inScale ? 'in-scale' : '',
                      nextBlack.isRoot ? 'scale-root' : '',
                      nextBlackActive ? 'active' : '',
                    ].filter(Boolean).join(' ')}
                    aria-label={`${nextBlack.isLeft ? 'Left hand' : 'Right hand'} piano key ${nextBlack.noteName}${nextBlack.isRoot ? ' (scale root)' : nextBlack.inScale ? ' (in scale)' : ''}`}
                    aria-pressed={nextBlackActive}
                    disabled={disabled}
                    data-midi={nextBlack.midi}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture?.(e.pointerId);
                      pointerDown(e.pointerId, nextBlack.midi);
                    }}
                    onPointerMove={(e) => {
                      e.stopPropagation();
                      pointerMove(e.pointerId, e.clientX, e.clientY);
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      pointerUp(e.pointerId, nextBlack.midi);
                    }}
                    onPointerCancel={(e) => {
                      e.stopPropagation();
                      pointerUp(e.pointerId, nextBlack.midi);
                    }}
                    onLostPointerCapture={(e) => {
                      e.stopPropagation();
                      pointerUp(e.pointerId, nextBlack.midi);
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (nextBlack.isLeft) handleLeftDown(nextBlack.midi);
                        else handleRightDown(nextBlack.midi);
                      }
                    }}
                    onKeyUp={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (nextBlack.isLeft) handleLeftUp(nextBlack.midi);
                        else handleRightUp(nextBlack.midi);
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
    </div>
  );
}
