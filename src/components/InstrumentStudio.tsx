import { useCallback, useRef, useState, useEffect } from 'react';
import type { ProjectStore } from '../store/projectStore';
import { PlaybackEngine, type ScheduledClip } from '../audio/engine';
import { audioDataToAudioBuffer } from '../audio/decode';
import { prepareClipData, harmonyClipFactor } from '../audio/mixdown';
import { instrumentEngine, type NoteEvent, type NoteHandle } from '../audio/instrumentEngine';
import { InstrumentKeyboard } from './InstrumentKeyboard';
import { ArrangerKeyboard } from './ArrangerKeyboard';
import { ArrangerControls } from './ArrangerControls';
import { accompanimentEngine } from '../audio/accompanimentEngine';
import {
  KEYBOARD_INSTRUMENTS,
  GUITAR_INSTRUMENTS,
  BASS_INSTRUMENTS,
  DRUM_INSTRUMENTS,
  OTHER_INSTRUMENTS,
  getInstrument,
  instrumentTrackName,
  isDrumInstrument,
} from '../audio/instruments';
import { DEFAULT_VOLUMES } from '../audio/arranger';
import type { StyleName, Section, PartVolumes, DetectedChord } from '../audio/arranger';

type Category = 'instruments' | 'bass' | 'drums' | 'other';
type InstrumentsSub = 'keyboard' | 'guitar' | null;

interface ActiveRecordingSession {
  startTime: number;
  velocity: number;
  instrumentId: string;
}

export function InstrumentStudio({ store }: { store: ProjectStore }) {
  const [category, setCategory] = useState<Category | null>(null);
  const [instrumentsSub, setInstrumentsSub] = useState<InstrumentsSub>(null);
  const [selectedInstrument, setSelectedInstrument] = useState<string | null>(null);
  const [octave, setOctave] = useState(4);
  const [isRecording, setIsRecording] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isPlayingBack, setIsPlayingBack] = useState(false);
  const [activeNotes, setActiveNotes] = useState<Set<number>>(new Set());
  const [recordTime, setRecordTime] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [sampleError, setSampleError] = useState<string | null>(null);

  // Professional Arranger state
  const [arrangerMode, setArrangerMode] = useState(false);
  const [style, setStyle] = useState<StyleName>('worship');
  const [section, setSection] = useState<Section>('mainA');
  const [tempo, setTempo] = useState(80);
  const [timeSig, setTimeSig] = useState('4/4');
  const [transpose, setTranspose] = useState(0);
  const [accompVolume, setAccompVolume] = useState(0.9);
  const [splitPoint, setSplitPoint] = useState(60);
  const [singleFingerMode, setSingleFingerMode] = useState(true);
  const [metronome, setMetronome] = useState(false);
  const [partVolumes, setPartVolumes] = useState<PartVolumes>(DEFAULT_VOLUMES);
  const [currentChord, setCurrentChord] = useState<DetectedChord | null>(null);
  const [accompPlaying, setAccompPlaying] = useState(false);

  const eventsRef = useRef<NoteEvent[]>([]);
  const noteSessionsRef = useRef<Map<number, ActiveRecordingSession>>(new Map());
  const liveHandlesRef = useRef<Map<number, { handle: NoteHandle; instrumentId: string }>>(new Map());
  const isRecordingRef = useRef(false);
  const recordingStartRef = useRef<number>(0);
  const engineRef = useRef<PlaybackEngine | null>(null);
  const bgAudioCtxRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const selectedInstDef = selectedInstrument ? getInstrument(selectedInstrument) : null;
  const visibleOctaves = arrangerMode ? 3 : 2;
  const maxPlayableMidi = selectedInstDef?.maxMidi ?? 108;
  // Highest startOctave whose visible keys [(startOctave+1)*12 .. (startOctave+1+visibleOctaves)*12 - 1]
  // stay within the selected instrument's verified audible sample range.
  const maxOctave = Math.max(
    1,
    Math.min(arrangerMode ? 5 : 6, Math.floor((maxPlayableMidi + 1) / 12) - 1 - visibleOctaves),
  );

  // Keep octave inside the selected instrument's verified audible sample range
  useEffect(() => {
    setOctave((o) => Math.min(o, maxOctave));
  }, [maxOctave]);

  const getEngine = useCallback(() => {
    if (!engineRef.current) engineRef.current = new PlaybackEngine();
    return engineRef.current;
  }, []);

  const getBgAudioContext = useCallback((): AudioContext => {
    if (!bgAudioCtxRef.current || bgAudioCtxRef.current.state === 'closed') {
      bgAudioCtxRef.current = new AudioContext();
    }
    return bgAudioCtxRef.current;
  }, []);

  // Wire accompaniment sample errors to the UI alert banner
  useEffect(() => {
    accompanimentEngine.setErrorHandler((err) => {
      setSampleError(err.message);
      store.announce(err.message);
    });
    return () => {
      accompanimentEngine.setErrorHandler(null);
    };
  }, [store]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      accompanimentEngine.stop();
      instrumentEngine.stopAll();
      liveHandlesRef.current.clear();
      void engineRef.current?.dispose().catch(() => undefined);
      void bgAudioCtxRef.current?.close().catch(() => undefined);
      bgAudioCtxRef.current = null;
    };
  }, []);

  const selectInstrument = useCallback((id: string) => {
    // Stop any live notes from the previously selected instrument cleanly
    instrumentEngine.stopChannel('live');
    liveHandlesRef.current.clear();
    setActiveNotes(new Set());
    setSampleError(null);
    setSelectedInstrument(id);
  }, []);

  const triggerLiveNoteOn = useCallback(
    async (midi: number, velocity: number) => {
      setActiveNotes((prev) => {
        const next = new Set(prev);
        next.add(midi);
        return next;
      });

      const instId = selectedInstrument;
      if (isRecordingRef.current && instId) {
        const elapsed = Math.max(0, (performance.now() - recordingStartRef.current) / 1000);
        noteSessionsRef.current.set(midi, {
          startTime: elapsed,
          velocity,
          instrumentId: instId,
        });
      }

      if (instId) {
        try {
          const handle = await instrumentEngine.playNote(midi, velocity, instId, { channel: 'live' });
          liveHandlesRef.current.set(midi, { handle, instrumentId: instId });
          setSampleError(null);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setSampleError(msg);
          store.announce(msg);
        }
      }
    },
    [selectedInstrument, store],
  );

  const triggerLiveNoteOff = useCallback(
    (midi: number) => {
      setActiveNotes((prev) => {
        if (!prev.has(midi)) return prev;
        const next = new Set(prev);
        next.delete(midi);
        return next;
      });

      const activeEntry = liveHandlesRef.current.get(midi);
      liveHandlesRef.current.delete(midi);

      const instId = activeEntry?.instrumentId ?? selectedInstrument;
      if (activeEntry) {
        // Let one-shot drum/percussion samples decay naturally on key-up (stopAll still stops them)
        if (!isDrumInstrument(activeEntry.instrumentId)) {
          activeEntry.handle.stop();
        }
      } else if (instId && !isDrumInstrument(instId)) {
        // Key released before async sample load finished — cancel pending live voice for this instrument only
        instrumentEngine.stopNote(midi, instId, 'live');
      }

      if (isRecordingRef.current) {
        const session = noteSessionsRef.current.get(midi);
        if (session) {
          const elapsed = Math.max(0, (performance.now() - recordingStartRef.current) / 1000);
          const duration = Math.max(0.08, elapsed - session.startTime);
          eventsRef.current.push({
            midi,
            velocity: session.velocity,
            startTime: session.startTime,
            duration: isDrumInstrument(session.instrumentId) ? undefined : duration,
            instrumentId: session.instrumentId,
          });
          noteSessionsRef.current.delete(midi);
        }
      }
    },
    [selectedInstrument],
  );

  const handleNoteOn = triggerLiveNoteOn;
  const handleNoteOff = triggerLiveNoteOff;

  // Arranger handlers
  const handleLeftChord = useCallback(
    (chord: DetectedChord | null) => {
      setCurrentChord(chord);
      if (chord) {
        accompanimentEngine.setChord(chord);
        instrumentEngine.setMasterVolume(volume);
      }
    },
    [volume],
  );

  const handleRightNoteOn = triggerLiveNoteOn;
  const handleRightNoteOff = triggerLiveNoteOff;

  const handleArrangerStart = useCallback(() => {
    setSampleError(null);
    accompanimentEngine.setStyle(style);
    accompanimentEngine.setTempo(tempo);
    accompanimentEngine.setAccompanimentVolume(accompVolume);
    accompanimentEngine.setSplitPoint(splitPoint);
    accompanimentEngine.setMetronome(metronome);
    accompanimentEngine.setTranspose(transpose);
    accompanimentEngine.setVolumes(partVolumes);
    accompanimentEngine.setSection(section);
    accompanimentEngine.start();
    setAccompPlaying(true);
    store.announce(`Accompaniment started: ${style} ${section} at ${tempo} BPM`);
  }, [style, section, tempo, accompVolume, splitPoint, metronome, transpose, partVolumes, store]);

  const handleArrangerStop = useCallback(() => {
    accompanimentEngine.stop();
    setAccompPlaying(false);
  }, []);

  const startPlayback = useCallback(async () => {
    const project = store.project;
    if (!project.tracks.length) return;

    const hasSolo = project.tracks.some((t) => t.solo);
    const clips: ScheduledClip[] = [];
    let maxEnd = 0;
    const ctx = getBgAudioContext();

    for (const track of project.tracks) {
      if (track.muted || (hasSolo && !track.solo)) continue;
      for (const clip of track.clips) {
        try {
          const data = await prepareClipData(track, clip);
          const buffer = await audioDataToAudioBuffer(ctx, data);
          const playable = Math.max(0, Math.min(clip.duration, buffer.duration - clip.sourceStart));
          if (playable <= 0) continue;
          clips.push({
            id: clip.id,
            buffer,
            start: clip.start,
            sourceStart: clip.sourceStart,
            duration: playable,
            gain: track.volume * clip.gain * harmonyClipFactor(track, clip, project.harmonies),
          });
          maxEnd = Math.max(maxEnd, clip.start + playable);
        } catch {
          // Skip missing/unreadable background clip without blocking recording
        }
      }
    }

    if (!clips.length) return;
    const engine = getEngine();
    engine.setVolume(volume);
    await engine.play(clips, 0, maxEnd, { onEnded: () => setIsPlayingBack(false) });
    setIsPlayingBack(true);
  }, [store.project, volume, getEngine, getBgAudioContext]);

  const stopPlayback = useCallback(() => {
    getEngine().stop();
    setIsPlayingBack(false);
  }, [getEngine]);

  const startRecording = useCallback(async () => {
    if (!selectedInstrument) {
      alert('Select an instrument first (e.g., Instruments → Keyboard → Grand Piano)');
      return;
    }
    setSampleError(null);
    eventsRef.current = [];
    noteSessionsRef.current.clear();

    // Start playback of existing tracks (vocals + background) BEFORE locking recordingStartRef
    // so captured instrument notes align cleanly with the existing vocal tracks.
    await startPlayback();

    recordingStartRef.current = performance.now();
    isRecordingRef.current = true;
    setIsRecording(true);
    setRecordTime(0);

    if (arrangerMode && !accompPlaying) {
      handleArrangerStart();
    }

    timerRef.current = setInterval(() => {
      setRecordTime((performance.now() - recordingStartRef.current) / 1000);
    }, 100);

    store.announce(
      `Recording ${getInstrument(selectedInstrument)?.name}${arrangerMode ? ' with arranger accompaniment' : ''} — playing with existing tracks`,
    );
  }, [selectedInstrument, startPlayback, store, arrangerMode, accompPlaying, handleArrangerStart]);

  const stopRecording = useCallback(async () => {
    isRecordingRef.current = false;
    setIsRecording(false);
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    const elapsed = Math.max(0, (performance.now() - recordingStartRef.current) / 1000);

    stopPlayback();
    if (arrangerMode) accompanimentEngine.stop();
    setAccompPlaying(false);
    instrumentEngine.stopAll();
    liveHandlesRef.current.clear();
    setActiveNotes(new Set());

    // Flush any keys still held when Stop was clicked
    for (const [midi, session] of noteSessionsRef.current.entries()) {
      const duration = Math.max(0.08, elapsed - session.startTime);
      eventsRef.current.push({
        midi,
        velocity: session.velocity,
        startTime: session.startTime,
        duration: isDrumInstrument(session.instrumentId) ? undefined : duration,
        instrumentId: session.instrumentId,
      });
    }
    noteSessionsRef.current.clear();

    const capturedEvents = [...eventsRef.current];
    const hasMelody = capturedEvents.length > 0;
    const accompanimentEvents = arrangerMode ? accompanimentEngine.getRecordedEvents() : [];
    const chordForRender = accompanimentEvents
      .filter((e): e is typeof e & { chord: DetectedChord } => Boolean(e.chord))
      .map((e) => ({ time: e.time, chord: e.chord, section: e.section, style: e.style }));
    const hasAccompaniment = arrangerMode && chordForRender.length > 0 && elapsed > 0.25;

    if (!hasMelody && !hasAccompaniment) {
      alert('No notes recorded. Try again — press piano keys while recording.');
      setRecordTime(0);
      eventsRef.current = [];
      return;
    }

    const instId = selectedInstrument!;
    const trackName = instrumentTrackName(instId);
    const tailPad = isDrumInstrument(instId) ? 1.5 : 0.6;
    const lastEventEnd = capturedEvents.reduce(
      (max, e) => Math.max(max, e.startTime + (e.duration ?? 0.5)),
      0,
    );
    const totalDuration = Math.max(elapsed, lastEventEnd) + tailPad;

    setIsSaving(true);
    setSampleError(null);
    try {
      if (arrangerMode && hasAccompaniment) {
        const melodyData = hasMelody
          ? await instrumentEngine.renderToAudioData(capturedEvents, instId, totalDuration)
          : null;
        const accompData = await accompanimentEngine.renderToAudioData(totalDuration, chordForRender);

        if (melodyData) {
          const melodyTrackId = store.addTrack(`${trackName} Melody`);
          await store.addClip(melodyTrackId, melodyData, `${trackName} Melody`, 0, { recording: true });
        }

        const accompTrackId = store.addTrack(`${trackName} Accompaniment (${style} ${section})`);
        await store.addClip(
          accompTrackId,
          accompData,
          `${trackName} Accompaniment (${style} ${section})`,
          0,
          { recording: true },
        );

        store.announce(
          `Arranger performance saved: ${melodyData ? 'Melody + ' : ''}Accompaniment (${style} ${section}) — ${totalDuration.toFixed(1)}s using genuine recorded samples`,
        );
      } else {
        const rendered = await instrumentEngine.renderToAudioData(capturedEvents, instId, totalDuration);
        const trackId = store.addTrack(trackName);
        await store.addClip(trackId, rendered, `${trackName} take`, 0, { recording: true });
        store.announce(
          `Saved ${trackName} — ${capturedEvents.length} notes, ${totalDuration.toFixed(1)}s — ready to play with all tracks`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSampleError(msg);
      store.announce(`Could not render instrument track: ${msg}`);
    } finally {
      setIsSaving(false);
      setRecordTime(0);
      eventsRef.current = [];
    }
  }, [arrangerMode, section, selectedInstrument, stopPlayback, store, style]);

  const instrument = selectedInstrument ? getInstrument(selectedInstrument) : null;

  return (
    <div className="instrument-studio" aria-label="Create Instrument Track Studio">
      <h1>Create Instrument Track — Real Instrument Studio</h1>
      <p className="hint">
        Authentic recorded instrument samples (FluidR3_GM MIT/CC BY 3.0, MusyngKite &amp; FatBoy CC BY-SA 3.0, Pearl Master Studio CC BY 3.0, AVL Drumkits CC BY-SA, Roland TR-505 &amp; LinnDrum Public Domain, Philharmonia Percussion CC BY-SA 3.0). No oscillators or synthetic fallbacks. Samples cached for offline.
      </p>

      {sampleError && (
        <div className="error" role="alert">
          {sampleError}
        </div>
      )}

      {!category && (
        <div className="category-grid" role="list" aria-label="Instrument categories">
          <button type="button" role="listitem" aria-label="Instruments category, contains Keyboard and Guitar" className="category-card btn btn-primary" onClick={() => setCategory('instruments')}>
            <span>🎹 Instruments</span>
            <small>Keyboard, Guitar</small>
          </button>
          <button type="button" role="listitem" aria-label="Bass category" className="category-card btn btn-primary" onClick={() => setCategory('bass')}>
            <span>🎸 Bass</span>
            <small>Electric, Acoustic, Slap, Synth</small>
          </button>
          <button type="button" role="listitem" aria-label="Drums category, acoustic and electronic kits" className="category-card btn btn-primary" onClick={() => setCategory('drums')}>
            <span>🥁 Drums</span>
            <small>Kits, Kick, Snare, Hi-Hat, Cymbals</small>
          </button>
          <button type="button" role="listitem" aria-label="Other Instruments category" className="category-card btn btn-primary" onClick={() => setCategory('other')}>
            <span>🎺 Other Instruments</span>
            <small>Strings, Brass, Woodwind</small>
          </button>
        </div>
      )}

      {category === 'instruments' && !instrumentsSub && (
        <div className="subcategory-grid">
          <button type="button" className="btn" onClick={() => setCategory(null)} aria-label="Back to categories">← Back</button>
          <h2>Instruments</h2>
          <div className="instrument-list" role="list">
            <button type="button" role="listitem" aria-label="Keyboard instruments, 9 types" className="btn btn-primary" onClick={() => setInstrumentsSub('keyboard')}>
              ⌨️ Keyboard — 9 types (Grand Piano, Upright, Electric Piano...)
            </button>
            <button type="button" role="listitem" aria-label="Guitar instruments, 7 types" className="btn btn-primary" onClick={() => setInstrumentsSub('guitar')}>
              🎸 Guitar — 7 types (Acoustic, Classical, Electric, Steel, 12-String...)
            </button>
          </div>
        </div>
      )}

      {instrumentsSub === 'keyboard' && (
        <div className="instrument-selector">
          <button type="button" className="btn" onClick={() => setInstrumentsSub(null)} aria-label="Back to instruments">← Back</button>
          <h2>Keyboard — 9 Authentic Types</h2>
          <div className="instrument-grid" role="list">
            {KEYBOARD_INSTRUMENTS.map(inst => (
              <button
                key={inst.id}
                role="listitem"
                aria-label={`${inst.name}, ${inst.description}, source ${inst.licensedSource}`}
                aria-pressed={selectedInstrument === inst.id}
                className={`instrument-card btn ${selectedInstrument === inst.id ? 'btn-active' : ''}`}
                onClick={() => selectInstrument(inst.id)}
              >
                <strong>{inst.name}</strong>
                <small>{inst.description}</small>
                <small className="licensed">✓ {inst.licensedSource}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {instrumentsSub === 'guitar' && (
        <div className="instrument-selector">
          <button type="button" className="btn" onClick={() => setInstrumentsSub(null)} aria-label="Back to instruments">← Back</button>
          <h2>Guitar — 7 Authentic Types</h2>
          <div className="instrument-grid" role="list">
            {GUITAR_INSTRUMENTS.map(inst => (
              <button
                key={inst.id}
                role="listitem"
                aria-label={`${inst.name}, ${inst.description}`}
                aria-pressed={selectedInstrument === inst.id}
                className={`instrument-card btn ${selectedInstrument === inst.id ? 'btn-active' : ''}`}
                onClick={() => selectInstrument(inst.id)}
              >
                <strong>{inst.name}</strong>
                <small>{inst.description}</small>
                <small className="licensed">✓ {inst.licensedSource}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {category === 'bass' && (
        <div className="instrument-selector">
          <button type="button" className="btn" onClick={() => setCategory(null)} aria-label="Back">← Back</button>
          <h2>Bass — 6 Authentic Types</h2>
          <div className="instrument-grid" role="list">
            {BASS_INSTRUMENTS.map(inst => (
              <button
                key={inst.id}
                role="listitem"
                aria-label={`${inst.name}, ${inst.description}`}
                aria-pressed={selectedInstrument === inst.id}
                className={`instrument-card btn ${selectedInstrument === inst.id ? 'btn-active' : ''}`}
                onClick={() => selectInstrument(inst.id)}
              >
                <strong>{inst.name}</strong>
                <small>{inst.description}</small>
                <small className="licensed">✓ {inst.licensedSource}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {category === 'drums' && (
        <div className="instrument-selector">
          <button type="button" className="btn" onClick={() => setCategory(null)} aria-label="Back">← Back</button>
          <h2>Drums — 8 Authentic Kits &amp; Pieces</h2>
          <div className="instrument-grid" role="list">
            {DRUM_INSTRUMENTS.map(inst => (
              <button
                key={inst.id}
                role="listitem"
                aria-label={`${inst.name}, ${inst.description}`}
                aria-pressed={selectedInstrument === inst.id}
                className={`instrument-card btn ${selectedInstrument === inst.id ? 'btn-active' : ''}`}
                onClick={() => selectInstrument(inst.id)}
              >
                <strong>{inst.name}</strong>
                <small>{inst.description}</small>
                <small className="licensed">✓ {inst.licensedSource}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {category === 'other' && (
        <div className="instrument-selector">
          <button type="button" className="btn" onClick={() => setCategory(null)} aria-label="Back">← Back</button>
          <h2>Other Instruments</h2>
          <p className="hint">Strings, Brass, Woodwind &amp; Orchestral Percussion — genuine recorded FluidR3_GM samples.</p>
          <div className="instrument-grid" role="list">
            {OTHER_INSTRUMENTS.map(inst => (
              <button
                key={inst.id}
                role="listitem"
                aria-label={`${inst.name}, ${inst.description}`}
                aria-pressed={selectedInstrument === inst.id}
                className={`instrument-card btn ${selectedInstrument === inst.id ? 'btn-active' : ''}`}
                onClick={() => selectInstrument(inst.id)}
              >
                <strong>{inst.name}</strong>
                <small>{inst.description}</small>
                <small className="licensed">✓ {inst.licensedSource}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {selectedInstrument && instrument && (
        <div className="instrument-playground" aria-live="polite">
          <h3>Selected: {instrument.name} — {instrument.description}</h3>
          <p className="hint">Licensed source: {instrument.licensedSource} — cached for offline after first play.</p>

          <div className="arranger-mode-toggle" role="group" aria-label="Professional arranger mode">
            <button
              type="button"
              role="switch"
              aria-checked={arrangerMode}
              aria-label="Professional arranger keyboard with automatic accompaniment"
              className={`btn ${arrangerMode ? 'btn-primary' : ''}`}
              onClick={() => {
                const next = !arrangerMode;
                setArrangerMode(next);
                if (next) setOctave((o) => Math.min(o, 3));
              }}
            >
              {arrangerMode ? '🎹 Arranger Mode ON — Split Keyboard + Auto Accompaniment' : '🎹 Enable Professional Arranger Keyboard (Yamaha PSR-style)'}
            </button>
            <p className="hint">Arranger: split left-hand chords (C Major etc. via single-finger or multi-finger) + right-hand melody, auto drums/bass/guitar/piano/strings following chords. Intro/Main A-D/Fill/Break/Ending, styles Worship to Soft Rock, tempo/tap, split point, chord mode.</p>
          </div>

          <div className="octave-controls" role="group" aria-label="Octave selection">
            <span>Octave: {octave}</span>
            <button type="button" aria-label="Lower octave" className="btn" onClick={() => setOctave(o => Math.max(1, o - 1))}>− Oct</button>
            <button type="button" aria-label="Higher octave" className="btn" onClick={() => setOctave(o => Math.min(maxOctave, o + 1))}>+ Oct</button>
            <label>Volume: {Math.round(volume * 100)}%
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                aria-label="Instrument volume"
                onChange={e => {
                  const v = parseFloat(e.target.value);
                  setVolume(v);
                  instrumentEngine.setMasterVolume(v);
                }}
              />
            </label>
          </div>

          {arrangerMode ? (
            <>
              <ArrangerControls
                style={style}
                section={section}
                tempo={tempo}
                timeSig={timeSig}
                transpose={transpose}
                masterVolume={volume}
                accompVolume={accompVolume}
                splitPoint={splitPoint}
                singleFingerMode={singleFingerMode}
                metronome={metronome}
                partVolumes={partVolumes}
                currentChordName={currentChord?.name}
                onStyleChange={(s) => { setStyle(s); accompanimentEngine.setStyle(s); }}
                onSection={(sec) => { setSection(sec); accompanimentEngine.setSection(sec); }}
                onTempo={(bpm) => { setTempo(bpm); accompanimentEngine.setTempo(bpm); }}
                onTimeSig={setTimeSig}
                onTranspose={(semi) => { setTranspose(semi); accompanimentEngine.setTranspose(semi); }}
                onMasterVolume={(v) => { setVolume(v); instrumentEngine.setMasterVolume(v); }}
                onAccompVolume={(v) => { setAccompVolume(v); accompanimentEngine.setAccompanimentVolume(v); }}
                onSplitPoint={(midi) => { setSplitPoint(midi); accompanimentEngine.setSplitPoint(midi); }}
                onChordMode={setSingleFingerMode}
                onMetronome={(on) => { setMetronome(on); accompanimentEngine.setMetronome(on); }}
                onPartVolume={(part, v) => { const upd = { ...partVolumes, [part]: v }; setPartVolumes(upd); accompanimentEngine.setVolumes({ [part]: v }); }}
                onTapTempo={() => {}}
              />
              <div className="arranger-transport" role="group" aria-label="Accompaniment transport">
                <button
                  type="button"
                  aria-label={accompPlaying ? 'Stop automatic accompaniment' : 'Start automatic accompaniment'}
                  className={`btn ${accompPlaying ? 'btn-active' : 'btn-primary'}`}
                  onClick={accompPlaying ? handleArrangerStop : handleArrangerStart}
                >
                  {accompPlaying ? '⏹ Stop Accompaniment' : '▶ Start Auto Accompaniment (Left Chord + Right Melody)'}
                </button>
                <span className="hint" aria-live="polite">
                  {accompPlaying
                    ? `Playing ${style} ${section} @ ${tempo}BPM — Left: ${currentChord?.name || 'C Major (press C)'} — chord changes follow in real time`
                    : 'Press Start, then left C for C Major + right melody C-E-G-E, change to G to hear follow'}
                </span>
              </div>
              <ArrangerKeyboard
                startOctave={octave}
                octaves={3}
                splitPoint={splitPoint}
                singleFingerMode={singleFingerMode}
                onLeftChord={handleLeftChord}
                onRightNoteOn={handleRightNoteOn}
                onRightNoteOff={handleRightNoteOff}
                currentChord={currentChord}
                activeNotes={activeNotes}
              />
            </>
          ) : (
            <InstrumentKeyboard
              startOctave={octave}
              octaves={2}
              onNoteOn={handleNoteOn}
              onNoteOff={handleNoteOff}
              activeNotes={activeNotes}
            />
          )}

          <div className="transport" role="group" aria-label="Recording controls — hear existing tracks while recording new instrument">
            <button
              type="button"
              aria-label={isPlayingBack ? 'Stop playback of existing tracks' : 'Play existing vocals and background tracks'}
              className={`btn ${isPlayingBack ? 'btn-active' : ''}`}
              onClick={isPlayingBack ? stopPlayback : startPlayback}
              disabled={isRecording || isSaving}
            >
              {isPlayingBack ? '⏹ Stop' : '▶ Play Background (vocals + music)'}
            </button>
            <button
              type="button"
              aria-label={isRecording ? `Stop recording, currently ${recordTime.toFixed(1)} seconds` : 'Record instrument while listening to background tracks'}
              className={`btn ${isRecording ? 'btn-danger recording' : 'btn-primary'}`}
              disabled={isSaving}
              onClick={isRecording ? stopRecording : startRecording}
            >
              {isSaving
                ? 'Rendering authentic samples…'
                : isRecording
                  ? `⏺ Recording ${recordTime.toFixed(1)}s — Stop & Save as Track`
                  : '● Record Instrument (hear background while playing)'}
            </button>
            <button
              type="button"
              aria-label="Re-record, discard last take"
              className="btn"
              onClick={() => { eventsRef.current = []; noteSessionsRef.current.clear(); setRecordTime(0); }}
              disabled={isRecording || isSaving}
            >
              Re-record
            </button>
          </div>

          <div className="recording-workflow" aria-label="Workflow example">
            <h4>Workflow: As you requested</h4>
            <ol>
              <li>✅ Record main vocal track (or import background music)</li>
              <li>✅ This screen: Create Instrument Track → Keyboard → Grand Piano</li>
              <li>▶ Press <strong>Play Background</strong> to hear vocals + music</li>
              <li>● Press <strong>Record Instrument</strong> while background plays — you hear everything</li>
              <li>🎹 Play keyboard — notes are captured with exact timing</li>
              <li>⏹ Stop — saves as separate <strong>{instrument.name} Track</strong> at correct timeline position</li>
              <li>▶ Play all tracks together — synchronized multitrack</li>
            </ol>
            <p className="hint">Each instrument is an independent track: volume, mute, solo, pan, delete, duplicate, trim, move, waveform — all in Studio timeline. Overdub as many as you want.</p>
          </div>

          <div className="project-tracks-preview" aria-label="Existing tracks that will be heard during recording">
            <h4>Will be heard while recording:</h4>
            <ul>
              {store.project.tracks.map(t => (
                <li key={t.id}>{t.name} — {t.clips.length} clips — volume {Math.round(t.volume * 100)}% {t.muted ? '(muted)' : ''} {t.solo ? '(solo)' : ''}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
