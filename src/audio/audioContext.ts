/**
 * One AudioContext for the whole app.
 *
 * The editor used to create a context per subsystem: the instrument engine, the
 * studio playback engine, the recording background monitor, and the file decoder
 * each opened their own. Desktop browsers allow a handful before they stop
 * starting new ones, and mobile browsers are stricter still — when a page holds
 * several contexts, the browser suspends or `interrupts` the older ones at
 * unpredictable moments. The symptom is exactly what was reported: a key held
 * down on the piano goes silent the moment a backing track starts, because the
 * context that was playing that sample was suspended underneath it.
 *
 * Sharing a single context also means every sound runs on one clock, so the
 * backing bed, the keyboard and the capture are sample-aligned rather than
 * merely close.
 */

let sharedContext: AudioContext | null = null;

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext;

function contextConstructor(): AudioContextCtor {
  const ctor =
    (globalThis as unknown as { AudioContext?: AudioContextCtor }).AudioContext ??
    (globalThis as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  if (!ctor) {
    throw new Error('Web Audio API (AudioContext) is not available in this browser.');
  }
  return ctor;
}

/**
 * The app's single AudioContext, created on first use.
 *
 * A context that the browser has put to sleep is resumed here. That resume is
 * driven by a real user gesture (a key press, a Play) in every call site, which
 * is what autoplay policies require.
 */
export function getSharedAudioContext(): AudioContext {
  if (!sharedContext || sharedContext.state === 'closed') {
    sharedContext = new (contextConstructor())();
  }
  if (sharedContext.state === 'suspended' || sharedContext.state === 'interrupted') {
    // Best effort: the caller is typically inside a gesture, so the promise
    // resolves quickly. A failure is not fatal — the next note tries again.
    void sharedContext.resume().catch(() => undefined);
  }
  return sharedContext;
}

/**
 * Keeps a long-held note audible after the browser suspended the clock without
 * asking (tab switch back, an OS audio interruption, a phone call).
 *
 * Resuming only restarts the clock: voices that were scheduled keep sounding,
 * and a source that was already started elsewhere in the graph resumes where the
 * clock says it is, so nothing is retriggered or doubled.
 */
export function keepContextAwake(context: AudioContext | null): void {
  if (!context || context.state === 'closed') return;
  if (context.state === 'suspended' || context.state === 'interrupted') {
    void context.resume().catch(() => undefined);
  }
}

/** Test seam: forget the shared context (never called by application code). */
export function resetSharedAudioContextForTests(): void {
  sharedContext = null;
}

/**
 * Closes the shared context. Only used on a full app teardown; subsystems must
 * never close it while another one may still be playing.
 */
export async function closeSharedAudioContext(): Promise<void> {
  const ctx = sharedContext;
  sharedContext = null;
  if (ctx && ctx.state !== 'closed') await ctx.close().catch(() => undefined);
}
