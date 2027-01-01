import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { TempoStepper } from './TempoStepper';

afterEach(cleanup);

describe('TempoStepper', () => {
  it('offers −5, −1, +1 and +5 with spoken names', () => {
    render(<TempoStepper value={100} label="song tempo" min={40} max={220} onChange={() => {}} />);
    for (const name of [
      'Decrease song tempo by 5 BPM', 'Decrease song tempo by 1 BPM',
      'Increase song tempo by 1 BPM', 'Increase song tempo by 5 BPM',
    ]) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
  });

  it('each button reports the stepped, clamped tempo', () => {
    const onChange = vi.fn();
    render(<TempoStepper value={100} label="song tempo" min={40} max={220} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Increase song tempo by 5 BPM' }));
    expect(onChange).toHaveBeenLastCalledWith(105);
    fireEvent.click(screen.getByRole('button', { name: 'Decrease song tempo by 1 BPM' }));
    expect(onChange).toHaveBeenLastCalledWith(99);
  });

  it('a button that cannot move further is disabled, not a silent no-op', () => {
    const onChange = vi.fn();
    render(<TempoStepper value={40} label="rhythm tempo" min={40} max={220} onChange={onChange} />);
    const down = screen.getByRole('button', { name: 'Decrease rhythm tempo by 5 BPM' }) as HTMLButtonElement;
    expect(down.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Increase rhythm tempo by 5 BPM' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
