import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectStore } from '../store/projectStore';
import type { ArrangePart, AudioData, AutomationRegion, Clip, MusicalKey, Track } from '../types';
import { formatTime } from '../types';
import { audioDataToAudioBuffer, decodeAudioFile, validateMediaFile } from '../audio/decode';
import { getSharedAudioContext } from '../audio/audioContext';
import { prepareClipData } from '../audio/mixdown';
import { createAutomationRegion } from '../audio/automationPresets';
import { estimateBpm, detectSongKey } from '../audio/songDetect';
import { drumKitOptions, padsForKitId, type DrumPad } from '../audio/drumPads';
import { keyToPitchClass } from '../audio/scales';
import {
  ARRANGE_INSTRUMENTS,
  OCTAVE_OPTIONS,
  arrangeInstrumentById,
  arrangeTrackName,
  barSeconds,
  buildCardNoteEvents,
  cardFromStoredPart,
  clampOctave,
  copyAriaLabel,
  instrumentOctave,
  noteMidiForOctave,
  previewAriaLabel,
  renderArrangeCard,
  renderDrumPadHit,
  renderDrumPadPattern,
  scaleCards,
  soloInstrumentIdForPart,
  type ArrangeCard,
  type ArrangeScale,
} from '../audio/arrangeCards';
import {
  CUSTOM_RHYTHM_BARS_OPTIONS,
  CUSTOM_RHYTHM_BEATS_OPTIONS,
  CUSTOM_RHYTHM_EVERY_OPTIONS,
  CUSTOM_RHYTHM_UNIT_OPTIONS,
  clampCustomBeats,
  clampCustomUnit,
  customRhythmSpacingSeconds,
  CUSTOM_RHYTHM_HITS_OPTIONS,
  CUSTOM_RHYTHM_TEMPO_MAX,
  CUSTOM_RHYTHM_TEMPO_MIN,
  clampCustomHits,
  clampCustomTempo,
  describeCustomRhythm,
  renderCustomPitchedStrike,
  renderCustomRhythm,
  CUSTOM_CHORD_QUALITY_NAMES,
  CUSTOM_RHYTHM_CHORD_TYPES,
  CUSTOM_RHYTHM_CHORDS_MAX,
  CUSTOM_RHYTHM_MELODY_MAX,
  clampChordProgression,
  clampMelody,
  customSourceKey,
  customStrikeNotes,
  describeChordProgression,
  describeMelody,
  planCustomStrikes,
  renderCustomChordStrike,
  renderCustomRhythmLayers,
  type CustomChordChoice,
  type CustomRhythmSource,
  type CustomRhythmSettings,
} from '../audio/customRhythm';
import {
  HITS_PER_BAR_OPTIONS,
  PAD_SPEED_OPTIONS,
  buildPasteParts,
  exactPosition,
  normalisePadSettings,
  planLoopRepetition,
  type LoopSourcePart,
  type PadPatternSettings,
  type PasteOctaveMode,
} from '../audio/midiArrange';
import { STYLES } from '../audio/arranger';
import { TempoStepper } from './TempoStepper';

interface Props {
  store: ProjectStore;
  /** Current playhead position in seconds — where cards are pasted. */
  position: number;
  playing: boolean;
  onPlay: () => void;
  onPause: () => void;
  /** Move the playhead by ±seconds (one bar at the current tempo). */
  onSkip: (deltaSeconds: number) => void;
}

const KEY_OPTIONS: MusicalKey[] = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MIX_REGION_NAME = 'Arrange mix';
const LOOP_TRACK_NAME = 'Arrange Loops';

/** How many times a paste repeats, and how far apart the repeats sit. */
const REPEAT_COUNTS = [1, 2, 4, 8];
const REPEAT_EVERY_BARS = [1, 2, 4];

/** Instruments a custom rhythm can be built from. */
const CUSTOM_RHYTHM_INSTRUMENT_IDS = ['piano', 'strings', 'guitar', 'drums'];
/** Scale steps in semitones, from the root — the notes a custom rhythm can use. */
const SCALE_STEPS: Record<ArrangeScale, number[]> = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
};
const NOTE_SPOKEN_NAMES = ['C', 'C sharp', 'D', 'D sharp', 'E', 'F', 'F sharp', 'G', 'G sharp', 'A', 'A sharp', 'B'];

/** Indian kits offered when Tabla is selected (dhol included — the "double" drum). */
const INDIAN_KIT_IDS = ['tabla', 'dholak', 'dhol', 'tavil', 'dappu', 'manjira', 'percussion'];

interface CopiedItem {
  id: string;
  kind: 'card' | 'drum' | 'loop' | 'rhythm';
  label: string;
  spoken: string;
  trackName: string;
  instrumentId: string;
  /** Chord details, for cards — recorded so parts can be matched later. */
  rootPc?: number;
  chordType?: string;
  /** Drum details, for pad hits. */
  kitId?: string;
  padMidi?: number;
  /** Drum pads only: "play it two times in one bar" + this pad's own speed. */
  hitsPerBar?: number;
  padSpeed?: number;
  render: () => Promise<AudioData>;
}

interface ImportedLoop {
  id: string;
  name: string;
  data: AudioData;
}

function formatSpokenTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} second${total === 1 ? '' : 's'}`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (rest === 0) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return `${minutes} minute${minutes === 1 ? '' : 's'} ${rest} second${rest === 1 ? '' : 's'}`;
}

export function ArrangeMode({ store, position, playing, onPlay, onPause, onSkip }: Props) {
  const project = store.project;
  const [arrangeOn, setArrangeOn] = useState(false);
  const [scale, setScale] = useState<ArrangeScale>(project.arrangeKey?.scale ?? 'minor');
  const [rootKey, setRootKey] = useState<MusicalKey>(project.arrangeKey?.key ?? 'C');
  const [tempo, setTempo] = useState(project.tempo || 100);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [instrumentId, setInstrumentId] = useState('piano');
  const [drumKitId, setDrumKitId] = useState('acoustic-kit');
  const [styleId, setStyleId] = useState('piano-ballad');
  const [copied, setCopied] = useState<CopiedItem | null>(null);
  const [loops, setLoops] = useState<ImportedLoop[]>([]);
  const [repeatCount, setRepeatCount] = useState(1);
  const [repeatEveryBars, setRepeatEveryBars] = useState(1);
  const [matchInstrumentId, setMatchInstrumentId] = useState('strings');
  /** Per-instrument octave (1..8). Independent: one instrument never moves another. */
  const [octaves, setOctaves] = useState<Record<string, number>>(project.arrangeOctaves ?? {});
  const [copySourceInstrumentId, setCopySourceInstrumentId] = useState('piano');
  const [copiedParts, setCopiedParts] = useState<ArrangePart[] | null>(null);
  const [pasteMode, setPasteMode] = useState<PasteOctaveMode>('preserve');
  const [destOctave, setDestOctave] = useState(4);
  const [manualLoopPeriod, setManualLoopPeriod] = useState('');
  /** Per-pad "times in one bar" and own speed — each pad independent. */
  const [padSettings, setPadSettings] = useState<Record<string, PadPatternSettings>>({});
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [songTrackId, setSongTrackId] = useState('');
  /* Custom rhythm builder — its own tempo, bars and strike count. */
  const [crOpen, setCrOpen] = useState(false);
  const [crInstrumentId, setCrInstrumentId] = useState('piano');
  const [crDegree, setCrDegree] = useState(0);
  const [crPadMidi, setCrPadMidi] = useState<number | null>(null);
  const [crHits, setCrHits] = useState(2);
  const [crEvery, setCrEvery] = useState(1);
  const [crBars, setCrBars] = useState(4);
  const [crBeats, setCrBeats] = useState(4);
  const [crUnit, setCrUnit] = useState<4 | 8>(4);
  const [crTempo, setCrTempo] = useState(() => project.tempo || 100);
  /** What plays on each strike: one sound, a chord progression, or melody notes. */
  const [crSource, setCrSource] = useState<'sound' | 'chords' | 'melody'>('sound');
  const [crChords, setCrChords] = useState<CustomChordChoice[]>([{ rootPc: 0, type: 'major' }, { rootPc: 9, type: 'minor' }]);
  const [crMelody, setCrMelody] = useState<number[]>([]);
  const [crMelodyPc, setCrMelodyPc] = useState(0);
  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const clickCtxRef = useRef<AudioContext | null>(null);
  const lastClickBeatRef = useRef(-1);
  /** Instrument → its ONE arrangement track. Never a second copy. */
  const trackIdsRef = useRef<Map<string, string>>(new Map());
  const vocalInputRef = useRef<HTMLInputElement | null>(null);
  const trackInputRef = useRef<HTMLInputElement | null>(null);
  const loopInputRef = useRef<HTMLInputElement | null>(null);

  const instrument = arrangeInstrumentById(instrumentId);
  const isDrumInstrument = instrument.part === 'drums' || instrument.part === 'tabla';
  const cards = useMemo(() => scaleCards(rootKey, scale), [rootKey, scale]);
  const bar = barSeconds(tempo);
  /** The selected octave for the current instrument — null for percussion. */
  const currentOctave = instrumentOctave(instrument, octaves);

  /** Every kit the selected drum instrument offers, with their real names. */
  const kitChoices = useMemo(() => {
    const all = drumKitOptions();
    if (instrument.part === 'tabla') return all.filter((k) => INDIAN_KIT_IDS.includes(k.id));
    return all;
  }, [instrument.part]);
  const pads = useMemo(
    () => (isDrumInstrument ? padsForKitId(drumKitId) : []),
    [drumKitId, isDrumInstrument],
  );

  // Plain derivations — never memoised on the array reference, so an
  // in-place store update can never leave this panel showing stale tracks.
  const arrangeTracks = project.tracks.filter((t) => t.name.startsWith('Arrange '));
  const songTracks = project.tracks.filter((t) => !t.name.startsWith('Arrange ') && t.clips.length > 0);

  /** Every pasted part across the arrangement, oldest first. */
  const pastedParts = (() => {
    const rows: Array<{ clip: Clip; track: Track }> = [];
    for (const track of arrangeTracks) {
      for (const clip of track.clips) rows.push({ clip, track });
    }
    return rows.sort((a, b) => a.clip.start - b.clip.start);
  })();

  useEffect(() => {
    setTempo(project.tempo || 100);
  }, [project.tempo]);

  useEffect(() => {
    setOctaves(project.arrangeOctaves ?? {});
  }, [project.id]);

  useEffect(() => {
    const option = arrangeInstrumentById(instrumentId);
    const own = instrumentOctave(option, octaves);
    if (own !== null) setDestOctave(own);
    // Follows only when the chosen destination instrument changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instrumentId]);

  // Selecting the instrument picks a sensible default kit.
  useEffect(() => {
    if (instrument.part === 'drums') setDrumKitId((k) => (kitChoices.some((c) => c.id === k) ? k : 'acoustic-kit'));
    if (instrument.part === 'tabla') setDrumKitId((k) => (kitChoices.some((c) => c.id === k) ? k : 'tabla'));
  }, [instrument.part, kitChoices]);

  useEffect(() => () => {
    try { previewSourceRef.current?.stop(); } catch { /* already stopped */ }
  }, []);

  const say = useCallback((message: string) => {
    setStatus(message);
    store.announce(message);
  }, [store]);

  const fail = useCallback((message: string) => {
    setError(message);
    store.announce(message);
  }, [store]);

  /* ---------------------------------------------------------------- audio */

  const stopPreview = useCallback(() => {
    try { previewSourceRef.current?.stop(); } catch { /* already stopped */ }
    previewSourceRef.current = null;
  }, []);

  const playCardAudio = useCallback(async (label: string, data: AudioData) => {
    stopPreview();
    const ctx = getSharedAudioContext();
    if (ctx.state === 'suspended') await ctx.resume();
    const buffer = await audioDataToAudioBuffer(ctx, data);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start();
    previewSourceRef.current = source;
    source.onended = () => { if (previewSourceRef.current === source) previewSourceRef.current = null; };
    say(`Playing ${label}`);
  }, [say, stopPreview]);

  const renderCard = useCallback(async (card: ArrangeCard) => {
    return renderArrangeCard(card, {
      instrument,
      styleId,
      section: 'mainA',
      tempo,
      octave: currentOctave ?? undefined,
    });
  }, [currentOctave, instrument, styleId, tempo]);

  /**
   * Sets ONE instrument's octave (1..8). Stored per instrument in the project,
   * so changing the piano octave can never touch the strings octave.
   */
  const changeOctave = useCallback((instrumentKey: string, next: number) => {
    const clamped = clampOctave(next);
    setOctaves((current) => {
      const updated = { ...current, [instrumentKey]: clamped };
      store.updateProject((p) => { p.arrangeOctaves = { ...updated }; return p; }, false);
      return updated;
    });
    const label = arrangeInstrumentById(instrumentKey).label;
    say(`${label} octave ${clamped}`);
  }, [say, store]);

  /* ------------------------------------------------------------- transport */

  /**
   * Partial or out-of-range text typed into the song tempo box. It is not
   * clamped keystroke by keystroke (typing "120" used to pass through "1", which
   * clamped to 40). A complete in-range value applies at once; anything else is
   * clamped on Enter or when the field loses focus.
   */
  const [tempoDraft, setTempoDraft] = useState<string | null>(null);
  const setProjectTempo = useCallback((bpm: number) => {
    const clamped = Math.max(40, Math.min(220, Math.round(bpm)));
    setTempo(clamped);
    store.updateProject((p) => { p.tempo = clamped; return p; }, false);
  }, [store]);
  const commitTempoDraft = () => {
    if (tempoDraft === null) return;
    const text = tempoDraft.trim();
    setTempoDraft(null);
    const value = Number(text);
    if (text === '' || !Number.isFinite(value)) return;
    setProjectTempo(value);
  };

  const playClick = useCallback((accent: boolean) => {
    try {
      const ctx = clickCtxRef.current ?? (clickCtxRef.current = getSharedAudioContext());
      if (ctx.state === 'suspended') void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = accent ? 1760 : 1320;
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.06);
    } catch { /* metronome is never worth an error message */ }
  }, []);

  // Metronome while the song plays: one click per beat, following the
  // playhead itself so it can never drift against the song.
  useEffect(() => {
    if (!metronomeOn || !playing || !arrangeOn) {
      lastClickBeatRef.current = -1;
      return;
    }
    const beatSec = 60 / Math.max(40, tempo);
    const beat = Math.floor(position / beatSec);
    if (beat !== lastClickBeatRef.current && beat >= 0) {
      lastClickBeatRef.current = beat;
      playClick(beat % 4 === 0);
    }
  }, [arrangeOn, metronomeOn, playing, position, tempo, playClick]);

  const testMetronome = useCallback(() => {
    const beatMs = (60 / Math.max(40, tempo)) * 1000;
    for (let i = 0; i < 4; i++) {
      setTimeout(() => playClick(i === 0), i * beatMs);
    }
    say(`Metronome at ${tempo} beats per minute`);
  }, [playClick, say, tempo]);

  /* ----------------------------------------------------------- song input */

  const importFile = useCallback(async (file: File | null, kind: 'vocal' | 'track') => {
    if (!file) return;
    setError('');
    setBusy('Importing…');
    try {
      const validation = validateMediaFile(file, 'audio', store.settings.maxFileSizeMB);
      if (validation) throw new Error(validation);
      const data = await decodeAudioFile(file);
      const imported = await store.importWithNewTrack(data, file.name);
      if (imported?.trackId) setSongTrackId(imported.trackId);
      say(`Imported ${file.name} as ${kind === 'vocal' ? 'the vocal' : 'a track'}. You can detect its tempo and scale below.`);
    } catch (e) {
      fail((e as Error).message || 'The file could not be imported');
    } finally {
      setBusy('');
    }
  }, [fail, say, store]);

  /** The imported song, as one stream of audio — the source for detection. */
  const loadSongAudio = useCallback(async () => {
    const track = project.tracks.find((t) => t.id === songTrackId)
      ?? songTracks[songTracks.length - 1]
      ?? null;
    if (!track || track.clips.length === 0) return null;
    const clips = [...track.clips].sort((a, b) => a.start - b.start).slice(0, 4);
    const parts = [] as AudioData[];
    let total = 0;
    for (const clip of clips) {
      const data = await prepareClipData(track, clip);
      parts.push(data);
      total += data.length;
      if (total > data.sampleRate * 45) break; // 45s is plenty to hear a song
    }
    if (parts.length === 0) return null;
    const sampleRate = parts[0].sampleRate;
    const channels = Math.max(...parts.map((p) => p.channels.length));
    const merged: Float32Array[] = Array.from({ length: channels }, () => new Float32Array(total));
    let offset = 0;
    for (const part of parts) {
      for (let c = 0; c < channels; c++) {
        const src = part.channels[Math.min(c, part.channels.length - 1)];
        merged[c].set(src, offset);
      }
      offset += part.length;
    }
    return { channels: merged, sampleRate, length: total } as AudioData;
  }, [project.tracks, songTrackId, songTracks]);

  const detectTempo = useCallback(async () => {
    setError('');
    setBusy('Listening to the tempo…');
    try {
      const audio = await loadSongAudio();
      if (!audio) {
        fail('Import a vocal or a track first, then detect the tempo.');
        return;
      }
      const estimate = estimateBpm(audio);
      if (!estimate) {
        say('No clear beat was found in this audio. You can set the tempo by hand above.');
        return;
      }
      setProjectTempo(estimate.bpm);
      say(`Detected tempo: ${estimate.bpm} beats per minute. The metronome now clicks at this tempo.`);
    } catch (e) {
      fail((e as Error).message || 'The tempo could not be detected');
    } finally {
      setBusy('');
    }
  }, [fail, loadSongAudio, say, setProjectTempo]);

  const detectScale = useCallback(async () => {
    setError('');
    setBusy('Listening to the scale…');
    try {
      const audio = await loadSongAudio();
      if (!audio) {
        fail('Import a vocal or a track first, then detect the scale.');
        return;
      }
      const estimate = detectSongKey(audio);
      if (!estimate) {
        say('No clear scale was found in this song. Choose the root note and scale by hand below.');
        return;
      }
      setRootKey(estimate.key);
      setScale(estimate.scale);
      store.updateProject((p) => { p.arrangeKey = { key: estimate.key, scale: estimate.scale }; return p; }, false);
      say(`Detected ${estimate.key} ${estimate.scale}. The cards below now show ${estimate.key} ${estimate.scale}.`);
    } catch (e) {
      fail((e as Error).message || 'The scale could not be detected');
    } finally {
      setBusy('');
    }
  }, [fail, loadSongAudio, say, store]);

  /* ---------------------------------------------------------------- cards */

  const previewCard = useCallback(async (card: ArrangeCard) => {
    setError('');
    setBusy(`Preparing ${card.label}…`);
    try {
      const data = await renderCard(card);
      await playCardAudio(card.label, data);
    } catch (e) {
      fail((e as Error).message || `Could not play ${card.label}. Download this instrument's samples first.`);
    } finally {
      setBusy('');
    }
  }, [fail, playCardAudio, renderCard]);

  const copyCard = useCallback((card: ArrangeCard) => {
    setCopied({
      id: card.id,
      kind: 'card',
      label: card.label,
      spoken: card.spoken,
      trackName: arrangeTrackName(instrument),
      instrumentId: instrument.id,
      rootPc: card.chord.root,
      chordType: card.kind === 'chord' ? card.chord.type : undefined,
      render: () => renderCard(card),
    });
    say(`Copied ${card.label}. Play or skip to where you want it, then tap Paste. You can paste it once or several times in a row.`);
  }, [instrument, renderCard, say]);

  /* ------------------------------------------------------- drums and tabla */

  /** The pad's own "times in one bar" + personal speed — per pad, per kit. */
  const padKey = useCallback((pad: DrumPad) => `${drumKitId}:${pad.id}`, [drumKitId]);
  const settingsForPad = useCallback((pad: DrumPad): PadPatternSettings => {
    return normalisePadSettings(padSettings[padKey(pad)]);
  }, [padKey, padSettings]);

  const changePadHits = useCallback((pad: DrumPad, hitsPerBar: number) => {
    setPadSettings((current) => ({
      ...current,
      [padKey(pad)]: normalisePadSettings({ ...current[padKey(pad)], hitsPerBar }),
    }));
    say(hitsPerBar === 1
      ? `${pad.description} plays once in one bar`
      : `${pad.description} plays ${hitsPerBar} times in one bar`);
  }, [padKey, say]);

  const changePadSpeed = useCallback((pad: DrumPad, speed: number) => {
    setPadSettings((current) => ({
      ...current,
      [padKey(pad)]: normalisePadSettings({ ...current[padKey(pad)], speed }),
    }));
    say(speed === 1
      ? `${pad.description} speed is the same as the song tempo`
      : `${pad.description} speed ${speed} times the song tempo`);
  }, [padKey, say]);

  const previewPad = useCallback(async (pad: DrumPad) => {
    setError('');
    setBusy(`Preparing ${pad.description}…`);
    try {
      const settings = settingsForPad(pad);
      const data = settings.hitsPerBar > 1 || settings.speed !== 1
        ? await renderDrumPadPattern(drumKitId, pad, { ...settings, barSeconds: bar })
        : await renderDrumPadHit(drumKitId, pad);
      await playCardAudio(pad.description, data);
    } catch (e) {
      fail((e as Error).message || `Could not play ${pad.description}. Download this drum kit's samples first.`);
    } finally {
      setBusy('');
    }
  }, [bar, drumKitId, fail, playCardAudio, settingsForPad]);

  const copyPad = useCallback((pad: DrumPad) => {
    const settings = settingsForPad(pad);
    const patterned = settings.hitsPerBar > 1 || settings.speed !== 1;
    setCopied({
      id: `pad-${drumKitId}-${pad.id}`,
      kind: 'drum',
      label: settings.hitsPerBar > 1 ? `${pad.name} ×${settings.hitsPerBar}` : pad.name,
      spoken: pad.description,
      trackName: arrangeTrackName(instrument),
      instrumentId: instrument.id,
      kitId: drumKitId,
      padMidi: pad.midi,
      hitsPerBar: settings.hitsPerBar,
      padSpeed: settings.speed,
      render: () => patterned
        ? renderDrumPadPattern(drumKitId, pad, { ...settings, barSeconds: bar })
        : renderDrumPadHit(drumKitId, pad),
    });
    const patternText = patterned
      ? ` It will play ${settings.hitsPerBar} time${settings.hitsPerBar === 1 ? '' : 's'} in one bar${settings.speed !== 1 ? `, at speed ${settings.speed}` : ''}.`
      : '';
    say(`Copied ${pad.description}.${patternText} Play or skip to where you want it, then tap Paste.`);
  }, [bar, drumKitId, instrument, say, settingsForPad]);

  /* ------------------------------------------------------ custom rhythm */

  const crInstrument = arrangeInstrumentById(crInstrumentId);
  const crIsDrums = crInstrument.part === 'drums';
  const crPads = useMemo(() => (crIsDrums ? padsForKitId(drumKitId) : []), [crIsDrums, drumKitId]);
  const crKitChoices = useMemo(() => drumKitOptions(), []);
  const crRootPc = keyToPitchClass(rootKey);
  const crSteps = SCALE_STEPS[scale] ?? SCALE_STEPS.minor;
  const crDegreeIndex = Math.min(crDegree, crSteps.length - 1);
  const crNoteName = NOTE_SPOKEN_NAMES[(crRootPc + crSteps[crDegreeIndex]) % 12];
  /** Pitch classes of the selected scale, tonic first: the notes a melody can use. */
  const crScalePcs = crSteps.map((step) => (crRootPc + step) % 12);

  /** What the rhythm is built from right now — frozen into a copy when copied. */
  const customRhythmSnapshot = useCallback(() => {
    const source: CustomRhythmSource = crSource === 'chords'
      ? { kind: 'chords', chords: clampChordProgression(crChords) }
      : crSource === 'melody'
        ? { kind: 'melody', midi: clampMelody(crMelody) }
        : { kind: 'sound' };
    // Chords and melodies are played by the pitched instruments only.
    const chosen = arrangeInstrumentById(crInstrumentId);
    const instrument = source.kind !== 'sound' && chosen.part === 'drums' ? arrangeInstrumentById('piano') : chosen;
    const isDrums = source.kind === 'sound' && instrument.part === 'drums';
    const pads = isDrums ? padsForKitId(drumKitId) : [];
    const pad = isDrums ? (pads.find((p) => p.midi === crPadMidi) ?? pads[0]) : undefined;
    const octave = instrumentOctave(instrument, octaves) ?? instrument.defaultOctave ?? 4;
    const steps = SCALE_STEPS[scale] ?? SCALE_STEPS.minor;
    const degree = Math.min(crDegree, steps.length - 1);
    const midi = noteMidiForOctave((crRootPc + steps[degree]) % 12, octave);
    let soundName: string;
    if (source.kind === 'chords') {
      soundName = `Chords ${describeChordProgression(source.chords)}`;
    } else if (source.kind === 'melody') {
      soundName = `Melody ${describeMelody(source.midi)}`;
    } else {
      soundName = isDrums
        ? (pad?.description ?? 'Drum sound')
        : `${instrument.label} ${NOTE_SPOKEN_NAMES[(crRootPc + steps[degree]) % 12]}${degree === 0 ? ', the tonic' : ''}`;
    }
    const settings: CustomRhythmSettings = {
      hitsPerBar: clampCustomHits(crHits),
      everyBars: crEvery,
      totalBars: crBars,
      tempo: clampCustomTempo(crTempo),
      beatsPerBar: clampCustomBeats(crBeats),
      beatUnit: clampCustomUnit(crUnit),
    };
    return { instrument, kitId: drumKitId, pad, midi, settings, soundName, source };
  }, [crBars, crBeats, crChords, crDegree, crEvery, crHits, crInstrumentId, crMelody, crPadMidi, crRootPc, crSource, crTempo, crUnit, drumKitId, octaves, scale]);

  /** Why a rhythm cannot be played or copied yet, in one plain sentence. */
  const customRhythmProblem = (snap: ReturnType<typeof customRhythmSnapshot>): string | null => {
    if (snap.source.kind === 'sound' && snap.instrument.part === 'drums' && !snap.pad) {
      return 'Choose a drum sound for your rhythm first.';
    }
    if (snap.source.kind === 'melody' && snap.source.midi.length === 0) {
      return 'Add at least one note to your melody first.';
    }
    return null;
  };


  const renderCustomRhythmAudio = useCallback(async (snap: ReturnType<typeof customRhythmSnapshot>) => {
    // Each strike is sized to the spacing between strikes at THIS rhythm's tempo
    // and time signature.
    const spacing = customRhythmSpacingSeconds(snap.settings);
    const part = snap.instrument.part;
    const soloId = soloInstrumentIdForPart(part);
    if (snap.source.kind === 'sound') {
      let hit: AudioData;
      if (part === 'drums') {
        if (!snap.pad) throw new Error('Choose a drum sound for your rhythm first.');
        hit = await renderDrumPadHit(snap.kitId, snap.pad);
      } else {
        hit = await renderCustomPitchedStrike(soloId, snap.midi, spacing);
      }
      return renderCustomRhythm(hit, snap.settings);
    }
    // Chords and melody notes: each distinct strike is rendered once, then
    // placed at every position where it plays.
    const plan = planCustomStrikes(snap.settings);
    const cache = new Map<string, Promise<AudioData>>();
    const items: Array<{ start: number; hit: AudioData }> = [];
    for (const strike of plan.strikes) {
      const notes = customStrikeNotes(snap.source, strike, part);
      if (!notes.length) continue;
      const key = notes.join(',');
      let pending = cache.get(key);
      if (!pending) {
        pending = renderCustomChordStrike(soloId, notes, spacing);
        cache.set(key, pending);
      }
      items.push({ start: strike.start, hit: await pending });
    }
    if (!items.length) throw new Error('Add at least one note to your rhythm first.');
    return renderCustomRhythmLayers(items, snap.settings);
  }, []);

  const previewCustomRhythm = useCallback(async () => {
    setError('');
    const snap = customRhythmSnapshot();
    const problem = customRhythmProblem(snap);
    if (problem) { fail(problem); return; }
    setBusy('Preparing your rhythm…');
    try {
      const data = await renderCustomRhythmAudio(snap);
      await playCardAudio(describeCustomRhythm(snap.soundName, snap.settings), data);
    } catch (e) {
      fail((e as Error).message || 'Could not play your rhythm. Try again.');
    } finally {
      setBusy('');
    }
  }, [customRhythmSnapshot, fail, playCardAudio, renderCustomRhythmAudio]);

  const copyCustomRhythm = useCallback(() => {
    const snap = customRhythmSnapshot();
    const problem = customRhythmProblem(snap);
    if (problem) {
      fail(problem);
      return;
    }
    const description = describeCustomRhythm(snap.soundName, snap.settings);
    setCopied({
      id: `rhythm-${snap.instrument.id}-${customSourceKey(snap.source)}-${snap.midi}-${snap.settings.hitsPerBar}-${snap.settings.everyBars}-${snap.settings.totalBars}-${snap.settings.tempo}-${snap.settings.beatsPerBar}-${snap.settings.beatUnit}`,
      kind: 'rhythm',
      label: `My rhythm, ${snap.soundName}`,
      spoken: description,
      trackName: arrangeTrackName(snap.instrument),
      instrumentId: snap.instrument.id,
      kitId: snap.instrument.part === 'drums' ? snap.kitId : undefined,
      padMidi: snap.pad?.midi,
      render: () => renderCustomRhythmAudio(snap),
    });
    say(`Copied my rhythm: ${description}. Play it to hear it, then play or skip to where you want it and tap Paste. It keeps this tempo on its own track only.`);
  }, [customRhythmProblem, customRhythmSnapshot, fail, renderCustomRhythmAudio, say]);

  /* -------------------------------------------------------- track plumbing */

  /**
   * The instrument's ONE arrangement track. Pasting the same instrument a
   * hundred times reuses this track — no second track is ever created.
   */
  const resolveArrangeTrack = useCallback((trackName: string): Track | null => {
    const current = store.project.tracks;
    const rememberedId = trackIdsRef.current.get(trackName);
    if (rememberedId) {
      const remembered = current.find((t) => t.id === rememberedId);
      if (remembered) return remembered;
    }
    const existing = current.find((t) => t.name === trackName);
    if (existing) {
      trackIdsRef.current.set(trackName, existing.id);
      return existing;
    }
    const newId = store.addTrack(trackName, { silent: true, select: false });
    if (!newId) return null;
    trackIdsRef.current.set(trackName, newId);
    // `store.project` is a live getter — the new track is already there.
    return store.project.tracks.find((t) => t.id === newId) ?? null;
  }, [store]);

  const recordParts = useCallback((entries: ArrangePart[]) => {
    if (entries.length === 0) return;
    store.updateProject((p) => {
      p.arrangeParts = [...(p.arrangeParts ?? []), ...entries];
      return p;
    }, false);
  }, [store]);

  /* ---------------------------------------------------------------- paste */

  const pasteCopied = useCallback(async () => {
    if (!copied) return;
    setError('');
    setBusy(`Pasting ${copied.label}…`);
    try {
      const data = await copied.render();
      const track = resolveArrangeTrack(copied.trackName);
      if (!track) throw new Error('Could not create the arrangement track');
      // EXACT position — the musician's millisecond timing is never rounded.
      const at = exactPosition(position);
      const spacing = repeatEveryBars * bar;
      const entries: ArrangePart[] = [];
      const pasteOctave = copied.kind === 'card' ? currentOctave ?? undefined : undefined;
      for (let i = 0; i < repeatCount; i++) {
        const clipStart = at + i * spacing;
        await store.importAudioData(data, copied.label, track.id, clipStart, { silent: true });
        // Find the clip we just made, so millisecond timing edits can reach it.
        const freshTrack = store.project.tracks.find((t) => t.id === track.id);
        const clip = freshTrack?.clips.find((c) => c.name === copied.label && c.start === clipStart);
        entries.push({
          id: `part-${Date.now().toString(36)}-${i}`,
          instrumentId: copied.instrumentId,
          kind: copied.kind === 'drum' ? 'drum' : copied.kind === 'loop' || copied.kind === 'rhythm' ? 'loop' : copied.chordType ? 'chord' : 'note',
          label: copied.label,
          rootPc: copied.rootPc,
          chordType: copied.chordType,
          kitId: copied.kitId,
          padMidi: copied.padMidi,
          at: clipStart,
          duration: data.length / data.sampleRate,
          octave: pasteOctave,
          notes: copied.kind === 'card' && copied.rootPc !== undefined
            ? buildCardNoteEvents(
                cardFromStoredPart({ kind: copied.chordType ? 'chord' : 'note', rootPc: copied.rootPc, chordType: copied.chordType })!,
                arrangeInstrumentById(copied.instrumentId),
                pasteOctave ?? null,
                barSeconds(tempo),
              )
            : undefined,
          clipId: clip?.id,
          hitsPerBar: copied.kind === 'drum' ? copied.hitsPerBar : undefined,
          padSpeed: copied.kind === 'drum' ? copied.padSpeed : undefined,
        });
      }
      recordParts(entries);
      const times = repeatCount === 1 ? '' : ` ${repeatCount} times, every ${repeatEveryBars} bar${repeatEveryBars === 1 ? '' : 's'}`;
      const patternText = copied.kind === 'drum' && ((copied.hitsPerBar ?? 1) > 1 || (copied.padSpeed ?? 1) !== 1)
        ? ` — ${copied.spoken} plays ${(copied.hitsPerBar ?? 1) === 1 ? 'once' : `${copied.hitsPerBar} times`} in one bar${(copied.padSpeed ?? 1) !== 1 ? `, at its own speed ${copied.padSpeed}` : ''}`
        : '';
      say(`Pasted ${copied.label}${times} at ${formatSpokenTime(at)}${patternText}. It plays there when the song plays.`);
    } catch (e) {
      fail((e as Error).message || `Could not paste ${copied.label}`);
    } finally {
      setBusy('');
    }
  }, [bar, copied, currentOctave, fail, position, recordParts, repeatCount, repeatEveryBars, resolveArrangeTrack, say, store, tempo]);

  const removeClip = useCallback((clip: Clip, track: Track) => {
    store.deleteClip(clip.id);
    say(`Removed ${clip.name} from ${track.name}`);
  }, [say, store]);

  /* ----------------------------------------------------------------- loops */

  const importLoopFiles = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError('');
    setBusy('Importing loops…');
    try {
      const added: ImportedLoop[] = [];
      for (const file of Array.from(files)) {
        const validation = validateMediaFile(file, 'audio', store.settings.maxFileSizeMB);
        if (validation) throw new Error(validation);
        const data = await decodeAudioFile(file);
        added.push({ id: `loop-${Date.now()}-${added.length}`, name: file.name.replace(/\.[a-z0-9]+$/i, ''), data });
      }
      setLoops((current) => [...current, ...added]);
      say(`Imported ${added.length} loop${added.length === 1 ? '' : 's'}. Play one, copy it, then paste it where you want it.`);
    } catch (e) {
      fail((e as Error).message || 'The loop could not be imported');
    } finally {
      setBusy('');
    }
  }, [fail, say, store]);

  const previewLoop = useCallback(async (loop: ImportedLoop) => {
    setError('');
    try {
      await playCardAudio(loop.name, loop.data);
    } catch (e) {
      fail((e as Error).message || `Could not play ${loop.name}`);
    }
  }, [fail, playCardAudio]);

  const copyLoop = useCallback((loop: ImportedLoop) => {
    setCopied({
      id: loop.id,
      kind: 'loop',
      label: loop.name,
      spoken: loop.name,
      trackName: LOOP_TRACK_NAME,
      instrumentId: 'loops',
      render: async () => loop.data,
    });
    say(`Copied loop ${loop.name}. Play or skip to where you want it, then tap Paste.`);
  }, [say]);

  /* ----------------------------------------------------- layer with piano */

  const matchPiano = useCallback(async () => {
    setError('');
    const target = arrangeInstrumentById(matchInstrumentId);
    const pianoParts = (store.project.arrangeParts ?? []).filter(
      (p) => p.instrumentId === 'piano' && (p.kind === 'chord' || p.kind === 'note') && p.rootPc !== undefined,
    );
    if (pianoParts.length === 0) {
      say('Paste some piano parts first — then this adds the same parts on the instrument you choose.');
      return;
    }
    setBusy(`Adding ${target.label.toLowerCase()} to match the piano…`);
    try {
      let added = 0;
      const entries: ArrangePart[] = [];
      for (const part of pianoParts) {
        const card = cardFromStoredPart({ kind: part.kind as 'chord' | 'note', rootPc: part.rootPc!, chordType: part.chordType });
        if (!card) continue;
        const data = await renderArrangeCard(card, { instrument: target, styleId, section: 'mainA', tempo });
        const track = resolveArrangeTrack(arrangeTrackName(target));
        if (!track) throw new Error('Could not create the arrangement track');
        await store.importAudioData(data, card.label, track.id, part.at, { silent: true });
        entries.push({
          id: `part-${Date.now().toString(36)}-m${added}`,
          instrumentId: target.id,
          kind: card.kind === 'note' ? 'note' : 'chord',
          label: card.label,
          rootPc: part.rootPc,
          chordType: card.kind === 'chord' ? card.chord.type : undefined,
          at: part.at,
          duration: data.length / data.sampleRate,
        });
        added++;
      }
      recordParts(entries);
      say(`Added ${target.label.toLowerCase()} to match the piano — ${added} part${added === 1 ? '' : 's'}. Wherever the piano is, ${target.label.toLowerCase()} now plays the same.`);
    } catch (e) {
      fail((e as Error).message || 'Could not match the piano');
    } finally {
      setBusy('');
    }
  }, [fail, matchInstrumentId, recordParts, resolveArrangeTrack, say, store, styleId, tempo]);

  /* -------------------------------------------------------- repeat my parts */

  /**
   * Repeats the whole arrangement from the playhead, preserving every
   * hand-set gap to the millisecond. The loop period is measured from the
   * ACTUAL event positions (first chord to its own repeat) — never "the end
   * of the last chord" — so an intentional breath before the progression
   * comes round again is respected. An explicit loop length overrides it.
   */
  const repeatMyParts = useCallback(async () => {
    setError('');
    const sources: Array<{ clip: Clip; trackName: string; instrumentId: string }> = [];
    for (const track of store.project.tracks) {
      if (!track.name.startsWith('Arrange ')) continue;
      for (const clip of track.clips) {
        sources.push({
          clip: { ...clip },
          trackName: track.name,
          instrumentId: instrument.id,
        });
      }
    }
    if (sources.length === 0) {
      say('Paste some parts first — then this repeats all of them from the playhead.');
      return;
    }
    setBusy('Repeating your parts…');
    try {
      const loopParts: LoopSourcePart[] = sources.map((s, i) => ({
        id: `${s.trackName}-${i}`,
        label: s.clip.name,
        instrumentId: s.trackName,
        at: s.clip.start,
        duration: s.clip.duration,
      }));
      const manual = Number(manualLoopPeriod);
      const plan = planLoopRepetition(loopParts, {
        startAt: position,
        times: repeatCount,
        manualPeriod: manualLoopPeriod.trim() !== '' && Number.isFinite(manual) && manual > 0 ? manual : undefined,
      });
      // Render each source clip's audio once, then place every repetition at
      // its EXACT planned position.
      const audioCache = new Map<string, AudioData>();
      const sourceById = new Map(loopParts.map((lp, i) => [lp.id, sources[i]]));
      for (const placement of plan.placements) {
        const source = sourceById.get(placement.sourceId);
        if (!source) continue;
        const track = store.project.tracks.find((t) => t.name === source.trackName);
        if (!track) continue;
        let data = audioCache.get(placement.sourceId);
        if (!data) {
          data = await prepareClipData(track, source.clip);
          audioCache.set(placement.sourceId, data);
        }
        await store.importAudioData(data, source.clip.name, track.id, placement.newAt, { silent: true });
      }
      const periodText = plan.periodSource === 'manual'
        ? `your loop length of ${plan.period.toFixed(3)} seconds`
        : plan.periodSource === 'repeat'
          ? `a loop of ${plan.period.toFixed(3)} seconds, measured from your own parts`
          : `a loop of ${plan.period.toFixed(3)} seconds, measured from the gaps in your parts`;
      say(`Repeated your parts ${repeatCount} time${repeatCount === 1 ? '' : 's'} from ${formatSpokenTime(position)} — ${periodText}. Every gap stayed exactly as you set it.`);
    } catch (e) {
      fail((e as Error).message || 'Could not repeat your parts');
    } finally {
      setBusy('');
    }
  }, [fail, instrument.id, manualLoopPeriod, position, repeatCount, say, store]);

  /* ------------------------------------------------------ MIDI copy & paste */

  /** Copies every chord/note part of the chosen source instrument — with its
   *  exact timing and octave — ready to paste on another instrument. */
  const copyInstrumentParts = useCallback(() => {
    const source = arrangeInstrumentById(copySourceInstrumentId);
    const parts = (store.project.arrangeParts ?? [])
      .filter((p) => p.instrumentId === source.id && (p.kind === 'chord' || p.kind === 'note'))
      .sort((a, b) => a.at - b.at);
    if (parts.length === 0) {
      say(`Nothing is pasted on ${source.label.toLowerCase()} yet — paste some parts there first.`);
      return;
    }
    setCopiedParts(parts.map((p) => ({ ...p, notes: p.notes?.map((n) => ({ ...n })) })));
    say(`Copied ${parts.length} part${parts.length === 1 ? '' : 's'} from ${source.label.toLowerCase()}. Choose the instrument to paste to, then choose the octave mode.`);
  }, [copySourceInstrumentId, say, store]);

  /** Pastes the copied progression onto the destination instrument. */
  const pasteCopiedParts = useCallback(async () => {
    if (!copiedParts || copiedParts.length === 0) return;
    setError('');
    const destination = arrangeInstrumentById(instrumentId);
    if (destination.id === 'drums' || destination.id === 'tabla') {
      fail('Choose a melodic instrument to paste a chord progression to — piano, strings, bass, guitar or a solo voice.');
      return;
    }
    const destinationOctave = pasteMode === 'destination'
      ? destOctave
      : instrumentOctave(destination, octaves);
    setBusy(`Pasting ${copiedParts.length} parts to ${destination.label.toLowerCase()}…`);
    try {
      const specs = buildPasteParts(copiedParts, {
        pasteAt: position,
        mode: pasteMode,
        destinationOctave,
      });
      const track = resolveArrangeTrack(arrangeTrackName(destination));
      if (!track) throw new Error('Could not create the arrangement track');
      const entries: ArrangePart[] = [];
      let index = 0;
      for (const spec of specs) {
        const card = cardFromStoredPart({
          kind: spec.notes.length === 1 && copiedParts.find((p) => p.id === spec.sourceId)?.kind === 'note' ? 'note' : 'chord',
          rootPc: copiedParts.find((p) => p.id === spec.sourceId)?.rootPc ?? 0,
          chordType: copiedParts.find((p) => p.id === spec.sourceId)?.chordType,
        });
        if (!card) continue;
        // The octave each pasted part renders at: its own (mode A) or the
        // destination's selected octave (mode B).
        const renderOctave = pasteMode === 'preserve'
          ? spec.octave ?? undefined
          : destinationOctave ?? undefined;
        const data = await renderArrangeCard(card, {
          instrument: destination,
          styleId,
          section: 'mainA',
          tempo,
          octave: renderOctave,
        });
        await store.importAudioData(data, spec.label, track.id, spec.at, { silent: true });
        entries.push({
          id: `part-${Date.now().toString(36)}-c${index}`,
          instrumentId: destination.id,
          kind: card.kind === 'note' ? 'note' : 'chord',
          label: spec.label,
          rootPc: card.chord.root,
          chordType: card.kind === 'chord' ? card.chord.type : undefined,
          at: spec.at,
          duration: spec.duration,
          octave: pasteMode === 'preserve' ? spec.octave : destinationOctave ?? undefined,
          notes: spec.notes,
        });
        index++;
      }
      recordParts(entries);
      const modeText = pasteMode === 'preserve'
        ? 'with their original octaves'
        : `in ${destination.label.toLowerCase()} octave ${destinationOctave}`;
      say(`Pasted ${entries.length} part${entries.length === 1 ? '' : 's'} to ${destination.label.toLowerCase()} at ${formatSpokenTime(position)}, ${modeText}. Every gap between the chords stayed exactly as it was.`);
    } catch (e) {
      fail((e as Error).message || 'Could not paste the progression');
    } finally {
      setBusy('');
    }
  }, [copiedParts, destOctave, fail, instrumentId, octaves, pasteMode, position, recordParts, resolveArrangeTrack, say, store, styleId, tempo]);

  /* ------------------------------------------------- tidy + timing editing */

  /**
   * Merges one instrument's many pasted clips into a single clean clip,
   * keeping every part at its EXACT millisecond position. Explicit only — it
   * never runs on its own, and nothing is lost unless the user asks.
   */
  const tidyInstrumentClips = useCallback(async (instrumentKey: string, label: string, trackName: string) => {
    setError('');
    const track = store.project.tracks.find((t) => t.name === trackName);
    if (!track || track.clips.length < 2) {
      say(`${label} has nothing to tidy yet — it is already one clean track.`);
      return;
    }
    setBusy(`Tidying ${label.toLowerCase()} clips…`);
    try {
      const clips = [...track.clips].sort((a, b) => a.start - b.start);
      const minStart = clips[0].start;
      const maxEnd = Math.max(...clips.map((c) => c.start + c.duration));
      const sampleRate = 44100;
      const totalLength = Math.ceil((maxEnd - minStart) * sampleRate);
      const left = new Float32Array(totalLength);
      const right = new Float32Array(totalLength);
      for (const clip of clips) {
        const data = await prepareClipData(track, clip);
        const offset = Math.round((clip.start - minStart) * sampleRate);
        for (let c = 0; c < data.channels.length && c < 2; c++) {
          const target = c === 0 ? left : right;
          const src = data.channels[c];
          for (let i = 0; i < src.length && offset + i < target.length; i++) {
            target[offset + i] += src[i];
          }
        }
      }
      for (const clip of clips) store.deleteClip(clip.id);
      const merged = { channels: [left, right], sampleRate, length: totalLength } as AudioData;
      await store.importAudioData(merged, `${label} arrangement`, track.id, minStart, { silent: true });
      const freshTrack = store.project.tracks.find((t) => t.id === track.id);
      const mergedClip = freshTrack?.clips.find((c) => c.start === minStart);
      // Parts keep their exact positions; their clip now points at the tidy clip.
      store.updateProject((p) => {
        p.arrangeParts = (p.arrangeParts ?? []).map((part) =>
          part.instrumentId === instrumentKey && part.clipId
            ? { ...part, clipId: mergedClip?.id ?? part.clipId }
            : part,
        );
        return p;
      }, false);
      say(`${label} is now one clean clip from ${formatSpokenTime(minStart)} to ${formatSpokenTime(maxEnd)}. Every part stayed at its exact time.`);
    } catch (e) {
      fail((e as Error).message || 'Could not tidy the clips');
    } finally {
      setBusy('');
    }
  }, [fail, say, store]);

  /** Millisecond-exact retiming of one pasted part — never quantised. */
  const retimePart = useCallback((part: ArrangePart, nextStart: number) => {
    const at = exactPosition(nextStart);
    if (part.clipId) store.updateClip(part.clipId, { start: at });
    store.updateProject((p) => {
      p.arrangeParts = (p.arrangeParts ?? []).map((candidate) =>
        candidate.id === part.id ? { ...candidate, at } : candidate,
      );
      return p;
    }, false);
  }, [store]);

  /** Retiming from the parts list: moves the clip AND its part record, exactly. */
  const retimeClipAndPart = useCallback((clip: Clip, nextStart: number) => {
    const at = exactPosition(nextStart);
    const previousStart = clip.start;
    store.updateClip(clip.id, { start: at });
    store.updateProject((p) => {
      p.arrangeParts = (p.arrangeParts ?? []).map((candidate) =>
        candidate.clipId === clip.id || (!candidate.clipId && candidate.label === clip.name && candidate.at === previousStart)
          ? { ...candidate, at, clipId: clip.id }
          : candidate,
      );
      return p;
    }, false);
  }, [store]);

  /* ----------------------------------------------------------- track mix */

  const ensureMixRegionId = useCallback((track: Track): string | null => {
    const existing = (track.automationRegions ?? []).find((r) => r.name === MIX_REGION_NAME && r.scope === 'whole-track');
    if (existing) return existing.id;
    const region: AutomationRegion = createAutomationRegion({ scope: 'whole-track', name: MIX_REGION_NAME });
    return store.addAutomationRegion(track.id, region);
  }, [store]);

  const currentMix = useCallback((track: Track) => {
    const region = (track.automationRegions ?? []).find((r) => r.name === MIX_REGION_NAME && r.scope === 'whole-track');
    const eq = region?.effects.eq;
    const reverb = region?.effects.reverb;
    const echoEffect = track.clips
      .flatMap((c) => c.effects ?? [])
      .find((e) => e.type === 'echo' && e.enabled);
    return {
      low: eq?.enabled ? eq.lowDb : 0,
      mid: eq?.enabled ? eq.midDb : 0,
      high: eq?.enabled ? eq.highDb : 0,
      reverbWet: reverb?.enabled ? reverb.wet : 0,
      echoMix: echoEffect?.params.echoMix ?? 0,
    };
  }, []);

  const setTrackEq = useCallback((track: Track, band: 'low' | 'mid' | 'high', db: number) => {
    const regionId = ensureMixRegionId(track);
    if (!regionId) return;
    store.updateAutomationRegion(track.id, regionId, (r) => {
      const eq = { ...r.effects.eq };
      if (band === 'low') eq.lowDb = db;
      if (band === 'mid') eq.midDb = db;
      if (band === 'high') eq.highDb = db;
      eq.enabled = Math.abs(eq.lowDb) > 0.05 || Math.abs(eq.midDb) > 0.05 || Math.abs(eq.highDb) > 0.05;
      return { ...r, effects: { ...r.effects, eq } };
    }, false);
  }, [ensureMixRegionId, store]);

  const setTrackReverb = useCallback((track: Track, wetPercent: number) => {
    const regionId = ensureMixRegionId(track);
    if (!regionId) return;
    store.updateAutomationRegion(track.id, regionId, (r) => ({
      ...r,
      effects: {
        ...r.effects,
        reverb: {
          ...r.effects.reverb,
          enabled: wetPercent > 0,
          wet: wetPercent,
          seconds: r.effects.reverb.seconds || 1.4,
          style: r.effects.reverb.style || 'hall',
        },
      },
    }), false);
  }, [ensureMixRegionId, store]);

  const setTrackEcho = useCallback((track: Track, mix: number) => {
    for (const clip of track.clips) {
      const others = (clip.effects ?? []).filter((e) => e.type !== 'echo');
      const effects = mix > 0
        ? [...others, {
            id: `arrange-echo-${clip.id}`,
            type: 'echo' as const,
            start: 0,
            end: clip.duration,
            params: { echoDelay: 0.22, echoFeedback: 0.35, echoMix: mix },
            enabled: true,
          }]
        : others;
      store.updateClip(clip.id, { effects });
    }
  }, [store]);

  /** The mixable instruments: every arrange instrument plus the loops track. */
  const mixRows = useMemo(() => {
    const rows = ARRANGE_INSTRUMENTS.map((i) => ({
      id: i.id,
      label: i.label,
      trackName: arrangeTrackName(i),
    }));
    rows.push({ id: 'loops', label: 'Loops', trackName: LOOP_TRACK_NAME });
    return rows;
  }, []);

  /* ------------------------------------------------------------------ UI */

  return (
    <div className="stack arrange-mode" aria-label="Arrange the song">
      <label className="check">
        <input
          type="checkbox"
          checked={arrangeOn}
          aria-label="Arrange mode"
          onChange={(e) => {
            const on = e.target.checked;
            setArrangeOn(on);
            if (on) say('Arrange mode on. Import your vocal or track, set the tempo and scale, then build the song from cards.');
            else say('Arrange mode off.');
          }}
        />
        <span>Arrange mode</span>
      </label>

      {!arrangeOn && (
        <p className="hint">Turn on Arrange mode to build your song from cards — chords, strings, tabla and more.</p>
      )}

      {arrangeOn && (
        <>
          {busy && <p className="hint" role="status">{busy}</p>}
          {error && <div className="error" role="alert">{error}</div>}
          {status && !error && <p className="hint" role="status">{status}</p>}

          <fieldset>
            <legend>1 · Your song</legend>
            <div className="row wrap">
              <button type="button" className="btn" aria-label="Import vocal" onClick={() => vocalInputRef.current?.click()}>Import vocal</button>
              <button type="button" className="btn" aria-label="Import audio track" onClick={() => trackInputRef.current?.click()}>Import audio track</button>
            </div>
            <input ref={vocalInputRef} type="file" accept="audio/*,video/mp4" hidden aria-label="Vocal file"
              onChange={(e) => { void importFile(e.target.files?.[0] ?? null, 'vocal'); e.target.value = ''; }} />
            <input ref={trackInputRef} type="file" accept="audio/*,video/mp4" hidden aria-label="Audio track file"
              onChange={(e) => { void importFile(e.target.files?.[0] ?? null, 'track'); e.target.value = ''; }} />
            {songTracks.length > 1 && (
              <label className="field">
                <span>Song to listen to</span>
                <select aria-label="Song to listen to" value={songTrackId}
                  onChange={(e) => setSongTrackId(e.target.value)}>
                  {songTracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            )}
          </fieldset>

          <fieldset>
            <legend>2 · Tempo and metronome</legend>
            <label className="field">
              <span>Tempo (BPM): {tempo}</span>
              <input type="number" min={40} max={220} value={tempoDraft ?? tempo} aria-label="Tempo in beats per minute"
                onChange={(e) => {
                  const text = e.target.value;
                  const value = Number(text);
                  if (text.trim() !== '' && Number.isFinite(value) && value >= 40 && value <= 220) {
                    setTempoDraft(null);
                    setProjectTempo(value);
                  } else {
                    setTempoDraft(text);
                  }
                }}
                onBlur={commitTempoDraft}
                onKeyDown={(e) => { if (e.key === 'Enter') commitTempoDraft(); }} />
            </label>
            <TempoStepper value={tempo} label="song tempo" min={40} max={220} onChange={setProjectTempo} />
            <div className="row wrap">
              <button type="button" className="btn" aria-label="Detect tempo from the song" onClick={() => { void detectTempo(); }}>Detect tempo</button>
              <button type="button" className={`btn ${metronomeOn ? 'btn-primary' : ''}`} aria-pressed={metronomeOn}
                aria-label={metronomeOn ? 'Turn metronome off' : 'Turn metronome on'}
                onClick={() => { setMetronomeOn((v) => !v); say(metronomeOn ? 'Metronome off.' : 'Metronome on — it clicks with the song.'); }}>
                Metronome {metronomeOn ? 'on' : 'off'}
              </button>
              <button type="button" className="btn" aria-label="Test metronome" onClick={testMetronome}>Test click</button>
            </div>
          </fieldset>

          <fieldset>
            <legend>3 · Scale</legend>
            <div className="row wrap">
              <button type="button" className="btn" aria-label="Detect scale from the song" onClick={() => { void detectScale(); }}>Detect scale</button>
            </div>
            <label className="field">
              <span>Scale</span>
              <select aria-label="Scale type" value={scale} onChange={(e) => {
                const next = e.target.value as ArrangeScale;
                setScale(next);
                setCopied((c) => (c && c.kind === 'card' ? null : c));
                store.updateProject((p) => { p.arrangeKey = { key: rootKey, scale: next }; return p; }, false);
              }}>
                <option value="minor">Minor</option>
                <option value="major">Major</option>
              </select>
            </label>
            <label className="field">
              <span>Root note</span>
              <select aria-label="Root note" value={rootKey} onChange={(e) => {
                const next = e.target.value as MusicalKey;
                setRootKey(next);
                setCopied((c) => (c && c.kind === 'card' ? null : c));
                store.updateProject((p) => { p.arrangeKey = { key: next, scale }; return p; }, false);
              }}>
                {KEY_OPTIONS.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </label>
          </fieldset>

          <fieldset>
            <legend>4 · Instrument and cards</legend>
            <label className="field">
              <span>Instrument</span>
              <select aria-label="Instrument" value={instrumentId} onChange={(e) => setInstrumentId(e.target.value)}>
                {ARRANGE_INSTRUMENTS.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
              </select>
            </label>

            {instrument.defaultOctave !== null ? (
              <div className="stack" role="group" aria-label={`${instrument.label} octave`}>
                <label className="field">
                  <span>{instrument.label} octave: {currentOctave}</span>
                  <select aria-label={`Octave for ${instrument.label}`} value={currentOctave ?? 4}
                    onChange={(e) => changeOctave(instrument.id, Number(e.target.value))}>
                    {OCTAVE_OPTIONS.map((o) => <option key={o} value={o}>Octave {o}</option>)}
                  </select>
                </label>
                <div className="btn-row">
                  <button type="button" className="btn btn-xs" aria-label={`${instrument.label} octave down`}
                    disabled={(currentOctave ?? 4) <= 1}
                    onClick={() => changeOctave(instrument.id, (currentOctave ?? 4) - 1)}>Octave down</button>
                  <button type="button" className="btn btn-xs" aria-label={`${instrument.label} octave up`}
                    disabled={(currentOctave ?? 4) >= 8}
                    onClick={() => changeOctave(instrument.id, (currentOctave ?? 4) + 1)}>Octave up</button>
                </div>
                <p className="hint">Each instrument keeps its own octave — changing {instrument.label.toLowerCase()} never changes any other instrument.</p>
              </div>
            ) : (
              <p className="hint">{instrument.label} plays at its natural pitch — drums have no octave setting.</p>
            )}

            {isDrumInstrument ? (
              <>
                <label className="field">
                  <span>Drum kit</span>
                  <select aria-label="Drum kit" value={drumKitId} onChange={(e) => setDrumKitId(e.target.value)}>
                    {kitChoices.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                  </select>
                </label>
                <ul className="region-list" aria-label={`Drum sounds for ${kitChoices.find((k) => k.id === drumKitId)?.name ?? drumKitId}`}>
                  {pads.map((pad) => {
                    const settings = settingsForPad(pad);
                    return (
                      <li key={pad.id} className="merge-item">
                        <span>{pad.name}{copied?.id === `pad-${drumKitId}-${pad.id}` ? ' · copied' : ''}</span>
                        <button type="button" className="btn btn-xs" aria-label={`Preview ${pad.description}`}
                          onClick={() => { void previewPad(pad); }}>Play</button>
                        <button type="button" className="btn btn-xs" aria-label={`Copy ${pad.description}`}
                          onClick={() => copyPad(pad)}>Copy</button>
                        <label className="field">
                          <span>Times in one bar</span>
                          <select aria-label={`Times in one bar for ${pad.description}`} value={settings.hitsPerBar}
                            onChange={(e) => changePadHits(pad, Number(e.target.value))}>
                            {HITS_PER_BAR_OPTIONS.map((n) => <option key={n} value={n}>{n === 1 ? 'once' : `${n} times`}</option>)}
                          </select>
                        </label>
                        <label className="field">
                          <span>Own speed</span>
                          <select aria-label={`Speed of ${pad.description}`} value={settings.speed}
                            onChange={(e) => changePadSpeed(pad, Number(e.target.value))}>
                            {PAD_SPEED_OPTIONS.map((v) => <option key={v} value={v}>{v === 1 ? 'song tempo' : `${v}× tempo`}</option>)}
                          </select>
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <p className="hint">Each drum sound can strike as many times in one bar as you like — once, twice, "tin tin" — and each sound has its own speed, faster or slower than the song tempo, without changing any other sound. Tap Play to hear it, Copy to take it, then paste it into the song.</p>
              </>
            ) : (
              <>
                {instrument.part !== 'solo' && (
                  <label className="field">
                    <span>Rhythm style</span>
                    <select aria-label="Rhythm style" value={styleId} onChange={(e) => setStyleId(e.target.value)}>
                      {STYLES.slice(0, 40).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </label>
                )}
                <ul className="region-list" aria-label={`Cards for ${rootKey} ${scale}`}>
                  {cards.map((card) => (
                    <li key={card.id} className="merge-item">
                      <span>{card.label}{copied?.id === card.id ? ' · copied' : ''}</span>
                      <button type="button" className="btn btn-xs" aria-label={previewAriaLabel(card)}
                        onClick={() => { void previewCard(card); }}>Play</button>
                      <button type="button" className="btn btn-xs" aria-label={copyAriaLabel(card)}
                        onClick={() => copyCard(card)}>Copy</button>
                    </li>
                  ))}
                </ul>
                <p className="hint">Only the notes and chords of {rootKey} {scale} are shown.</p>
              </>
            )}

            <div className="stack" role="group" aria-label="Custom rhythm">
              <button type="button" className="btn" aria-expanded={crOpen} aria-controls="custom-rhythm-panel"
                onClick={() => setCrOpen((open) => !open)}>
                {crOpen ? 'Close custom rhythm' : 'Make a custom rhythm'}
              </button>
              {crOpen && (
                <div id="custom-rhythm-panel" className="stack">
                  <p className="hint">Build your own rhythm. Choose what plays on each strike: one sound, a chord progression, or melody notes. Set the time signature, how many times it strikes in one bar, every how many bars it plays, how many bars it lasts and its tempo. Play it, Copy it, then paste it into the song.</p>

                  <label className="field">
                    <span>What plays on each strike</span>
                    <select aria-label="Custom rhythm plays" value={crSource}
                      onChange={(e) => {
                        const next = e.target.value as 'sound' | 'chords' | 'melody';
                        setCrSource(next);
                        if (next !== 'sound' && crIsDrums) setCrInstrumentId('piano');
                      }}>
                      <option value="sound">One sound</option>
                      <option value="chords">Chords</option>
                      <option value="melody">Melody notes</option>
                    </select>
                  </label>

                  <label className="field">
                    <span>Rhythm instrument</span>
                    <select aria-label="Custom rhythm instrument" value={crInstrumentId} onChange={(e) => setCrInstrumentId(e.target.value)}>
                      {CUSTOM_RHYTHM_INSTRUMENT_IDS.filter((id) => crSource === 'sound' || id !== 'drums').map((id) => (
                        <option key={id} value={id}>{arrangeInstrumentById(id).label}</option>
                      ))}
                    </select>
                  </label>

                  {crSource === 'sound' && (crIsDrums ? (
                    <>
                      <label className="field">
                        <span>Drum kit</span>
                        <select aria-label="Custom rhythm drum kit" value={drumKitId} onChange={(e) => setDrumKitId(e.target.value)}>
                          {crKitChoices.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                        </select>
                      </label>
                      <label className="field">
                        <span>Drum sound</span>
                        <select aria-label="Custom rhythm drum sound" value={crPads.find((p) => p.midi === crPadMidi)?.midi ?? crPads[0]?.midi ?? ''}
                          onChange={(e) => setCrPadMidi(Number(e.target.value))}>
                          {crPads.map((pad) => <option key={pad.id} value={pad.midi}>{pad.description}</option>)}
                        </select>
                      </label>
                    </>
                  ) : (
                    <label className="field">
                      <span>Note of {rootKey} {scale}</span>
                      <select aria-label="Custom rhythm note" value={crDegreeIndex} onChange={(e) => setCrDegree(Number(e.target.value))}>
                        {crSteps.map((step, i) => (
                          <option key={step} value={i}>
                            {NOTE_SPOKEN_NAMES[(crRootPc + step) % 12]}{i === 0 ? ', the tonic' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}

                  {crSource === 'chords' && (
                    <div className="stack" role="group" aria-label="Chord progression">
                      {crChords.map((chord, i) => (
                        <div className="row wrap" key={i}>
                          <span>Chord {i + 1}</span>
                          <label className="field">
                            <span>Root</span>
                            <select aria-label={`Chord ${i + 1} root`} value={chord.rootPc}
                              onChange={(e) => setCrChords((list) => list.map((c, j) => (j === i ? { ...c, rootPc: Number(e.target.value) } : c)))}>
                              {NOTE_SPOKEN_NAMES.map((name, pc) => <option key={pc} value={pc}>{name}</option>)}
                            </select>
                          </label>
                          <label className="field">
                            <span>Quality</span>
                            <select aria-label={`Chord ${i + 1} quality`} value={chord.type}
                              onChange={(e) => setCrChords((list) => list.map((c, j) => (j === i ? { ...c, type: e.target.value as CustomChordChoice['type'] } : c)))}>
                              {CUSTOM_RHYTHM_CHORD_TYPES.map((t) => <option key={t} value={t}>{CUSTOM_CHORD_QUALITY_NAMES[t]}</option>)}
                            </select>
                          </label>
                        </div>
                      ))}
                      <div className="btn-row">
                        <button type="button" className="btn" aria-label="Add a chord to the progression"
                          disabled={crChords.length >= CUSTOM_RHYTHM_CHORDS_MAX}
                          onClick={() => setCrChords((list) => [...list, { rootPc: 0, type: 'major' as const }].slice(0, CUSTOM_RHYTHM_CHORDS_MAX))}>Add chord</button>
                        <button type="button" className="btn" aria-label="Remove the last chord"
                          disabled={crChords.length <= 1}
                          onClick={() => setCrChords((list) => list.slice(0, -1))}>Remove last chord</button>
                      </div>
                      <p className="hint">Chord 1 plays in the first bar that plays, chord 2 in the next, and so on, then the progression repeats. Every strike of a bar sounds the whole chord.</p>
                    </div>
                  )}

                  {crSource === 'melody' && (() => {
                    const melodyOctave = instrumentOctave(crInstrument, octaves) ?? crInstrument.defaultOctave ?? 4;
                    const melodyPc = crScalePcs.includes(crMelodyPc) ? crMelodyPc : crScalePcs[0];
                    return (
                      <div className="stack" role="group" aria-label="Melody notes">
                        <label className="field">
                          <span>Note to add, from {rootKey} {scale}</span>
                          <select aria-label="Melody note to add" value={melodyPc}
                            onChange={(e) => setCrMelodyPc(Number(e.target.value))}>
                            {crScalePcs.map((pc) => (
                              <option key={pc} value={pc}>{NOTE_SPOKEN_NAMES[pc]}{pc === crRootPc ? ', the tonic' : ''}</option>
                            ))}
                          </select>
                        </label>
                        <div className="btn-row">
                          <button type="button" className="btn" aria-label="Add this note to the melody"
                            disabled={crMelody.length >= CUSTOM_RHYTHM_MELODY_MAX}
                            onClick={() => setCrMelody((list) => [...list, noteMidiForOctave(melodyPc, melodyOctave)].slice(0, CUSTOM_RHYTHM_MELODY_MAX))}>Add note</button>
                          <button type="button" className="btn" aria-label="Remove the last melody note"
                            disabled={crMelody.length === 0}
                            onClick={() => setCrMelody((list) => list.slice(0, -1))}>Remove last note</button>
                          <button type="button" className="btn" aria-label="Clear the melody"
                            disabled={crMelody.length === 0}
                            onClick={() => setCrMelody([])}>Clear melody</button>
                        </div>
                        <p className="hint">
                          Melody: {crMelody.length ? describeMelody(crMelody) : 'no notes yet'}. Notes play in order, one per strike, then start again from the first. Octave {melodyOctave}.
                        </p>
                      </div>
                    );
                  })()}

                  <label className="field">
                    <span>Beats in one bar</span>
                    <select aria-label="Custom rhythm beats per bar" value={clampCustomBeats(crBeats)}
                      onChange={(e) => setCrBeats(Number(e.target.value))}>
                      {CUSTOM_RHYTHM_BEATS_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>

                  <label className="field">
                    <span>Beat unit</span>
                    <select aria-label="Custom rhythm beat unit" value={clampCustomUnit(crUnit)}
                      onChange={(e) => setCrUnit(clampCustomUnit(Number(e.target.value)))}>
                      {CUSTOM_RHYTHM_UNIT_OPTIONS.map((n) => <option key={n} value={n}>{n === 4 ? 'Quarter note (x/4)' : 'Eighth note (x/8)'}</option>)}
                    </select>
                  </label>

                  <label className="field">
                    <span>Times in one bar</span>
                    <select aria-label="Custom rhythm times in one bar" value={clampCustomHits(crHits)}
                      onChange={(e) => setCrHits(Number(e.target.value))}>
                      {CUSTOM_RHYTHM_HITS_OPTIONS.map((n) => <option key={n} value={n}>{n === 1 ? 'Once' : `${n} times`}</option>)}
                    </select>
                  </label>

                  <label className="field">
                    <span>Every how many bars</span>
                    <select aria-label="Custom rhythm every how many bars" value={crEvery}
                      onChange={(e) => setCrEvery(Number(e.target.value))}>
                      {CUSTOM_RHYTHM_EVERY_OPTIONS.map((n) => <option key={n} value={n}>{n === 1 ? 'Every bar' : `Every ${n} bars`}</option>)}
                    </select>
                  </label>

                  <label className="field">
                    <span>How many bars in total</span>
                    <select aria-label="Custom rhythm bars in total" value={crBars}
                      onChange={(e) => setCrBars(Number(e.target.value))}>
                      {CUSTOM_RHYTHM_BARS_OPTIONS.map((n) => <option key={n} value={n}>{n === 1 ? '1 bar' : `${n} bars`}</option>)}
                    </select>
                  </label>

                  <label className="field">
                    <span>Tempo of this rhythm (BPM)</span>
                    <input type="number" aria-label="Custom rhythm tempo" min={CUSTOM_RHYTHM_TEMPO_MIN} max={CUSTOM_RHYTHM_TEMPO_MAX}
                      value={crTempo} onChange={(e) => setCrTempo(Number(e.target.value))} />
                  </label>
                  <TempoStepper value={clampCustomTempo(crTempo)} label="rhythm tempo"
                    min={CUSTOM_RHYTHM_TEMPO_MIN} max={CUSTOM_RHYTHM_TEMPO_MAX} onChange={setCrTempo} />
                  <p className="hint">This tempo is only for this rhythm. The song tempo and every other track stay as they are.</p>

                  <div className="btn-row">
                    <button type="button" className="btn" aria-label="Preview my custom rhythm"
                      disabled={Boolean(busy)} onClick={() => { void previewCustomRhythm(); }}>Play my rhythm</button>
                    <button type="button" className="btn" aria-label="Copy my custom rhythm"
                      disabled={Boolean(busy)} onClick={copyCustomRhythm}>Copy my rhythm</button>
                  </div>
                </div>
              )}
            </div>
          </fieldset>

          <fieldset>
            <legend>5 · Loops</legend>
            <div className="row wrap">
              <button type="button" className="btn" aria-label="Import loop files" onClick={() => loopInputRef.current?.click()}>Import loops</button>
            </div>
            <input ref={loopInputRef} type="file" accept="audio/*" multiple hidden aria-label="Loop files"
              onChange={(e) => { void importLoopFiles(e.target.files); e.target.value = ''; }} />
            {loops.length === 0 && (
              <p className="hint">Import loop files (from Files, or loops you downloaded), then play, copy and paste them at the right time.</p>
            )}
            {loops.length > 0 && (
              <ul className="region-list" aria-label="Imported loops">
                {loops.map((loop) => (
                  <li key={loop.id} className="merge-item">
                    <span>{loop.name}{copied?.id === loop.id ? ' · copied' : ''}</span>
                    <button type="button" className="btn btn-xs" aria-label={`Play loop ${loop.name}`}
                      onClick={() => { void previewLoop(loop); }}>Play</button>
                    <button type="button" className="btn btn-xs" aria-label={`Copy loop ${loop.name}`}
                      onClick={() => copyLoop(loop)}>Copy</button>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <fieldset>
            <legend>6 · Paste into the song</legend>
            <div className="row wrap" role="group" aria-label="Move around the song">
              <button type="button" className="btn" aria-label="Back one bar" onClick={() => onSkip(-bar)}>⏮ Back a bar</button>
              {playing
                ? <button type="button" className="btn" aria-label="Pause" onClick={onPause}>Pause</button>
                : <button type="button" className="btn btn-primary" aria-label="Play" onClick={onPlay}>Play</button>}
              <button type="button" className="btn" aria-label="Forward one bar" onClick={() => onSkip(bar)}>⏭ Forward a bar</button>
            </div>
            <p className="hint" aria-live="off">Playhead: {formatTime(position)}</p>
            <label className="field">
              <span>How many times</span>
              <select aria-label="How many times to paste" value={repeatCount}
                onChange={(e) => setRepeatCount(Number(e.target.value))}>
                {REPEAT_COUNTS.map((n) => <option key={n} value={n}>{n} time{n === 1 ? '' : 's'}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Repeat every</span>
              <select aria-label="Repeat every how many bars" value={repeatEveryBars}
                onChange={(e) => setRepeatEveryBars(Number(e.target.value))}>
                {REPEAT_EVERY_BARS.map((n) => <option key={n} value={n}>{n} bar{n === 1 ? '' : 's'}</option>)}
              </select>
            </label>
            <button type="button" className="btn btn-primary"
              aria-label={copied
                ? `Paste ${copied.spoken}${copied.kind === 'drum' && ((copied.hitsPerBar ?? 1) > 1 || (copied.padSpeed ?? 1) !== 1)
                    ? `, ${copied.hitsPerBar ?? 1} time${(copied.hitsPerBar ?? 1) === 1 ? '' : 's'} in one bar${(copied.padSpeed ?? 1) !== 1 ? `, speed ${copied.padSpeed}` : ''}`
                    : ''}${repeatCount > 1 ? ` ${repeatCount} times` : ''} at ${formatSpokenTime(position)}`
                : 'Copy a card first'}
              disabled={!copied || busy !== ''}
              onClick={() => { void pasteCopied(); }}>
              {copied
                ? `Paste ${copied.label}${repeatCount > 1 ? ` × ${repeatCount}` : ''} here`
                : 'Copy a card first'}
            </button>
          </fieldset>

          <fieldset>
            <legend>7 · Your instruments</legend>
            <p className="hint">One clean track for each instrument. Change its volume and every pasted part of that instrument follows — quieter or louder.</p>
            {mixRows.map((row) => {
              const track = arrangeTracks.find((t) => t.name === row.trackName);
              const mix = track ? currentMix(track) : { low: 0, mid: 0, high: 0, reverbWet: 0, echoMix: 0 };
              return (
                <div key={row.id} role="group" aria-label={`${row.label} mix`} className="stack">
                  <label className="field">
                    <span>{row.label} volume: {track ? `${Math.round(track.volume * 100)}%` : 'not pasted yet'}</span>
                    <input type="range" min={0} max={1.25} step={0.05}
                      value={track?.volume ?? 1}
                      disabled={!track}
                      aria-label={`${row.label} volume`}
                      onChange={(e) => { if (track) store.setTrackVolume(track.id, Number(e.target.value)); }} />
                  </label>
                  {track && (
                    <>
                      <button type="button" className="btn btn-xs" aria-pressed={track.muted}
                        aria-label={track.muted ? `Unmute ${row.label}` : `Mute ${row.label}`}
                        onClick={() => store.toggleMute(track.id)}>
                        {track.muted ? 'Unmute' : 'Mute'}
                      </button>
                      <button type="button" className="btn btn-xs"
                        aria-label={`Tidy ${row.label} clips into one`}
                        disabled={busy !== '' || track.clips.length < 2}
                        onClick={() => { void tidyInstrumentClips(row.id, row.label, row.trackName); }}>
                        Tidy clips ({track.clips.length})
                      </button>
                      <details>
                        <summary>Sound shape for {row.label.toLowerCase()}</summary>
                        <label className="field">
                          <span>Low: {mix.low} dB</span>
                          <input type="range" min={-12} max={12} step={1} value={mix.low} aria-label={`${row.label} low EQ`}
                            onChange={(e) => setTrackEq(track, 'low', Number(e.target.value))} />
                        </label>
                        <label className="field">
                          <span>Mid: {mix.mid} dB</span>
                          <input type="range" min={-12} max={12} step={1} value={mix.mid} aria-label={`${row.label} mid EQ`}
                            onChange={(e) => setTrackEq(track, 'mid', Number(e.target.value))} />
                        </label>
                        <label className="field">
                          <span>High: {mix.high} dB</span>
                          <input type="range" min={-12} max={12} step={1} value={mix.high} aria-label={`${row.label} high EQ`}
                            onChange={(e) => setTrackEq(track, 'high', Number(e.target.value))} />
                        </label>
                        <label className="field">
                          <span>Reverb: {mix.reverbWet}%</span>
                          <input type="range" min={0} max={100} step={5} value={mix.reverbWet} aria-label={`${row.label} reverb`}
                            onChange={(e) => setTrackReverb(track, Number(e.target.value))} />
                        </label>
                        <label className="field">
                          <span>Echo: {Math.round(mix.echoMix * 100)}%</span>
                          <input type="range" min={0} max={1} step={0.05} value={mix.echoMix} aria-label={`${row.label} echo`}
                            onChange={(e) => setTrackEcho(track, Number(e.target.value))} />
                        </label>
                      </details>
                    </>
                  )}
                </div>
              );
            })}

            {pastedParts.length > 0 && (
              <div role="group" aria-label="Pasted parts by instrument">
                <p className="hint">Parts are grouped under their own instrument. Open or close each group, and set any part's start to the exact millisecond — it is never snapped or corrected.</p>
                {mixRows.filter((row) => pastedParts.some(({ track }) => track.name === row.trackName)).map((row) => {
                  const rows = pastedParts.filter(({ track }) => track.name === row.trackName);
                  return (
                    <details key={row.id} open>
                      <summary>{row.label} — {rows.length} part{rows.length === 1 ? '' : 's'}</summary>
                      <ul className="region-list" aria-label={`${row.label} pasted parts`}>
                        {rows.map(({ clip, track }) => (
                          <li key={clip.id} className="merge-item">
                            <span>{clip.name} · {formatTime(clip.start)}</span>
                            <label className="field">
                              <span>Start time (seconds)</span>
                              <input type="number" min={0} step={0.001} value={clip.start}
                                aria-label={`Start time of ${clip.name} in seconds, 0.001 equals one millisecond`}
                                onChange={(e) => {
                                  const value = Number(e.target.value);
                                  if (Number.isFinite(value) && value >= 0) retimeClipAndPart(clip, value);
                                }} />
                            </label>
                            <button type="button" className="btn btn-xs" aria-label={`Remove ${clip.name} at ${formatSpokenTime(clip.start)}`}
                              onClick={() => removeClip(clip, track)}>Remove</button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  );
                })}
              </div>
            )}
            {pastedParts.length === 0 && (
              <p className="hint">Nothing pasted yet. Copy a card, move the playhead, and paste it — it plays right there.</p>
            )}
          </fieldset>

          <fieldset>
            <legend>8 · MIDI copy and paste</legend>
            <p className="hint">Copy the exact chord timing from one instrument and paste it on the instrument chosen above — every millisecond gap between the chords stays exactly the same.</p>
            <label className="field">
              <span>Copy parts from</span>
              <select aria-label="Copy parts from instrument" value={copySourceInstrumentId}
                onChange={(e) => setCopySourceInstrumentId(e.target.value)}>
                {ARRANGE_INSTRUMENTS.filter((i) => i.defaultOctave !== null)
                  .map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
              </select>
            </label>
            <button type="button" className="btn" aria-label={`Copy ${arrangeInstrumentById(copySourceInstrumentId).label} parts`}
              onClick={copyInstrumentParts}>
              Copy parts
            </button>
            {copiedParts && (
              <p className="hint">{copiedParts.length} part{copiedParts.length === 1 ? '' : 's'} copied, ready for {instrument.label.toLowerCase()}.</p>
            )}
            <div className="stack" role="radiogroup" aria-label="Octave mode for pasting">
              <label className="check">
                <input type="radio" name="arrange-paste-octave-mode" checked={pasteMode === 'preserve'}
                  onChange={() => { setPasteMode('preserve'); say('Paste mode: preserve original octaves — every chord keeps its own octave'); }} />
                Preserve original octaves
              </label>
              <label className="check">
                <input type="radio" name="arrange-paste-octave-mode" checked={pasteMode === 'destination'}
                  onChange={() => { setPasteMode('destination'); say(`Paste mode: use destination octave — chords move to octave ${destOctave}`); }} />
                Use destination octave
              </label>
            </div>
            {pasteMode === 'destination' && instrument.defaultOctave !== null && (
              <label className="field">
                <span>Destination octave for {instrument.label}</span>
                <select aria-label={`Destination octave for ${instrument.label}`} value={destOctave}
                  onChange={(e) => { const value = Number(e.target.value); setDestOctave(value); say(`Destination octave ${value}`); }}>
                  {OCTAVE_OPTIONS.map((o) => <option key={o} value={o}>Octave {o}</option>)}
                </select>
              </label>
            )}
            <button type="button" className="btn btn-primary"
              aria-label={`Paste ${copiedParts?.length ?? 0} copied parts to ${instrument.label} at ${formatSpokenTime(position)}`}
              disabled={!copiedParts || busy !== ''}
              onClick={() => { void pasteCopiedParts(); }}>
              Paste progression here
            </button>
          </fieldset>

          <fieldset>
            <legend>9 · Layer with the piano</legend>
            <p className="hint">Wherever you pasted the piano, this adds the SAME chords on another instrument — D major piano becomes D major strings at the same time. You can still place parts one by one yourself.</p>
            <label className="field">
              <span>Instrument to add</span>
              <select aria-label="Instrument to add to match the piano" value={matchInstrumentId}
                onChange={(e) => setMatchInstrumentId(e.target.value)}>
                {ARRANGE_INSTRUMENTS.filter((i) => ['strings', 'bass', 'guitar'].includes(i.id))
                  .map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
              </select>
            </label>
            <button type="button" className="btn" aria-label="Add parts to match the piano" disabled={busy !== ''}
              onClick={() => { void matchPiano(); }}>
              Add to match the piano
            </button>
          </fieldset>

          <fieldset>
            <legend>10 · Repeat my parts</legend>
            <p className="hint">When everything is pasted — piano, strings, bass, guitar, drums, loops — this plays the whole arrangement again from the playhead. The loop is measured from your own parts, so the breath before the progression comes round again is kept exactly as you set it.</p>
            <label className="field">
              <span>Loop length in seconds (blank = measured from your parts)</span>
              <input type="number" min={0} step={0.001} value={manualLoopPeriod} placeholder="automatic"
                aria-label="Loop length in seconds, blank means automatic"
                onChange={(e) => setManualLoopPeriod(e.target.value)} />
            </label>
            <button type="button" className="btn btn-primary"
              aria-label={repeatCount > 1 ? `Repeat my parts ${repeatCount} times from ${formatSpokenTime(position)}` : `Repeat my parts from ${formatSpokenTime(position)}`}
              disabled={busy !== ''}
              onClick={() => { void repeatMyParts(); }}>
              Repeat my parts{repeatCount > 1 ? ` × ${repeatCount}` : ''} here
            </button>
          </fieldset>
        </>
      )}
    </div>
  );
}
