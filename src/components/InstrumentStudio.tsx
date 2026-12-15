import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ProjectStore } from '../store/projectStore';
import {
  KEYBOARD_CEILING_MIDI,
  KEYBOARD_FLOOR_MIDI,
  MAX_START_OCTAVE,
  MIN_START_OCTAVE,
  rangeLabel,
  resolveKeyboardRange,
} from '../audio/keyboardRange';
import {
  INSTRUMENT_CATEGORIES,
  INSTRUMENT_STYLE_PRESETS,
  getInstrument,
  getInstrumentsByCategory,
  type InstrumentCategory,
  type InstrumentStylePreset,
} from '../audio/instruments';
import { InstrumentDownloadButton } from './SampleDownloadButton';
import {
  instrumentEngine,
  SampleUnavailableError,
  type NoteEvent,
  type NoteHandle,
} from '../audio/instrumentEngine';
import {
  accompanimentEngine,
  type RecordedChordEvent,
} from '../audio/accompanimentEngine';
import {
  buildModeProgression,
  DEFAULT_VOLUMES,
  getAccompanimentModes,
  getAccompanimentMode,
  getCustomStyleMeta,
  NOTE_NAMES,
  registerCustomStyles,
  STYLES,
  type DetectedChord,
  type PartVolumes,
  type ScaleContext,
  type Section,
  type StyleName,
} from '../audio/arranger';
import type { SongId } from '../audio/songs';
import { PROGRESSIONS, chordsForProgression, progressionById } from '../audio/arranger/progressions';
import { meterById } from '../audio/arranger/meter';
import type { CustomStyle } from '../types';
import { StyleEditor } from './StyleEditor';
import {
  chordTypeForKeyScale,
  KEYS,
  KEYBOARD_SCALES,
  getScaleDef,
  getScaleNoteNames,
  keyToPitchClass,
  type KeyboardScaleId,
} from '../audio/scales';
import {
  BackgroundPlaybackMonitor,
  collectAudibleBackgroundClips,
  DEFAULT_RECORDING_DUCK_LEVEL,
} from '../audio/backgroundMonitor';
import type { MusicalKey } from '../types';
import { formatTime } from '../types';
import { InstrumentKeyboard } from './InstrumentKeyboard';
import { ArrangerKeyboard } from './ArrangerKeyboard';
import { DrumPads } from './DrumPads';
import { ArrangerControls } from './ArrangerControls';
import './InstrumentStudio.css';

interface OctaveRangePreset {
  id: string;
  label: string;
  startOctave: number;
  octaveCount: number;
}

const OCTAVE_RANGE_PRESETS: OctaveRangePreset[] = [
  // Low ranges first, because the point of extending downward is the bass
  // register. The pinned mid presets stay exactly as they were.
  { id: '1-4', label: '1–4', startOctave: 1, octaveCount: 3 },
  { id: '2-4', label: '2–4', startOctave: 2, octaveCount: 2 },
  { id: '3-5', label: '3–5', startOctave: 3, octaveCount: 2 },
  { id: '4-6', label: '4–6', startOctave: 4, octaveCount: 2 },
  { id: '2-6', label: '2–6', startOctave: 2, octaveCount: 4 },
  { id: '1-6', label: '1–6', startOctave: 1, octaveCount: 5 },
];

/**
 * How many octaves the keyboard should span, counted from the current start
 * octave. Three octaves is the comfortable default for a song; four and five
 * are for playing a full melody with the left hand held down.
 */
const OCTAVE_COUNT_CHOICES: ReadonlyArray<{ count: number; label: string }> = [
  { count: 1, label: '1 oct' },
  { count: 2, label: '2 oct' },
  { count: 3, label: '3 oct' },
  { count: 4, label: '4 oct' },
  { count: 5, label: '5 oct' },
];

export function InstrumentStudio({
  store,
  onBack,
}: {
  store: ProjectStore;
  onBack?: () => void;
}) {
  // Instrument selection & collapsible panels
  const [selectedCategory, setSelectedCategory] = useState<InstrumentCategory>('keyboard');
  const [selectedInstId, setSelectedInstId] = useState<string>('grand-piano');
  // Drum pads are a separate performance surface, not a second keyboard: they
  // stay collapsed until asked for so the main stage keeps its full height.
  const [showDrumPads, setShowDrumPads] = useState(false);
  // Swing is a performance feel, not a style property: the same style can be
  // played straight or shuffled, so it lives with the transport controls.
  const [swing, setSwing] = useState(0);
  const [drumKitId, setDrumKitId] = useState('acoustic-kit');
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [showInstrumentPicker, setShowInstrumentPicker] = useState(true);
  const [showKeyScalePanel, setShowKeyScalePanel] = useState(false);
  const [showArrangerDrawer, setShowArrangerDrawer] = useState(false);

  // Key & Scale (compact collapsible panel)
  const [musicalKey, setMusicalKey] = useState<MusicalKey>('C');
  const [musicalScale, setMusicalScale] = useState<KeyboardScaleId>('major');

  // Piano keyboard range (Octaves 2–6) & play controls
  // C3-C6 by default: three octaves, which is what the user directive asked
  // for. The old default was two octaves (C3-C5).
  const [startOctave, setStartOctave] = useState<number>(3);
  const [octaveCount, setOctaveCount] = useState<number>(3);
  const [sustain, setSustain] = useState(false);
  const [instVolume, setInstVolume] = useState(0.85);
  const [activeNotes, setActiveNotes] = useState<Set<number>>(new Set());

  // Arranger mode state
  const [arrangerMode, setArrangerMode] = useState(false);
  /** Built-in style id or `custom:<id>`; the engine resolves both identically. */
  const [style, setStyle] = useState<string>('worship');
  const [showStyleEditor, setShowStyleEditor] = useState(false);
  const [song, setSong] = useState<SongId | null>(null);
  // Off by default: the recorded voice only plays when the user asks for it.
  const [voiceIntro, setVoiceIntro] = useState(false);
  const [section, setSection] = useState<Section>('mainA');
  const [tempo, setTempo] = useState(78);
  const [timeSig, setTimeSig] = useState('4/4');
  const [transpose, setTranspose] = useState(0);
  const [accompVolume, setAccompVolume] = useState(0.85);
  const [splitPoint, setSplitPoint] = useState(60); // C4
  const [singleFinger, setSingleFinger] = useState(true);
  /**
   * The "just play" mode. When one is chosen, picking a key starts a complete
   * accompaniment for that song tradition — the player never has to know a
   * chord, which is the whole reason to have a mode at all.
   */
  const [accompanimentMode, setAccompanimentMode] = useState<string>('off');
  /**
   * Which named chord progression drives the auto-accompaniment.
   *
   * Empty means "use the mode's own progression" — the behaviour before this
   * picker existed, kept as the default so choosing a mode still does exactly
   * what it did. Choosing one overrides it for the current key and scale.
   */
  // Initialised from the engine so closing and reopening the studio shows the
  // progression that is actually armed, instead of claiming "off" while an old
  // loop still runs.
  const [progressionId, setProgressionId] = useState<string>(() => {
    const src = accompanimentEngine.getAutoProgressionSource();
    return src && !src.startsWith('mode:') && progressionById(src) ? src : '';
  });
  /**
   * Set when the key or scale changes under a chosen progression. The effect
   * below re-resolves the progression with the new key once React has applied
   * it — resolving inside the click handler would read the OLD key.
   */
  const [progressionPending, setProgressionPending] = useState<MusicalKey | null>(null);
  const [metronome, setMetronome] = useState(false);
  const [partVolumes, setPartVolumes] = useState<PartVolumes>({ ...DEFAULT_VOLUMES });
  const [currentChord, setCurrentChord] = useState<DetectedChord | null>(null);
  const [accompPlaying, setAccompPlaying] = useState(false);

  // Recording & background monitor (auto-ducked to 38%, non-destructive)
  const [playBacking, setPlayBacking] = useState(true);
  const [backingMonitorLevel, setBackingMonitorLevel] = useState(DEFAULT_RECORDING_DUCK_LEVEL);
  const [isRecording, setIsRecording] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  /**
   * The take that was just saved, so the player can throw it away with one tap.
   *
   * Undo in the store steps back through every change; after a recording the
   * player wants "delete what I just recorded", not "revert the accident three
   * edits ago". This records exactly which track(s) and clip(s) the take made.
   */
  const [lastTake, setLastTake] = useState<{ trackIds: string[]; clipIds: string[]; assetIds: string[]; name: string } | null>(null);
  const [recordElapsed, setRecordElapsed] = useState(0);
  const [loadingSamples, setLoadingSamples] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  /**
   * The message already shown to the user.
   *
   * `role="alert"` speaks again every time its content is re-rendered, and the
   * note handler used to clear the error and re-set the SAME message on every
   * keypress. Playing a chord with one missing sample therefore re-announced
   * "sample unavailable" on every single note - unusable with TalkBack. The
   * same message is now shown once and then left alone.
   */
  const announcedErrorRef = useRef('');
  const [statusMsg, setStatusMsg] = useState('');

  // Refs for voice isolation, exact recording capture, and background monitor
  const activeHandlesRef = useRef<Map<number, NoteHandle[]>>(new Map());
  const recordingRef = useRef(false);
  const recordStartMsRef = useRef(0);
  const recordedNotesRef = useRef<NoteEvent[]>([]);
  const openRecNotesRef = useRef<Map<number, { startTime: number; velocity: number }>>(new Map());
  const recordedChordsRef = useRef<RecordedChordEvent[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const bgMonitorRef = useRef<BackgroundPlaybackMonitor | null>(null);
  const stopRecordingRef = useRef<HTMLButtonElement>(null);
  const startRecordingRef = useRef<HTMLButtonElement>(null);
  const focusMovedRef = useRef(false);
  const hadRecordingRef = useRef(false);

  const selectedInstrument = useMemo(
    () => getInstrument(selectedInstId) ?? getInstrument('grand-piano')!,
    [selectedInstId],
  );

  const categoryInstruments = useMemo(
    () => getInstrumentsByCategory(selectedCategory),
    [selectedCategory],
  );

  const scaleContext = useMemo<ScaleContext>(
    () => ({ key: musicalKey, scale: musicalScale }),
    [musicalKey, musicalScale],
  );

  const scaleDef = useMemo(() => getScaleDef(musicalScale), [musicalScale]);
  const scaleNoteNames = useMemo(
    () => getScaleNoteNames(musicalKey, musicalScale),
    [musicalKey, musicalScale],
  );

  const backingTrackCount = useMemo(() => {
    const items = collectAudibleBackgroundClips(store.project);
    return new Set(items.map((i) => i.track.id)).size;
  }, [store.project]);

  const getMonitor = useCallback(() => {
    if (!bgMonitorRef.current) bgMonitorRef.current = new BackgroundPlaybackMonitor();
    return bgMonitorRef.current;
  }, []);

  // Keep InstrumentEngine master volume synced
  useEffect(() => {
    instrumentEngine.setMasterVolume(instVolume);
  }, [instVolume]);

  // The user's own styles live in settings; register them so the engine can
  // play them exactly like the built-in ones.
  const customStyles = store.settings.customStyles ?? [];
  useEffect(() => {
    registerCustomStyles(customStyles);
  }, [customStyles]);

  // Keep AccompanimentEngine parameters synced
  useEffect(() => {
    accompanimentEngine.setStyle(style);
    accompanimentEngine.setTempo(tempo);
    // The metre is a real engine parameter now, so it belongs in the same sync
    // as the tempo. Leaving it out meant a 5/8 style played its ten-step bar in
    // 4/4 — the pattern and the bar disagreed.
    accompanimentEngine.setMeter(timeSig);
    accompanimentEngine.setTranspose(transpose);
    accompanimentEngine.setAccompanimentVolume(accompVolume);
    accompanimentEngine.setSplitPoint(splitPoint);
    accompanimentEngine.setMetronome(metronome);
    accompanimentEngine.setVolumes(partVolumes);
    accompanimentEngine.setSong(song);
    accompanimentEngine.setVoiceIntroEnabled(voiceIntro);
    accompanimentEngine.setErrorHandler((err) => {
      setErrorMsg(err.message);
    });
    return () => {
      accompanimentEngine.setErrorHandler(null);
    };
  }, [style, tempo, transpose, accompVolume, splitPoint, metronome, partVolumes, song]);

  // Preload visible keyboard octave samples cleanly when instrument or octave changes
  useEffect(() => {
    let cancelled = false;
    const { startMidi: minMidi, endMidi: maxMidi } = resolveKeyboardRange(startOctave, octaveCount);
    const toPreload: number[] = [];
    for (let m = minMidi; m <= maxMidi; m += 2) toPreload.push(m);
    setLoadingSamples(true);
    instrumentEngine
      .preloadNotes(selectedInstId, toPreload)
      .then(() => {
        if (!cancelled) setLoadingSamples(false);
      })
      .catch(() => {
        // Real per-note errors still surface clearly when the user plays a key
        if (!cancelled) setLoadingSamples(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedInstId, startOctave, octaveCount]);

  // Cleanup on unmount
  useEffect(() => () => {
    if (recordTimerRef.current) clearInterval(recordTimerRef.current);
    accompanimentEngine.stop();
    // Only the keys this studio actually started. `stopAll()` also stops voices
    // on the accompaniment and studio-playback channels, and because the whole
    // app now shares one AudioContext, a blanket stop here could cut a backing
    // bed that is still being listened to.
    instrumentEngine.stopChannel('live');
    if (bgMonitorRef.current) void bgMonitorRef.current.dispose().catch(() => undefined);
  }, []);

  const reportError = useCallback((err: unknown) => {
    const message =
      err instanceof SampleUnavailableError || err instanceof Error
        ? err.message
        : String(err);
    // Only a NEW message is worth announcing. A repeated failure of the same
    // sample is already on screen and saying it again is pure noise.
    if (message === announcedErrorRef.current) return;
    announcedErrorRef.current = message;
    setErrorMsg(message);
  }, []);

  // Core polyphonic note-on handler (shared by Standard keyboard, Arranger right hand, AND Arranger left hand!)
  const playLiveNote = useCallback(
    (midi: number, velocity: number) => {
      const instId = selectedInstId;

      setActiveNotes((prev) => {
        const next = new Set(prev);
        next.add(midi);
        return next;
      });

      if (recordingRef.current) {
        const startTime = Math.max(0, (performance.now() - recordStartMsRef.current) / 1000);
        openRecNotesRef.current.set(midi, { startTime, velocity });
      }

      instrumentEngine
        .playNote(midi, velocity, instId, { channel: 'live' })
        .then((handle) => {
          const list = activeHandlesRef.current.get(midi) ?? [];
          list.push(handle);
          activeHandlesRef.current.set(midi, list);
        })
        .catch((err) => {
          reportError(err);
        });
    },
    [selectedInstId, reportError],
  );

  // Core polyphonic note-off handler — stops ONLY the released pitch without cutting off other notes!
  const stopLiveNote = useCallback((midi: number) => {
    setActiveNotes((prev) => {
      if (!prev.has(midi)) return prev;
      const next = new Set(prev);
      next.delete(midi);
      return next;
    });

    const handles = activeHandlesRef.current.get(midi);
    if (handles && handles.length > 0) {
      activeHandlesRef.current.delete(midi);
      for (const h of handles) h.stop();
    } else {
      instrumentEngine.stopNote(midi, selectedInstId, 'live');
    }

    if (recordingRef.current) {
      const open = openRecNotesRef.current.get(midi);
      if (open) {
        openRecNotesRef.current.delete(midi);
        const nowSec = Math.max(0, (performance.now() - recordStartMsRef.current) / 1000);
        const duration = Math.max(0.08, nowSec - open.startTime);
        recordedNotesRef.current.push({
          midi,
          velocity: open.velocity,
          startTime: open.startTime,
          duration,
        });
      }
    }
  }, [selectedInstId]);

  // Arranger left-hand chord detection handler (fires alongside playLiveNote so left-hand ALWAYS sounds!)
  const handleLeftChord = useCallback((chord: DetectedChord | null) => {
    if (!chord) return;
    setCurrentChord(chord);
    accompanimentEngine.setChord(chord);
    if (recordingRef.current) {
      const t = Math.max(0, (performance.now() - recordStartMsRef.current) / 1000);
      recordedChordsRef.current.push({ time: t, chord, section, style });
    }
    if (arrangerMode && !accompanimentEngine.isActive()) {
      accompanimentEngine.start();
      setAccompPlaying(true);
    }
  }, [arrangerMode, section, style]);

  /**
   * Applies an accompaniment mode: its key, rag, style and tempo, and its own
   * chord progression, so pressing one key in the left hand starts a whole
   * backing rather than a single held chord.
   */
  /**
   * Applies a named progression to the auto-accompaniment, in the key and scale
   * the player is already in.
   *
   * This is the part that was missing: the progression catalogue existed and
   * nothing could reach it. Resolving here means the picker works whether or
   * not an accompaniment mode is chosen, and it always uses the CURRENT key —
   * choosing "I-V-vi-IV" in D gives D A B G, not the same four chords as C.
   */
  const applyProgression = useCallback(
    (id: string) => {
      setProgressionId(id);
      const progression = progressionById(id);
      if (!progression) {
        // OFF MEANS OFF. This used to only SAY "off" while the engine kept
        // looping the previously chosen progression — through closing and
        // reopening the studio too, because the engine outlives this screen.
        // Now the engine is told to stop, so the left hand plays the player's
        // own chords again.
        accompanimentEngine.setAutoProgression(null);
        store.announce('Progression off — your own chords play as you press them.');
        return;
      }
      const keyPc = keyToPitchClass(musicalKey);
      const def = getScaleDef(musicalScale);
      const chords = chordsForProgression(
        progression,
        def.intervals,
        keyPc,
        // The quality a degree takes from THIS scale, so a minor key gives
        // minor chords and a five-note rag gives the chords it actually holds.
        (_scaleIndex, degree) => {
          const root = (keyPc + def.intervals[(degree - 1) % def.intervals.length]) % 12;
          return chordTypeForKeyScale(root, musicalKey, musicalScale);
        },
        (pc) => NOTE_NAMES[pc] ?? String(pc),
      ).map((c) => ({
        root: c.root,
        rootName: NOTE_NAMES[c.root] ?? String(c.root),
        type: c.type,
        name: c.name,
        midiNotes: [c.root],
        bassMidi: 36 + (((c.bassRoot - 36) % 12) + 12) % 12,
      }));
      if (chords.length === 0) return;
      accompanimentEngine.setAutoProgression(chords, id);
      setCurrentChord(chords[0]);
      store.announce(`${progression.name} in ${musicalKey} ${musicalScale}`);
    },
    [musicalKey, musicalScale],
  );

  const applyAccompanimentMode = useCallback((id: string) => {
    setAccompanimentMode(id);
    const mode = getAccompanimentMode(id);
    if (!mode) {
      accompanimentEngine.setAutoProgression(null);
      store.announce('Accompaniment mode off. Left hand plays your own chords.');
      return;
    }

    setMusicalKey(mode.key);
    setMusicalScale(mode.scale);
    setStyle(mode.style);
    setTempo(mode.tempo);
    accompanimentEngine.setStyle(mode.style);
    accompanimentEngine.setTempo(mode.tempo);

    const chords = buildModeProgression(mode);
    accompanimentEngine.setAutoProgression(chords, `mode:${id}`);
    // The mode's own first chord is shown before a key is touched, so the
    // player can see what they are about to play over.
    setCurrentChord(chords[0] ?? null);

    // A mode that needs the left hand (an arranger split) turns the split on,
    // because otherwise there is no key for the left hand to press.
    if (!arrangerMode) {
      setArrangerMode(true);
      accompanimentEngine.setChord(chords[0] ?? null);
    }
    store.announce(`${mode.name} mode on. Press any key in the left hand to play the song accompaniment.`);
  }, [arrangerMode, store]);

  const handleSelectInstrument = useCallback((instId: string) => {
    const inst = getInstrument(instId);
    if (!inst) return;
    setErrorMsg('');
    setSelectedInstId(inst.id);
    setSelectedCategory(inst.category);
    setActivePresetId(null);
    store.announce(`Selected ${inst.name}`);
  }, [store]);

  const handleApplyStylePreset = useCallback((preset: InstrumentStylePreset) => {
    const inst = getInstrument(preset.instrumentId);
    setErrorMsg('');
    setActivePresetId(preset.id);
    if (inst) {
      setSelectedInstId(inst.id);
      setSelectedCategory(inst.category);
    }
    setStyle(preset.arrangerStyle);
    setTempo(preset.tempo);
    accompanimentEngine.setStyle(preset.arrangerStyle);
    accompanimentEngine.setTempo(preset.tempo);
    setStatusMsg(`${preset.name} preset: ${inst?.name ?? preset.instrumentId} · ${preset.tempo} BPM`);
    store.announce(`Applied ${preset.name} style preset with ${inst?.name ?? preset.instrumentId}`);
  }, [store]);

  const handleKeyChange = useCallback((key: MusicalKey) => {
    setMusicalKey(key);
    store.announce(`Key set to ${key} ${scaleDef.name}`);
    // A chosen progression is written in DEGREES, so it has to follow the key
    // or "I-V-vi-IV" would keep playing the old key's chords after a change.
    // Re-applied in an effect rather than here because this callback runs
    // before the new key has rendered.
    if (progressionId) setProgressionPending(key);
  }, [progressionId, scaleDef.name, store]);

  useEffect(() => {
    if (!progressionPending) return;
    setProgressionPending(null);
    // The key state has now rendered, so applying reads the new key.
    applyProgression(progressionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progressionPending]);

  const handleScaleChange = useCallback((scaleId: KeyboardScaleId) => {
    setMusicalScale(scaleId);
    const def = getScaleDef(scaleId);
    // Say what the player will actually SEE, not just the scale's name: with a
    // scale selected the keyboard drops every note outside it, and a player who
    // does not know that reads the shorter keyboard as a bug.
    store.announce(
      scaleId === 'chromatic'
        ? `All twelve notes shown for ${musicalKey}`
        : `${musicalKey} ${def.name}: only the ${def.intervals.length} notes of that scale are on the keyboard`,
    );
    // A progression is built from the scale, so changing the scale changes what
    // its degrees mean. Re-resolve it rather than leaving the old chords playing.
    if (progressionId) setProgressionPending(musicalKey);
  }, [musicalKey, progressionId, store]);

  const handleOctaveShift = useCallback((delta: number) => {
    setStartOctave((prev) => {
      // Down to octave 0 (A0 is the sampled floor), up so the top stays at C7.
      const maxStart = Math.max(MIN_START_OCTAVE, MAX_START_OCTAVE - octaveCount + 1);
      return Math.max(MIN_START_OCTAVE, Math.min(maxStart, prev + delta));
    });
  }, [octaveCount]);

  /** Picks how many octaves are on screen, keeping the lowest octave put. */
  const handleOctaveCountChange = useCallback((count: number) => {
    setOctaveCount(count);
    // Never run past the top of the sample range: 6 octaves of keys max, and
    // never fewer than one, so the keyboard cannot be left empty.
    setStartOctave((prev) =>
      Math.max(MIN_START_OCTAVE, Math.min(MAX_START_OCTAVE - count + 1, prev)),
    );
    store.announce(`Keyboard now spans ${count} ${count === 1 ? 'octave' : 'octaves'}`);
  }, [store]);

  const handleOctaveRangePreset = useCallback((preset: OctaveRangePreset) => {
    setStartOctave(preset.startOctave);
    setOctaveCount(preset.octaveCount);
    store.announce(`Keyboard range set to Octaves ${preset.label}`);
  }, [store]);

  const handleBackingMonitorVolume = useCallback((val: number) => {
    setBackingMonitorLevel(val);
    bgMonitorRef.current?.setMonitorLevel(val);
  }, []);

  const toggleArrangerMode = useCallback(() => {
    const next = !arrangerMode;
    setArrangerMode(next);
    if (!next) {
      accompanimentEngine.stop();
      setAccompPlaying(false);
      setShowArrangerDrawer(false);
    } else if (startOctave > 3) {
      // Ensure left-hand bass octave is visible when switching into split Arranger mode
      setStartOctave(3);
    }
    store.announce(next ? 'Arranger mode enabled — left hand plays notes and detects chords' : 'Standard piano mode enabled');
  }, [arrangerMode, startOctave, store]);

  const toggleAccompPlay = useCallback(() => {
    if (accompanimentEngine.isActive()) {
      accompanimentEngine.stop();
      setAccompPlaying(false);
    } else {
      accompanimentEngine.start();
      setAccompPlaying(true);
    }
  }, []);

  // Start synchronized recording with automatic 38% ducked background playback
  const handleStartRecording = useCallback(async () => {
    setErrorMsg('');
    setStatusMsg('');
    // The offer to undo the previous take belongs to that take; a new take
    // replaces it. Keeping it would let a later tap delete the wrong recording.
    setLastTake(null);
    recordedNotesRef.current = [];
    openRecNotesRef.current.clear();
    recordedChordsRef.current = currentChord
      ? [{ time: 0, chord: currentChord, section, style }]
      : [];

    // Start existing project tracks automatically at ducked monitor volume (38% default, never mutating track.volume)
    let playingBackingCount = 0;
    if (playBacking && backingTrackCount > 0) {
      const res = await getMonitor().start(store.project, {
        startAt: 0,
        duckLevel: backingMonitorLevel,
      });
      if (res.started) {
        playingBackingCount = res.trackCount;
      }
    }

    recordingRef.current = true;
    recordStartMsRef.current = performance.now();
    setRecordElapsed(0);
    setIsRecording(true);

    if (recordTimerRef.current) clearInterval(recordTimerRef.current);
    recordTimerRef.current = setInterval(() => {
      setRecordElapsed((performance.now() - recordStartMsRef.current) / 1000);
    }, 60);

    setStatusMsg(
      playingBackingCount > 0
        ? `Recording ${selectedInstrument.name} with background playback`
        : `Recording ${selectedInstrument.name}`,
    );
    // Announce ONCE on recording start (never repeat ducking percentage or timer ticks)
    store.announce(
      playingBackingCount > 0
        ? 'Recording started. Background music is playing.'
        : 'Recording started.',
    );
  }, [
    backingMonitorLevel,
    backingTrackCount,
    currentChord,
    getMonitor,
    playBacking,
    section,
    selectedInstrument.name,
    store,
    style,
  ]);

  // Stop recording, stop ducked background monitor (restoring full original track volumes untouched),
  // and render authentic recorded samples cleanly to track(s) without duplicates!
  const handleStopRecording = useCallback(async () => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    setIsRecording(false);

    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }

    // Stop ducked background playback immediately — existing tracks retain 100% original volumes
    bgMonitorRef.current?.stop();

    const totalElapsed = Math.max(0.6, (performance.now() - recordStartMsRef.current) / 1000);

    // Flush any keys still held down at stop
    openRecNotesRef.current.forEach((open, midi) => {
      const duration = Math.max(0.12, totalElapsed - open.startTime);
      recordedNotesRef.current.push({
        midi,
        velocity: open.velocity,
        startTime: open.startTime,
        duration,
      });
    });
    openRecNotesRef.current.clear();

    // Release active live voices & accompaniment cleanly
    activeHandlesRef.current.forEach((list) => list.forEach((h) => h.stop()));
    activeHandlesRef.current.clear();
    setActiveNotes(new Set());
    if (accompanimentEngine.isActive()) {
      accompanimentEngine.stop();
      setAccompPlaying(false);
    }

    const notes = [...recordedNotesRef.current].sort((a, b) => a.startTime - b.startTime);
    const chords = [...recordedChordsRef.current].filter(
      (c): c is RecordedChordEvent & { chord: DetectedChord } => c.chord !== null,
    );

    if (notes.length === 0 && chords.length === 0) {
      setStatusMsg('Recording stopped — no notes were played.');
      store.announce('Recording stopped.');
      return;
    }

    setIsSaving(true);
    setStatusMsg(`Saving ${selectedInstrument.name} take…`);
    store.announce('Recording stopped. Saving your take.');

    try {
      const tailPad = 0.65;
      const maxNoteEnd = notes.reduce((m, n) => Math.max(m, n.startTime + (n.duration ?? 0.5)), 0);
      const renderDuration = Math.max(totalElapsed, maxNoteEnd) + tailPad;
      const baseName = `${selectedInstrument.name} Track`;

      if (arrangerMode && chords.length > 0) {
        const takeTracks: string[] = [];
        const takeAssets: string[] = [];
        // Save Melody + Accompaniment as clean separate synchronized tracks (zero duplicate copies)
        if (notes.length > 0) {
          const melodyAudio = await instrumentEngine.renderToAudioData(
            notes,
            selectedInstrument.id,
            renderDuration,
            44100,
          );
          const melodyTrackId = store.addTrack(`${baseName} Melody`, { silent: true });
          const melodyAssetId = await store.importAudioData(melodyAudio, `${baseName} Melody take`, melodyTrackId, 0, {
            recording: true,
          });
          takeTracks.push(melodyTrackId);
          takeAssets.push(melodyAssetId);
        }

        const accompAudio = await accompanimentEngine.renderToAudioData(
          renderDuration,
          chords.map((c) => ({
            time: c.time,
            chord: c.chord,
            section: c.section,
            style: c.style,
          })),
          44100,
        );
        const accompTrackId = store.addTrack(`${baseName} Accompaniment (${style} ${section})`, { silent: true });
        const accompAssetId = await store.importAudioData(
          accompAudio,
          `${baseName} Accompaniment take`,
          accompTrackId,
          0,
          { recording: true },
        );
        takeTracks.push(accompTrackId);
        takeAssets.push(accompAssetId);

        setLastTake({ trackIds: takeTracks, assetIds: takeAssets, clipIds: [], name: `${baseName} Melody take` });
        setStatusMsg(`Saved ${baseName} (Melody & Accompaniment). Background tracks at original volume. Tap Undo take to remove it.`);
        store.announce('Recording saved.');
      } else {
        const audio = await instrumentEngine.renderToAudioData(
          notes,
          selectedInstrument.id,
          renderDuration,
          44100,
        );
        const trackId = store.addTrack(baseName, { silent: true });
        const assetId = await store.importAudioData(audio, `${baseName} take`, trackId, 0, { recording: true });
        setLastTake({ trackIds: [trackId], clipIds: [], assetIds: [assetId], name: `${baseName} take` });
        setStatusMsg(`Saved ${baseName} (${notes.length} notes). Background tracks at original volume. Tap Undo take to remove it.`);
        store.announce('Recording saved.');
      }
    } catch (err) {
      reportError(err);
      setStatusMsg('');
    } finally {
      setIsSaving(false);
    }
  }, [arrangerMode, reportError, section, selectedInstrument, store, style]);

  /** Throws away the take that was just saved — the undo a player asks for. */
  const handleUndoTake = useCallback(() => {
    if (!lastTake) return;
    const removed = store.discardTakes(lastTake);
    setLastTake(null);
    if (removed) {
      setStatusMsg('Take removed.');
      store.announce('Take removed. Nothing was saved.');
    } else {
      setStatusMsg('That take is already gone.');
      store.announce('That take is already gone.');
    }
  }, [lastTake, store]);

  /**
   * Move accessibility focus to the stable, timer-free Stop button once, right
   * after recording starts. Nothing during the performance moves it again.
   */
  useLayoutEffect(() => {
    if (!isRecording) return;
    hadRecordingRef.current = true;
    if (focusMovedRef.current) return;
    focusMovedRef.current = true;
    stopRecordingRef.current?.focus({ preventScroll: true });
  }, [isRecording]);

  useLayoutEffect(() => {
    if (isRecording || isSaving) return;
    if (!hadRecordingRef.current) return;
    hadRecordingRef.current = false;
    focusMovedRef.current = false;
    const active = typeof document === 'undefined' ? null : document.activeElement;
    if (!active || active === document.body) startRecordingRef.current?.focus({ preventScroll: true });
  }, [isRecording, isSaving]);

  const visibleRange = resolveKeyboardRange(startOctave, octaveCount);
  const topVisibleOctave = startOctave + visibleRange.octaves;

  return (
    <div className="instrument-studio" aria-label="Instrument Studio">
      {/* Row 1: Compact BandLab-inspired top bar */}
      <header className="inst-topbar">
        <div className="inst-topbar-left">
          {onBack && (
            <button
              type="button"
              className="compact-btn"
              aria-label="Back to Multitrack Studio"
              onClick={onBack}
            >
              ← Studio
            </button>
          )}
          <button
            type="button"
            className={`compact-btn inst-selector-pill ${showInstrumentPicker ? 'active' : ''}`}
            aria-label={`Instrument picker, selected ${selectedInstrument.name}`}
            aria-expanded={showInstrumentPicker}
            onClick={() => setShowInstrumentPicker((v) => !v)}
          >
            <span className="pill-label">{selectedInstrument.name}</span>
            <span className="pill-caret" aria-hidden="true">{showInstrumentPicker ? '▴' : '▾'}</span>
          </button>

          <button
            type="button"
            className={`compact-btn keyscale-pill ${showKeyScalePanel ? 'active' : ''}`}
            aria-label={`Key and Scale panel, current ${musicalKey} ${scaleDef.name}`}
            aria-expanded={showKeyScalePanel}
            onClick={() => setShowKeyScalePanel((v) => !v)}
          >
            <span>{musicalKey} {scaleDef.name}</span>
            <span className="pill-caret" aria-hidden="true">{showKeyScalePanel ? '▴' : '▾'}</span>
          </button>
        </div>

        <div className="inst-topbar-right">
          <button
            type="button"
            role="switch"
            aria-checked={arrangerMode}
            aria-label="Professional arranger keyboard"
            className={`compact-btn ${arrangerMode ? 'active' : ''}`}
            onClick={toggleArrangerMode}
          >
            Arranger: {arrangerMode ? 'ON' : 'OFF'}
          </button>

          {lastTake && !isRecording && (
            <button
              type="button"
              className="compact-btn undo-take-btn"
              aria-label="Undo take — remove the recording just saved"
              onClick={handleUndoTake}
            >
              ↺ Undo take
            </button>
          )}

          {!isRecording ? (
            <button
              ref={startRecordingRef}
              type="button"
              className="compact-btn rec-btn"
              aria-label="Start instrument recording"
              disabled={isSaving}
              onClick={() => void handleStartRecording()}
            >
              ● Record
            </button>
          ) : (
            <>
              <span className="rec-timer" aria-hidden="true">{formatTime(recordElapsed)}</span>
              <button
                ref={stopRecordingRef}
                type="button"
                className="compact-btn rec-btn recording"
                aria-label="Stop instrument recording"
                onClick={() => void handleStopRecording()}
              >
                ■ Stop
              </button>
            </>
          )}
        </div>
      </header>

      {/* Alerts & compact status */}
      {errorMsg && (
        <div className="inst-alert error" role="alert">
          <span>{errorMsg}</span>
          <button
            type="button"
            className="compact-btn"
            aria-label="Try loading the missing sample again"
            onClick={() => {
              // A failed sample is remembered so it cannot storm the network.
              // This is the deliberate way out: forget the failure and try once
              // more, then say so.
              instrumentEngine.clearCache();
              announcedErrorRef.current = '';
              setErrorMsg('');
              store.announce('Trying to load the sample again');
            }}
          >
            ↻
          </button>
          <button
            type="button"
            className="compact-btn btn-dismiss"
            aria-label="Dismiss audio sample error"
            onClick={() => {
              setErrorMsg('');
              // Clearing the memory means the next real failure speaks again;
              // without this, dismissing once would silence that error forever.
              announcedErrorRef.current = '';
            }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Visual status only (aria-live="off") — discrete state events announce once via store.announce */}
      {(statusMsg || loadingSamples) && !errorMsg && (
        <div className="inst-status-strip" aria-live="off">
          <span>{statusMsg || `Loading authentic ${selectedInstrument.name} samples…`}</span>
          {loadingSamples && statusMsg && <span className="loading-dot">Loading samples…</span>}
        </div>
      )}

      {/* Collapsible Panel A: Compact Instrument & Style Picker */}
      {showInstrumentPicker && (
        <section className="inst-collapsible-panel" aria-label="Instrument and Style Picker">
          <div className="inst-panel-header">
            <span className="inst-panel-title">Instruments &amp; Styles</span>
            <button
              type="button"
              className="compact-chip"
              aria-label="Collapse instrument picker"
              onClick={() => setShowInstrumentPicker(false)}
            >
              Done
            </button>
          </div>

          {/* 7 Musical Style Presets */}
          <div className="inst-chip-row" role="group" aria-label="Musical style presets">
            <span className="row-caption">Style:</span>
            {INSTRUMENT_STYLE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`compact-chip ${activePresetId === preset.id ? 'active' : ''}`}
                aria-label={`${preset.name} style preset — ${preset.description}`}
                aria-pressed={activePresetId === preset.id}
                onClick={() => handleApplyStylePreset(preset)}
              >
                {preset.name}
              </button>
            ))}
          </div>

          {/* Instrument Categories */}
          <div className="inst-chip-row" role="tablist" aria-label="Instrument categories">
            {INSTRUMENT_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={selectedCategory === cat.id}
                aria-label={`${cat.name} category`}
                className={`compact-chip cat-chip ${selectedCategory === cat.id ? 'active' : ''}`}
                onClick={() => setSelectedCategory(cat.id)}
              >
                {cat.name}
              </button>
            ))}
          </div>

          {/* Authentic Sampled Instruments in selected category */}
          <div className="inst-grid" role="list" aria-label={`${selectedCategory} instruments`}>
            {categoryInstruments.map((inst) => {
              const isSelected = inst.id === selectedInstId;
              return (
                <button
                  key={inst.id}
                  type="button"
                  role="listitem"
                  className={`inst-card-compact ${isSelected ? 'active' : ''}`}
                  aria-label={`${inst.name}, ${inst.description}`}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => handleSelectInstrument(inst.id)}
                >
                  <span className="inst-card-name">{inst.name}</span>
                  <span className="inst-card-desc">{inst.description}</span>
                </button>
              );
            })}
          </div>

          {/* Save the selected instrument's samples for offline play — once. */}
          <div className="inst-chip-row" role="group" aria-label="Offline samples">
            <span className="row-caption">Offline:</span>
            <InstrumentDownloadButton
              key={selectedInstrument.id}
              instrumentId={selectedInstrument.id}
              name={selectedInstrument.name}
            />
          </div>
        </section>
      )}

      {/* Collapsible Panel B: Compact Key & Scale Panel (12 keys × 7 scales) */}
      {showKeyScalePanel && (
        <section className="inst-collapsible-panel keyscale-panel" aria-label="Key and Scale Settings">
          <div className="inst-panel-header">
            <span className="inst-panel-title">
              Key &amp; Scale · <strong>{musicalKey} {scaleDef.name}</strong> ({scaleNoteNames.join(', ')})
            </span>
            <button
              type="button"
              className="compact-chip"
              aria-label="Close Key and Scale panel"
              onClick={() => setShowKeyScalePanel(false)}
            >
              Done
            </button>
          </div>

          <div className="inst-chip-row" role="group" aria-label="Musical keys">
            <span className="row-caption">Key:</span>
            {KEYS.map((k) => (
              <button
                key={k}
                type="button"
                className={`compact-chip key-btn ${musicalKey === k ? 'active' : ''}`}
                aria-label={`Key ${k}`}
                aria-pressed={musicalKey === k}
                onClick={() => handleKeyChange(k)}
              >
                {k}
              </button>
            ))}
          </div>

          <div className="inst-chip-row" role="group" aria-label="Musical scales">
            <span className="row-caption">Show:</span>
            <button
              type="button"
              className={`compact-chip ${musicalScale === 'chromatic' ? 'active' : ''}`}
              aria-label="Show all twelve notes, chromatic"
              aria-pressed={musicalScale === 'chromatic'}
              onClick={() => handleScaleChange('chromatic')}
            >
              All 12 notes
            </button>
            <span className="row-caption">Scale:</span>
            {KEYBOARD_SCALES.map((sc) => (
              <button
                key={sc.id}
                type="button"
                className={`compact-chip ${musicalScale === sc.id ? 'active' : ''}`}
                aria-label={`${sc.name} scale`}
                aria-pressed={musicalScale === sc.id}
                onClick={() => handleScaleChange(sc.id)}
              >
                {sc.name}
              </button>
            ))}
          </div>
          <p className="scale-keyboard-tip" role="note">
            {musicalScale === 'chromatic'
              ? 'All twelve notes are shown. Pick a scale above to keep only the notes of that key — the sharps and flats that do not belong disappear.'
              : `Showing only the notes of ${musicalKey} ${scaleDef.name}. Each key is the next note of the scale, numbered 1–${scaleDef.intervals.length}.`}
          </p>
        </section>
      )}

      {/* Row 2: Compact Performance, Octave (2–6), Sustain & Background Ducking Toolbar */}
      <div className="inst-toolbar" role="toolbar" aria-label="Keyboard and monitor controls">
        {/* Octave selector (Octaves 2–6) */}
        <div className="toolbar-group" role="group" aria-label="Octave range controls">
          <button
            type="button"
            className="compact-chip"
            aria-label="Octave down"
            disabled={visibleRange.startMidi <= KEYBOARD_FLOOR_MIDI}
            onClick={() => handleOctaveShift(-1)}
          >
            Oct −
          </button>
          <span className="octave-readout" aria-live="off">
            Oct {startOctave}–{topVisibleOctave}
            <span className="row-caption" style={{ marginLeft: 6 }}>
              {rangeLabel(visibleRange)}
              {visibleRange.clampedAtCeiling ? ' · stopped at C7 (no C8 samples)' : ''}
            </span>
          </span>
          <button
            type="button"
            className="compact-chip"
            aria-label="Octave up"
            disabled={visibleRange.endMidi >= KEYBOARD_CEILING_MIDI}
            onClick={() => handleOctaveShift(1)}
          >
            Oct +
          </button>
          <span className="row-caption" aria-hidden="true">Span:</span>
          {OCTAVE_COUNT_CHOICES.map((choice) => {
            const selected = octaveCount === choice.count;
            return (
              <button
                key={choice.count}
                type="button"
                className={`compact-chip count-chip ${selected ? 'active' : ''}`}
                aria-label={`Show ${choice.count} ${choice.count === 1 ? 'octave' : 'octaves'} of keys`}
                aria-pressed={selected}
                onClick={() => handleOctaveCountChange(choice.count)}
              >
                {choice.label}
              </button>
            );
          })}
          {OCTAVE_RANGE_PRESETS.map((preset) => {
            const selected = startOctave === preset.startOctave && octaveCount === preset.octaveCount;
            return (
              <button
                key={preset.id}
                type="button"
                className={`compact-chip range-chip ${selected ? 'active' : ''}`}
                aria-label={`Show Octaves ${preset.label}`}
                aria-pressed={selected}
                onClick={() => handleOctaveRangePreset(preset)}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {/* Sustain & Instrument Volume */}
        <div className="toolbar-group">
          <button
            type="button"
            role="switch"
            aria-checked={sustain}
            aria-label="Sustain pedal"
            className={`compact-chip ${sustain ? 'active' : ''}`}
            onClick={() => setSustain((s) => !s)}
          >
            Sustain: {sustain ? 'ON' : 'OFF'}
          </button>

          <label className="compact-slider">
            <span>Inst {Math.round(instVolume * 100)}%</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={instVolume}
              aria-label="Instrument volume"
              aria-valuetext={`${Math.round(instVolume * 100)} percent`}
              onChange={(e) => setInstVolume(Number(e.target.value))}
            />
          </label>
        </div>

        {/* Background playback ducking monitor (always adjustable when backing tracks exist) */}
        {backingTrackCount > 0 && (
          <div className="toolbar-group backing-group" role="group" aria-label="Background track monitoring">
            <button
              type="button"
              role="switch"
              aria-checked={playBacking}
              aria-label="Auto-play background tracks while recording"
              className={`compact-chip ${playBacking ? 'active' : ''}`}
              disabled={isRecording}
              onClick={() => setPlayBacking((v) => !v)}
            >
              Backing ({backingTrackCount}): {playBacking ? 'ON' : 'OFF'}
            </button>
            {playBacking && (
              <label className="compact-slider">
                <span>Bg {Math.round(backingMonitorLevel * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={backingMonitorLevel}
                  aria-label="Background monitor volume"
                  aria-valuetext={`${Math.round(backingMonitorLevel * 100)} percent`}
                  onChange={(e) => handleBackingMonitorVolume(Number(e.target.value))}
                />
              </label>
            )}
          </div>
        )}

        {/* Arranger quick bar */}
        {arrangerMode && (
          <div className="toolbar-group arranger-quick">
            <button
              type="button"
              className={`compact-chip ${accompPlaying ? 'active' : ''}`}
              aria-label={accompPlaying ? 'Stop accompaniment' : 'Start accompaniment'}
              onClick={toggleAccompPlay}
            >
              {accompPlaying ? '■ Style' : '▶ Style'}
            </button>
            <span className="chord-pill" aria-live="off">
              {currentChord ? currentChord.name : `${musicalKey} ${scaleDef.name}`}
            </span>
            <button
              type="button"
              className={`compact-chip ${showArrangerDrawer ? 'active' : ''}`}
              aria-label="Toggle arranger style settings"
              aria-expanded={showArrangerDrawer}
              onClick={() => setShowArrangerDrawer((v) => !v)}
            >
              Style: {style} {showArrangerDrawer ? '▴' : '▾'}
            </button>

            {/* Accompaniment mode: play one key, hear a whole song backing. */}
            <label className="mode-picker">
              <span className="row-caption">Mode</span>
              <select
                aria-label="Accompaniment mode"
                value={accompanimentMode}
                onChange={(e) => applyAccompanimentMode(e.target.value)}
              >
                <option value="off">Off — my own chords</option>
                {getAccompanimentModes().map((mode) => (
                  <option key={mode.id} value={mode.id}>
                    {mode.name}
                  </option>
                ))}
              </select>
            </label>

            {/*
              Chord progression. The catalogue has existed since the last change
              and nothing could reach it; this is the control that makes it real.
              "Off — my own chords" stops the loop for real (it used to leave the
              previous progression running); re-picking a mode brings that mode's
              progression back.
            */}
            <label className="mode-picker">
              <span className="row-caption">Progression</span>
              <select
                aria-label="Chord progression"
                value={progressionId}
                onChange={(e) => applyProgression(e.target.value)}
              >
                <option value="">Off &mdash; my own chords</option>
                {PROGRESSIONS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.description}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {progressionId && progressionById(progressionId) && (
          <div className="mode-banner" role="status">
            <strong>{progressionById(progressionId)!.name}</strong>
            <span>{progressionById(progressionId)!.description}</span>
            <span className="mode-hint">
              One chord per bar, built from {musicalKey} {musicalScale} — every
              chord comes from the scale, so none of them can clash with it.
            </span>
          </div>
        )}

        {accompanimentMode !== 'off' && getAccompanimentMode(accompanimentMode) && (
          <div className="mode-banner" role="status">
            <strong>{getAccompanimentMode(accompanimentMode)!.name}</strong>
            <span>{getAccompanimentMode(accompanimentMode)!.description}</span>
            <span className="mode-hint">
              Left hand: one key = the whole accompaniment, in {musicalKey}{' '}
              {getAccompanimentMode(accompanimentMode)!.scale}.
            </span>
          </div>
        )}
      </div>

      {/* Collapsible Arranger Drawer (never overlaps or crowds the piano!) */}
      {arrangerMode && showArrangerDrawer && (
        <section className="inst-collapsible-panel arranger-drawer" aria-label="Arranger style controls">
          <ArrangerControls
            style={style}
            section={section}
            tempo={tempo}
            timeSig={timeSig}
            transpose={transpose}
            masterVolume={instVolume}
            accompVolume={accompVolume}
            splitPoint={splitPoint}
            singleFingerMode={singleFinger}
            metronome={metronome}
            partVolumes={partVolumes}
            currentChordName={currentChord?.name}
            song={song}
            voiceIntro={voiceIntro}
            onVoiceIntroChange={(on) => {
              setVoiceIntro(on);
              accompanimentEngine.setVoiceIntroEnabled(on);
            }}
            onSongChange={(id) => {
              setSong(id);
              // A song drives its own chords, so it always starts from its bar 0.
              if (id) {
                accompanimentEngine.stop();
                accompanimentEngine.setSong(id);
                accompanimentEngine.setVoiceIntroEnabled(voiceIntro);
                accompanimentEngine.start();
                setAccompPlaying(true);
              }
            }}
            onStyleChange={(s) => {
              setStyle(s);
              // A custom style carries its own tempo, so picking it should play
              // it at the tempo it was written for.
              const meta = getCustomStyleMeta(s);
              if (meta) setTempo(meta.tempo);
              // A built-in style was written in a metre. Adopting it means a
              // 5/8 style really plays 5/8 the moment it is chosen, instead of
              // needing the player to set the signature by hand (and sounding
              // wrong until they do).
              const builtIn = STYLES.find((x) => x.id === s);
              if (builtIn) setTimeSig(meterById(builtIn.timeSig).id);
            }}
            onEditStyles={() => setShowStyleEditor(true)}
            onSection={(sec) => {
              setSection(sec);
              accompanimentEngine.setSection(sec);
            }}
            onTempo={(bpm) => setTempo(bpm)}
            swing={swing}
            onSwing={(value) => {
              setSwing(value);
              accompanimentEngine.setSwing(value);
              store.announce(value === 0 ? 'Swing off, straight time' : `Swing ${Math.round(value * 100)} percent`);
            }}
            onTimeSig={(sig) => {
              setTimeSig(sig);
              // Until now this only changed a label: the engine stayed 4/4.
              accompanimentEngine.setMeter(sig);
              store.announce(`Time signature ${sig}`);
            }}
            onTranspose={(semi) => setTranspose(semi)}
            onMasterVolume={(v) => setInstVolume(v)}
            onAccompVolume={(v) => setAccompVolume(v)}
            onSplitPoint={(m) => setSplitPoint(m)}
            onChordMode={(sf) => setSingleFinger(sf)}
            onMetronome={(on) => setMetronome(on)}
            onPartVolume={(part, v) =>
              setPartVolumes((prev) => ({ ...prev, [part]: v }))
            }
          />
        </section>
      )}

      {showStyleEditor && (
        <StyleEditor
          store={store}
          currentStyleId={style}
          onClose={() => setShowStyleEditor(false)}
          onUseStyle={(id) => {
            setStyle(id);
            const meta = getCustomStyleMeta(id);
            if (meta) setTempo(meta.tempo);
            setShowStyleEditor(false);
          }}
        />
      )}

      <div className="control-row">
        <button
          type="button"
          className="btn"
          aria-expanded={showDrumPads}
          aria-label={showDrumPads ? 'Hide drum pads' : 'Show drum pads'}
          onClick={() => setShowDrumPads((v) => !v)}
        >
          {showDrumPads ? 'Hide drum pads' : 'Drum pads'}
        </button>
      </div>

      {showDrumPads && (
        <DrumPads
          kitId={drumKitId}
          onKitChange={setDrumKitId}
          announce={(message) => store.announce(message)}
        />
      )}

      {/* Main Focus: Realistic Compact Piano Keyboard (never overlapped) */}
      <main className="inst-keyboard-stage" aria-label="Playable instrument keyboard">
        {arrangerMode ? (
          <ArrangerKeyboard
            splitPoint={splitPoint}
            startOctave={startOctave}
            octaveCount={octaveCount}
            singleFingerMode={singleFinger}
            scaleContext={scaleContext}
            onLeftNoteOn={playLiveNote}
            onLeftNoteOff={stopLiveNote}
            onLeftChord={handleLeftChord}
            onRightNoteOn={playLiveNote}
            onRightNoteOff={stopLiveNote}
            currentChord={currentChord}
            disabled={isSaving}
          />
        ) : (
          <InstrumentKeyboard
            octave={startOctave}
            octaveCount={octaveCount}
            instrumentId={selectedInstId}
            scaleContext={scaleContext}
            sustain={sustain}
            onSustainChange={setSustain}
            onNoteOn={playLiveNote}
            onNoteOff={stopLiveNote}
            activeNotes={activeNotes}
            disabled={isSaving}
          />
        )}
      </main>
    </div>
  );
}
