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
import { noteOffset, type HumanizeContext } from './humanize';
import { clamp } from '../types';
import type { DetectedChord, PatternStep, PartVolumes, Section, StyleName } from './arranger';
import { getPattern, chordTones, DEFAULT_VOLUMES } from './arranger';
import { barSeconds, DEFAULT_METER, fitPatternToSteps, meterById, stepSeconds, type Meter } from './arranger/meter';
import { audioData } from './dsp';
import { TABLA_BOL_MIDI } from './instruments';
import { instrumentEngine, type InstrumentEngine, type NoteEvent } from './instrumentEngine';
import { buildSongEvents, songDurationSeconds, type SongId, type SongNoteEvent } from './songs';
import { playVoiceIntro, type VoiceIntroPlayback } from './voiceIntro';

/** Sustained accompaniment parts that are released together on a harmony change. */
const CHORD_PARTS = ['strings', 'piano', 'guitar', 'bells', 'brass'] as const;

export interface RecordedChordEvent {
  time: number;
  chord: DetectedChord | null;
  section: Section;
  /** Built-in style id, or `custom:<id>` for a user-authored style. */
  style: string;
}


/**
 * The instruments each style family actually plays.
 *
 * Styles shared one fixed palette before (always the same grand piano,
 * electric bass, steel guitar and string section), which is why a rock style and
 * a Bollywood style sounded like the same band playing different rhythms. The
 * palette also drives preloading, so the first chord of a new style is not
 * silent while its samples download.
 */
export interface StyleVoice {
  piano: string;
  guitar: string;
  bass: string;
  strings: string;
  drums: string;
  /**
   * The brass/synth swell. Optional: every style that does not name one keeps
   * `brass-section`, which is what the brass part has always played.
   */
  brass?: string;
  /**
   * Where the brass is voiced. 'piano' (the default) keeps every existing
   * style exactly as it was, doubling the piano's octave. 'section' drops it
   * to its own lower band so it answers under the strings and voice instead of
   * thickening the middle. Opt-in, so no existing style changes.
   */
  brassVoicing?: 'piano' | 'section';
  /**
   * The lead instrument. Optional: a style that does not name one keeps
   * `solo-violin`, and a style with no `lead` steps in its pattern never
   * plays it at all, so every existing style is unchanged.
   */
  lead?: string;
}

/** The brass instrument the brass part plays when a style does not name its own. */
const DEFAULT_BRASS = 'brass-section';

export const DEFAULT_VOICE: StyleVoice = {
  piano: 'grand-piano',
  guitar: 'acoustic-guitar',
  bass: 'electric-bass',
  strings: 'string-ensemble',
  drums: 'acoustic-kit',
  lead: 'solo-violin',
};

export const STYLE_VOICES: Partial<Record<string, Partial<StyleVoice>>> = {
  // The styles that write a lead line name the instrument that sings it. A
  // style with no `lead` step never reaches this, so nothing existing changes.
  'cinematic-romance': { lead: 'solo-violin' },
  'guitar-anthem': { lead: 'electric-guitar' },
  'dance-dappu': { lead: 'saxophone' },
  'dj-bigroom': { lead: 'synthesizer' },
  // Song beats — the drum voice matches the instrument the song uses.
  'song-taara-velisindi': { drums: 'acoustic-kit', guitar: 'acoustic-guitar', bass: 'fingerstyle-bass', piano: 'bright-piano' },
  'song-seetha-kalamlo': { drums: 'acoustic-kit', piano: 'soft-piano', strings: 'warm-strings', bass: 'acoustic-bass' },
  'song-yesu-raaju': { drums: 'dj-kit', guitar: 'clean-electric-guitar', bass: 'pick-bass', piano: 'studio-piano' },
  'song-so-good': { drums: 'acoustic-kit', piano: 'studio-piano', strings: 'warm-strings', bass: 'fingerstyle-bass' },
  'na-tin-tin': { drums: 'acoustic-kit', bass: 'fingerstyle-bass' },
  worship: { piano: 'soft-piano', guitar: 'acoustic-guitar', strings: 'warm-strings', bass: 'fingerstyle-bass' },
  'slow-worship': { piano: 'soft-piano', strings: 'warm-strings', bass: 'fingerstyle-bass' },
  'contemporary-worship': { piano: 'studio-piano', guitar: 'clean-electric-guitar', strings: 'warm-strings', drums: 'acoustic-kit' },
  'piano-ballad': { piano: 'concert-piano', strings: 'warm-strings', bass: 'acoustic-bass' },
  ballad: { piano: 'concert-piano', strings: 'string-quartet', bass: 'acoustic-bass' },
  classical: { piano: 'concert-piano', strings: 'string-quartet', guitar: 'nylon-guitar' },
  cinematic: { piano: 'concert-piano', strings: 'epic-orchestra', drums: 'acoustic-kit', guitar: 'acoustic-guitar' },
  ambient: { piano: 'tine-piano', strings: 'epic-orchestra', guitar: 'clean-electric-guitar' },
  gospel: { piano: 'bright-piano', bass: 'pick-bass', drums: 'acoustic-kit' },
  pop: { piano: 'bright-piano', guitar: 'clean-electric-guitar', bass: 'pick-bass' },
  rock: { piano: 'bright-piano', guitar: 'overdrive-guitar', bass: 'pick-bass' },
  'rock-anthem': { piano: 'bright-piano', guitar: 'overdrive-guitar', bass: 'pick-bass', strings: 'ostinato-strings', drums: 'acoustic-kit' },
  'soft-rock': { piano: 'upright-piano', guitar: 'clean-electric-guitar', bass: 'fingerstyle-bass' },
  country: { piano: 'upright-piano', guitar: 'steel-guitar', bass: 'fingerstyle-bass' },
  acoustic: { piano: 'soft-piano', guitar: 'nylon-guitar', bass: 'acoustic-bass' },
  jazz: { piano: 'jazz-guitar', guitar: 'jazz-guitar', bass: 'acoustic-bass', drums: 'jazz-kit', strings: 'string-quartet' },
  'jazz-waltz': { piano: 'upright-piano', guitar: 'jazz-guitar', bass: 'acoustic-bass', drums: 'jazz-kit', strings: 'string-quartet' },
  funk: { piano: 'tine-piano', guitar: 'muted-guitar', bass: 'slap-bass', drums: 'acoustic-kit' },
  edm: { piano: 'digital-stage-piano', guitar: 'clean-electric-guitar', bass: 'synth-bass', strings: 'epic-orchestra', drums: 'dj-kit' },
  'hip-hop': { piano: 'tine-piano', guitar: 'muted-guitar', bass: 'synth-bass', strings: 'cinematic-strings', drums: 'house-kit' },
  bollywood: { piano: 'bright-piano', guitar: 'acoustic-guitar', strings: 'orchestral-strings', bass: 'fingerstyle-bass', drums: 'dholak' },
  'indian-classical': { piano: 'harmonium', strings: 'string-quartet', bass: 'tanpura', drums: 'tabla' },
  'indian-keherwa': { piano: 'harmonium', strings: 'string-quartet', bass: 'tanpura', drums: 'tabla' },
  'indian-jhaptal': { piano: 'harmonium', strings: 'string-quartet', bass: 'tanpura', drums: 'tabla' },
  'indian-rupak': { piano: 'harmonium', strings: 'string-quartet', bass: 'tanpura', drums: 'tabla' },
  'indian-dadra': { piano: 'harmonium', strings: 'string-quartet', bass: 'tanpura', drums: 'tabla' },
  'indian-kaherva-fast': { piano: 'harmonium', strings: 'string-quartet', bass: 'tanpura', drums: 'tabla' },
  'indian-tilwada': { piano: 'harmonium', strings: 'string-quartet', bass: 'tanpura', drums: 'tabla' },
  christmas: { piano: 'grand-piano', strings: 'warm-strings', guitar: 'acoustic-guitar', drums: 'acoustic-kit' },
  // Telugu church palette: harmonium and strings under a dholak band, the
  // bhajan's harmonium/tabla/tanpura, and a brighter youth-band setup.
  'telugu-worship': { piano: 'soft-piano', strings: 'warm-strings', bass: 'fingerstyle-bass', drums: 'acoustic-kit' },
  'telugu-dholak': { piano: 'harmonium', strings: 'orchestral-strings', bass: 'fingerstyle-bass', drums: 'dholak' },
  'telugu-tabla': { piano: 'harmonium', strings: 'string-quartet', bass: 'tanpura', drums: 'tabla' },
  'telugu-pop': { piano: 'bright-piano', guitar: 'clean-electric-guitar', bass: 'pick-bass', drums: 'acoustic-kit', strings: 'warm-strings' },
  // The grand anthem is a bigger band than the rest of the Telugu family: the
  // kit and tabla carry the groove, the guitar strums clean and warm, and the
  // strings sit wide under a real brass section rather than a synth pad.
  'telugu-grand-anthem': { piano: 'studio-piano', guitar: 'acoustic-guitar', bass: 'pick-bass', drums: 'acoustic-kit', strings: 'orchestral-strings', brass: 'brass-section', brassVoicing: 'section' },
  'english-worship': { piano: 'studio-piano', guitar: 'clean-electric-guitar', strings: 'cinematic-strings', bass: 'pick-bass', drums: 'acoustic-kit' },
  'cinematic-worship': { piano: 'concert-piano', strings: 'epic-orchestra', bass: 'double-bass', drums: 'acoustic-kit' },
  // Strings-led: each uses a different string section so they are audibly
  // distinct even before the rhythm is considered.
  'strings-quartet': { piano: 'concert-piano', strings: 'string-quartet', bass: 'cello', guitar: 'nylon-guitar' },
  'strings-soaring': { piano: 'concert-piano', strings: 'orchestral-strings', bass: 'double-bass' },
  'strings-pizzicato': { piano: 'upright-piano', strings: 'pizzicato-strings', bass: 'acoustic-bass' },
  // DJ/club: house and techno share the club kit family but not the harmony.
  'dj-house': { piano: 'digital-stage-piano', strings: 'warm-strings', bass: 'synth-bass', drums: 'house-kit' },
  'dj-techno': { piano: 'synthesizer', strings: 'synth-pad', bass: 'synth-bass', drums: 'dj-kit' },
  'dj-trap': { piano: 'tine-piano', strings: 'synth-pad', bass: 'synth-bass', drums: 'electronic-kit' },
  'dj-lofi': { piano: 'tine-piano', strings: 'warm-strings', bass: 'acoustic-bass', drums: 'electronic-kit' },
  // Cinematic: epic is brass-and-timpani; suspense is low strings only.
  'cinematic-epic': { piano: 'concert-piano', strings: 'epic-orchestra', bass: 'double-bass', drums: 'acoustic-kit' },
  'cinematic-suspense': { piano: 'grand-piano', strings: 'cinematic-strings', bass: 'double-bass' },
  // Telugu Christmas song families: the celebration band is bright pop with a
  // synth sparkle on the lead, the festive burst is a dholak band with steel
  // guitar, the nativity carol is soft nylon and warm strings, the winter
  // lights carol is celesta-soft with no kit, and the testimony song is
  // piano-led worship.
  'telugu-christmas-star': { piano: 'bright-piano', guitar: 'clean-electric-guitar', bass: 'pick-bass', strings: 'warm-strings', drums: 'acoustic-kit', lead: 'synthesizer' },
  'telugu-christmas-sandadi': { piano: 'bright-piano', guitar: 'steel-guitar', bass: 'pick-bass', strings: 'orchestral-strings', drums: 'dholak' },
  'telugu-christmas-nativity': { piano: 'soft-piano', guitar: 'nylon-guitar', bass: 'fingerstyle-bass', strings: 'warm-strings', drums: 'acoustic-kit' },
  'christmas-lights': { piano: 'tine-piano', guitar: 'nylon-guitar', bass: 'acoustic-bass', strings: 'cinematic-strings' },
  'christmas-testimony': { piano: 'studio-piano', guitar: 'clean-electric-guitar', bass: 'fingerstyle-bass', strings: 'cinematic-strings', drums: 'acoustic-kit' },
};

const DRUM_PART_MAP: Record<string, { instrumentId: string; midi: number }> = {
  kick: { instrumentId: 'kick', midi: 36 },
  snare: { instrumentId: 'snare', midi: 38 },
  hihat: { instrumentId: 'hihat', midi: 42 },
  crash: { instrumentId: 'cymbals', midi: 49 },
  ride: { instrumentId: 'cymbals', midi: 51 },
  // Mid tom. `instrumentId` must be a real instrument - a drum kit, not the
  // drum-pad id `tom-mid` - because the tom is selected by its note number on
  // the kit (47 is the standard GM mid tom), the same way kick and snare are.
  tom: { instrumentId: 'acoustic-kit', midi: 47 },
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
  private swing = 0;

  private isPlaying = false;
  private currentChord: DetectedChord | null = null;
  private pendingChord: DetectedChord | null = null;
  private style: string = 'worship';
  private section: Section = 'mainA';
  private nextSection: Section | null = null;
  private tempo = 80;
  private volumes: PartVolumes = { ...DEFAULT_VOLUMES };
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
  // Song playback (e.g. Jingle Bells). A song replaces the style pattern on the
  // same step clock; it is not a separate engine or timeline.
  private song: SongId | null = null;
  private songEvents: SongNoteEvent[] = [];
  private songEventIndex = 0;

  /**
   * When set, the engine plays this progression by itself, one chord per bar,
   * instead of waiting for a chord from the player.
   *
   * This is the "just play a note and the song is already there" mode: a player
   * who only knows five keys can still hear a full Telugu accompaniment, and
   * pressing a key simply tells the engine which chord to start from.
   */
  private autoProgression: DetectedChord[] | null = null;
  private autoProgressionSource: string | null = null;
  private autoProgressionIndex = 0;
  /** Last chord the player pressed, even while the progression is driving. */
  private lastPlayerChord: DetectedChord | null = null;

  // Recorded timeline for offline rendering
  private recordedEvents: RecordedChordEvent[] = [];

  /**
   * When true, picking a song plays the recorded voice first and the
   * arrangement comes in underneath it. Off by default so nothing changes for
   * anyone who does not want it.
   */
  private voiceIntroEnabled = false;
  private voiceIntroPlayback: VoiceIntroPlayback | null = null;
  private voiceIntroAbort: (() => void) | null = null;
  private startTime = 0;

  constructor(engine: InstrumentEngine = instrumentEngine) {
    this.engine = engine;
  }

  setErrorHandler(handler: ((error: Error) => void) | null) {
    this.onError = handler;
  }

  /**
   * Turns the recorded voice intro on or off. It only applies to songs — a
   * style pattern has no spoken opening to lead with.
   */
  setVoiceIntroEnabled(enabled: boolean) {
    this.voiceIntroEnabled = enabled;
    if (!enabled) this.cancelVoiceIntro();
  }

  isVoiceIntroEnabled(): boolean {
    return this.voiceIntroEnabled;
  }

  private cancelVoiceIntro() {
    this.voiceIntroPlayback?.stop();
    this.voiceIntroPlayback = null;
    this.voiceIntroAbort?.();
    this.voiceIntroAbort = null;
  }

  /** Accepts a built-in style id or a `custom:<id>` style the user built. */
  setStyle(style: string) {
    this.style = style;
  }

  /** Selects a song arrangement, or `null` for the style patterns. */
  setSong(song: SongId | null) {
    // Idempotent: a UI effect may re-assert the same selection mid-performance.
    if (this.song === song) return;
    this.song = song;
    this.songEvents = song ? buildSongEvents(song, this.tempo) : [];
    this.songEventIndex = 0;
  }

  getSongId(): SongId | null {
    return this.song;
  }

  /** Note events of the active song (empty when no song is selected). */
  getSongEvents(): SongNoteEvent[] {
    return this.songEvents;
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
    } else if (this.song) {
      // Re-lay the song on the new tempo grid before it starts.
      this.songEvents = buildSongEvents(this.song, this.tempo);
      this.songEventIndex = 0;
    }
  }

  /** Current part volumes, for callers that need to isolate a part and restore. */
  getVolumes(): PartVolumes {
    return { ...this.volumes };
  }

  /** Current tempo in BPM. */
  getTempo(): number {
    return this.tempo;
  }

  /** Current style id. */
  getStyle(): string {
    return this.style;
  }

  /** Current section. */
  getSection(): Section {
    return this.section;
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

  /**
   * Swing amount, 0 (straight) to 1 (maximum shuffle).
   *
   * Swing delays every second sixteenth so pairs land long-short instead of
   * evenly. It is applied to the START time of a step, not to the step's
   * length, so the bar stays exactly the same length: a swing setting can
   * never make the band drift, and switching it off leaves everything on the
   * grid again.
   *
   * At 0.5 the off-beat lands two thirds of the way through the pair, which is
   * where a real swing eighth sits. 1.0 pushes it to the last moment.
   */
  setSwing(amount: number) {
    const clamped = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0;
    this.swing = clamped;
  }

  getSwing(): number {
    return this.swing;
  }

  /**
   * Offset in seconds to add to a step's nominal start.
   *
   * Only the odd (off-beat) sixteenths move; even ones stay exactly on the
   * grid, which is what keeps the downbeat and the backbeat where the drummer
   * expects them.
   */
  private swingOffsetSec(step: number, stepSec: number): number {
    if (this.swing <= 0 || step % 2 === 0) return 0;
    // Half a sixteenth is the maximum a pair can rotate before the notes would
    // swap order, so the delay is scaled inside that half.
    return (stepSec / 2) * this.swing;
  }

  /** The instruments this style plays. */
  private voice(): StyleVoice {
    return { ...DEFAULT_VOICE, ...(STYLE_VOICES[this.style] ?? {}) };
  }

  private preloadChordSamples(chord: DetectedChord): void {
    const tones = chordTones(chord);
    const voice = this.voice();
    // Every style warms the exact samples it is about to play. Previously only
    // two styles preloaded anything, so the first bar of any other style was
    // silent (or its first chord arrived late) while the samples downloaded.
    if (this.usesTabla()) {
      void this.engine.preloadNotes('tabla', Object.values(TABLA_BOL_MIDI)).catch(() => undefined);
      void this.engine.preloadNotes('tanpura', tones.tanpura).catch(() => undefined);
    }
    if (this.style === 'christmas') {
      // Christmas preset: bells, sleigh bells, soft shaker and warm strings.
      void this.engine.preloadNotes('tubular-bells', tones.piano.map((m) => clamp(m + 12, 48, 96))).catch(() => undefined);
      void this.engine.preloadNotes('sleigh-bells', [60, 61]).catch(() => undefined);
      void this.engine.preloadNotes('shaker', [60, 61]).catch(() => undefined);
    }
    // The RHYTHM was never warmed, for any style. A drum kit's first hits — the
    // dholak especially, and the kick under the very first downbeat — arrived
    // after the samples had downloaded, which is the "first bar is late" delay.
    // Warm every stroke the current pattern actually plays.
    if (this.volumes.drums > 0.001) {
      const strokes = new Set<string>();
      for (const step of getPattern(this.style, this.section)) {
        for (const part of step.drums ?? []) strokes.add(part);
      }
      for (const part of strokes) {
        const mapped = DRUM_PART_MAP[part];
        if (mapped) void this.engine.preloadNotes(mapped.instrumentId, [mapped.midi]).catch(() => undefined);
      }
    }
    if (this.volumes.piano > 0.001) {
      void this.engine.preloadNotes(voice.piano, tones.piano).catch(() => undefined);
    }
    if (this.volumes.strings > 0.001) {
      void this.engine.preloadNotes(voice.strings, tones.strings).catch(() => undefined);
    }
    if (this.volumes.guitar > 0.001) {
      void this.engine.preloadNotes(voice.guitar, tones.guitar).catch(() => undefined);
    }
    if (this.volumes.bass > 0.001) {
      void this.engine.preloadNotes(voice.bass, [tones.bass]).catch(() => undefined);
    }
  }

  /** True when the style's rhythm is carried by tabla bols. */
  private usesTabla(): boolean {
    return getPattern(this.style, this.section).some((step) => (step.tabla ?? []).length > 0);
  }

  setChord(incoming: DetectedChord | null) {
    if (!incoming) return;
    let chord: DetectedChord = incoming;
    if (this.autoProgression) {
      // The progression is already playing. A key press picks where in the
      // progression to be, so five keys are enough to steer a whole song —
      // it never overwrites the progression with a single held chord.
      const index = this.autoProgression.findIndex(
        (c) => c.root === chord.root && c.type === chord.type,
      );
      if (index >= 0) {
        this.autoProgressionIndex = index;
        this.pendingChord = this.autoProgression[index];
      }
      this.lastPlayerChord = chord;
      return;
    }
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

  /**
   * Walks a chord progression by itself, one chord per bar, starting at the
   * chord the player last pressed (or the first one).
   *
   * Pass null to go back to following the player's left hand.
   *
   * `source` remembers WHO set the loop (a progression id like "I-V-vi-IV" or
   * "mode:<id>"), so the picker can show the truth after the studio is closed
   * and reopened instead of claiming "off" while an old loop is still armed.
   */
  setAutoProgression(chords: DetectedChord[] | null, source: string | null = null) {
    this.autoProgression = chords && chords.length > 0 ? chords : null;
    this.autoProgressionSource = this.autoProgression ? source : null;
    this.autoProgressionIndex = 0;
    if (this.autoProgression) {
      // The first chord is used immediately so there is no silent first bar.
      this.currentChord = this.autoProgression[0];
      this.pendingChord = null;
    }
  }

  /** Who armed the current auto-progression (a progression id or `mode:<id>`), or null. */
  getAutoProgressionSource(): string | null {
    return this.autoProgressionSource;
  }

  /** The chord the auto-progression is on, for the UI to show. */
  getAutoProgressionChord(): DetectedChord | null {
    if (!this.autoProgression) return null;
    return this.autoProgression[this.autoProgressionIndex % this.autoProgression.length];
  }

  start() {
    if (this.isPlaying) return;
    // A song can carry the recorded voice in front of it. The arrangement waits
    // for the voice rather than starting underneath a cold open, and stopping
    // the transport part-way through the voice cancels the whole start — one
    // Stop press, not a delayed second start.
    if (this.song && this.voiceIntroEnabled) {
      this.beginWithVoiceIntro();
      return;
    }
    this.beginArrangement();
  }

  /** Runs the recorded voice, then hands over to the arrangement. */
  private beginWithVoiceIntro() {
    let cancelled = false;
    this.voiceIntroAbort = () => {
      cancelled = true;
    };
    void playVoiceIntro()
      .then((playback) => {
        if (cancelled) {
          playback.stop();
          return;
        }
        this.voiceIntroPlayback = playback;
        this.isPlaying = true;
        // Warm the first chord while the voice is still playing, so the first
        // bar is never late — the samples are already decoded when it starts.
        if (this.currentChord) this.preloadChordSamples(this.currentChord);
        void playback.finished.then(() => {
          this.voiceIntroPlayback = null;
          // Only hand over if Stop was not pressed during the voice.
          if (this.voiceIntroAbort === null) return;
          this.voiceIntroAbort = null;
          this.beginArrangement();
        });
      })
      .catch((error: unknown) => {
        // The voice is an extra, never a blocker: if it cannot load, the song
        // still plays from bar 0.
        this.voiceIntroPlayback = null;
        this.voiceIntroAbort = null;
        this.onError?.(error instanceof Error ? error : new Error(String(error)));
        if (!cancelled) this.beginArrangement();
      });
  }

  /** Starts the step clock for a song or style pattern. */
  private beginArrangement() {
    this.isPlaying = true;
    this.step = 0;
    this.bar = 0;
    this.startTime = performance.now();
    // A song always starts at its own bar 0, i.e. timeline 0.
    this.songEvents = this.song ? buildSongEvents(this.song, this.tempo) : [];
    this.songEventIndex = 0;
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
    this.cancelVoiceIntro();
    this.songEventIndex = 0;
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

  /**
   * The metre in force.
   *
   * Before this existed the engine was 4/4 by construction: sixteen steps a bar,
   * a step was 60/tempo/4 seconds, and the "Time Signature" control in the
   * studio changed a label and nothing else. Now the bar length, the step count
   * and the accent positions all come from here.
   */
  private meter: Meter = DEFAULT_METER;

  /** Sets the metre by id ('4/4', '5/8', '3+2/8'). Unknown ids fall back to 4/4. */
  setMeter(id: string) {
    this.meter = meterById(id);
  }

  getMeter(): Meter {
    return this.meter;
  }

  /** Steps in one bar of the current metre. */
  private stepsPerBar(): number {
    return this.meter.steps;
  }

  /**
   * The pattern for a section, laid onto a bar of the current metre.
   *
   * A built-in style carries a bar's worth of steps for ITS metre. Under a
   * different metre the bar is a different length, so the pattern is stretched
   * across it proportionally rather than being truncated. That matters when a
   * player takes a 5/8 style and switches the signature to 4/4: the groove is
   * kept, and the odd accent moves, instead of the last two steps disappearing.
   */
  private patternFor(section: Section): PatternStep[] {
    const pattern = getPattern(this.style, section);
    if (pattern.length === this.stepsPerBar()) return pattern;
    // Length mismatch in EITHER direction. A 16-step 4/4 pattern squeezed into
    // a 10-step 5/8 bar, and a 10-step 5/8 pattern played under a 16-step 4/4
    // bar, both go through here — the first would lose its last six steps, the
    // second would leave six dead steps at the end of every bar.
    return fitPatternToSteps(pattern, this.stepsPerBar());
  }

  private stepDurationSec(): number {
    return stepSeconds(this.meter, this.tempo);
  }

  private barDurationMs(): number {
    return barSeconds(this.meter, this.tempo) * 1000;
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

  private advanceStep() {
    this.step = (this.step + 1) % this.stepsPerBar();
    if (this.step === 0) {
      this.bar++;
      if (this.section.startsWith('intro') && this.bar >= 2) {
        this.section = 'mainA';
      }
      // Auto-progression: the next chord lands on the bar line, so the harmony
      // changes exactly where the player expects it to.
      if (this.autoProgression) {
        this.autoProgressionIndex = (this.autoProgressionIndex + 1) % this.autoProgression.length;
        this.pendingChord = this.autoProgression[this.autoProgressionIndex];
      }
    }
  }

  /**
   * Plays the note events of the selected song for the current step window.
   * Events are consumed in order, so a slow timer tick can never repeat a note.
   */
  private tickSong() {
    if (!this.song) return;
    const stepSec = this.stepDurationSec();
    const stepIndex = this.bar * this.stepsPerBar() + this.step;
    const totalSteps = Math.ceil(songDurationSeconds(this.song, this.tempo) / stepSec);
    if (stepIndex >= totalSteps) {
      this.stop();
      return;
    }
    const windowEnd = (stepIndex + 1) * stepSec;
    while (this.songEventIndex < this.songEvents.length) {
      const ev = this.songEvents[this.songEventIndex];
      if (ev.startTime >= windowEnd - 1e-6) break;
      this.songEventIndex++;
      // Skip notes whose window was missed during a long stall instead of
      // firing a burst of stale notes.
      if (ev.startTime < stepIndex * stepSec - stepSec) continue;
      this.engine
        .playNote(ev.midi, ev.velocity, ev.instrumentId, {
          channel: 'accompaniment',
          duration: ev.duration,
          releaseSec: ev.releaseSec,
          group: ev.group,
        })
        .catch((err) => {
          this.onError?.(err instanceof Error ? err : new Error(String(err)));
        });
    }
  }

  private tick() {
    if (!this.isPlaying) return;
    if (this.song) {
      this.tickSong();
      if (this.metronomeOn && this.step % 4 === 0) this.playClick(this.step === 0);
      if (this.isPlaying) this.advanceStep();
      return;
    }
    if (this.pendingChord && (this.step === 0 || this.step % 4 === 0)) {
      this.currentChord = this.pendingChord;
      this.pendingChord = null;
      // The harmony is changing: release the sustained parts of the chord that
      // was sounding. Each fades through its own instrument release, so the old
      // chord does not keep holding under the new one — and does not stop dead.
      for (const part of CHORD_PARTS) {
        this.engine.releaseGroup(`chord-${part}`, 'accompaniment');
      }
      // The drone is released too: its notes are re-plucked against the new
      // chord's tonic rather than left ringing against the new harmony.
      this.engine.releaseGroup('tanpura-drone', 'accompaniment');
    }

    if (this.currentChord) {
      const pattern = this.patternFor(this.section);
      const stepData = pattern[this.step];
      if (stepData) this.playStep(stepData, this.currentChord);
    }

    if (this.metronomeOn && this.step % 4 === 0) {
      this.playClick(this.step === 0);
    }

    this.advanceStep();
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
    /**
     * Absolute step in the song. Only used to derive human timing, so the same
     * bar always humanizes identically. Callers that do not pass it (tests,
     * one-off previews) get the un-humanized grid.
     */
    stepIndex = 0,
  ): Array<NoteEvent & { instrumentId: string }> {
    const events: Array<NoteEvent & { instrumentId: string }> = [];
    const tones = chordTones(chord);
    // Sustained voices are grouped by PART, not by chord. A part re-struck in
    // the next bar replaces its own previous chord instead of layering on it,
    // and moving to a new harmony releases every part at once (see `tick`).
    const groupFor = (part: string) => `chord-${part}`;
    const master = this.accompanimentVolume;
    const stepSec = this.stepDurationSec();
    if (master <= 0.001) return events;
    const voice = this.voice();
    /**
     * Start time for note `i` of `count` in `part`.
     *
     * This is where a grid becomes a performance: chords roll across their
     * strings, and every struck part gets a few milliseconds of slack against
     * the same shared clock. Bounded and deterministic - see `humanize.ts`.
     */
    const when = (part: string, i: number, count: number) =>
      startTime + noteOffset(part, i, count, { part, stepIndex } as HumanizeContext);
    /**
     * One id for this whole struck step.
     *
     * Every note of one chord shares it, so the notes ring together instead of
     * releasing each other, while the NEXT strike of that part (a different
     * step) still replaces this chord. Derived from the step, so it is stable
     * across a seek and across an export.
     */
    const chordToken = stepIndex;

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
      // A tanpura is a drone: it is meant to ring across the chord change, but
      // NOT to overlap itself. Each note now holds just under two bars and every
      // note of the same drone re-plucks into the same small group, replacing
      // the one before. The old version held a full bar with no way to stop a
      // looped voice, so a chord change left the previous drone ringing under
      // the new chord forever.
      const tanpuraDuration = Math.min(Math.max(stepSec * 15, 2.2), 6);
      for (const idx of stepData.tanpura) {
        const midi = tones.tanpura[idx % tones.tanpura.length];
        events.push({
          instrumentId: 'tanpura',
          midi,
          velocity,
          startTime,
          duration: tanpuraDuration,
          releaseSec: 0.6,
          // Notes sharing a group replace each other, so a drone cannot stack.
          group: 'tanpura-drone',
        });
      }
    }

    if (stepData.bass !== undefined && this.volumes.bass > 0.001) {
      const bassMidi = bassMidiForStep(chord, stepData.bass);
      const bassDuration = Math.max(stepSec * (stepData.bassHoldSteps ?? 4), 0.55);
      events.push({
        instrumentId: voice.bass,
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
      // Lowest string first: the roll only sounds like a strum if the notes are
      // struck in pitch order, whatever order the pattern lists them in.
      const guitarMidis = stepData.guitar
        .map((idx) => tones.guitar[idx % tones.guitar.length])
        .sort((a, b) => a - b);
      guitarMidis.forEach((midi, i) => {
        events.push({
          instrumentId: voice.guitar,
          midi,
          velocity,
          startTime: when('guitar', i, guitarMidis.length),
          chordToken,
          duration: guitarDuration,
          releaseSec: 0.18,
          group: groupFor('guitar'),
        });
      });
    }

    if (stepData.piano && this.volumes.piano > 0.001) {
      const velocity = clamp(0.62 * master * this.volumes.piano, 0, 1);
      // Full sustained musical chord duration (never a brief premature "tong" cutoff!)
      const pianoDuration = Math.max(stepSec * (stepData.pianoHoldSteps ?? 8), 1.15);
      // A rolled chord, low to high: a real hand cannot put four keys down
      // together, and the tiny spread is most of what makes a comp sound played.
      const pianoMidis = stepData.piano
        .map((idx) => tones.piano[idx % tones.piano.length])
        .sort((a, b) => a - b);
      pianoMidis.forEach((midi, i) => {
        events.push({
          instrumentId: voice.piano,
          midi,
          velocity,
          startTime: when('piano', i, pianoMidis.length),
          chordToken,
          duration: pianoDuration,
          releaseSec: 0.24,
          group: groupFor('piano'),
        });
      });
    }

    if (stepData.strings && this.volumes.strings > 0.001) {
      const velocity = clamp(0.55 * master * this.volumes.strings, 0, 1);
      const stringsDuration = Math.max(stepSec * (stepData.stringsHoldSteps ?? 12), 2.0);
      // The Christmas preset uses the warm legato string ensemble; every other
      // style keeps its existing orchestral string section.
      const stringsInstrument = voice.strings;
      // A section bows almost together, so this roll is the shortest of the
      // three - just enough that the chord is not a single stacked attack.
      // `stringsHigh` puts the section an octave up for a peak phrase. The
      // pattern asks for it; everything else keeps the middle register.
      const stringBed = stepData.stringsHigh ? tones.highStrings : tones.strings;
      const stringsMidis = stepData.strings
        .map((idx) => stringBed[idx % stringBed.length])
        .sort((a, b) => a - b);
      stringsMidis.forEach((midi, i) => {
        events.push({
          instrumentId: stringsInstrument,
          midi,
          velocity,
          startTime: when('strings', i, stringsMidis.length),
          chordToken,
          duration: stringsDuration,
          releaseSec: 0.35,
          group: groupFor('strings'),
        });
      });
    }

    if (stepData.bells && this.volumes.bells > 0.001) {
      const velocity = clamp(0.7 * master * this.volumes.bells, 0, 1);
      const bellDuration = Math.max(stepSec * (stepData.bellsHoldSteps ?? 8), 1.2);
      for (const idx of stepData.bells) {
        // Bells sit an octave above the piano voicing: bright, but never shrill.
        const midi = clamp(tones.piano[idx % tones.piano.length] + 12, 60, 96);
        events.push({
          instrumentId: 'tubular-bells',
          midi,
          velocity,
          startTime,
          duration: bellDuration,
          releaseSec: 0.32,
          group: groupFor('bells'),
        });
      }
    }

    if (stepData.sleighBells && this.volumes.sleighBells > 0.001) {
      events.push({
        instrumentId: 'sleigh-bells',
        midi: 60,
        velocity: clamp(0.75 * master * this.volumes.sleighBells, 0, 1),
        startTime,
      });
    }

    if (stepData.shaker && this.volumes.shaker > 0.001) {
      events.push({
        instrumentId: 'shaker',
        midi: 60,
        velocity: clamp(0.5 * master * this.volumes.shaker, 0, 1),
        startTime,
      });
    }

    if (stepData.brass && this.volumes.brass > 0.001) {
      const velocity = clamp(0.6 * master * this.volumes.brass, 0, 1);
      const brassDuration = Math.max(stepSec * (stepData.brassHoldSteps ?? 6), 1.0);
      // Styles that opt in voice brass in its own lower band; every other
      // style keeps the historic piano-octave doubling untouched.
      const brassTones = voice.brassVoicing === 'section' ? tones.brass : tones.piano;
      for (const idx of stepData.brass) {
        const midi = brassTones[idx % brassTones.length];
        events.push({
          instrumentId: voice.brass ?? DEFAULT_BRASS,
          midi,
          velocity,
          startTime,
          duration: brassDuration,
          releaseSec: 0.2,
          group: groupFor('brass'),
        });
      }
    }

    if (stepData.lead && this.volumes.lead > 0.001) {
      const velocity = clamp(0.78 * master * this.volumes.lead, 0, 1);
      const leadDuration = Math.max(stepSec * (stepData.leadHoldSteps ?? 2), 0.3);
      /*
       * The lead sings the chord, not a tune.
       *
       * The index picks a chord tone from the TOP voicing, so the line rises
       * and falls as the harmony moves and can never sound a note the chord
       * does not contain. Written as a pattern of indices, it is a shape any
       * player can put over any song - which is also why it is not a quotation
       * of an existing melody, and the anti-copy rule holds here as everywhere.
       */
      const leadTones = stepData.leadHigh ? tones.highStrings : tones.strings;
      stepData.lead.forEach((idx, i) => {
        const midi = clamp(leadTones[idx % leadTones.length] + 12, 60, 96);
        events.push({
          instrumentId: voice.lead ?? 'solo-violin',
          midi,
          velocity,
          // A two-note step reads as a turn: the second note lands on the
          // beat's second half rather than doubling the first.
          startTime: startTime + (stepData.lead!.length > 1 ? (i * stepSec) / stepData.lead!.length : 0),
          duration: stepData.lead!.length > 1 ? leadDuration / stepData.lead!.length : leadDuration,
          releaseSec: 0.18,
          // Its own group: a new lead note replaces the last instead of
          // layering, which is what a monophonic lead instrument does.
          group: 'lead-line',
        });
      });
    }

    return events;
  }

  private playStep(stepData: PatternStep, chord: DetectedChord) {
    // Built against a zero start so each event's `startTime` is already the
    // offset from this step, then anchored to the audio clock below.
    const stepIndex = this.bar * this.stepsPerBar() + this.step;
    const events = this.buildStepEvents(stepData, chord, 0, stepIndex);
    const stepSec = this.stepDurationSec();
    // Swing delays the off-beat sixteenths. The schedule anchor absorbs it, so
    // the notes still fire with the same small human roll on top.
    const anchorSec = this.audioClockNow() + this.swingOffsetSec(stepIndex, stepSec);
    for (const ev of events) {
      // `startTime` used to be discarded here, so every note of a chord fired
      // in the same tick and the roll was only audible in an export. Schedule
      // it instead, so what you hear is what you get.
      //
      // ALWAYS scheduled, even at offset 0: the previous `> 0` check meant a
      // note sitting exactly on the beat ignored the anchor entirely, so it
      // skipped the swing along with it.
      const startAt = anchorSec + Math.min(ev.startTime, stepSec);
      this.engine
        .playNote(ev.midi, ev.velocity, ev.instrumentId, {
          channel: 'accompaniment',
          duration: ev.duration,
          releaseSec: ev.releaseSec,
          group: ev.group,
          chordToken: ev.chordToken,
          startAt,
        })
        .catch((err) => {
          this.onError?.(err instanceof Error ? err : new Error(String(err)));
        });
    }
  }

  /**
   * Current position on the audio clock, in seconds.
   *
   * Scheduling must be relative to the AudioContext clock, not the wall clock:
   * `performance.now()` and the audio hardware drift apart, and a note scheduled
   * against the wrong one lands early or late.
   */
  private audioClockNow(): number {
    try {
      return this.engine.getCurrentTime();
    } catch {
      // A stubbed or not-yet-unlocked engine has no clock; scheduling at 0 is
      // the same as playing immediately.
      return 0;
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
    chords: Array<{ time: number; chord: DetectedChord; section?: Section; style?: string }>,
    sampleRate = 44100,
  ): Promise<AudioData> {
    const safeDuration = Math.max(0, Number.isFinite(totalDuration) ? totalDuration : 0);
    if (safeDuration === 0) {
      return audioData([new Float32Array(0), new Float32Array(0)], sampleRate);
    }

    // A selected song is the performance: render exactly the notes that play live.
    if (this.song) {
      const events = this.songEvents.length ? this.songEvents : buildSongEvents(this.song, this.tempo);
      return this.engine.renderEventsToAudioData(events, safeDuration, sampleRate);
    }

    if (chords.length === 0) {
      const len = Math.ceil(safeDuration * sampleRate);
      return audioData([new Float32Array(len), new Float32Array(len)], sampleRate);
    }

    const sortedChords = [...chords].sort((a, b) => a.time - b.time);
    const stepSec = this.stepDurationSec();
    const totalSteps = Math.ceil(safeDuration / stepSec);
    const events: Array<NoteEvent & { instrumentId: string }> = [];

    let chordCursor = 0;
    let activeChord: DetectedChord | null = sortedChords[0].time <= 0 ? sortedChords[0].chord : null;
    let activeStyle: string = sortedChords[0].style ?? this.style;
    let activeSection: Section = sortedChords[0].section ?? this.section;

    for (let s = 0; s < totalSteps; s++) {
      // Same swing math as live playback: the export must be the performance.
      const t = s * stepSec + this.swingOffsetSec(s, stepSec);
      if (t >= safeDuration) break;

      while (chordCursor < sortedChords.length && sortedChords[chordCursor].time <= t + 1e-6) {
        activeChord = sortedChords[chordCursor].chord;
        if (sortedChords[chordCursor].style) activeStyle = sortedChords[chordCursor].style!;
        if (sortedChords[chordCursor].section) activeSection = sortedChords[chordCursor].section!;
        chordCursor++;
      }

      if (!activeChord) continue;

      // Same bar length as live playback, or an odd-metre song would export at
      // a different tempo than it was heard at.
      const stepInBar = s % this.stepsPerBar();
      const barIndex = Math.floor(s / this.stepsPerBar());
      const effectiveSection: Section =
        activeSection.startsWith('intro') && barIndex >= 2 ? 'mainA' : activeSection;

      // The export walks its own style timeline, so it cannot call patternFor()
      // (that reads this.style). Same rule, applied to the active style.
      const rawPattern = getPattern(activeStyle, effectiveSection);
      const pattern = rawPattern.length === this.stepsPerBar()
        ? rawPattern
        : fitPatternToSteps(rawPattern as PatternStep[], this.stepsPerBar());
      const stepData = pattern[stepInBar];
      if (!stepData) continue;

      // Pass the absolute step so the export humanizes exactly as playback
      // does: same bar, same offsets, note for note.
      events.push(...this.buildStepEvents(stepData, activeChord, t, s));
    }

    return this.engine.renderEventsToAudioData(events, safeDuration, sampleRate);
  }
}

export const accompanimentEngine = new AccompanimentEngine();
