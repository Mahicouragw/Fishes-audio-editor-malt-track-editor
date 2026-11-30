import { describe, it, expect } from 'vitest';
import { computeRecordingAlignment, trimAudioHead } from './recordingSync';
import { audioData } from './dsp';

describe('recording timeline alignment (measured, never guessed)', () => {
  it('places the take exactly at the chosen position when nothing plays in the background', () => {
    const a = computeRecordingAlignment({ timelineStart: 12.5 });
    expect(a).toMatchObject({
      clipStart: 12.5,
      trimStartSeconds: 0,
      usedMeasuredTiming: false,
      reason: 'no-background-playback',
    });
  });

  it('places the take exactly at the chosen position when the recorder has no timestamp', () => {
    const a = computeRecordingAlignment({
      timelineStart: 3,
      captureStartContextTime: null,
      playbackOriginContextTime: 10,
    });
    expect(a.clipStart).toBe(3);
    expect(a.trimStartSeconds).toBe(0);
    expect(a.usedMeasuredTiming).toBe(false);
  });

  it('applies zero compensation when capture and playback start on the same context time', () => {
    const a = computeRecordingAlignment({
      timelineStart: 8,
      captureStartContextTime: 40,
      playbackOriginContextTime: 40,
      playbackTimelineStart: 8,
    });
    expect(a.clipStart).toBe(8);
    expect(a.trimStartSeconds).toBe(0);
    expect(a.reason).toBe('measured');
  });

  it('trims microphone pre-roll instead of starting the clip late', () => {
    // Mic was already running 0.6 s before the background reached 0:00.
    const a = computeRecordingAlignment({
      timelineStart: 0,
      captureStartContextTime: 15.0,
      playbackOriginContextTime: 15.6,
      playbackTimelineStart: 0,
    });
    expect(a.clipStart).toBe(0);
    expect(a.trimStartSeconds).toBeCloseTo(0.6, 6);
    expect(a.reason).toBe('trimmed-pre-roll');
  });

  it('trims only the pre-roll when recording starts mid-song', () => {
    const a = computeRecordingAlignment({
      timelineStart: 30,
      captureStartContextTime: 100.0,
      playbackOriginContextTime: 100.25,
      playbackTimelineStart: 30,
    });
    expect(a.clipStart).toBe(30);
    expect(a.trimStartSeconds).toBeCloseTo(0.25, 6);
  });

  it('keeps the clip at the selected position and never produces a negative start', () => {
    const a = computeRecordingAlignment({
      timelineStart: 0.2,
      captureStartContextTime: 5,
      playbackOriginContextTime: 9,
      playbackTimelineStart: 0,
    });
    expect(a.clipStart).toBeGreaterThanOrEqual(0);
    expect(a.clipStart).toBe(0.2);
    expect(a.trimStartSeconds).toBeCloseTo(4.2, 6);
  });

  it('moves the clip later by the measured amount when capture starts after playback', () => {
    const a = computeRecordingAlignment({
      timelineStart: 10,
      captureStartContextTime: 20.4,
      playbackOriginContextTime: 20.0,
      playbackTimelineStart: 10,
    });
    expect(a.clipStart).toBeCloseTo(10.4, 6);
    expect(a.trimStartSeconds).toBe(0);
  });

  it('only shifts by the explicit user calibration, and by nothing else', () => {
    const noCalibration = computeRecordingAlignment({
      timelineStart: 5,
      captureStartContextTime: 30,
      playbackOriginContextTime: 30,
      playbackTimelineStart: 5,
    });
    const calibrated = computeRecordingAlignment({
      timelineStart: 5,
      captureStartContextTime: 30,
      playbackOriginContextTime: 30,
      playbackTimelineStart: 5,
      calibrationOffsetSeconds: 0.05,
    });
    expect(noCalibration.clipStart).toBe(5);
    expect(calibrated.clipStart).toBe(5);
    expect(calibrated.trimStartSeconds).toBeCloseTo(0.05, 6);
    expect(calibrated.trimStartSeconds - noCalibration.trimStartSeconds).toBeCloseTo(0.05, 6);
  });

  it('ignores invalid / negative calibration values', () => {
    const a = computeRecordingAlignment({
      timelineStart: 2,
      captureStartContextTime: 10,
      playbackOriginContextTime: 10,
      playbackTimelineStart: 2,
      calibrationOffsetSeconds: Number.NaN,
    });
    expect(a.clipStart).toBe(2);
    expect(a.trimStartSeconds).toBe(0);
    const negative = computeRecordingAlignment({
      timelineStart: 2,
      captureStartContextTime: 10,
      playbackOriginContextTime: 10,
      playbackTimelineStart: 2,
      calibrationOffsetSeconds: -3,
    });
    expect(negative.trimStartSeconds).toBe(0);
  });
});

describe('trimAudioHead', () => {
  const source = audioData(
    [Float32Array.from({ length: 1000 }, (_, i) => i / 1000)],
    1000,
  );

  it('removes pre-roll frames and keeps the rest of the performance intact', () => {
    const trimmed = trimAudioHead(source, 0.25);
    expect(trimmed.length).toBe(750);
    expect(trimmed.channels[0][0]).toBeCloseTo(0.25, 5);
  });

  it('returns the same take for zero, negative or NaN trims', () => {
    expect(trimAudioHead(source, 0)).toBe(source);
    expect(trimAudioHead(source, -1)).toBe(source);
    expect(trimAudioHead(source, Number.NaN)).toBe(source);
  });

  it('never consumes the whole take when a timestamp is broken', () => {
    expect(trimAudioHead(source, 10)).toBe(source);
  });
});
