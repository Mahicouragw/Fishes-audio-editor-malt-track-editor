import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ArrangerControls } from './ArrangerControls';

/**
 * The style picker, as rendered.
 *
 * The data-level test proves `STYLE_GROUPS` covers every style; this proves the
 * component actually uses it, because a style that is in the table but not in
 * the dropdown is invisible to the musician no matter how good the groove is.
 */
describe('style picker grouping', () => {
  it('renders the Telugu Christmas group first, with its styles', () => {
    render(
      <ArrangerControls
        style="telugu-christmas-carol" section="mainA" tempo={72} timeSig="4/4" transpose={0}
        masterVolume={80} accompVolume={70} splitPoint={60} singleFingerMode={false} metronome={false}
        partVolumes={{
          piano: 1, strings: 1, bass: 1, drums: 1, guitar: 1, bells: 1,
          brass: 1, organ: 1, percussion: 1, sleighBells: 1, lead: 0.65,
            shaker: 1,
        }}
        onStyleChange={() => {}} onSection={() => {}} onTempo={() => {}} onTimeSig={() => {}}
        onTranspose={() => {}} onMasterVolume={() => {}} onAccompVolume={() => {}}
        onSplitPoint={() => {}} onChordMode={() => {}} onMetronome={() => {}} onPartVolume={() => {}}
      />,
    );
    const select = screen.getByLabelText('Accompaniment style') as HTMLSelectElement;
    const groups = Array.from(select.querySelectorAll('optgroup')).map((g) => g.getAttribute('label'));
    expect(groups[0]).toBe('Telugu Christmas');
    const names = Array.from(select.querySelectorAll('optgroup[label="Telugu Christmas"] option'))
      .map((o) => (o as HTMLOptionElement).value);
    expect(names).toContain('telugu-christmas-carol');
    expect(names).toContain('telugu-christmas-dholak');
    expect(names).toContain('christmas-waltz');
    expect(names).toContain('christmas-folk');
    // The pre-existing christmas style is in the same group, not lost.
    expect(names).toContain('christmas');
  });
});
