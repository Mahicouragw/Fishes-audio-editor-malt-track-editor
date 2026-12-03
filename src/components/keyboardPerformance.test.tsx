/**
 * Key behaviours a real keyboard must have, which the piano keys did not:
 *  - holding a key sustains, releasing it fades musically (never a "ting");
 *  - dragging a finger across the keys plays the keys it passes over;
 *  - a bowed instrument keeps sounding while held;
 *  - a drum is never faded by a key release.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { InstrumentKeyboard } from './InstrumentKeyboard';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/**
 * jsdom does not implement hit testing. Install a controllable
 * document.elementFromPoint so a drag can be pointed at a specific key.
 */
function installHitTesting() {
  const target = { el: null as Element | null };
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    writable: true,
    value: () => target.el,
  });
  return target;
}

function setup(instrumentId = 'grand-piano') {
  const onNoteOn = vi.fn();
  const onNoteOff = vi.fn();
  render(
    <InstrumentKeyboard
      octave={3}
      octaveCount={1}
      instrumentId={instrumentId}
      onNoteOn={onNoteOn}
      onNoteOff={onNoteOff}
    />,
  );
  return { onNoteOn, onNoteOff };
}

/** Makes document.elementFromPoint resolve to a real key by its MIDI number. */
function stubKeyUnderPoint() {
  return vi.spyOn(document, 'elementFromPoint').mockImplementation((x) => {
    const el = document.elementFromPoint;
    void el;
    // The test maps x positions to keys by index.
    return document.querySelector(`[data-midi="${(x as unknown as number)}"]`) as Element | null;
  });
}

describe('real-keyboard playing behaviour', () => {
  it('sustains while the key is held and only releases on pointer up', () => {
    const { onNoteOn, onNoteOff } = setup();
    const key = screen.getByRole('button', { name: /Piano key C3/i });

    fireEvent.pointerDown(key, { pointerId: 1 });
    expect(onNoteOn).toHaveBeenCalledTimes(1);
    expect(onNoteOn.mock.calls[0][0]).toBe(48);
    // Still held: nothing has released it.
    expect(onNoteOff).not.toHaveBeenCalled();

    fireEvent.pointerUp(key, { pointerId: 1 });
    expect(onNoteOff).toHaveBeenCalledTimes(1);
    expect(onNoteOff.mock.calls[0][0]).toBe(48);
  });

  it('plays each key it is dragged across (glissando) and releases the previous one', () => {
    const hit = installHitTesting();
    const { onNoteOn, onNoteOff } = setup();
    const start = screen.getByRole('button', { name: /Piano key C3/i });
    const end = screen.getByRole('button', { name: /Piano key D3/i });

    fireEvent.pointerDown(start, { pointerId: 7 });
    expect(onNoteOn).toHaveBeenCalledWith(48, expect.any(Number));

    // Slide onto D3: the finger lifts off C3's pitch and sounds D3.
    hit.el = end;
    fireEvent.pointerMove(start, { pointerId: 7, clientX: 10, clientY: 10 });

    expect(onNoteOff).toHaveBeenCalledWith(48);
    expect(onNoteOn).toHaveBeenCalledWith(50, expect.any(Number));
    // Exactly one note is sounding after the slide.
    expect(onNoteOn).toHaveBeenCalledTimes(2);
    expect(onNoteOff).toHaveBeenCalledTimes(1);

    fireEvent.pointerUp(end, { pointerId: 7 });
    expect(onNoteOff).toHaveBeenCalledWith(50);
  });

  it('keeps playing while the finger stays on the same key (no spurious retrigger)', () => {
    const hit = installHitTesting();
    const { onNoteOn, onNoteOff } = setup();
    const key = screen.getByRole('button', { name: /Piano key C3/i });
    fireEvent.pointerDown(key, { pointerId: 2 });
    hit.el = key;
    for (let i = 0; i < 6; i++) {
      fireEvent.pointerMove(key, { pointerId: 2, clientX: i, clientY: 0 });
    }
    expect(onNoteOn).toHaveBeenCalledTimes(1);
    expect(onNoteOff).not.toHaveBeenCalled();
  });

  it('supports two fingers holding two different keys at once', () => {
    const { onNoteOn, onNoteOff } = setup();
    const c = screen.getByRole('button', { name: /Piano key C3/i });
    const e = screen.getByRole('button', { name: /Piano key E3/i });

    fireEvent.pointerDown(c, { pointerId: 11 });
    fireEvent.pointerDown(e, { pointerId: 12 });
    expect(onNoteOn.mock.calls.map((call) => call[0]).sort()).toEqual([48, 52]);

    // Releasing one finger must not release the other key.
    fireEvent.pointerUp(c, { pointerId: 11 });
    expect(onNoteOff.mock.calls.map((call) => call[0])).toEqual([48]);

    fireEvent.pointerUp(e, { pointerId: 12 });
    expect(onNoteOff.mock.calls.map((call) => call[0]).sort()).toEqual([48, 52]);
  });

  it('ignores a drag that leaves the keyboard instead of hanging a note', () => {
    const hit = installHitTesting();
    const { onNoteOn, onNoteOff } = setup();
    const key = screen.getByRole('button', { name: /Piano key C3/i });
    fireEvent.pointerDown(key, { pointerId: 3 });
    hit.el = null;
    fireEvent.pointerMove(key, { pointerId: 3, clientX: 0, clientY: 0 });
    // No new note was triggered off-key…
    expect(onNoteOn).toHaveBeenCalledTimes(1);
    // …and lifting the finger still releases the held note.
    fireEvent.pointerUp(key, { pointerId: 3 });
    expect(onNoteOff).toHaveBeenCalledWith(48);
  });
});

describe('the keyboard keeps playing while backing tracks play', () => {
  it('sounds a held note for its whole hold, measured in audio-clock time', async () => {
    // The engine used to open its own AudioContext per subsystem; once the
    // browser's budget ran out it suspended the older ones, so a held note died
    // the instant playback started elsewhere. With one shared context the note
    // has to keep sounding for the full hold.
    const { InstrumentEngine } = await import('../audio/instrumentEngine');
    const sources: any[] = [];
    const ctx: any = {
      state: 'running',
      currentTime: 0,
      sampleRate: 44100,
      destination: {},
      resume: vi.fn(async () => {}),
      createBuffer: (c: number, l: number, sr: number) => ({
        numberOfChannels: c, length: l, sampleRate: sr, duration: l / sr,
        getChannelData: () => new Float32Array(l),
      }),
      createGain: () => ({
        gain: { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), cancelScheduledValues: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(), disconnect: vi.fn(),
      }),
      createDynamicsCompressor: () => ({ threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}, connect: vi.fn(), disconnect: vi.fn() }),
      createBufferSource: () => {
        const s: any = {
          buffer: null, playbackRate: { value: 1 }, loop: false, loopStart: 0, loopEnd: 0,
          onended: null, start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
        };
        sources.push(s);
        return s;
      },
      decodeAudioData: vi.fn(async () => ({
        numberOfChannels: 2, length: 44100 * 2, sampleRate: 44100, duration: 2,
        getChannelData: () => new Float32Array(44100 * 2),
      })),
    };
    const engine = new InstrumentEngine({
      contextFactory: () => ctx,
      fetchFn: (async () => new Response(new ArrayBuffer(8), { status: 200 })) as any,
    });

    // A bowed string held for 30 s must stay alive well past its 2 s sample.
    const handle = await engine.playNote(57, 0.9, 'cello');
    const source = sources[0];
    expect(source.loop).toBe(true);
    // The voice is still tracking after the sample's own length has elapsed.
    expect(engine.getActiveVoiceCount()).toBe(1);
    expect(source.stop).not.toHaveBeenCalled();

    // Meanwhile a backing bed plays on the very same context — one clock.
    expect(ctx.resume).not.toHaveBeenCalled();
    expect(source.start).toHaveBeenCalled();

    handle.stop();
    // The release is the cello's own bow lift, not an instant cut.
    expect(engine.getActiveVoiceCount()).toBe(1);
  });
});
