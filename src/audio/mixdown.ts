import type { AudioData, Clip, Track } from '../types';
import { cloneAudio, applyFades, applyEcho, resampleAudio, audioData, type ProgressFn } from './dsp';
import { runDspJob } from './dspRunner';
import { isRegionActive } from './vocalAutomation';
import { loadAudioData } from '../storage/assets';

export function effectivePitchSemis(track: Track): number {
  return track.pitchSemis + track.pitchFineCents / 100;
}

/**
 * Bake stereo placement into rendered audio (linear pan law: hard left keeps
 * the left channel untouched and silences the right). Baking here — inside the
 * ONE render that both live playback and export share — means the heard mix
 * and the exported file can never disagree about where a track sits.
 */
export function applyPan(data: AudioData, pan: number): AudioData {
  const p = Math.max(-1, Math.min(1, pan));
  if (Math.abs(p) < 0.001) return data;
  const leftGain = 1 - Math.max(0, p);
  const rightGain = 1 + Math.min(0, p);
  const ch = data.channels;
  const monoIn = ch.length === 1;
  const left = new Float32Array(data.length);
  const right = new Float32Array(data.length);
  const srcLeft = ch[0];
  const srcRight = monoIn ? ch[0] : ch[1];
  for (let i = 0; i < data.length; i++) {
    left[i] = srcLeft[i] * leftGain;
    right[i] = srcRight[i] * rightGain;
  }
  return audioData([left, right], data.sampleRate);
}

export function harmonyClipFactor(track: Track, clip: Clip, harmonies: { clipId?: string; muted?: boolean; gain?: number }[]): number {
  const layer = harmonies.find((h) => h.clipId === clip.id);
  if (!layer) return 1;
  return layer.muted ? 0 : (layer.gain ?? 1);
}

export interface PrepareClipOptions {
  onProgress?: ProgressFn;
  /** Test hook: override where clip/stem audio is loaded from. */
  load?: (assetId: string) => Promise<AudioData>;
  /**
   * Bake the vocal-automation chain into the buffer. Defaults to true, which is
   * what export always does.
   *
   * The player sets this to false ONLY when it is inserting the live chain for
   * the same regions (`realtimeEligibility.ts`). Baking as well would apply
   * every effect twice - double reverb and a level that climbs with each stage -
   * and would also make live parameter changes inaudible, because the baked
   * copy would keep overwriting them.
   */
  bakeAutomation?: boolean;
}

/**
 * Render one clip through its committed processing chain:
 * vocal-stem path (or honest whole-track fallback), whole-track pitch,
 * clip range effects, and fades. This is the single source of truth shared by
 * playback, previews and export, so they can never disagree.
 */
export async function prepareClipData(track: Track, clip: Clip, options: PrepareClipOptions = {}): Promise<AudioData> {
  const load = options.load ?? loadAudioData;
  const data = await load(clip.assetId);
  const v = track.vocal;
  const semis = effectivePitchSemis(track);
  let out: AudioData;
  if (v.enabled && v.status === 'ready' && v.vocalAssetId) {
    const vocal = await load(v.vocalAssetId);
    const instrumental = v.instrumentalAssetId ? await load(v.instrumentalAssetId) : null;
    const result = await runDspJob(
      {
        kind: 'voiceOnly',
        original: data,
        vocal,
        instrumental,
        options: {
          enabled: true,
          semitones: v.pitchSemis,
          preserveTempo: v.preserveTempo,
          vocalVolume: v.vocalVolume,
          mixWithAccompaniment: v.mixWithAccompaniment,
        },
      },
      options.onProgress,
    );
    if (!result.data) throw new Error('Vocal processing produced no audio');
    out = result.data;
  } else {
    out = semis !== 0
      ? (await runDspJob({ kind: 'pitch', data, semitones: semis }, options.onProgress)).data ?? cloneAudio(data)
      : cloneAudio(data);
  }
  for (const effect of clip.effects) {
    if (!effect.enabled) continue;
    const result = await runDspJob({ kind: 'range', data: out, effect }, options.onProgress);
    if (!result.data) throw new Error(`Effect ${effect.type} produced no audio`);
    out = result.data;
  }
  const activeAutomation = options.bakeAutomation === false
    ? []
    : (track.automationRegions ?? []).filter(isRegionActive);
  if (activeAutomation.length > 0) {
    const autoResult = await runDspJob(
      {
        kind: 'automation',
        data: out,
        regions: activeAutomation,
        clipStart: clip.start,
        clipSourceStart: clip.sourceStart,
      },
      options.onProgress,
    );
    if (!autoResult.data) throw new Error('Vocal automation produced no audio');
    out = autoResult.data;
  }
  // Track echo and stereo placement are baked last (before the clip fades),
  // on this shared path, so preview, playback and export all carry them.
  const delayMix = track.delayMix ?? 0;
  const delayMs = track.delayMs ?? 0;
  if (delayMix > 0.001 && delayMs >= 1) {
    out = applyEcho(out, delayMs / 1000, Math.max(0, Math.min(0.95, track.delayFeedback ?? 0.35)), Math.max(0, Math.min(1, delayMix)));
  }
  out = applyPan(out, track.pan ?? 0);
  return applyFades(out, clip.fadeIn, clip.fadeOut);
}

export interface MixEntry {
  data: AudioData;
  /** Timeline position in seconds. */
  start: number;
  gain: number;
}

/** Mix pre-rendered clip data into one output at the requested rate/layout. */
export function mixEntries(entries: MixEntry[], sampleRate: number, channels: 1 | 2, onProgress?: ProgressFn): AudioData {
  let end = 0;
  for (const entry of entries) end = Math.max(end, entry.start + entry.data.length / entry.data.sampleRate);
  const length = Math.max(0, Math.ceil(end * sampleRate));
  const mix = Array.from({ length: channels }, () => new Float32Array(length));
  entries.forEach((entry, index) => {
    if (index % 4 === 0 && onProgress) onProgress(index / Math.max(1, entries.length), 'Mixing tracks');
    const resampled = resampleAudio(entry.data, sampleRate);
    const offset = Math.max(0, Math.round(entry.start * sampleRate));
    for (let c = 0; c < channels; c++) {
      const source = resampled.channels[Math.min(c, resampled.channels.length - 1)];
      const target = mix[c];
      const count = Math.min(source.length, target.length - offset);
      for (let i = 0; i < count; i++) target[offset + i] += source[i] * entry.gain;
    }
  });
  return audioData(mix, sampleRate);
}
