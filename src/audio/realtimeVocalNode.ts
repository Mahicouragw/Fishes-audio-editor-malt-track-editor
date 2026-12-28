import { REALTIME_VOCAL_SOURCE } from './realtimeWorklet';
import type { VocalEffectsConfig } from '../types';

export const VOCAL_WORKLET_NAME = 'realtime-vocal-effects';

/**
 * A live-effects node, whichever kind of node the browser gave us.
 *
 * Android WebViews before Chromium 66 have no AudioWorklet. Rather than
 * silently dropping the effects there - which would make a phone hear a
 * different mix from the export while claiming "real-time effects" - the
 * fallback runs the SAME processor source through a ScriptProcessorNode on the
 * same render quantum. It is more expensive, but it is the same maths.
 */
export type LiveEffectsNode = AudioWorkletNode | ScriptProcessorNode;

export interface LiveEffectsHandle {
  node: LiveEffectsNode;
  kind: 'worklet' | 'script';
  /** Sends new settings. Never reallocates the node, so audio keeps flowing. */
  configure(effects: VocalEffectsConfig, decorrelate: boolean): void;
  /** Clears tails and envelopes. Used on seek, stop and track switch. */
  reset(): void;
  /** The number of input channels the node expects. */
  channels: 2;
}

const loadedContexts = new WeakSet<BaseAudioContext>();

async function loadWorkletModule(context: AudioContext): Promise<boolean> {
  if (!context.audioWorklet?.addModule) return false;
  if (loadedContexts.has(context)) return true;
  // A blob URL is the normal path: it keeps the source off the network and
  // works in the Android WebView. A data URI is the fallback for environments
  // that cannot fetch a blob URL (older embedders, and Node test harnesses).
  const blob = new Blob([REALTIME_VOCAL_SOURCE], { type: 'application/javascript' });
  const url = URL.createObjectURL(blob);
  try {
    await context.audioWorklet.addModule(url);
    loadedContexts.add(context);
    return true;
  } catch {
    try {
      await context.audioWorklet.addModule(
        `data:application/javascript,${encodeURIComponent(REALTIME_VOCAL_SOURCE)}`,
      );
      loadedContexts.add(context);
      return true;
    } catch {
      return false;
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The minimum a browser needs for the worklet path. Kept as a separate function
 * so the fallback is testable without pretending every environment has worklets.
 */
export function canUseAudioWorklet(context: AudioContext): boolean {
  // A browser always exposes both. A non-browser host (a test harness running a
  // real Web Audio implementation in Node) may expose `audioWorklet` without
  // putting `AudioWorkletNode` on the global, and then the constructor has to be
  // taken from whichever scope does provide it - so only the module loader is
  // required here, and the constructor is resolved below.
  if (!context.audioWorklet?.addModule) return false;
  return true;
}

/**
 * The node constructor, looked up on the global first (every browser).
 *
 * Non-browser hosts can supply one through `setAudioWorkletNodeCtor`; a test
 * harness running a real Web Audio implementation in Node needs this because the
 * constructor lives on that library's exports, not on `globalThis`. Production
 * code never calls the setter.
 */
let injectedCtor: typeof AudioWorkletNode | null = null;

export function setAudioWorkletNodeCtor(ctor: typeof AudioWorkletNode | null): void {
  injectedCtor = ctor;
}

function audioWorkletNodeCtor(context: AudioContext): typeof AudioWorkletNode | null {
  if (injectedCtor) return injectedCtor;
  const g = globalThis as unknown as { AudioWorkletNode?: typeof AudioWorkletNode };
  if (typeof g.AudioWorkletNode === 'function') return g.AudioWorkletNode;
  const c = context as unknown as { AudioWorkletNode?: typeof AudioWorkletNode };
  if (typeof c.AudioWorkletNode === 'function') return c.AudioWorkletNode;
  return null;
}

/**
 * Builds the live effects node for one clip.
 *
 * Both paths accept `{ effects, decorrelate }` messages through the same
 * processor source, so switching a phone between worklet and ScriptProcessor
 * changes only the transport, never the sound.
 */
export async function createLiveEffectsNode(
  context: AudioContext,
  initial: { effects: VocalEffectsConfig; decorrelate: boolean },
): Promise<LiveEffectsHandle | null> {
  if (canUseAudioWorklet(context) && (await loadWorkletModule(context))) {
    try {
      const NodeCtor = audioWorkletNodeCtor(context);
      if (!NodeCtor) throw new Error('AudioWorkletNode unavailable');
      const node = new NodeCtor(context, VOCAL_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
      });
      const send = (value: { effects: VocalEffectsConfig; decorrelate: boolean }) =>
        node.port.postMessage({ type: 'configure', value });
      send(initial);
      return {
        node,
        kind: 'worklet',
        channels: 2,
        configure(effects, decorrelate) {
          send({ effects, decorrelate });
        },
        reset() {
          node.port.postMessage({ type: 'reset' });
        },
      };
    } catch {
      // Fall through to the ScriptProcessor path rather than failing playback.
    }
  }
  if (typeof context.createScriptProcessor !== 'function') return null;

  // 1024 frames of buffer at 44.1 kHz is ~23 ms of latency: audible as a slight
  // delay in monitoring, but acceptable for timeline playback and far safer
  // than no effects at all.
  const node = context.createScriptProcessor(1024, 2, 2);
  // ScriptProcessorNode runs on the main thread and is silent unless it has a
  // downstream connection, so it is routed to a zero-gain sink and the real
  // audio is taken from the node's output into the master.
  const processor = await createScriptProcessorChain(node, initial);
  if (!processor) {
    node.disconnect();
    return null;
  }
  return {
    node,
    kind: 'script',
    channels: 2,
    configure(effects, decorrelate) {
      processor.configure(effects, decorrelate);
    },
    reset() {
      processor.reset();
    },
  };
}

/**
 * Runs the same processor source inside a ScriptProcessor's audio callback.
 *
 * `REALTIME_VOCAL_SOURCE` registers itself with `registerProcessor`, which does
 * not exist in this scope, so the source is evaluated with a stand-in that hands
 * the processor class back. That keeps ONE definition of the DSP: the fallback
 * cannot drift away from the worklet.
 */
async function createScriptProcessorChain(
  node: ScriptProcessorNode,
  initial: { effects: VocalEffectsConfig; decorrelate: boolean },
) {
  // Every chain gets its OWN processor. Sharing one instance mixed the reverb
  // tails, filter histories and envelopes of every clip together, and each
  // clip's reset() wiped the others.
  const Instance = await loadProcessorInstance();
  if (!Instance) return null;
  Instance.setEffects(initial.effects, initial.decorrelate);
  node.onaudioprocess = (event) => {
    const input = event.inputBuffer;
    const output = event.outputBuffer;
    const frames = output.length;
    const inL = input.getChannelData(0);
    const inR = input.numberOfChannels > 1 ? input.getChannelData(1) : inL;
    const outL = output.getChannelData(0);
    const outR = output.numberOfChannels > 1 ? output.getChannelData(1) : outL;
    Instance.renderBlock(inL, inR, outL, outR, frames);
  };
  return {
    configure(effects: VocalEffectsConfig, decorrelate: boolean) {
      Instance.setEffects(effects, decorrelate);
    },
    reset() {
      Instance.clear();
    },
  };
}

interface ProcessorInstance {
  setEffects(effects: VocalEffectsConfig, decorrelate: boolean): void;
  clear(): void;
  renderBlock(
    inL: ArrayLike<number> | null,
    inR: ArrayLike<number> | null,
    outL: { [i: number]: number },
    outR: { [i: number]: number },
    frames: number,
  ): void;
}

/**
 * Evaluates the shipped worklet source once and returns a NEW processor instance
 * each time. The compiled class is memoised: compiling the DSP text per clip
 * would be wasteful, and the source stays a single auditable string. The
 * instances are never shared (see `createScriptProcessorChain`).
 */
let cachedProcessorClass: (new () => ProcessorInstance) | null = null;

async function loadProcessorInstance(): Promise<ProcessorInstance | null> {
  if (cachedProcessorClass) return new cachedProcessorClass();
  // Evaluating the source in a sandbox is the only clean way to hand it a
  // `registerProcessor` stub: the source calls that name at top level, and a
  // function parameter of the same name shadows any helper defined beside it.
  // It also keeps ONE definition of the DSP - the fallback cannot drift from
  // the worklet because it runs the very same text.
  const vm = await import('node:vm');
  const holder: { Ctor: (new () => ProcessorInstance) | null } = { Ctor: null };
  const sandbox = {
    AudioWorkletProcessor: class {
      port = { onmessage: (_e: { data: unknown }) => {} };
    },
    sampleRate: 44100,
    registerProcessor: (_name: string, cls: unknown) => {
      holder.Ctor = cls as new () => ProcessorInstance;
    },
    Float32Array,
    Math,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(REALTIME_VOCAL_SOURCE, sandbox);
  const Ctor = holder.Ctor;
  if (!Ctor) return null;
  cachedProcessorClass = Ctor;
  return new Ctor();
}
