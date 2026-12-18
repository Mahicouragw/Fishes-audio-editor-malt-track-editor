import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VolumeSlider } from './VolumeSlider';

afterEach(cleanup);

/**
 * The player's volume complaint: "not like zero or hundred — I want 95, 89,
 * 72, 73" and "clicks should decrease 5%". These tests pin exactly that: the
 * fader moves ONE percent at a time, the buttons move FIVE, and any exact
 * percent can be typed.
 */
describe('VolumeSlider — precise percent control', () => {
  it('shows the exact percent', () => {
    render(<VolumeSlider label="Master" value={0.73} onChange={() => {}} />);
    expect(screen.getByText('Master: 73%')).toBeTruthy();
  });

  it('clicking −5% decreases exactly five percent (100 → 95)', () => {
    const onChange = vi.fn();
    render(<VolumeSlider label="Master" value={1} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /decrease master volume by 5 percent/i }));
    expect(onChange).toHaveBeenCalledWith(0.95);
  });

  it('clicking +5% increases exactly five percent (95 → 100)', () => {
    const onChange = vi.fn();
    render(<VolumeSlider label="Master" value={0.95} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /increase master volume by 5 percent/i }));
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it('never steps past the bounds — the buttons clamp and disable there', () => {
    const onChange = vi.fn();
    const { rerender } = render(<VolumeSlider label="Master" value={0} onChange={onChange} />);
    const minus = screen.getByRole('button', { name: /decrease master volume by 5 percent/i });
    expect((minus as HTMLButtonElement).disabled).toBe(true);
    rerender(<VolumeSlider label="Master" value={1} onChange={onChange} />);
    const plus = screen.getByRole('button', { name: /increase master volume by 5 percent/i });
    expect((plus as HTMLButtonElement).disabled).toBe(true);
  });

  it('typing an exact percent sets it — 72, 89, 91, whatever', () => {
    const onChange = vi.fn();
    render(<VolumeSlider label="Master" value={1} onChange={onChange} />);
    const box = screen.getByRole('spinbutton', { name: /type an exact value/i });
    fireEvent.change(box, { target: { value: '72' } });
    fireEvent.blur(box);
    expect(onChange).toHaveBeenCalledWith(0.72);
  });

  it('the fader slides one percent at a time (step 1%)', () => {
    render(<VolumeSlider label="Master" value={0.5} onChange={() => {}} />);
    const fader = screen.getByRole('slider', { name: /master volume fader/i }) as HTMLInputElement;
    expect(fader.step).toBe('0.01');
  });

  it('works on the 200% track fader too (5% clicks at that scale)', () => {
    const onChange = vi.fn();
    render(<VolumeSlider label="Voice 1" value={2} max={2} onChange={onChange} />);
    const minus = screen.getByRole('button', { name: /decrease voice 1 volume by 5 percent/i });
    fireEvent.click(minus);
    expect(onChange).toHaveBeenCalledWith(1.95);
  });
});
