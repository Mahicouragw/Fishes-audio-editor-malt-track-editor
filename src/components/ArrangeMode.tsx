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
import {
  ARRANGE_INSTRUMENTS,
  arrangeInstrumentById,
  arrangeTrackName,
  barSeconds,
  cardFromStoredPart,
  copyAriaLabel,
  previewAriaLabel,
  renderArrangeCard,
  renderDrumPadHit,
  scaleCards,
  type ArrangeCard,
  type ArrangeScale,
} from '../audio/arrangeCards';
import { STYLES } from '../audio/arranger';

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

/** Indian kits offered when Tabla is selected (dhol included — the "double" drum). */
const INDIAN_KIT_IDS = ['tabla', 'dholak', 'dhol', 'tavil', 'percussion'];

interface CopiedItem {
  id: string;
  kind: 'card' | 'drum' | 'loop';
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
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [songTrackId, setSongTrackId] = useState('');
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
    });
  }, [instrument, styleId, tempo]);

  /* ------------------------------------------------------------- transport */

  const setProjectTempo = useCallback((bpm: number) => {
    const clamped = Math.max(40, Math.min(220, Math.round(bpm)));
    setTempo(clamped);
    store.updateProject((p) => { p.tempo = clamped; return p; }, false);
  }, [store]);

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

  const previewPad = useCallback(async (pad: DrumPad) => {
    setError('');
    setBusy(`Preparing ${pad.description}…`);
    try {
      const data = await renderDrumPadHit(drumKitId, pad);
      await playCardAudio(pad.description, data);
    } catch (e) {
      fail((e as Error).message || `Could not play ${pad.description}. Download this drum kit's samples first.`);
    } finally {
      setBusy('');
    }
  }, [drumKitId, fail, playCardAudio]);

  const copyPad = useCallback((pad: DrumPad) => {
    setCopied({
      id: `pad-${drumKitId}-${pad.id}`,
      kind: 'drum',
      label: pad.name,
      spoken: pad.description,
      trackName: arrangeTrackName(instrument),
      instrumentId: instrument.id,
      kitId: drumKitId,
      padMidi: pad.midi,
      render: () => renderDrumPadHit(drumKitId, pad),
    });
    say(`Copied ${pad.description}. Play or skip to where you want it, then tap Paste.`);
  }, [drumKitId, instrument, say]);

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
      const at = Math.max(0, Math.round(position * 100) / 100);
      const spacing = repeatEveryBars * bar;
      const entries: ArrangePart[] = [];
      for (let i = 0; i < repeatCount; i++) {
        await store.importAudioData(data, copied.label, track.id, at + i * spacing, { silent: true });
        entries.push({
          id: `part-${Date.now().toString(36)}-${i}`,
          instrumentId: copied.instrumentId,
          kind: copied.kind === 'drum' ? 'drum' : copied.kind === 'loop' ? 'loop' : copied.chordType ? 'chord' : 'note',
          label: copied.label,
          rootPc: copied.rootPc,
          chordType: copied.chordType,
          kitId: copied.kitId,
          padMidi: copied.padMidi,
          at: at + i * spacing,
          duration: data.length / data.sampleRate,
        });
      }
      recordParts(entries);
      const times = repeatCount === 1 ? '' : ` ${repeatCount} times, every ${repeatEveryBars} bar${repeatEveryBars === 1 ? '' : 's'}`;
      say(`Pasted ${copied.label}${times} at ${formatSpokenTime(at)}. It plays there when the song plays.`);
    } catch (e) {
      fail((e as Error).message || `Could not paste ${copied.label}`);
    } finally {
      setBusy('');
    }
  }, [bar, copied, fail, position, recordParts, repeatCount, repeatEveryBars, resolveArrangeTrack, say, store]);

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

  const repeatMyParts = useCallback(async () => {
    setError('');
    const snapshot = store.project.tracks
      .filter((t) => t.name.startsWith('Arrange ') && t.clips.length > 0)
      .flatMap((t) => t.clips.map((c) => ({ trackId: t.id, clip: { ...c } })));
    if (snapshot.length === 0) {
      say('Paste some parts first — then this repeats all of them from the playhead.');
      return;
    }
    setBusy('Repeating your parts…');
    try {
      const minStart = Math.min(...snapshot.map((s) => s.clip.start));
      const maxEnd = Math.max(...snapshot.map((s) => s.clip.start + s.clip.duration));
      const span = Math.max(0.1, maxEnd - minStart);
      const at = Math.max(0, Math.round(position * 100) / 100);
      for (let i = 0; i < repeatCount; i++) {
        const offset = at + i * span;
        for (const { trackId, clip } of snapshot) {
          const track = store.project.tracks.find((t) => t.id === trackId);
          if (!track) continue;
          const data = await prepareClipData(track, clip);
          await store.importAudioData(data, clip.name, trackId, offset + (clip.start - minStart), { silent: true });
        }
      }
      say(`Repeated your parts ${repeatCount} time${repeatCount === 1 ? '' : 's'} from ${formatSpokenTime(at)}. Piano, strings, bass, guitar, drums and loops — all of them.`);
    } catch (e) {
      fail((e as Error).message || 'Could not repeat your parts');
    } finally {
      setBusy('');
    }
  }, [fail, position, repeatCount, say, store]);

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
              <input type="number" min={40} max={220} value={tempo} aria-label="Tempo in beats per minute"
                onChange={(e) => setProjectTempo(Number(e.target.value) || 100)} />
            </label>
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

            {isDrumInstrument ? (
              <>
                <label className="field">
                  <span>Drum kit</span>
                  <select aria-label="Drum kit" value={drumKitId} onChange={(e) => setDrumKitId(e.target.value)}>
                    {kitChoices.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                  </select>
                </label>
                <ul className="region-list" aria-label={`Drum sounds for ${kitChoices.find((k) => k.id === drumKitId)?.name ?? drumKitId}`}>
                  {pads.map((pad) => (
                    <li key={pad.id} className="merge-item">
                      <span>{pad.name}{copied?.id === `pad-${drumKitId}-${pad.id}` ? ' · copied' : ''}</span>
                      <button type="button" className="btn btn-xs" aria-label={`Preview ${pad.description}`}
                        onClick={() => { void previewPad(pad); }}>Play</button>
                      <button type="button" className="btn btn-xs" aria-label={`Copy ${pad.description}`}
                        onClick={() => copyPad(pad)}>Copy</button>
                    </li>
                  ))}
                </ul>
                <p className="hint">Tap Play to hear the drum sound, Copy to take it, then paste it into the song.</p>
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
                ? `Paste ${copied.spoken}${repeatCount > 1 ? ` ${repeatCount} times` : ''} at ${formatSpokenTime(position)}`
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
              <ul className="region-list" aria-label="Pasted parts">
                {pastedParts.map(({ clip, track }) => (
                  <li key={clip.id} className="merge-item">
                    <span>{track.name.replace(/^Arrange /, '')} — {clip.name} · {formatTime(clip.start)}</span>
                    <button type="button" className="btn btn-xs" aria-label={`Remove ${clip.name} at ${formatSpokenTime(clip.start)}`}
                      onClick={() => removeClip(clip, track)}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
            {pastedParts.length === 0 && (
              <p className="hint">Nothing pasted yet. Copy a card, move the playhead, and paste it — it plays right there.</p>
            )}
          </fieldset>

          <fieldset>
            <legend>8 · Layer with the piano</legend>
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
            <legend>9 · Repeat my parts</legend>
            <p className="hint">When everything is pasted — piano, strings, bass, guitar, drums, loops — this plays the whole arrangement again from the playhead, as many times as you choose.</p>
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
