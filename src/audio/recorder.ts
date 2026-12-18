import type { AudioData } from '../types';
import { audioData } from './dsp';
import { encodeWavBlob } from './wav';
import { ensurePcmWorklet } from './worklet';
import { PcmFrameAssembler } from './pcmAssembler';

export interface StartRecordingOptions {
  deviceId?: string;
  countInSeconds?: number;
  monitoring?: boolean;
  onCountIn?: (remaining: number) => void;
  /**
   * Optional AudioContext shared with background monitoring. When supplied,
   * capture timestamps and background playback live on the same clock, which
   * is what makes sample-accurate timeline placement possible. The recorder
   * will not close a context it does not own.
   */
  context?: AudioContext;
  /**
   * Register the capture graph but leave capture *inactive* until `begin()`.
   *
   * This is how a recording is started: the microphone graph and the worklet
   * are fully built first (getUserMedia + worklet module load can take
   * hundreds of milliseconds), then capture and backing playback are armed
   * together at one AudioContext timestamp. Frames captured before that
   * timestamp can never exist, so a slow device cannot silently shift the take.
   */
  deferCapture?: boolean;
}

export interface RecordedResult {
  data: AudioData;
  blob: Blob;
  duration: number;
  /**
   * Diagnostic only: the browser's reported output latency
   * (`baseLatency + inputLatency`). It is NOT used to place the take on the
   * timeline — see `captureStartContextTime`.
   */
  latencySeconds: number;
  /**
   * AudioContext time of the first captured PCM frame. Together with the
   * background playback origin this gives the exact timeline offset of the
   * take, without guessing latency.
   */
  captureStartContextTime?: number | null;
}

interface RecorderNode {
  disconnect(): void;
}

/**
 * Captures raw microphone PCM with AudioWorklet (ScriptProcessor fallback).
 * Recording is driven by a user gesture; getUserMedia is never called before start().
 */
export class PcmRecorder {
  private context: AudioContext | null = null;
  private ownsContext = true;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private monitor: GainNode | null = null;
  private livePitchNode: AudioWorkletNode | null = null;
  private node: RecorderNode | null = null;
  private sink: GainNode | null = null;
  private assembler: PcmFrameAssembler | null = null;
  private active = false;
  private stopped = false;
  private latencySeconds = 0;
  private countInTimer: ReturnType<typeof setInterval> | null = null;
  /** Offline capture measurement (see measureCaptureLatency). */
  private measurementPath: 'worklet' | 'script' | null = null;
  private measurementChunks: Float32Array[] = [];
  private measurementStartTime: number | null = null;
  private measurementActive = false;
  private measurementResolve: ((delay: number | null) => void) | null = null;

  static async listInputDevices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === 'audioinput');
  }

  static get supported(): boolean {
    return Boolean((navigator.mediaDevices as unknown as { getUserMedia?: unknown })?.getUserMedia && (globalThis as unknown as { AudioContext?: unknown }).AudioContext);
  }

  async start(options: StartRecordingOptions = {}): Promise<void> {
    if (!PcmRecorder.supported) throw new Error('Microphone recording is not supported in this browser.');
    if (this.context) throw new Error('A recording is already in progress.');
    const constraints: MediaStreamConstraints = {
      audio: {
        deviceId: options.deviceId ? { exact: options.deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      const name = (error as DOMException)?.name;
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw new Error('Microphone permission was denied. Allow microphone access in your browser settings and try again.');
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        throw new Error('No microphone was found. Connect an input device and try again.');
      }
      throw new Error(`Could not start microphone: ${(error as Error).message || name || 'unknown error'}`);
    }
    this.stream = stream;
    const context = options.context ?? new AudioContext();
    this.context = context;
    this.ownsContext = !options.context;
    await context.resume();
    // Diagnostic only — never subtracted from the timeline position.
    this.latencySeconds = (context.baseLatency ?? 0) + ((context as AudioContext & { inputLatency?: number }).inputLatency ?? 0);
    const source = context.createMediaStreamSource(stream);
    this.source = source;
    const requestedChannels = Math.max(1, stream.getAudioTracks()[0]?.getSettings().channelCount ?? 1);
    const assembler = new PcmFrameAssembler(context.sampleRate);
    this.assembler = assembler;
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    this.analyser = analyser;
    source.connect(analyser);
    const monitor = context.createGain();
    monitor.gain.value = options.monitoring ? 0.55 : 0;
    this.monitor = monitor;
    source.connect(monitor);
    monitor.connect(context.destination);

    const sink = context.createGain();
    sink.gain.value = 0;
    sink.connect(context.destination);
    this.sink = sink;

    const collect = (channels: Float32Array[], time: number) => {
      if (this.stopped) return;
      if (this.measurementActive) {
        this.measurementChunks.push(channels[0]?.slice() ?? new Float32Array(0));
        // The calibration click is not part of the performance: its frames are
        // held separately and never enter the take, even if arming overlapped.
        return;
      }
      if (!this.active) return;
      assembler.push(time, channels);
    };

    try {
      await ensurePcmWorklet(context);
      const worklet = new AudioWorkletNode(context, 'pcm-recorder', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: Math.min(2, requestedChannels),
        channelCountMode: 'explicit',
      });
      worklet.port.onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'pcm') {
          collect(
            (event.data.channels as Float32Array[]) ?? [],
            typeof event.data.time === 'number' ? event.data.time : context.currentTime,
          );
        }
      };
      source.connect(worklet);
      worklet.connect(sink);
      this.node = worklet;
      this.measurementPath = 'worklet';
    } catch {
      // Deprecated but still available in some WebView browsers.
      const bufferSize = 4096;
      const processor = context.createScriptProcessor(bufferSize, Math.min(2, requestedChannels), Math.min(2, requestedChannels));
      processor.onaudioprocess = (event) => {
        const input = event.inputBuffer;
        const channels: Float32Array[] = [];
        for (let c = 0; c < input.numberOfChannels; c++) {
          channels.push(new Float32Array(input.getChannelData(c)));
        }
        // The callback fires after the block was rendered; approximate the
        // start of the block instead of the callback time.
        collect(channels, context.currentTime - bufferSize / context.sampleRate);
      };
      source.connect(processor);
      processor.connect(sink);
      this.node = processor;
      this.measurementPath = 'script';
    }

    // Count-in is scheduled by the caller against the armed start timestamp
    // (see startCountIn), so it always ends exactly when capture and the
    // backing track begin.
    if (options.deferCapture) {
      // Arming happens later, in begin(), against the shared playback origin.
      return;
    }
    if (!this.stopped) {
      this.active = true;
      (this.node as AudioWorkletNode | null)?.port?.postMessage({ type: 'active', value: true });
    }
  }

  /**
   * Plays an audible count-in that ends exactly `endAtContextTime`, on the audio
   * clock, so the singer hears "3, 2, 1" leading into the armed start.
   *
   * The clicks are generated by the AudioContext itself and are never routed to
   * the microphone input, so they cannot leak into the take. `onCountIn` is a
   * coarse visual callback; it is not a live region and is never announced.
   */
  startCountIn(countIn: number, endAtContextTime: number, onCountIn?: (remaining: number) => void): void {
    const context = this.context;
    if (!context || this.stopped) return;
    const seconds = Math.max(0, countIn);
    if (seconds > 0) {
      const spacing = 0.6;
      const beeps = Math.max(1, Math.ceil(seconds / spacing));
      const anchor = endAtContextTime - beeps * spacing;
      for (let i = 0; i < beeps; i++) {
        const at = anchor + i * spacing;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = i === beeps - 1 ? 1100 : 750;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.12, at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.12);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(at);
        oscillator.stop(at + 0.14);
      }
    }
    this.countInTimer = setInterval(() => {
      if (this.stopped || !this.context) {
        if (this.countInTimer) clearInterval(this.countInTimer);
        this.countInTimer = null;
        return;
      }
      const remaining = endAtContextTime - this.context.currentTime;
      onCountIn?.(Math.max(0, remaining));
      if (remaining <= 0) {
        if (this.countInTimer) clearInterval(this.countInTimer);
        this.countInTimer = null;
      }
    }, 80);
  }

  /**
   * Enables capture. Returns immediately; frames begin at the context timestamp
   * at which the worklet receives the message (the first block it reports is
   * timestamped, and `PcmFrameAssembler` uses that timestamp as the origin).
   */
  begin(): void {
    if (this.stopped || this.active) return;
    this.active = true;
    (this.node as AudioWorkletNode | null)?.port?.postMessage({ type: 'active', value: true });
  }

  /** AudioContext time at which a deferred capture can be armed right now. */
  get armLeadTime(): number {
    // 80 ms: enough for the render thread to see the message and for a
    // scheduled backing start, small enough to stay imperceptible.
    return 0.08;
  }

  /**
   * Measures the real round-trip of this device's capture path.
   *
   * Plays a short, quiet click straight to the device output, then records when
   * the same click comes back through the microphone. The first arrival is the
   * true end-to-end capture delay: speaker/DAC output latency + room + ADC +
   * browser. That measured number is what the take is moved by — it is not a
   * constant and it is not a guess from `baseLatency`.
   *
   * Requires speakers (or an acoustic path); with headphones the click never
   * reaches the microphone and the attempt reports `null`, so callers fall
   * back to the browser-reported latency only.
   *
   * Call it while capture is deferred (before `begin()`): it needs the
   * microphone graph, and the returned frames are kept out of the take.
   */
  async measureCaptureLatency(timeoutMs = 1500): Promise<number | null> {
    const context = this.context;
    const analyser = this.analyser;
    if (!context || !analyser || this.stopped || !this.measurementPath) return null;
    if (this.measurementActive) return null;
    this.measurementActive = true;
    this.measurementChunks = [];
    const clickStart = context.currentTime + 0.02;
    this.measurementStartTime = clickStart;

    // A quiet high click is audible to the meter but not uncomfortable.
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 1200;
    gain.gain.setValueAtTime(0.0001, clickStart);
    gain.gain.exponentialRampToValueAtTime(0.09, clickStart + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, clickStart + 0.05);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(clickStart);
    oscillator.stop(clickStart + 0.06);

    const startedAt = performance.now();
    const buffer = new Float32Array(analyser.fftSize);
    const delay = await new Promise<number | null>((resolve) => {
      this.measurementResolve = resolve;
      const poll = () => {
        if (this.stopped || this.measurementResolve !== resolve) {
          resolve(null);
          return;
        }
        analyser.getFloatTimeDomainData(buffer);
        let peakAt = -1;
        let peak = 0;
        for (let i = 0; i < buffer.length; i++) {
          const v = Math.abs(buffer[i]);
          if (v > peak) { peak = v; peakAt = i; }
        }
        // Ignore the singer's room noise: the click is the only loud transient.
        if (peak >= 0.02 && peakAt >= 0) {
          resolve(performance.now() - startedAt);
          return;
        }
        if (performance.now() - startedAt > timeoutMs) {
          resolve(null);
          return;
        }
        setTimeout(poll, 15);
      };
      poll();
    });

    this.measurementActive = false;
    this.measurementResolve = null;
    this.measurementChunks = [];
    return delay === null ? null : Math.max(0, delay / 1000);
  }

  /** Measurement chunks captured so far (used by tests and diagnostics). */
  get measurementFrameCount(): number {
    return this.measurementChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  }

  /** The AudioContext in use — share it with background monitoring for one clock. */
  get audioContext(): AudioContext | null {
    return this.context;
  }

  get sampleRate(): number {
    return this.context?.sampleRate ?? 48000;
  }

  /** Captured (non-silent) recording time, seconds. */
  get elapsed(): number {
    return this.assembler?.elapsed ?? 0;
  }

  get level(): number {
    if (!this.analyser) return 0;
    const data = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    return Math.sqrt(sum / data.length);
  }

  get isPaused(): boolean {
    return Boolean(this.context) && !this.active && !this.stopped;
  }

  pause(): void {
    this.active = false;
    // Background monitoring pauses with the microphone, so the take continues
    // contiguously after resume instead of gaining a silent pause gap.
    this.assembler?.breakContinuity();
    (this.node as AudioWorkletNode | null)?.port?.postMessage({ type: 'active', value: false });
  }

  resume(): void {
    if (this.stopped) return;
    this.active = true;
    (this.node as AudioWorkletNode | null)?.port?.postMessage({ type: 'active', value: true });
  }

  setMonitoring(enabled: boolean): void {
    if (this.monitor && this.context) {
      this.monitor.gain.setTargetAtTime(enabled ? 0.55 : 0, this.context.currentTime, 0.015);
    }
  }

  /**
   * Route the microphone through a live-processing node (auto-pitch) into the
   * headphone monitor instead of the raw signal. Passing `null` restores the
   * raw monitor path. The take itself is always captured RAW — correction is
   * applied on playback/export by the auto-pitch region, so what you hear on
   * playback is exactly what exports.
   */
  setLivePitchNode(node: AudioWorkletNode | null): void {
    if (!this.source || !this.monitor) return;
    try {
      this.source.disconnect(this.monitor);
    } catch {
      // not connected
    }
    if (this.livePitchNode) {
      try {
        this.source.disconnect(this.livePitchNode);
        this.livePitchNode.disconnect(this.monitor);
      } catch {
        // already gone
      }
      this.livePitchNode = null;
    }
    if (node) {
      this.source.connect(node);
      node.connect(this.monitor);
      this.livePitchNode = node;
    } else {
      this.source.connect(this.monitor);
    }
  }

  async stop(): Promise<RecordedResult> {
    this.stopped = true;
    this.active = false;
    if (this.countInTimer) {
      clearInterval(this.countInTimer);
      this.countInTimer = null;
    }
    this.measurementActive = false;
    this.measurementResolve?.(null);
    this.measurementResolve = null;
    this.measurementStartTime = null;
    const context = this.context;
    const assembler = this.assembler;
    try {
      (this.node as AudioWorkletNode | null)?.port?.postMessage({ type: 'active', value: false });
      this.node?.disconnect();
      this.source?.disconnect();
      this.analyser?.disconnect();
      this.monitor?.disconnect();
      this.livePitchNode?.disconnect();
      this.livePitchNode = null;
      this.sink?.disconnect();
      this.stream?.getTracks().forEach((track) => track.stop());
    } finally {
      if (context && this.ownsContext && context.state !== 'closed') await context.close();
    }
    const data = assembler?.finish() ?? audioData([new Float32Array(0)], this.sampleRate);
    if (data.length === 0) throw new Error('No microphone audio was captured. Check the selected input device.');
    const blob = encodeWavBlob(data, { bitDepth: 16, channels: data.channels.length >= 2 ? 2 : 1 });
    return {
      data,
      blob,
      duration: data.length / data.sampleRate,
      latencySeconds: this.latencySeconds,
      captureStartContextTime: assembler?.captureStartContextTime ?? null,
    };
  }
}
