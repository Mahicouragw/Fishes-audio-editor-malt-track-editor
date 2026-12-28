/**
 * Runs one job at a time. A caller that arrives while a job is running waits
 * for that job instead of starting a second copy or cancelling the first.
 *
 * Used for clip rendering: a second Play press during rendering must neither
 * fail with an "interrupted" error nor silently do nothing.
 */
export interface JobGate {
  /** True while a job is running. */
  readonly busy: boolean;
  /**
   * Runs `job` unless one is already running, in which case waits for that one.
   * A failed job rejects for its own caller and leaves the gate open again.
   */
  run(job: () => Promise<void>): Promise<void>;
}

export function createJobGate(): JobGate {
  let current: Promise<void> | null = null;
  return {
    get busy() {
      return current !== null;
    },
    async run(job) {
      if (current) {
        await current;
        return;
      }
      const running = job().finally(() => {
        if (current === running) current = null;
      });
      current = running;
      await running;
    },
  };
}
