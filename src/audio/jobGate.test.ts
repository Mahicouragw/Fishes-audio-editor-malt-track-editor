import { describe, it, expect } from 'vitest';
import { createJobGate } from './jobGate';

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('createJobGate', () => {
  it('a second caller waits for the running job instead of starting another or being dropped', async () => {
    const gate = createJobGate();
    const first = deferred();
    let runs = 0;
    const a = gate.run(() => { runs++; return first.promise; });
    let bDone = false;
    const b = gate.run(() => { runs++; return Promise.resolve(); }).then(() => { bDone = true; });
    expect(gate.busy).toBe(true);
    await Promise.resolve();
    expect(bDone).toBe(false);
    first.resolve();
    await Promise.all([a, b]);
    expect(runs).toBe(1);
    expect(bDone).toBe(true);
    expect(gate.busy).toBe(false);
  });

  it('a failed job rejects its own caller and leaves the gate open', async () => {
    const gate = createJobGate();
    await expect(gate.run(() => Promise.reject(new Error('decode failed')))).rejects.toThrow('decode failed');
    expect(gate.busy).toBe(false);
    let ran = false;
    await gate.run(async () => { ran = true; });
    expect(ran).toBe(true);
  });
});
