/**
 * Custom Rhythm — a rhythm the musician builds from one sound.
 *
 * The user picks an instrument (piano, strings, guitar or drums) and one sound
 * from it (a note of the key, or a drum pad). The rhythm then says:
 *   - how many times that sound strikes in one bar (1–10),
 *   - every how many bars it plays (every bar, every 2nd, every 4th),
 *   - how many bars the pasted rhythm lasts in total,
 *   - the tempo of THIS rhythm.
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
export const CUSTOM_RHYTHM_TEMPO_MIN = 40;
export const CUSTOM_RHYTHM_TEMPO_MAX = 220;

export interface CustomRhythmSettings {
  /** Strikes in one bar, 1..10. */
  hitsPerBar: number;
  /** Plays on every Nth bar: 1, 2 or 4. */
  everyBars: number;
  /** Total bars the rhythm lasts. */
  totalBars: number;
  /** BPM of this rhythm only. */
  tempo: number;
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

/** One bar of 4/4 at the given BPM, in seconds. */
export function customRhythmBarSeconds(tempo: number): number {
  return (60 / clampCustomTempo(tempo)) * 4;
}

/**
 * The exact strike positions, in seconds from the start of the rhythm, and
 * the total length of the rhythm. Bar `b` plays only when `b % everyBars === 0`.
 */
export function planCustomRhythm(settings: CustomRhythmSettings): { starts: number[]; barSeconds: number; totalSeconds: number } {
  const hits = clampCustomHits(settings.hitsPerBar);
  const every = Math.max(1, Math.round(settings.everyBars) || 1);
  const bars = Math.max(1, Math.round(settings.totalBars) || 1);
  const barSeconds = customRhythmBarSeconds(settings.tempo);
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
  return `${soundName}, ${times} in one bar, ${when}, ${length} long at ${clampCustomTempo(settings.tempo)} BPM`;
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
