import { describe, it, expect } from 'vitest';
import { audioData } from './dsp';
import { detectVoiceScaleLikeArrange, VOICE_SCALE_SECONDS } from './songDetect';
import { AUTO_APPLY_PRESET_ID, AUTO_PITCH_PRESETS, autoPitchPresetPatch } from './automationPresets';
import { drumKitOptions, padsForKitId } from './drumPads';
import { getInstrument } from './instruments';
import { MOVE_STEP_OPTIONS, spokenStep } from '../components/Timeline';
import { formatDb } from '../components/VoiceEqPanel';

const SR = 22050;

/** Sustained sine tones, one chord, for `seconds`. */
function chord(midis: number[], seconds: number): ReturnType<typeof audioData> {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (const m of midis) {
    const f = 440 * Math.pow(2, (m - 69) / 12);
    for (let i = 0; i < n; i++) out[i] += Math.sin((2 * Math.PI * f * i) / SR) * (0.3 / midis.length);
  }
  return audioData([out], SR);
}

describe('voice scale — the Arrange-Mode detector on the singer only', () => {
  it('measures the key of a singer who sings in C major', () => {
    // C E G, then F A C, then G B D, then C E G — a I–IV–V–I in C major.
    const parts = [
      chord([60, 64, 67], 2),
      chord([65, 69, 72], 2),
      chord([67, 71, 74], 2),
      chord([60, 64, 67], 2),
    ];
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Float32Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p.channels[0], at);
      at += p.length;
    }
    const estimate = detectVoiceScaleLikeArrange([audioData([out], SR)]);
    expect(estimate).not.toBeNull();
    expect(estimate!.key).toBe('C');
    expect(estimate!.scale).toBe('major');
  });

  it('is honest: silence gives no key rather than a guess', () => {
    const silent = audioData([new Float32Array(SR * 3)], SR);
    expect(detectVoiceScaleLikeArrange([silent])).toBeNull();
    expect(detectVoiceScaleLikeArrange([])).toBeNull();
  });

  it('listens to at most the first 30 seconds of the singer', () => {
    expect(VOICE_SCALE_SECONDS).toBe(30);
  });
});

describe('auto-apply preset — the values the user tested', () => {
  it('uses full correction at speed 0 with formants kept', () => {
    expect(AUTO_APPLY_PRESET_ID).toBe('natural-warm');
    expect(AUTO_PITCH_PRESETS['natural-warm'].strength).toBe(100);
    expect(AUTO_PITCH_PRESETS['natural-warm'].speed).toBe(0);
    const patch = autoPitchPresetPatch();
    expect(patch.strength).toBe(100);
    expect(patch.speed).toBe(0);
    expect(patch.preserveFormants).toBe(true);
    expect(patch.humanize).toBeGreaterThan(50);
  });
});

describe('move-by-time presets', () => {
  it('offers exactly the requested steps, in order', () => {
    expect(MOVE_STEP_OPTIONS.map((o) => o.seconds)).toEqual([
      0.001, 0.005, 0.05, 0.1, 0.5, 1, 3, 5, 10, 30, 300, 1800, 3600,
    ]);
    expect(MOVE_STEP_OPTIONS.map((o) => o.label)).toEqual([
      '1 ms', '5 ms', '50 ms', '100 ms', '500 ms', '1 s', '3 s', '5 s', '10 s', '30 s', '5 min', '30 min', '60 min',
    ]);
  });

  it('speaks each step naturally', () => {
    expect(spokenStep(0.001)).toBe('1 millisecond');
    expect(spokenStep(0.5)).toBe('500 milliseconds');
    expect(spokenStep(1)).toBe('1 second');
    expect(spokenStep(300)).toBe('5 minutes');
    expect(spokenStep(3600)).toBe('60 minutes');
  });
});

describe('drum kits — dappu, Latin and manjira', () => {
  it('offers the new kits and the manjira kit', () => {
    const ids = drumKitOptions().map((k) => k.id);
    expect(ids).toEqual(expect.arrayContaining(['dappu', 'latin', 'manjira']));
  });

  it.each(['dappu', 'latin', 'manjira'])('%s has its own sounds and every sound resolves to a sample', (kitId) => {
    const kit = getInstrument(kitId);
    expect(kit).toBeTruthy();
    const pads = padsForKitId(kitId);
    expect(pads.length).toBeGreaterThanOrEqual(8);
    const map = kit!.drumMap!;
    for (const pad of pads) {
      expect(map[pad.midi], `${kitId} pad ${pad.id}`).toBeTruthy();
    }
    expect(new Set(pads.map((p) => p.id)).size).toBe(pads.length);
  });

  it('dappu is described honestly as a hybrid voicing', () => {
    const kit = getInstrument('dappu')!;
    expect(kit.licensedSource).toMatch(/hybrid voicing/);
  });
});

describe('voice EQ readout', () => {
  it('speaks decibels with a sign and no chatter', () => {
    expect(formatDb(0)).toBe('0 dB');
    expect(formatDb(3)).toBe('+3 dB');
    expect(formatDb(-6)).toBe('−6 dB');
    expect(formatDb(2.5)).toBe('+2.5 dB');
  });
});
