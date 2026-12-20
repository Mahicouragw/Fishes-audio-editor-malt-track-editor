/**
 * Live auto-pitch monitoring — BandLab-style.
 *
 * The heavy DSP lives in the `realtime-auto-pitch` worklet (see
 * `realtimePitchWorklet.ts`); this class is the main-thread half:
 *
 *   - loads the worklet into the recorder's AudioContext and routes the
 *     microphone through it into the headphone monitor (very low, FIXED
 *     latency — the honest number is reported, not "zero"),
 *   - feeds the worklet's posted analysis chunks into the full
 *     `VoiceKeyAnalyzer`, so the key of the singer is detected live from
 *     their own voice (karaoke/instrumental material never enters this
 *     path),
 *   - pushes the measured key (or the player's MANUAL choice — manual
 *     always wins) and the intensity down to the worklet as smooth
 *     parameters.
 *
 * Nothing here ever guesses: until a key is honestly measured (or the
 * player sets one), the voice passes through UNTOUCHED — intensity only
 * starts shaping once there is a real target. Failures are never spoken;
 * the good news ("your voice is in E Major") is announced once per key.
 */
import { REALTIME_PITCH_SOURCE } from './realtimePitchWorklet';
import { VoiceKeyAnalyzer } from './vocalAutomation';
import { audioData } from './dsp';
import { MUSICAL_KEYS } from './automationPresets';
import type { MusicalKey, MusicalScale } from '../types';
import type { PcmRecorder } from './recorder';

export interface LiveKeyDetection {
  key: MusicalKey;
  scale: 'major' | 'minor';
  centsOffset: number;
  confidence: number;
}

export interface LivePitchOptions {
  /** Called when the singer's key is honestly measured (or re-measured). */
  onKeyDetected?: (d: LiveKeyDetection) => void;
  /** Spoken announcements — only the good news, once per key. */
  announce?: (msg: string) => void;
}

const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10];

/** Pitch classes (0-11) of a key+scale — what the worklet snaps the voice to. */
export function scalePitchClasses(key: MusicalKey, scale: MusicalScale): number[] {
  if (scale === 'chromatic') return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const root = Math.max(0, MUSICAL_KEYS.indexOf(key));
  const intervals = scale === 'minor' ? MINOR_INTERVALS : MAJOR_INTERVALS;
  return intervals.map((i) => (root + i) % 12);
}

/** Fixed pipeline delay of the worklet in samples (warmup + one block). */
export const LIVE_PITCH_LATENCY_SAMPLES = 768 + 128; // ~19 ms at 48 kHz — inside the 10-20 ms budget

export class LivePitchMonitor {
  private node: AudioWorkletNode | null = null;
  private moduleUrl: string | null = null;
  private analyzer = new VoiceKeyAnalyzer();
  private chunksSinceCheck = 0;
  private chunksSinceWindow = 0;
  private announcedKeys = new Set<string>();
  private lastDetection: { key: MusicalKey; scale: MusicalScale; centsOffset: number; confidence: number } | null = null;
  private manual = false;
  private stopped = false;

  constructor(private options: LivePitchOptions = {}) {}

  /** Route the recorder's microphone through the live auto-pitch worklet. */
  async attachRecorder(recorder: PcmRecorder): Promise<void> {
    const context = recorder.audioContext;
    if (!context) throw new Error('The microphone is not running yet.');
    this.stopped = false;
    if (!this.moduleUrl) {
      this.moduleUrl = URL.createObjectURL(
        new Blob([REALTIME_PITCH_SOURCE], { type: 'application/javascript' }),
      );
    }
    await context.audioWorklet.addModule(this.moduleUrl);
    const node = new AudioWorkletNode(context, 'realtime-auto-pitch', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.port.onmessage = (e: MessageEvent) => {
      const d = e.data as { type: string; samples?: Float32Array; sampleRate?: number };
      if (d?.type === 'analysis' && d.samples && !this.stopped) this.onAnalysis(d.samples, d.sampleRate ?? context.sampleRate);
    };
    this.node = node;
    recorder.setLivePitchNode(node);
    if (this.lastDetection) this.pushKey(this.lastDetection);
  }

  /** Detach and release the worklet; monitoring returns to the raw voice. */
  stop(): void {
    this.stopped = true;
    const node = this.node;
    this.node = null;
    if (node) {
      node.port.onmessage = null;
      try {
        node.disconnect();
      } catch {
        // already gone
      }
    }
    if (this.moduleUrl) {
      URL.revokeObjectURL(this.moduleUrl);
      this.moduleUrl = null;
    }
  }

  /** Intensity of the correction, 0-100 — 0 is exactly the dry voice. */
  setIntensity(percent: number): void {
    this.post('configure', { intensity: Math.max(0, Math.min(1, percent / 100)) });
  }

  /** How fast the correction glides to the target (ms) — the preset's feel. */
  setGlideMs(ms: number): void {
    this.post('configure', { glideMs: Math.max(5, Math.min(400, ms)) });
  }

  /** Humanize 0-100: how much of the singer's natural slow center is kept. */
  setHumanize(percent: number): void {
    this.post('configure', { humanize: Math.max(0, Math.min(1, percent / 100)) });
  }

  /** Manual override: snap to the player's chosen key, never the detected one. */
  setManualKey(key: MusicalKey, scale: MusicalScale, centsOffset = 0): void {
    this.manual = true;
    const d = { key, scale, centsOffset, confidence: 1 };
    this.lastDetection = d;
    this.pushKey(d);
  }

  /** Follow the key detected from the singer's own voice. */
  useAutoKey(): void {
    this.manual = false;
    const d = this.lastDetection;
    if (d) this.pushKey(d);
  }

  /** Honest latency of the live monitor in ms for this context. */
  latencyMs(context: { sampleRate: number }): number {
    return (LIVE_PITCH_LATENCY_SAMPLES / context.sampleRate) * 1000;
  }

  private post(type: string, value: Record<string, unknown>): void {
    this.node?.port.postMessage({ type, value });
  }

  private pushKey(d: { key: MusicalKey; scale: MusicalScale; centsOffset: number }): void {
    this.post('configure', {
      pitchClasses: scalePitchClasses(d.key, d.scale),
      centsOffset: d.centsOffset,
    });
  }

  private onAnalysis(samples: Float32Array, sampleRate: number): void {
    this.analyzer.update(audioData([samples], sampleRate));
    this.chunksSinceCheck++;
    this.chunksSinceWindow++;
    // The analyzer grows with every chunk; keep a rolling ~12 s window so a
    // long session cannot slow down, and re-detect when the singer changes.
    if (this.chunksSinceWindow > 140) {
      this.analyzer = new VoiceKeyAnalyzer();
      this.chunksSinceWindow = 0;
    }
    // About once a second, ask for the key.
    if (this.chunksSinceCheck < 12) return;
    this.chunksSinceCheck = 0;
    const result = this.analyzer.result();
    if (result.status !== 'detected' || this.manual) return;
    const detection: LiveKeyDetection = {
      key: result.key,
      scale: result.scale,
      centsOffset: result.centsOffset,
      confidence: result.confidence,
    };
    this.lastDetection = detection;
    this.pushKey(detection);
    this.options.onKeyDetected?.(detection);
    const tag = `${result.key}:${result.scale}:${result.centsOffset}`;
    if (!this.announcedKeys.has(tag)) {
      this.announcedKeys.add(tag);
      const cents = result.centsOffset ? ` ${result.centsOffset > 0 ? '+' : ''}${result.centsOffset} cents` : '';
      this.options.announce?.(
        `Live auto-pitch: your voice is in ${result.key} ${result.scale}${cents} \u2014 monitoring your natural voice, tuned live.`,
      );
    }
  }
}
