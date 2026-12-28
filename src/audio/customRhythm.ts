/**
 * Custom Rhythm — a rhythm the musician builds from one sound.
 *
 * The user picks an instrument (piano, strings, guitar or drums) and one sound
 * from it (a note of the key, or a drum pad). The rhythm then says:
 *   - how many times that sound strikes in one bar (1–10),
 *   - every how many bars it plays (every bar, every 2nd, every 4th),
 *   - how many bars the pasted rhythm lasts in total,
 *   - the tempo of THIS rhythm,
 *   - the time signature: beats per bar and the beat unit (4 = quarter, 8 = eighth).
 *     The tempo is always quarter-note BPM, so 4/4 is exactly one bar of four
 *     quarter notes and 5/8 is five eighth notes, half a quarter note each.
 *
 * Timing is exact: a strike's position is `bar * barSeconds + i * spacing`,
 * computed by multiplication from the bar index, never by adding up earlier
 * positions. No random offsets, no snapping, no drift across long loops.
 * The rhythm's tempo only shapes this clip. It never changes the song tempo
 * or any other track.
 */
import type { AudioData } from '../types';
import { applyEdgeFades } from './arrangeCards';
import { instrumentEngine } from './instrumentEngine';

export const CUSTOM_RHYTHM_HITS_MIN = 1;
export const CUSTOM_RHYTHM_HITS_MAX = 10;
export const CUSTOM_RHYTHM_HITS_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
/** "Every how many bars" the rhythm plays. */
export const CUSTOM_RHYTHM_EVERY_OPTIONS = [1, 2, 4] as const;
/** How many bars the pasted rhythm lasts in total. */
export const CUSTOM_RHYTHM_BARS_OPTIONS = [1, 2, 3, 4, 6, 8, 12, 16] as const;
/** Beats per bar of the time signature: 2/4 up to 12/8. */
export const CUSTOM_RHYTHM_BEATS_MIN = 2;
export const CUSTOM_RHYTHM_BEATS_MAX = 12;
export const CUSTOM_RHYTHM_BEATS_OPTIONS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
/** The beat unit of the time signature: quarter (4) or eighth (8). */
export const CUSTOM_RHYTHM_UNIT_OPTIONS = [4, 8] as const;
export const CUSTOM_RHYTHM_TEMPO_MIN = 40;
export const CUSTOM_RHYTHM_TEMPO_MAX = 220;

export interface CustomRhythmSettings {
  /** Strikes in one bar, 1..10. */
  hitsPerBar: number;
  /** Plays on every Nth bar: 1, 2 or 4. */
  everyBars: number;
  /** Total bars the rhythm lasts. */
  totalBars: number;
  /** BPM of this rhythm only (quarter-note beats per minute). */
  tempo: number;
  /** Beats per bar of the time signature. Defaults to 4. */
  beatsPerBar?: number;
  /** Beat unit of the time signature: 4 (quarter) or 8 (eighth). Defaults to 4. */
  beatUnit?: 4 | 8;
}

/** Clamps beats per bar to 2–12, as a whole number. */
export function clampCustomBeats(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 4;
  return Math.max(CUSTOM_RHYTHM_BEATS_MIN, Math.min(CUSTOM_RHYTHM_BEATS_MAX, Math.round(value)));
}

/** Only 4 (quarter) and 8 (eighth) are beat units; anything else is quarter. */
export function clampCustomUnit(value: number | undefined): 4 | 8 {
  return value === 8 ? 8 : 4;
}

/** Clamps a value into the allowed hits-per-bar range, as a whole number. */
export function clampCustomHits(value: number): number {
  if (!Number.isFinite(value)) return CUSTOM_RHYTHM_HITS_MIN;
  return Math.max(CUSTOM_RHYTHM_HITS_MIN, Math.min(CUSTOM_RHYTHM_HITS_MAX, Math.round(value)));
}

/** Clamps a BPM into the allowed tempo range. */
export function clampCustomTempo(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(CUSTOM_RHYTHM_TEMPO_MIN, Math.min(CUSTOM_RHYTHM_TEMPO_MAX, Math.round(value)));
}

/**
 * One bar in seconds at the given quarter-note BPM. The bar is `beats` beats of
 * `4 / unit` quarter notes each, so 4/4 gives four quarter notes exactly as
 * before. Multiplication only, so the value is exact for every bar.
 */
export function customRhythmBarSeconds(tempo: number, beats = 4, unit: 4 | 8 = 4): number {
  return (60 / clampCustomTempo(tempo)) * clampCustomBeats(beats) * (4 / clampCustomUnit(unit));
}

/** Seconds between two strikes of one bar: the bar split evenly by the hits. */
export function customRhythmSpacingSeconds(settings: CustomRhythmSettings): number {
  return customRhythmBarSeconds(settings.tempo, settings.beatsPerBar, settings.beatUnit) / clampCustomHits(settings.hitsPerBar);
}

/**
 * The exact strike positions, in seconds from the start of the rhythm, and
 * the total length of the rhythm. Bar `b` plays only when `b % everyBars === 0`.
 */
export function planCustomRhythm(settings: CustomRhythmSettings): { starts: number[]; barSeconds: number; totalSeconds: number } {
  const hits = clampCustomHits(settings.hitsPerBar);
  const every = Math.max(1, Math.round(settings.everyBars) || 1);
  const bars = Math.max(1, Math.round(settings.totalBars) || 1);
  const barSeconds = customRhythmBarSeconds(settings.tempo, settings.beatsPerBar, settings.beatUnit);
  const spacing = barSeconds / hits;
  const starts: number[] = [];
  for (let bar = 0; bar < bars; bar++) {
    if (bar % every !== 0) continue;
    for (let i = 0; i < hits; i++) {
      starts.push(bar * barSeconds + i * spacing);
    }
  }
  return { starts, barSeconds, totalSeconds: bars * barSeconds };
}

/**
 * Lays one rendered strike at every planned position of the rhythm. The clip
 * is exactly `totalBars` long, plus the strike's own ring-out at the end.
 */
export function renderCustomRhythm(hit: AudioData, settings: CustomRhythmSettings, sampleRate = 44100): AudioData {
  const plan = planCustomRhythm(settings);
  const hitDuration = hit.length / hit.sampleRate;
  const total = plan.totalSeconds + hitDuration;
  const length = Math.max(1, Math.ceil(total * sampleRate));
  const channels = [new Float32Array(length), new Float32Array(length)];
  for (const start of plan.starts) {
    const offset = Math.round(start * sampleRate);
    for (let c = 0; c < 2; c++) {
      const src = hit.channels[Math.min(c, hit.channels.length - 1)];
      for (let i = 0; i < src.length && offset + i < length; i++) {
        channels[c][offset + i] += src[i];
      }
    }
  }
  return applyEdgeFades({ channels, sampleRate, length }, 0.01);
}

/** Describes a rhythm in plain words for the announcements and labels. */
export function describeCustomRhythm(soundName: string, settings: CustomRhythmSettings): string {
  const hits = clampCustomHits(settings.hitsPerBar);
  const every = Math.max(1, Math.round(settings.everyBars) || 1);
  const bars = Math.max(1, Math.round(settings.totalBars) || 1);
  const times = hits === 1 ? 'once' : `${hits} times`;
  const when = every === 1 ? 'every bar' : `every ${every} bars`;
  const length = bars === 1 ? '1 bar' : `${bars} bars`;
  // 4/4 is the default and is not spoken, so existing rhythms read as before.
  const beats = clampCustomBeats(settings.beatsPerBar);
  const unit = clampCustomUnit(settings.beatUnit);
  const signature = beats === 4 && unit === 4 ? '' : `, in ${beats}/${unit} time`;
  return `${soundName}${signature}, ${times} in one bar, ${when}, ${length} long at ${clampCustomTempo(settings.tempo)} BPM`;
}

/**
 * One pitched strike of a custom rhythm: the chosen note on piano, strings or
 * guitar, sized to the spacing between strikes so the strokes stay separate.
 */
export async function renderCustomPitchedStrike(
  soloInstrumentId: string,
  midi: number,
  strikeSeconds: number,
  sampleRate = 44100,
): Promise<AudioData> {
  const sustain = Math.max(0.12, strikeSeconds * 0.9);
  const tail = 0.35;
  const rendered = await instrumentEngine.renderToAudioData(
    [{ midi, velocity: 0.9, startTime: 0, duration: sustain }],
    soloInstrumentId,
    sustain + tail,
    sampleRate,
  );
  return applyEdgeFades(rendered, tail);
}
