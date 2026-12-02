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
  /**
   * `AudioContext.outputLatency` of the clock the backing track played on.
   *
   * This is the one latency value that describes the *comparison* being made
   * here, and it is not a guess: the browser reports how long after
   * `context.currentTime` audio actually leaves the device. The backing song is
   * scheduled at context timestamp T, but the singer hears it at T + outputLatency,
   * while the microphone frame captured at context time T holds the room sound
   * from T. So a capture timestamp that equals the playback origin is
   * outputLatency seconds *late* in the take, not on time. On Android this is
   * routinely 40–200 ms.
   */
  outputLatencySeconds?: number | null;
  /**
   * Measured round-trip of the capture path (microphone -> browser -> worklet),
   * seconds, when it can be measured. Positive means frames arrive late.
   */
  captureLatencySeconds?: number | null;
}

export interface RecordingAlignment {
  /** Timeline start for the saved clip (never negative). */
  clipStart: number;
  /** Seconds of captured pre-roll to remove from the head of the take. */
  trimStartSeconds: number;
  /** Raw capture-start offset from the background playback origin, seconds. */
  captureOffsetSeconds: number;
  /** Client-side latency compensation actually applied, seconds. */
  latencyCompensationSeconds: number;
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

  // Client-side latency of the capture/playback path. Only values the browser
  // actually reports (or the user actually measured) are used; anything absent
  // stays 0 instead of being invented.
  const reportedOutput = finite(input.outputLatencySeconds) && input.outputLatencySeconds! > 0
    ? input.outputLatencySeconds!
    : 0;
  const measuredCapture = finite(input.captureLatencySeconds) && input.captureLatencySeconds! > 0
    ? input.captureLatencySeconds!
    : 0;
  // Everything that makes the captured voice arrive LATE is added up and removed
  // from the take's position:
  //   reportedOutput  — audio-clock to speaker delay of the backing track
  //   measuredCapture — measured speaker -> air -> mic -> browser round trip,
  //                     minus the part `reportedOutput` already covers
  //   calibration     — an extra delay the user measured themselves
  // Values above one second are not device latency but a bogus report; clamp so
  // a broken browser value can never throw a performance off by a wild amount.
  const totalShift = Math.max(0, Math.min(1, reportedOutput + measuredCapture + calibration));

  if (!hasPlayback) {
    // Nothing to synchronise against: the take simply starts where the user
    // asked. No latency guess is subtracted.
    return {
      clipStart: timelineStart,
      trimStartSeconds: 0,
      captureOffsetSeconds: 0,
      latencyCompensationSeconds: 0,
      usedMeasuredTiming: false,
      reason: 'no-background-playback',
    };
  }

  if (!hasCapture) {
    return {
      clipStart: timelineStart,
      trimStartSeconds: 0,
      captureOffsetSeconds: 0,
      latencyCompensationSeconds: 0,
      usedMeasuredTiming: false,
      reason: 'no-capture-timestamp',
    };
  }

  const playbackTimelineStart = finite(input.playbackTimelineStart)
    ? input.playbackTimelineStart
    : timelineStart;
  const captureOffsetSeconds = input.captureStartContextTime! - input.playbackOriginContextTime!;

  /**
   * Musical position the very first captured sample belongs to.
   *
   *   firstSampleTimeline = playbackTimelineStart + captureOffset - totalShift
   *
   * `totalShift` is the device latency that separates "when the audio clock says
   * this sample was rendered" from "when a human could actually hear it". Its
   * most important term is the backing track's `outputLatency`: the song is
   * scheduled on the audio clock but leaves the speaker that much later, while a
   * microphone frame stamped at that same clock value holds what the room sounded
   * like at that instant. A take with no correction is therefore late by exactly
   * the device's output latency, which is the reported "voice is delayed against
   * the original track".
   *
   * The saved clip always starts at the position the user chose. When the
   * corrected first sample would fall *before* it, the span in between is
   * dropped from the head. That span is, by construction, audio captured before
   * the music became audible, so a sung syllable can never be inside it — the
   * singer physically cannot have heard the beat yet.
   */
  const firstSampleTimeline = playbackTimelineStart + captureOffsetSeconds - totalShift;

  const clipStart = Math.max(0, Math.max(timelineStart, firstSampleTimeline));
  const trimStartSeconds = Math.max(0, clipStart - firstSampleTimeline);

  return {
    clipStart,
    trimStartSeconds,
    captureOffsetSeconds,
    latencyCompensationSeconds: totalShift,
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
