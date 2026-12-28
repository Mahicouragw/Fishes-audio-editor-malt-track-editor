import { describe, expect, it, vi } from 'vitest';
import {
  BackgroundPlaybackMonitor,
  collectAudibleBackgroundClips,
  DEFAULT_RECORDING_DUCK_LEVEL,
} from './backgroundMonitor';
import { PlaybackEngine } from './engine';
import { audioData } from './dsp';
import { defaultExportSettings, defaultVocalState, type Project } from '../types';

function makeMockAudioContext() {
  const createBuffer = (channels: number, length: number, sampleRate: number): AudioBuffer => {
    const chs = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (c: number) => chs[c],
      copyToChannel: (src: Float32Array, c: number) => chs[c].set(src),
    } as unknown as AudioBuffer;
  };

  return {
    state: 'running' as AudioContextState,
    currentTime: 0,
    sampleRate: 44100,
    destination: {} as AudioNode,
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer,
    createGain: vi.fn(() => ({
      gain: { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
      connect: vi.fn(), disconnect: vi.fn(),
    })),
    createBufferSource: vi.fn(() => ({
      buffer: null,
      onended: null,
      start: vi.fn(),
      stop: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
  } as unknown as AudioContext;
}

function makeMultitrackProject(): Project {
  return {
    id: 'proj-1',
    title: 'Test Song',
    createdAt: 1,
    updatedAt: 1,
    tracks: [
      {
        id: 't-vocal-1',
        name: 'Lead Vocal',
        volume: 0.92,
        muted: false,
        solo: false,
        pitchSemis: 0,
        pitchFineCents: 0,
        vocal: defaultVocalState(),
        clips: [
          { id: 'c1', assetId: 'a1', name: 'Lead Take', start: 0, sourceStart: 0, duration: 2.0, gain: 1, fadeIn: 0, fadeOut: 0, effects: [] },
        ],
      },
      {
        id: 't-piano',
        name: 'Grand Piano Track',
        volume: 0.78,
        muted: false,
        solo: false,
        pitchSemis: 0,
        pitchFineCents: 0,
        vocal: defaultVocalState(),
        clips: [
          { id: 'c2', assetId: 'a2', name: 'Piano Take', start: 0, sourceStart: 0, duration: 3.0, gain: 0.9, fadeIn: 0, fadeOut: 0, effects: [] },
        ],
      },
      {
        id: 't-muted',
        name: 'Muted Scratch',
        volume: 1.0,
        muted: true,
        solo: false,
        pitchSemis: 0,
        pitchFineCents: 0,
        vocal: defaultVocalState(),
        clips: [
          { id: 'c3', assetId: 'a3', name: 'Muted Clip', start: 0, sourceStart: 0, duration: 2.0, gain: 1, fadeIn: 0, fadeOut: 0, effects: [] },
        ],
      },
      {
        id: 't-new-voice',
        name: 'Voice 2 (empty)',
        volume: 1.0,
        muted: false,
        solo: false,
        pitchSemis: 0,
        pitchFineCents: 0,
        vocal: defaultVocalState(),
        clips: [],
      },
    ],
    harmonies: [],
    selection: null,
    selectedTrackId: 't-new-voice',
    selectedClipId: null,
    zoom: 1,
    recordings: [],
    media: [],
    exportSettings: defaultExportSettings(),
  };
}

describe('BackgroundPlaybackMonitor (auto background playback + 38% ducking + non-destructive volume preservation)', () => {
  it('defaults recording ducking level inside 35–40% (38%) and collects only audible non-excluded clips', () => {
    expect(DEFAULT_RECORDING_DUCK_LEVEL).toBeGreaterThanOrEqual(0.35);
    expect(DEFAULT_RECORDING_DUCK_LEVEL).toBeLessThanOrEqual(0.4);

    const project = makeMultitrackProject();
    const audible = collectAudibleBackgroundClips(project);
    expect(audible.map((a) => a.track.id)).toEqual(['t-vocal-1', 't-piano']);

    const excludingVocal = collectAudibleBackgroundClips(project, 't-vocal-1');
    expect(excludingVocal.map((a) => a.track.id)).toEqual(['t-piano']);
  });

  it('plays existing tracks in sync at ducked 38% level, supports live volume adjustments, and NEVER mutates original track volumes', async () => {
    const project = makeMultitrackProject();
    const mockCtx = makeMockAudioContext();
    const fakeEngine = new PlaybackEngine(() => mockCtx);
    const setVolumeSpy = vi.spyOn(fakeEngine, 'setVolume');
    const playSpy = vi.spyOn(fakeEngine, 'playAt');
    const stopSpy = vi.spyOn(fakeEngine, 'stop');

    const monitor = new BackgroundPlaybackMonitor({
      contextFactory: () => mockCtx,
      engineFactory: () => fakeEngine,
      prepareClip: async (_track, clip) => audioData([new Float32Array(Math.round(clip.duration * 44100)).fill(0.2)], 44100),
    });

    const result = await monitor.start(project, { startAt: 0.5 });
    expect(result.started).toBe(true);
    expect(result.trackCount).toBe(2);
    expect(result.clipCount).toBe(2);
    expect(result.duration).toBeCloseTo(3.0, 2);
    expect(result.appliedMonitorGain).toBe(DEFAULT_RECORDING_DUCK_LEVEL);
    expect(monitor.isActive()).toBe(true);

    // Monitor applied 38% ducking exclusively on the monitor playback engine
    expect(setVolumeSpy).toHaveBeenCalledWith(DEFAULT_RECORDING_DUCK_LEVEL);
    // Synced playback starts at the exact recording startAt offset (0.5s) with
    // no explicit timestamp, so the engine schedules it on its own clock.
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(playSpy.mock.calls[0][1]).toBe(0.5);
    expect(playSpy.mock.calls[0][4]).toBeUndefined();

    // Live adjustment of monitor volume during recording updates monitor bus only
    monitor.setMonitorLevel(0.6);
    expect(monitor.getMonitorLevel()).toBeCloseTo(0.6, 5);
    expect(setVolumeSpy).toHaveBeenLastCalledWith(0.6);

    // Stop recording -> stops background monitor cleanly
    monitor.stop();
    expect(stopSpy).toHaveBeenCalled();
    expect(monitor.isActive()).toBe(false);

    // CRITICAL: Every original track's volume in the project was NEVER mutated during or after recording!
    expect(project.tracks[0].volume).toBe(0.92);
    expect(project.tracks[1].volume).toBe(0.78);
    expect(project.tracks[2].volume).toBe(1.0);
    expect(project.tracks[3].volume).toBe(1.0);
    expect(result.originalTrackVolumes).toEqual({
      't-vocal-1': 0.92,
      't-piano': 0.78,
      't-muted': 1.0,
      't-new-voice': 1.0,
    });

    await monitor.dispose();
  });
});

describe('preview/export audio-focus guard (ducking callbacks disabled)', () => {
  const makeRunning = async () => {
    const project = makeMultitrackProject();
    const mockCtx = makeMockAudioContext();
    const fakeEngine = new PlaybackEngine(() => mockCtx);
    const monitor = new BackgroundPlaybackMonitor({
      contextFactory: () => mockCtx,
      engineFactory: () => fakeEngine,
      prepareClip: async (_track, clip) => audioData([new Float32Array(Math.round(clip.duration * 44100)).fill(0.2)], 44100),
    });
    await monitor.start(project, { startAt: 0.5 });
    return { monitor, fakeEngine };
  };

  it('defers a ducking resume while suspended and runs it on release', async () => {
    const { monitor, fakeEngine } = await makeRunning();
    const resumeSpy = vi.spyOn(fakeEngine, 'resume');
    monitor.pause();
    expect(fakeEngine.isPaused()).toBe(true);

    const release = BackgroundPlaybackMonitor.suspendAutoDucking();
    expect(BackgroundPlaybackMonitor.isAutoDuckingSuspended()).toBe(true);
    await monitor.resume();
    expect(resumeSpy).not.toHaveBeenCalled(); // nothing plays under a preview/export

    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(resumeSpy).toHaveBeenCalled(); // deferred resume ran exactly then
    expect(BackgroundPlaybackMonitor.isAutoDuckingSuspended()).toBe(false);
    monitor.stop();
  });

  it('a newer pause during suspension cancels the deferred resume', async () => {
    const { monitor, fakeEngine } = await makeRunning();
    const resumeSpy = vi.spyOn(fakeEngine, 'resume');
    monitor.pause();
    const release = BackgroundPlaybackMonitor.suspendAutoDucking();
    await monitor.resume(); // deferred
    monitor.pause(); // superseded
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(resumeSpy).not.toHaveBeenCalled();
    monitor.stop();
  });

  it('nested suspends keep the guard until the last release', async () => {
    const r1 = BackgroundPlaybackMonitor.suspendAutoDucking();
    const r2 = BackgroundPlaybackMonitor.suspendAutoDucking();
    r1();
    expect(BackgroundPlaybackMonitor.isAutoDuckingSuspended()).toBe(true);
    r2();
    expect(BackgroundPlaybackMonitor.isAutoDuckingSuspended()).toBe(false);
  });
});
