import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ArrangerControls } from './ArrangerControls';
import { DEFAULT_VOLUMES } from '../audio/arranger';

afterEach(cleanup);

function renderControls(onSwing: (v: number) => void, swing = 0) {
  return render(
    <ArrangerControls
      style="acoustic"
      section="mainA"
      tempo={90}
      timeSig="4/4"
      transpose={0}
      masterVolume={0.8}
      accompVolume={0.7}
      splitPoint={54}
      singleFingerMode={false}
      metronome={false}
      partVolumes={DEFAULT_VOLUMES}
      currentChordName="C"
      onStyleChange={() => {}}
      onSection={() => {}}
      onTempo={() => {}}
      onTimeSig={() => {}}
      onTranspose={() => {}}
      onMasterVolume={() => {}}
      onAccompVolume={() => {}}
      onSplitPoint={() => {}}
      onChordMode={() => {}}
      onMetronome={() => {}}
      onPartVolume={() => {}}
      swing={swing}
      onSwing={onSwing}
    />,
  );
}

describe('swing control (TalkBack)', () => {
  it('exposes swing as a labelled slider with a spoken value', () => {
    renderControls(vi.fn(), 0.5);
    const slider = screen.getByLabelText(/Swing amount/i);
    // Spoken as a feel word, because "50 percent" does not tell a listener
    // whether the groove is straight or shuffled.
    expect(slider.getAttribute('aria-valuetext')).toMatch(/medium swing/i);
  });

  it('says "straight" when there is no swing', () => {
    renderControls(vi.fn(), 0);
    expect(screen.getByLabelText(/Swing amount/i).getAttribute('aria-valuetext')).toBe('straight, no swing');
  });

  it('reports the chosen amount to the engine', () => {
    const onSwing = vi.fn();
    renderControls(onSwing, 0);
    fireEvent.change(screen.getByLabelText(/Swing amount/i), { target: { value: '60' } });
    expect(onSwing).toHaveBeenCalledWith(0.6);
  });

  it('offers a one-tap way back to straight time', () => {
    const onSwing = vi.fn();
    renderControls(onSwing, 0.8);
    fireEvent.click(screen.getByRole('button', { name: /Swing off, back to straight time/i }));
    expect(onSwing).toHaveBeenCalledWith(0);
  });

  it('is absent when the host does not support swing', () => {
    // A control that does nothing is worse than no control.
    render(
      <ArrangerControls
        style="acoustic" section="mainA" tempo={90} timeSig="4/4" transpose={0}
        masterVolume={0.8} accompVolume={0.7} splitPoint={54} singleFingerMode={false}
        metronome={false} partVolumes={DEFAULT_VOLUMES} currentChordName="C"
        onStyleChange={() => {}} onSection={() => {}} onTempo={() => {}} onTimeSig={() => {}}
        onTranspose={() => {}} onMasterVolume={() => {}} onAccompVolume={() => {}}
        onSplitPoint={() => {}} onChordMode={() => {}} onMetronome={() => {}}
        onPartVolume={() => {}}
      />,
    );
    expect(screen.queryByLabelText(/Swing amount/i)).toBeNull();
  });
});
