/**
 * Keyboard shortcuts for the studio, as one pure decision so they can be tested
 * without a browser:
 *   Ctrl/Cmd+Z            undo
 *   Ctrl/Cmd+Shift+Z, Y   redo
 *   Space                 play, or pause when playing
 *
 * Shortcuts never take over a key the user is using: typing in a text field
 * keeps its own undo and Space, and a focused button, link, slider or switch keeps
 * Space for itself. Nothing fires during a take or while audio is being prepared.
 */

export type StudioShortcut = 'undo' | 'redo' | 'play-pause';

export interface ShortcutKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
}

export interface ShortcutContext {
  /** The focused element takes text input (text field, textarea, select, editable). */
  editingText: boolean;
  /** The focused element is a control that uses Space itself (button, link, slider...). */
  focusedControl: boolean;
  /** Audio is being prepared, or a take is being recorded. */
  blocked: boolean;
}

export function studioShortcutFor(e: ShortcutKey, ctx: ShortcutContext): StudioShortcut | null {
  if (ctx.editingText || ctx.blocked) return null;
  if (e.altKey || e.repeat) return null;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod) {
    if (key === 'z' && !e.shiftKey) return 'undo';
    if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) return 'redo';
    return null;
  }
  if (e.shiftKey) return null;
  if ((key === ' ' || key === 'Spacebar') && !ctx.focusedControl) return 'play-pause';
  return null;
}

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'number', 'email', 'password', 'url', 'tel', 'date', 'time']);

/** Whether an element is a text field (where typing and Ctrl+Z belong to the field). */
export function isTextEditingTarget(el: { tagName?: string; type?: string; isContentEditable?: boolean } | null): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has((el.type ?? '').toLowerCase());
  return false;
}

/** Whether Space belongs to the focused element (buttons, links, sliders, switches...). */
export function isSpaceControlTarget(el: { tagName?: string; type?: string; getAttribute?: (name: string) => string | null } | null): boolean {
  if (!el) return false;
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
  if (tag === 'INPUT') return true; // checkboxes, radios, range sliders, file pickers, buttons
  const role = el.getAttribute?.('role') ?? '';
  return /^(button|checkbox|radio|switch|slider|tab|menuitem|option|link)$/.test(role);
}
