import type { AudioData } from '../types';
import { audioData } from './dsp';

/**
 * Timeline placement for a microphone take.
 *
 * The two things that were previously mixed together are kept apart here:
 *
 *  1. Where the take belongs on the song timeline (`clipStart`).
 *  2. How many captured frames at the head of the buffer happened before that
 *     position (`trimStartSeconds`).
 *
 * The placement is derived from two timestamps measured on the SAME
 * AudioContext clock (the capture worklet and the background playback engine
 * now share one AudioContext):
 *
 *   captureStartContextTime  — context time of the first captured PCM frame
 *   playbackOriginContextTime — context time at which the background timeline
 *                               reference (`playbackTimelineStart`) began
 *
 * `captureStart - playbackOrigin` is exactly how far into the song the first
 * captured sample sits. A negative offset means the microphone was already
 * running before the background track started; those frames are pre-roll and
 * are trimmed from the head so the vocal is not cut off, only the silence
 * before the intended start position is removed.
 *
 * No `AudioContext.baseLatency` / `outputLatency` value is used here. Output
 * latency describes when sound leaves the speakers; it is not microphone
 * capture latency. The only extra shift that can be applied is an explicit,
 * user-measured calibration value (default 0).
 */
export interface RecordingAlignmentInput {
  /** Timeline position (seconds) the user chose for the recording to start at. */
  timelineStart: number;
  /** AudioContext time of the first captured PCM frame (null when unknown). */
  captureStartContextTime?: number | null;
  /** AudioContext time at which the background timeline reference began (null when unknown). */
  playbackOriginContextTime?: number | null;
  /** Timeline position (seconds) that `playbackOriginContextTime` refers to. */
  playbackTimelineStart?: number;
  /**
   * User-measured microphone capture latency, seconds. Positive means the
   * captured signal arrives late. Default 0 (no unverified compensation).
   */
  calibrationOffsetSeconds?: number;
}

export interface RecordingAlignment {
  /** Timeline start for the saved clip (never negative). */
  clipStart: number;
  /** Seconds of captured pre-roll to remove from the head of the take. */
  trimStartSeconds: number;
  /** Raw capture-start offset from the background playback origin, seconds. */
  captureOffsetSeconds: number;
  /** True when both timestamps were available and on a shared clock. */
  usedMeasuredTiming: boolean;
  /** Short machine-readable explanation, handy for debugging/logging. */
  reason:
    | 'measured'
    | 'no-background-playback'
    | 'no-capture-timestamp'
    | 'trimmed-pre-roll';
}

const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export function computeRecordingAlignment(input: RecordingAlignmentInput): RecordingAlignment {
  const timelineStart = finite(input.timelineStart) ? Math.max(0, input.timelineStart) : 0;
  const calibration = finite(input.calibrationOffsetSeconds)
    ? Math.max(0, input.calibrationOffsetSeconds)
    : 0;

  const hasCapture = finite(input.captureStartContextTime);
  const hasPlayback = finite(input.playbackOriginContextTime);

  if (!hasPlayback) {
    // Nothing to synchronise against: the take simply starts where the user
    // asked. No latency guess is subtracted.
    return {
      clipStart: timelineStart,
      trimStartSeconds: 0,
      captureOffsetSeconds: 0,
      usedMeasuredTiming: false,
      reason: 'no-background-playback',
    };
  }

  if (!hasCapture) {
    return {
      clipStart: timelineStart,
      trimStartSeconds: 0,
      captureOffsetSeconds: 0,
      usedMeasuredTiming: false,
      reason: 'no-capture-timestamp',
    };
  }

  const playbackTimelineStart = finite(input.playbackTimelineStart)
    ? input.playbackTimelineStart
    : timelineStart;
  const captureOffsetSeconds = input.captureStartContextTime! - input.playbackOriginContextTime!;

  // Song-timeline position of the very first captured sample.
  const firstSampleTimeline = playbackTimelineStart + captureOffsetSeconds - calibration;

  // If capture was already running when the background reached the chosen
  // position, the extra head room is pre-roll: trim it and keep the clip at
  // exactly the position the user asked for. If the microphone only came up
  // after that moment, the first sample genuinely belongs later on the timeline.
  const clipStart = Math.max(0, Math.max(timelineStart, firstSampleTimeline));
  const trimStartSeconds = Math.max(0, clipStart - firstSampleTimeline);

  return {
    clipStart,
    trimStartSeconds,
    captureOffsetSeconds,
    usedMeasuredTiming: true,
    reason: trimStartSeconds > 0.0001 ? 'trimmed-pre-roll' : 'measured',
  };
}

/**
 * Removes `seconds` from the head of a take (pre-roll before the intended
 * timeline position). Returns the input untouched for zero/negative values.
 */
export function trimAudioHead(data: AudioData, seconds: number): AudioData {
  if (!Number.isFinite(seconds) || seconds <= 0) return data;
  const frames = Math.round(seconds * data.sampleRate);
  // Pathological trims (broken timestamps) must never consume the whole take.
  if (frames <= 0 || frames >= data.length) return data;
  return audioData(
    data.channels.map((channel) => channel.slice(frames)),
    data.sampleRate,
  );
}
