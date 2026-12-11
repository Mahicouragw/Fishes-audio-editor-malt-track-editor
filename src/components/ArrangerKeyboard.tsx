/**
 * Split Arranger Piano Keyboard:
 * - Left Hand (below split point): Plays real polyphonic piano/instrument notes (individual bass notes & chords)
 *   WITH smooth independent note release AND simultaneously detects chords (key/scale-aware) for accompaniment!
 * - Right Hand (split point & above): Plays real polyphonic melody notes.
 * - Supports selectable ranges from A0 to C7, Key/Scale guidance, realistic white & black keys,
 *   multi-touch pointer handling for Android tablets & mobile Chrome, and full TalkBack labels.
 *
 * With a scale selected the keyboard shows ONLY that scale: the foreign keys are
 * not drawn, not greyed out and not playable, so every key is the next note of
 * the key after the one before it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { detectChord, type DetectedChord, type ScaleContext } from '../audio/arranger';
import { resolveKeyboardRange } from '../audio/keyboardRange';
import { buildScaleKeyLayout } from '../audio/scales';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export interface ArrangerKeyboardProps {
  splitPoint: number; // MIDI note (default 60 = C4)
  startOctave?: number; // Default 2 (C2)
  octaveCount?: number; // Default 4 (C2..B5); the shared range rule caps the span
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

  // Same shared rule as the studio keyboard. The old clamp here required
  // `7 - start` octaves of headroom, so C2 + 5 octaves silently became 4.
  const range = resolveKeyboardRange(startOctave, octaveCount);
  const minMidi = range.startMidi;
  const maxMidi = range.endMidi;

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

  // Build the keys for the requested window. With a scale selected this is the
  // scale itself — only its notes, each key the next note after the previous
  // one — so the sharps and flats that do not belong to the key are not there.
  const highlightScale = Boolean(scaleContext && scaleContext.scale !== 'chromatic');
  const layout = buildScaleKeyLayout(
    scaleContext?.key ?? 'C',
    scaleContext?.scale ?? 'chromatic',
    minMidi,
    maxMidi,
  );

  const keys = layout.map((entry) => ({
    ...entry,
    isLeft: entry.midi < splitPoint,
    inScale: highlightScale,
  }));

  /** Notes that are actually on the keyboard; a drag may only land on these. */
  const playableRef = useRef<Set<number>>(new Set());
  playableRef.current = new Set(keys.map((k) => k.midi));

  const pointerMove = useCallback((pointerId: number, x: number, y: number) => {
    const current = pointerKeyRef.current.get(pointerId);
    if (current === undefined) return;
    const next = keyAtPoint(x, y);
    if (next === null || next === current) return;
    if (!playableRef.current.has(next)) return;
    pointerKeyRef.current.set(pointerId, next);
    releaseKey(current);
    pressKey(next);
  }, [keyAtPoint, releaseKey, pressKey]);

  /**
   * Releases only the key that was lifted. Other keys held by the same pointer
   * (or by another finger) keep sounding, and `fallbackMidi` releases a note
   * whose pointer-down was never seen.
   */
  const pointerUp = useCallback((pointerId: number, fallbackMidi?: number) => {
    const keysHeld = pointerKeysRef.current.get(pointerId);
    const last = pointerKeyRef.current.get(pointerId);
    const target = fallbackMidi ?? last;
    if (keysHeld && target !== undefined && keysHeld.has(target)) {
      keysHeld.delete(target);
      if (keysHeld.size === 0) pointerKeysRef.current.delete(pointerId);
      else pointerKeyRef.current.set(pointerId, [...keysHeld][keysHeld.size - 1]);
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

  const topNote = keys.length > 0 ? keys[keys.length - 1].midi : maxMidi;

  /** Shared per-key pointer + keyboard wiring for every kind of key. */
  const keyHandlers = (midi: number, isLeft: boolean, stopAtBubble = false) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      if (stopAtBubble) e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      pointerDown(e.pointerId, midi);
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
        if (isLeft) handleLeftDown(midi);
        else handleRightDown(midi);
      }
    },
    onKeyUp: (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (stopAtBubble) e.stopPropagation();
        if (isLeft) handleLeftUp(midi);
        else handleRightUp(midi);
      }
    },
  });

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
        aria-label={`Split Arranger Piano Keyboard, ${scaleContext && highlightScale ? `${scaleContext.key} ${scaleContext.scale} scale only, ` : ''}notes ${keys[0]?.noteName ?? ''} to ${keys[keys.length - 1]?.noteName ?? ''}`}
      >
        {highlightScale ? (
          /* Scale-only keyboard: one key per scale note, in order. No foreign
             keys, and no black-key stubs, so every key is the next note. */
          <div
            className="piano-keyboard arranger-piano scale-layout"
            style={{ '--white-count': keys.length } as React.CSSProperties}
          >
            {keys.map((entry) => {
              const isActive = entry.isLeft ? leftActive.has(entry.midi) : rightActive.has(entry.midi);
              return (
                <div key={entry.midi} className="piano-key-slot">
                  <button
                    type="button"
                    className={[
                      'piano-scale-key',
                      entry.isBlack ? 'tone-dark' : 'tone-light',
                      entry.isLeft ? 'zone-left' : 'zone-right',
                      entry.isRoot ? 'scale-root' : '',
                      isActive ? 'active' : '',
                    ].filter(Boolean).join(' ')}
                    aria-label={`${entry.isLeft ? 'Left hand' : 'Right hand'} piano key ${entry.noteName}, degree ${entry.degree}${entry.isRoot ? ', scale root' : ''}`}
                    aria-pressed={isActive}
                    disabled={disabled}
                    data-midi={entry.midi}
                    {...keyHandlers(entry.midi, entry.isLeft)}
                  >
                    <span className="scale-degree" aria-hidden="true">{entry.degree}</span>
                    <span className="piano-note-label">{entry.shortName}</span>
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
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
                      isActive ? 'active' : '',
                    ].filter(Boolean).join(' ')}
                    aria-label={`${wk.isLeft ? 'Left hand' : 'Right hand'} piano key ${wk.noteName}`}
                    aria-pressed={isActive}
                    disabled={disabled}
                    data-midi={wk.midi}
                    {...keyHandlers(wk.midi, wk.isLeft)}
                  >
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
                        nextBlackActive ? 'active' : '',
                      ].filter(Boolean).join(' ')}
                      aria-label={`${nextBlack.isLeft ? 'Left hand' : 'Right hand'} piano key ${nextBlack.noteName}`}
                      aria-pressed={nextBlackActive}
                      disabled={disabled}
                      data-midi={nextBlack.midi}
                      {...keyHandlers(nextBlack.midi, nextBlack.isLeft, true)}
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
      <p className="kb-range-caption">
        {highlightScale
          ? `${scaleContext?.key} ${scaleContext?.scale.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())} — ${keys.length} scale keys, ${keys[0]?.noteName} to ${keys[keys.length - 1]?.noteName}`
          : `Chromatic — ${keys.length} keys, ${keys[0]?.noteName} to ${topNote ? `${NOTE_NAMES[topNote % 12]}${Math.floor(topNote / 12) - 1}` : ''}`}
      </p>
    </div>
  );
}
