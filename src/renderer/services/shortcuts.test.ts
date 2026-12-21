import { describe, expect, test } from 'vitest';

import { DEFAULT_DESKTOP_COMPANION_PREFERENCES } from '../../shared/desktopCompanion/constants';
import {
  formatShortcutForDisplay,
  formatShortcutFromEvent,
  formatShortcutHint,
  getShortcutConflictSignature,
  isTextEditingSafeShortcut,
  isWindowZoomShortcut,
  matchesShortcut,
  parseShortcut,
} from './shortcuts';

describe('quick panel shortcut display', () => {
  test.each([
    { isMac: true, expected: 'Option+Space' },
    { isMac: false, expected: 'Alt+Space' },
  ])('formats the default shortcut for isMac=$isMac', ({ isMac, expected }) => {
    expect(formatShortcutForDisplay(DEFAULT_DESKTOP_COMPANION_PREFERENCES.shortcut, { isMac })).toBe(expected);
  });
});

describe('isTextEditingSafeShortcut', () => {
  test('returns false for empty or missing bindings', () => {
    expect(isTextEditingSafeShortcut(undefined)).toBe(false);
    expect(isTextEditingSafeShortcut('')).toBe(false);
  });

  test('accepts bindings carrying a Cmd/Ctrl modifier', () => {
    expect(isTextEditingSafeShortcut('CommandOrControl+Shift+H')).toBe(true);
    expect(isTextEditingSafeShortcut('CommandOrControl+/')).toBe(true);
    expect(isTextEditingSafeShortcut('Ctrl+Alt+H')).toBe(true);
    expect(isTextEditingSafeShortcut('Cmd+K')).toBe(true);
  });

  test('rejects bindings that plain typing could produce', () => {
    expect(isTextEditingSafeShortcut('Enter')).toBe(false);
    expect(isTextEditingSafeShortcut('Shift+H')).toBe(false);
    // Alt alone is unsafe: Option+key inserts special characters on macOS.
    expect(isTextEditingSafeShortcut('Alt+H')).toBe(false);
  });
});

describe('matchesShortcut', () => {
  test('matches macOS Option letter bindings when the event key is a symbol', () => {
    const event = {
      key: '√', code: 'KeyV', ctrlKey: false, altKey: true, metaKey: false, shiftKey: false,
    } as KeyboardEvent;
    expect(matchesShortcut(event, 'Option+V')).toBe(true);
  });

  test('preserves the typed letter for shortcuts without Alt on other keyboard layouts', () => {
    const event = {
      key: 'a', code: 'KeyQ', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false,
    } as KeyboardEvent;
    expect(matchesShortcut(event, 'Ctrl+A')).toBe(true);
    expect(matchesShortcut(event, 'Ctrl+Q')).toBe(false);
  });

  test('does not trigger Ctrl+Alt shortcuts while Windows AltGr is composing text', () => {
    const event = {
      key: 'e',
      ctrlKey: true,
      altKey: true,
      metaKey: false,
      shiftKey: false,
      getModifierState: (modifier: string) => modifier === 'AltGraph',
    } as unknown as KeyboardEvent;

    expect(matchesShortcut(event, 'Ctrl+Alt+E')).toBe(false);
  });
});

describe('formatShortcutHint', () => {
  test('uses compact macOS glyphs', () => {
    expect(formatShortcutHint('CommandOrControl+K', { isMac: true })).toBe('⌘K');
    expect(formatShortcutHint('CommandOrControl+Shift+Alt+F', { isMac: true })).toBe('⌘⇧⌥F');
  });

  test('keeps the readable form elsewhere', () => {
    expect(formatShortcutHint('CommandOrControl+K', { isMac: false })).toBe('Ctrl+K');
    expect(formatShortcutHint('', { isMac: true })).toBe('');
  });
});

describe('plus key shortcuts', () => {
  const plusEvent = {
    key: '+', code: 'Equal', ctrlKey: true, altKey: false, metaKey: false, shiftKey: true,
  } as KeyboardEvent;

  test.each([
    'Ctrl+Shift++',
    'Ctrl+Shift+Plus',
    'control+shift+pLuS',
    ' Ctrl + Shift + + ',
  ])('parses the plus key in %s', (shortcut) => {
    expect(parseShortcut(shortcut)).toEqual({
      key: '+', alt: false, ctrl: true, shift: true, meta: false, commandOrControl: false,
    });
  });

  test('supports a bare or modified numpad plus without adding Shift', () => {
    const event = {
      key: '+', code: 'NumpadAdd', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false,
    } as KeyboardEvent;
    expect(parseShortcut('+')?.key).toBe('+');
    expect(matchesShortcut(event, '+')).toBe(true);
    expect(parseShortcut('Ctrl++')?.shift).toBe(false);
    expect(matchesShortcut({ ...event, ctrlKey: true } as KeyboardEvent, 'Ctrl++')).toBe(true);
  });

  test('records Plus, matches the original event and conflicts with older literal bindings', () => {
    const platform = { isMac: true };
    const recorded = formatShortcutFromEvent(plusEvent, platform) ?? '';
    expect(recorded).toBe('Ctrl+Shift+Plus');
    expect(matchesShortcut(plusEvent, recorded)).toBe(true);
    expect(getShortcutConflictSignature(recorded, platform)).toBe(getShortcutConflictSignature('Ctrl+Shift++', platform));
    expect(formatShortcutForDisplay(recorded, platform)).toBe('Ctrl+Shift++');
    expect(formatShortcutHint(recorded, platform)).toBe('⌃⇧+');
  });

  test('records the numpad plus with no implicit Shift or platform modifier', () => {
    const event = { ...plusEvent, code: 'NumpadAdd', ctrlKey: false, altKey: true, shiftKey: false } as KeyboardEvent;
    expect(formatShortcutFromEvent(event, { isMac: true })).toBe('Option+Plus');
    expect(formatShortcutFromEvent(event, { isMac: false })).toBe('Alt+Plus');
    expect(matchesShortcut(event, 'Alt+Plus')).toBe(true);
  });

  test('keeps Option letters, system shortcuts and modifier-only keys consistent with recording rules', () => {
    const platform = { isMac: true };
    const option = { ...plusEvent, ctrlKey: false, shiftKey: false, altKey: true } as KeyboardEvent;
    expect(formatShortcutFromEvent({ ...option, key: '√', code: 'KeyV' } as KeyboardEvent, platform)).toBe('Option+V');
    expect(formatShortcutFromEvent({ ...plusEvent, key: 'c' } as KeyboardEvent, platform)).toBeNull();
    expect(formatShortcutFromEvent({ ...plusEvent, key: 'Shift' } as KeyboardEvent, platform)).toBeNull();
    expect(formatShortcutFromEvent({ ...plusEvent, ctrlKey: false } as KeyboardEvent, platform)).toBeNull();
    expect(formatShortcutFromEvent({ ...plusEvent, key: '=' } as KeyboardEvent, platform)).toBe('Ctrl+Shift+=');
  });

  test.each(['Ctrl+Shift++', 'Ctrl+Shift+Plus'])('matches the recorded event with %s', (shortcut) => {
    expect(matchesShortcut(plusEvent, shortcut)).toBe(true);
  });

  test('matches a recorded macOS Command plus combination', () => {
    const event = { ...plusEvent, ctrlKey: false, metaKey: true } as KeyboardEvent;
    expect(matchesShortcut(event, 'Cmd+Shift++')).toBe(true);
  });

  test('preserves the logical key and exact modifier checks', () => {
    expect(matchesShortcut({ ...plusEvent, key: '=' } as KeyboardEvent, 'Ctrl+Shift++')).toBe(false);
    expect(matchesShortcut({ ...plusEvent, ctrlKey: false } as KeyboardEvent, 'Ctrl+Shift++')).toBe(false);
    expect(matchesShortcut({ ...plusEvent, shiftKey: false } as KeyboardEvent, 'Ctrl+Shift++')).toBe(false);
    expect(matchesShortcut({ ...plusEvent, altKey: true } as KeyboardEvent, 'Ctrl+Shift++')).toBe(false);
  });

  test('preserves the AltGraph exclusion for plus combinations', () => {
    const event = {
      ...plusEvent,
      altKey: true,
      getModifierState: (modifier: string) => modifier === 'AltGraph',
    } as KeyboardEvent;
    expect(formatShortcutFromEvent(event, { isMac: false })).toBeNull();
    expect(matchesShortcut(event, 'Ctrl+Alt+Shift++')).toBe(false);
  });

  test.each([undefined, '', '   ', 'Ctrl+', 'Shift+'])('rejects a missing key in %s', (shortcut) => {
    expect(parseShortcut(shortcut)).toBeNull();
    expect(isTextEditingSafeShortcut(shortcut)).toBe(false);
  });

  test('keeps text editing safety tied to a Cmd or Ctrl modifier', () => {
    expect(isTextEditingSafeShortcut('Ctrl+Shift++')).toBe(true);
    expect(isTextEditingSafeShortcut('Cmd++')).toBe(true);
    expect(isTextEditingSafeShortcut('+')).toBe(false);
    expect(isTextEditingSafeShortcut('Shift++')).toBe(false);
    expect(isTextEditingSafeShortcut('Option++')).toBe(false);
  });

  test.each([
    { isMac: false, expected: '+||shift|ctrl|' },
    { isMac: true, expected: '+||shift||meta' },
  ])('detects the same conflict for recorded and named plus on isMac=$isMac', ({ isMac, expected }) => {
    expect(getShortcutConflictSignature('CommandOrControl+Shift++', { isMac })).toBe(expected);
    expect(getShortcutConflictSignature('CommandOrControl+Shift+Plus', { isMac })).toBe(expected);
  });

  test.each([
    { shortcut: 'Ctrl+Shift++', isMac: false, expected: 'Ctrl+Shift++' },
    { shortcut: 'Ctrl+Shift+Plus', isMac: false, expected: 'Ctrl+Shift++' },
    { shortcut: 'Cmd+Shift++', isMac: true, expected: 'Cmd+Shift++' },
    { shortcut: 'Cmd+Shift+Plus', isMac: true, expected: 'Cmd+Shift++' },
    { shortcut: '+', isMac: false, expected: '+' },
  ])('displays the plus key in $shortcut on isMac=$isMac', ({ shortcut, isMac, expected }) => {
    expect(formatShortcutForDisplay(shortcut, { isMac })).toBe(expected);
  });

  test.each([
    { shortcut: 'CommandOrControl+Shift++', isMac: false, expected: 'Ctrl+Shift++' },
    { shortcut: 'CommandOrControl+Shift+Plus', isMac: false, expected: 'Ctrl+Shift++' },
    { shortcut: 'CommandOrControl+Shift++', isMac: true, expected: '⌘⇧+' },
    { shortcut: 'CommandOrControl+Shift+Plus', isMac: true, expected: '⌘⇧+' },
    { shortcut: 'Ctrl+Shift++', isMac: true, expected: '⌃⇧+' },
  ])('keeps the plus key in the hint for $shortcut on isMac=$isMac', ({ shortcut, isMac, expected }) => {
    expect(formatShortcutHint(shortcut, { isMac })).toBe(expected);
  });
});

describe('window zoom conflicts in Settings', () => {
  test.each([
    ['Cmd+Shift++', true, false],
    ['Ctrl+Shift+Plus', false, true],
    ['CommandOrControl++', true, true],
    ['CommandOrControl+Shift+Plus', true, true],
    ['Ctrl+=', false, true],
    ['Cmd+Minus', true, false],
    ['CommandOrControl+0', true, true],
    ['Ctrl+Alt+Shift++', false, false],
    ['Cmd+Ctrl+Plus', false, false],
    ['Option++', false, false],
    ['Ctrl+', false, false],
    ['', false, false],
  ] as const)('checks %s against the platform zoom bindings', (shortcut, mac, other) => {
    expect(isWindowZoomShortcut(shortcut, { isMac: true })).toBe(mac);
    expect(isWindowZoomShortcut(shortcut, { isMac: false })).toBe(other);
  });
});
