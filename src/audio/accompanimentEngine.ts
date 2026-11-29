/**
 * Automatic Accompaniment Engine — low-latency, authentic sampled accompaniment.
 * Plays drums, bass, guitar, piano, strings, and brass in time using genuine
 * recorded instrument samples via InstrumentEngine (no oscillator or synthetic substitutes).
 */
import type { AudioData } from '../types';
import { clamp } from '../types';
import type { DetectedChord, PatternStep, PartVolumes, Section, StyleName } from './arranger';
import { getPattern, chordTones } from './arranger';
import { audioData } from './dsp';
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
    percussion: 0.6,
  };
  private step = 0;
  private bar = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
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

    // Smooth transition: if it's a fill, schedule return to main after 1 bar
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
        // Play ending then stop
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
    if (this.isPlaying) this.restartTimer();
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
    // Queue for next beat/bar boundary for glitch-free transitions (or apply immediately if none set yet)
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
    this.scheduleTick();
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

  private scheduleTick() {
    const stepMs = this.stepDurationSec() * 1000;
    this.timer = setInterval(() => this.tick(), stepMs);
    this.tick();
  }

  private restartTimer() {
    if (this.timer !== null) clearInterval(this.timer);
    this.scheduleTick();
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

    // Metronome click on beat using genuine recorded woodblock sample
    if (this.metronomeOn && this.step % 4 === 0) {
      this.playClick(this.step === 0);
    }

    this.step = (this.step + 1) % 16;
    if (this.step === 0) {
      this.bar++;
      // Handle intro -> main transition after 2 bars
      if (this.section.startsWith('intro') && this.bar >= 2) {
        this.section = 'mainA';
      }
    }
  }

  /**
   * Builds the authentic instrument note events for a single pattern step.
   * Shared by both live playback (`playStep`) and offline export (`renderToAudioData`)
   * so live accompaniment and rendered tracks use the exact same genuine instruments and timings.
   */
  private buildStepEvents(
    stepData: PatternStep,
    chord: DetectedChord,
    startTime: number,
  ): Array<NoteEvent & { instrumentId: string }> {
    const events: Array<NoteEvent & { instrumentId: string }> = [];
    const tones = chordTones(chord);
    const master = this.accompanimentVolume;
    if (master <= 0.001) return events;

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

    if (stepData.bass !== undefined && this.volumes.bass > 0.001) {
      const bassMidi = bassMidiForStep(chord, stepData.bass);
      events.push({
        instrumentId: 'electric-bass',
        midi: bassMidi,
        velocity: clamp(0.8 * master * this.volumes.bass, 0, 1),
        startTime,
        duration: 0.42,
      });
    }

    if (stepData.guitar && this.volumes.guitar > 0.001) {
      const velocity = clamp(0.65 * master * this.volumes.guitar, 0, 1);
      for (const idx of stepData.guitar) {
        const midi = tones.guitar[idx % tones.guitar.length];
        events.push({
          instrumentId: 'acoustic-guitar',
          midi,
          velocity,
          startTime,
          duration: 0.6,
        });
      }
    }

    if (stepData.piano && this.volumes.piano > 0.001) {
      const velocity = clamp(0.6 * master * this.volumes.piano, 0, 1);
      for (const idx of stepData.piano) {
        const midi = tones.piano[idx % tones.piano.length];
        events.push({
          instrumentId: 'grand-piano',
          midi,
          velocity,
          startTime,
          duration: 0.8,
        });
      }
    }

    if (stepData.strings && this.volumes.strings > 0.001) {
      const velocity = clamp(0.55 * master * this.volumes.strings, 0, 1);
      for (const idx of stepData.strings) {
        const midi = tones.strings[idx % tones.strings.length];
        events.push({
          instrumentId: 'string-ensemble',
          midi,
          velocity,
          startTime,
          duration: 1.2,
        });
      }
    }

    if (stepData.brass && this.volumes.brass > 0.001) {
      const velocity = clamp(0.6 * master * this.volumes.brass, 0, 1);
      for (const idx of stepData.brass) {
        const midi = tones.piano[idx % tones.piano.length];
        events.push({
          instrumentId: 'brass-section',
          midi,
          velocity,
          startTime,
          duration: 0.7,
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
   * genuine recorded instrument samples (drums, bass, guitar, piano, strings, brass)
   * and rhythm patterns as live accompaniment playback.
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
}

export const accompanimentEngine = new AccompanimentEngine();
