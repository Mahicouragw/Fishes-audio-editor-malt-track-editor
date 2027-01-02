import { describe, it, expect } from 'vitest';
import { studioShortcutFor, isTextEditingTarget, isSpaceControlTarget, type ShortcutKey } from './studioShortcuts';

const free = { editingText: false, focusedControl: false, blocked: false };
const key = (k: string, m: Partial<ShortcutKey> = {}): ShortcutKey =>
  ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...m });

describe('studio keyboard shortcuts', () => {
  it('Ctrl+Z and Cmd+Z undo', () => {
    expect(studioShortcutFor(key('z', { ctrlKey: true }), free)).toBe('undo');
    expect(studioShortcutFor(key('Z', { metaKey: true }), free)).toBe('undo');
  });

  it('Ctrl+Shift+Z and Ctrl+Y redo', () => {
    expect(studioShortcutFor(key('Z', { ctrlKey: true, shiftKey: true }), free)).toBe('redo');
    expect(studioShortcutFor(key('y', { ctrlKey: true }), free)).toBe('redo');
  });

  it('Space plays, and the same key pauses (the decision is made by the caller)', () => {
    expect(studioShortcutFor(key(' '), free)).toBe('play-pause');
  });

  it('a held Space does not keep toggling playback', () => {
    expect(studioShortcutFor(key(' ', { repeat: true }), free)).toBeNull();
  });

  it('Space on a focused button keeps the button\'s own action', () => {
    expect(studioShortcutFor(key(' '), { ...free, focusedControl: true })).toBeNull();
  });

  it('while typing in a text field, Ctrl+Z and Space stay with the field', () => {
    const typing = { ...free, editingText: true };
    expect(studioShortcutFor(key('z', { ctrlKey: true }), typing)).toBeNull();
    expect(studioShortcutFor(key(' '), typing)).toBeNull();
  });

  it('nothing fires during a take or while audio is being prepared', () => {
    const blocked = { ...free, blocked: true };
    expect(studioShortcutFor(key('z', { ctrlKey: true }), blocked)).toBeNull();
    expect(studioShortcutFor(key(' '), blocked)).toBeNull();
  });

  it('other keys and combinations with Alt are left alone', () => {
    expect(studioShortcutFor(key('a', { ctrlKey: true }), free)).toBeNull();
    expect(studioShortcutFor(key('z', { ctrlKey: true, altKey: true }), free)).toBeNull();
    expect(studioShortcutFor(key('x'), free)).toBeNull();
    expect(studioShortcutFor(key(' ', { shiftKey: true }), free)).toBeNull();
  });
});

describe('which focused elements keep their keys', () => {
  it('text fields and selects take typing', () => {
    expect(isTextEditingTarget({ tagName: 'INPUT', type: 'number' })).toBe(true);
    expect(isTextEditingTarget({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isTextEditingTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextEditingTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isTextEditingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTextEditingTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isTextEditingTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextEditingTarget(null)).toBe(false);
  });

  it('buttons, links, sliders and switches keep Space', () => {
    expect(isSpaceControlTarget({ tagName: 'BUTTON' })).toBe(true);
    expect(isSpaceControlTarget({ tagName: 'A' })).toBe(true);
    expect(isSpaceControlTarget({ tagName: 'INPUT', type: 'range' })).toBe(true);
    expect(isSpaceControlTarget({ tagName: 'DIV', getAttribute: (n) => (n === 'role' ? 'switch' : null) })).toBe(true);
    expect(isSpaceControlTarget({ tagName: 'DIV', getAttribute: () => null })).toBe(false);
    expect(isSpaceControlTarget(null)).toBe(false);
  });
});
