/**
 * Automatic Accompaniment Engine — low-latency, drift-free, authentic sampled accompaniment.
 * Plays drums, bass, guitar, sustained piano chords, orchestral strings, brass, and
 * Indian Classical Tabla + Tanpura using genuine recorded samples via InstrumentEngine.
 *
 * Root-cause fix for the piano "tong" bug:
 * - Uses tempo-locked multi-beat hold durations (pianoHoldSteps * stepDurationSec, >= 1.0s)
 *   with smooth 240ms musical release tails instead of short hardcoded cutoffs.
 * - Preloads chord voices immediately when chord changes or playback starts so beat 1
 *   plays the full sustained chord without dropped notes.
 * - Uses drift-corrected step timestamps rather than raw fixed interval accumulation.
 * - Shares `buildStepEvents()` between live playback and `renderToAudioData()` for exact export parity.
 */
import type { AudioData } from '../types';
import { clamp } from '../types';
import type { DetectedChord, PatternStep, PartVolumes, Section, StyleName } from './arranger';
import { buildJingleBellsEvents, getPattern, chordTones, JINGLE_BELLS_BEATS } from './arranger';
import { audioData } from './dsp';
import { TABLA_BOL_MIDI } from './instruments';
import { instrumentEngine, type InstrumentEngine, type NoteEvent } from './instrumentEngine';

export interface RecordedChordEvent {
  time: number;
  chord: DetectedChord | null;
  section: Section;
  style: StyleName;
}

const DRUM_PART_MAP: Record<string, { instrumentId: string; midi: number }> = {
  kick: { instrumentId: 'kick', midi: 36 },
  snare: { instrumentId: 'snare', midi: 38 },
  hihat: { instrumentId: 'hihat', midi: 42 },
  crash: { instrumentId: 'cymbals', midi: 49 },
  ride: { instrumentId: 'cymbals', midi: 51 },
};

const CHORD_INTERVALS: Record<DetectedChord['type'], number[]> = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  m7b5: [0, 3, 6, 10],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
};

function bassMidiForStep(chord: DetectedChord, bassIndex: number): number {
  const tones = chordTones(chord);
  const intervals = CHORD_INTERVALS[chord.type] ?? CHORD_INTERVALS.major;
  const semitoneOffset = intervals[Math.abs(bassIndex) % intervals.length] ?? 0;
  return clamp(tones.bass + semitoneOffset, 21, 60);
}

export class AccompanimentEngine {
  private readonly engine: InstrumentEngine;
  private isPlaying = false;
  private currentChord: DetectedChord | null = null;
  private pendingChord: DetectedChord | null = null;
  private style: StyleName = 'worship';
  private section: Section = 'mainA';
  private nextSection: Section | null = null;
  private tempo = 80;
  private volumes: PartVolumes = {
    drums: 0.85,
    bass: 0.9,
    guitar: 0.75,
    strings: 0.7,
    piano: 0.8,
    brass: 0.7,
    organ: 0.6,
    percussion: 0.8,
    bells: 0.8,
  };
  private step = 0;
  private bar = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private nextStepDueMs = 0;
  private sectionTimer: ReturnType<typeof setTimeout> | null = null;
  private accompanimentVolume = 0.9;
  private splitPoint = 60; // C4
  private metronomeOn = false;
  private transpose = 0;
  private onError: ((error: Error) => void) | null = null;

  // Recorded timeline for offline rendering
  private recordedEvents: RecordedChordEvent[] = [];
  private startTime = 0;

  constructor(engine: InstrumentEngine = instrumentEngine) {
    this.engine = engine;
  }

  setErrorHandler(handler: ((error: Error) => void) | null) {
    this.onError = handler;
  }

  setStyle(style: StyleName) {
    this.style = style;
  }

  setSection(section: Section) {
    if (this.sectionTimer !== null) {
      clearTimeout(this.sectionTimer);
      this.sectionTimer = null;
    }

    if (section.startsWith('fill') || section === 'break') {
      this.nextSection = this.section;
      this.section = section;
      this.sectionTimer = setTimeout(() => {
        this.sectionTimer = null;
        if (this.nextSection) {
          this.section = this.nextSection;
          this.nextSection = null;
        }
      }, this.barDurationMs());
    } else if (section.startsWith('intro') || section.startsWith('ending')) {
      this.section = section;
      if (section.startsWith('ending')) {
        this.sectionTimer = setTimeout(() => {
          this.sectionTimer = null;
          this.stop();
        }, this.barDurationMs() * 2);
      }
    } else {
      this.section = section;
    }
  }

  setTempo(bpm: number) {
    this.tempo = Math.max(40, Math.min(200, bpm));
    if (this.isPlaying) {
      this.nextStepDueMs = performance.now() + this.stepDurationSec() * 1000;
    }
  }

  setVolumes(vols: Partial<PartVolumes>) {
    Object.assign(this.volumes, vols);
  }

  setAccompanimentVolume(v: number) {
    this.accompanimentVolume = clamp(v, 0, 1);
  }

  setSplitPoint(midi: number) {
    this.splitPoint = midi;
  }

  setMetronome(on: boolean) {
    this.metronomeOn = on;
  }

  setTranspose(semi: number) {
    this.transpose = semi;
  }

  private isChristmas(): boolean {
    return this.style === 'christmas' || this.style === 'jingle-bells';
  }

  private preloadChordSamples(chord: DetectedChord): void {
    const tones = chordTones(chord);
    if (this.style === 'indian-classical') {
      void this.engine.preloadNotes('tabla', Object.values(TABLA_BOL_MIDI)).catch(() => undefined);
      void this.engine.preloadNotes('tanpura', tones.tanpura).catch(() => undefined);
      return;
    }
    if (this.isChristmas()) {
      // Bells, sleigh bells and shaker are the defining voices: warm them up
      // first so the first bar is never missing the chime.
      void this.engine.preloadNotes('sleigh-bells', [61, 64, 67, 70, 73, 76]).catch(() => undefined);
      void this.engine.preloadNotes('shaker', [63, 65, 67, 69]).catch(() => undefined);
      void this.engine.preloadNotes('christmas-bells', tones.bells).catch(() => undefined);
      void this.engine.preloadNotes('christmas-strings', tones.strings).catch(() => undefined);
      void this.engine.preloadNotes('grand-piano', tones.piano).catch(() => undefined);
      void this.engine.preloadNotes('electric-bass', [tones.bass]).catch(() => undefined);
      return;
    }
    void this.engine.preloadNotes('grand-piano', tones.piano).catch(() => undefined);
    void this.engine.preloadNotes('string-ensemble', tones.strings).catch(() => undefined);
    void this.engine.preloadNotes('electric-bass', [tones.bass]).catch(() => undefined);
  }

  setChord(chord: DetectedChord | null) {
    if (!chord) return;
    if (this.transpose !== 0) {
      const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
      const newRoot = (((chord.root + this.transpose) % 12) + 12) % 12;
      chord = {
        ...chord,
        root: newRoot,
        rootName: names[newRoot],
        name: `${names[newRoot]} ${chord.type}`,
        bassMidi: clamp(chord.bassMidi + this.transpose, 21, 48),
      };
    }
    if (this.currentChord && this.currentChord.root === chord.root && this.currentChord.type === chord.type) {
      return;
    }
    this.preloadChordSamples(chord);
    if (!this.currentChord) {
      this.currentChord = chord;
    } else {
      this.pendingChord = chord;
    }
    const eventTime = this.isPlaying ? Math.max(0, (performance.now() - this.startTime) / 1000) : 0;
    this.recordedEvents.push({ time: eventTime, chord, section: this.section, style: this.style });
  }

  getCurrentChord(): DetectedChord | null {
    return this.currentChord;
  }

  getStep(): number {
    return this.step;
  }

  isActive(): boolean {
    return this.isPlaying;
  }

  start() {
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.step = 0;
    this.bar = 0;
    this.startTime = performance.now();
    this.recordedEvents = this.currentChord
      ? [{ time: 0, chord: this.currentChord, section: this.section, style: this.style }]
      : [];
    if (this.currentChord) {
      this.preloadChordSamples(this.currentChord);
    }
    this.scheduleLoop();
  }

  stop() {
    this.isPlaying = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.sectionTimer !== null) {
      clearTimeout(this.sectionTimer);
      this.sectionTimer = null;
    }
    this.engine.stopChannel('accompaniment');
    this.engine.stopChannel('metronome');
  }

  private stepDurationSec(): number {
    // 16 steps per 4/4 bar (16th notes)
    return 60 / this.tempo / 4;
  }

  private barDurationMs(): number {
    return this.stepDurationSec() * 16 * 1000;
  }

  /**
   * Drift-corrected scheduler: fires step 0 immediately and polls every 20ms to
   * trigger upcoming steps right on their exact beat timestamps (avoiding cumulative
   * timer drift or mobile browser stalls).
   */
  private scheduleLoop() {
    if (this.timer !== null) clearInterval(this.timer);
    const stepMs = this.stepDurationSec() * 1000;
    this.nextStepDueMs = performance.now() + stepMs;
    this.tick();
    this.timer = setInterval(() => {
      if (!this.isPlaying) return;
      const now = performance.now();
      const currentStepMs = this.stepDurationSec() * 1000;
      let catchup = 0;
      while (now >= this.nextStepDueMs - 2 && catchup < 2) {
        this.nextStepDueMs += currentStepMs;
        this.tick();
        catchup++;
      }
      // If tab slept for a long time, re-anchor cleanly instead of bursting stale notes
      if (now - this.nextStepDueMs > currentStepMs * 4) {
        this.nextStepDueMs = now + currentStepMs;
      }
    }, 20);
  }

  private tick() {
    if (!this.isPlaying) return;
    if (this.pendingChord && (this.step === 0 || this.step % 4 === 0)) {
      this.currentChord = this.pendingChord;
      this.pendingChord = null;
    }

    if (this.currentChord) {
      const pattern = getPattern(this.style, this.section);
      const stepData = pattern[this.step];
      if (stepData) this.playStep(stepData, this.currentChord);
    }

    if (this.metronomeOn && this.step % 4 === 0) {
      this.playClick(this.step === 0);
    }

    this.step = (this.step + 1) % 16;
    if (this.step === 0) {
      this.bar++;
      if (this.section.startsWith('intro') && this.bar >= 2) {
        this.section = 'mainA';
      }
    }
  }

  /**
   * Builds the authentic instrument note events for a single pattern step.
   * Uses tempo-synced full sustain lengths so sustained piano chords, strings,
   * guitar, and Indian Tabla + Tanpura play smoothly without abrupt "tong" cutoffs.
   * Shared identically by live playback (`playStep`) and offline export (`renderToAudioData`).
   */
  buildStepEvents(
    stepData: PatternStep,
    chord: DetectedChord,
    startTime: number,
  ): Array<NoteEvent & { instrumentId: string }> {
    const events: Array<NoteEvent & { instrumentId: string }> = [];
    const tones = chordTones(chord);
    const master = this.accompanimentVolume;
    const stepSec = this.stepDurationSec();
    if (master <= 0.001) return events;

    if (stepData.bells && this.volumes.bells > 0.001) {
      const velocity = clamp(0.7 * master * this.volumes.bells, 0, 1);
      const bellDuration = Math.max(stepSec * (stepData.bellsHoldSteps ?? 4), 0.9);
      for (const idx of stepData.bells) {
        const midi = tones.bells[idx % tones.bells.length];
        events.push({
          instrumentId: 'christmas-bells',
          midi,
          velocity,
          startTime,
          duration: bellDuration,
          releaseSec: 0.3,
        });
      }
    }

    if (stepData.sleighBells && this.volumes.bells > 0.001) {
      const velocity = clamp(0.5 * master * this.volumes.bells * stepData.sleighBells, 0, 1);
      events.push({
        instrumentId: 'sleigh-bells',
        midi: 64,
        velocity,
        startTime,
      });
    }

    if (stepData.shaker && this.volumes.percussion > 0.001) {
      const velocity = clamp(0.4 * master * this.volumes.percussion * stepData.shaker, 0, 1);
      events.push({ instrumentId: 'shaker', midi: 63, velocity, startTime });
    }

    if (stepData.drums && this.volumes.drums > 0.001) {
      const velocity = clamp(0.85 * master * this.volumes.drums, 0, 1);
      for (const d of stepData.drums) {
        const mapped = DRUM_PART_MAP[d];
        if (!mapped) continue;
        events.push({
          instrumentId: mapped.instrumentId,
          midi: mapped.midi,
          velocity,
          startTime,
        });
      }
    }

    if (stepData.tabla && this.volumes.percussion > 0.001) {
      const velocity = clamp(0.85 * master * this.volumes.percussion, 0, 1);
      for (const bol of stepData.tabla) {
        const midi = TABLA_BOL_MIDI[bol];
        if (midi === undefined) continue;
        events.push({
          instrumentId: 'tabla',
          midi,
          velocity,
          startTime,
        });
      }
    }

    if (stepData.tanpura && this.volumes.strings > 0.001) {
      const velocity = clamp(0.55 * master * this.volumes.strings, 0, 1);
      const tanpuraDuration = Math.max(stepSec * 16, 3.2);
      for (const idx of stepData.tanpura) {
        const midi = tones.tanpura[idx % tones.tanpura.length];
        events.push({
          instrumentId: 'tanpura',
          midi,
          velocity,
          startTime,
          duration: tanpuraDuration,
          releaseSec: 0.35,
        });
      }
    }

    if (stepData.bass !== undefined && this.volumes.bass > 0.001) {
      const bassMidi = bassMidiForStep(chord, stepData.bass);
      const bassDuration = Math.max(stepSec * (stepData.bassHoldSteps ?? 4), 0.55);
      events.push({
        instrumentId: 'electric-bass',
        midi: bassMidi,
        velocity: clamp(0.8 * master * this.volumes.bass, 0, 1),
        startTime,
        duration: bassDuration,
        releaseSec: 0.14,
      });
    }

    if (stepData.guitar && this.volumes.guitar > 0.001) {
      const velocity = clamp(0.65 * master * this.volumes.guitar, 0, 1);
      const guitarDuration = Math.max(stepSec * (stepData.guitarHoldSteps ?? 4), 0.85);
      for (const idx of stepData.guitar) {
        const midi = tones.guitar[idx % tones.guitar.length];
        events.push({
          instrumentId: 'acoustic-guitar',
          midi,
          velocity,
          startTime,
          duration: guitarDuration,
          releaseSec: 0.18,
        });
      }
    }

    if (stepData.piano && this.volumes.piano > 0.001) {
      const velocity = clamp(0.62 * master * this.volumes.piano, 0, 1);
      // Full sustained musical chord duration (never a brief premature "tong" cutoff!)
      const pianoDuration = Math.max(stepSec * (stepData.pianoHoldSteps ?? 8), 1.15);
      for (const idx of stepData.piano) {
        const midi = tones.piano[idx % tones.piano.length];
        events.push({
          instrumentId: 'grand-piano',
          midi,
          velocity,
          startTime,
          duration: pianoDuration,
          releaseSec: 0.24,
        });
      }
    }

    if (stepData.strings && this.volumes.strings > 0.001) {
      const velocity = clamp(0.55 * master * this.volumes.strings, 0, 1);
      const stringsDuration = Math.max(stepSec * (stepData.stringsHoldSteps ?? 12), 2.0);
      for (const idx of stepData.strings) {
        const midi = tones.strings[idx % tones.strings.length];
        events.push({
          instrumentId: this.isChristmas() ? 'christmas-strings' : 'string-ensemble',
          midi,
          velocity,
          startTime,
          duration: stringsDuration,
          releaseSec: 0.35,
        });
      }
    }

    if (stepData.brass && this.volumes.brass > 0.001) {
      const velocity = clamp(0.6 * master * this.volumes.brass, 0, 1);
      const brassDuration = Math.max(stepSec * (stepData.brassHoldSteps ?? 6), 1.0);
      for (const idx of stepData.brass) {
        const midi = tones.piano[idx % tones.piano.length];
        events.push({
          instrumentId: 'brass-section',
          midi,
          velocity,
          startTime,
          duration: brassDuration,
          releaseSec: 0.2,
        });
      }
    }

    return events;
  }

  private playStep(stepData: PatternStep, chord: DetectedChord) {
    const events = this.buildStepEvents(stepData, chord, 0);
    for (const ev of events) {
      this.engine
        .playNote(ev.midi, ev.velocity, ev.instrumentId, {
          channel: 'accompaniment',
          duration: ev.duration,
          releaseSec: ev.releaseSec,
        })
        .catch((err) => {
          this.onError?.(err instanceof Error ? err : new Error(String(err)));
        });
    }
  }

  private playClick(isDownbeat: boolean) {
    const midi = isDownbeat ? 76 : 72;
    const velocity = isDownbeat ? 0.55 : 0.35;
    this.engine
      .playNote(midi, velocity, 'woodblock', { channel: 'metronome' })
      .catch((err) => {
        this.onError?.(err instanceof Error ? err : new Error(String(err)));
      });
  }

  getRecordedEvents(): RecordedChordEvent[] {
    return [...this.recordedEvents];
  }

  /**
   * Renders the accompaniment performance to stereo `AudioData` using the exact same
   * genuine recorded instrument samples and sustain timings as live playback.
   */
  async renderToAudioData(
    totalDuration: number,
    chords: Array<{ time: number; chord: DetectedChord; section?: Section; style?: StyleName }>,
    sampleRate = 44100,
  ): Promise<AudioData> {
    const safeDuration = Math.max(0, Number.isFinite(totalDuration) ? totalDuration : 0);
    if (safeDuration === 0 || chords.length === 0) {
      const len = Math.ceil(safeDuration * sampleRate);
      return audioData([new Float32Array(len), new Float32Array(len)], sampleRate);
    }

    const sortedChords = [...chords].sort((a, b) => a.time - b.time);
    const stepSec = this.stepDurationSec();
    const totalSteps = Math.ceil(safeDuration / stepSec);
    const events: Array<NoteEvent & { instrumentId: string }> = [];

    let chordCursor = 0;
    let activeChord: DetectedChord | null = sortedChords[0].time <= 0 ? sortedChords[0].chord : null;
    let activeStyle: StyleName = sortedChords[0].style ?? this.style;
    let activeSection: Section = sortedChords[0].section ?? this.section;

    for (let s = 0; s < totalSteps; s++) {
      const t = s * stepSec;
      if (t >= safeDuration) break;

      while (chordCursor < sortedChords.length && sortedChords[chordCursor].time <= t + 1e-6) {
        activeChord = sortedChords[chordCursor].chord;
        if (sortedChords[chordCursor].style) activeStyle = sortedChords[chordCursor].style!;
        if (sortedChords[chordCursor].section) activeSection = sortedChords[chordCursor].section!;
        chordCursor++;
      }

      if (!activeChord) continue;

      const stepInBar = s % 16;
      const barIndex = Math.floor(s / 16);
      const effectiveSection: Section =
        activeSection.startsWith('intro') && barIndex >= 2 ? 'mainA' : activeSection;

      const pattern = getPattern(activeStyle, effectiveSection);
      const stepData = pattern[stepInBar];
      if (!stepData) continue;

      events.push(...this.buildStepEvents(stepData, activeChord, t));
    }

    return this.engine.renderEventsToAudioData(events, safeDuration, sampleRate);
  }

  /**
   * Renders the public-domain Jingle Bells carol (bell melody, sleigh bells,
   * shaker, warm strings, soft piano, bass) with the exact same recorded
   * samples used live. Beats are converted with this engine's current tempo, so
   * the carol always matches the style's tempo and stays on one musical grid.
   */
  async renderCarolsToAudioData(sampleRate = 44100, tempo = this.tempo): Promise<AudioData> {
    const safeRate = Math.max(8000, Math.round(sampleRate));
    const secondsPerBeat = 60 / Math.max(40, Math.min(200, tempo));
    const duration = JINGLE_BELLS_BEATS * secondsPerBeat;
    const events = buildJingleBellsEvents(tempo).map((ev) => ({
      instrumentId: ev.instrumentId,
      midi: ev.midi,
      velocity: ev.velocity,
      startTime: ev.beat * secondsPerBeat,
      duration: ev.beats * secondsPerBeat,
      releaseSec: 0.28,
    }));
    return this.engine.renderEventsToAudioData(events, duration, safeRate);
  }
}

export const accompanimentEngine = new AccompanimentEngine();
