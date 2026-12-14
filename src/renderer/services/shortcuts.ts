import { getWindowZoomAction } from '../../common/windowZoomShortcut';

type ParsedShortcut = {
  key: string;
  alt: boolean;
  ctrl: boolean;
  shift: boolean;
  meta: boolean;
  commandOrControl: boolean;
};

type ShortcutPlatformOptions = {
  isMac?: boolean;
};

type ModifierKey = 'alt' | 'ctrl' | 'shift' | 'meta';

const modifierAliases: Record<string, ModifierKey> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  cmd: 'meta',
  command: 'meta',
  meta: 'meta',
  win: 'meta',
  super: 'meta',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
};

const commandOrControlAliases = new Set([
  'cmdorctrl',
  'commandorcontrol',
  'cmdorcontrol',
  'ctrlorcmd',
  'ctrlorcommand',
]);

const keyAliases: Record<string, string> = {
  esc: 'escape',
  escape: 'escape',
  return: 'enter',
  enter: 'enter',
  space: ' ',
  spacebar: ' ',
  plus: '+',
  comma: ',',
  period: '.',
  dot: '.',
  minus: '-',
  dash: '-',
  backspace: 'backspace',
  delete: 'delete',
  del: 'delete',
  tab: 'tab',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  arrowup: 'arrowup',
  arrowdown: 'arrowdown',
  arrowleft: 'arrowleft',
  arrowright: 'arrowright',
  pageup: 'pageup',
  pagedown: 'pagedown',
  home: 'home',
  end: 'end',
  insert: 'insert',
};

const normalizeToken = (token: string) => token.trim().toLowerCase();

const tokenizeShortcut = (shortcut: string): string[] => {
  const value = shortcut.trim();
  const tokens = value.split('+').map(token => token.trim()).filter(Boolean);
  // Older recordings used '+' as both the last key and the separator.
  if (value === '+' || /\+\s*\+$/.test(value)) tokens.push('+');
  return tokens;
};

const normalizeKey = (key: string) => {
  if (key === ' ') return ' ';
  const normalized = normalizeToken(key);
  return keyAliases[normalized] ?? normalized;
};

const shortcutEventKey = (event: KeyboardEvent): string | null => {
  if (event.getModifierState?.('AltGraph')) return null;
  // Option+letter can produce a symbol. Record and match the same physical letter in that case.
  return event.altKey && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key;
};

const recordedKeyNames: Record<string, string> = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  ' ': 'Space', '+': 'Plus', Escape: 'Esc', Enter: 'Enter', Backspace: 'Backspace',
  Delete: 'Delete', Tab: 'Tab',
};

export const formatShortcutFromEvent = (
  event: KeyboardEvent,
  options: ShortcutPlatformOptions,
): string | null => {
  if (['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) return null;
  if (!event.metaKey && !event.ctrlKey && !event.altKey) return null;
  const mainKey = shortcutEventKey(event);
  if (!mainKey) return null;

  // Keep clipboard, undo, select-all, quit and close shortcuts available to the system.
  const key = event.key.toLowerCase();
  if (event.metaKey && ['c', 'v', 'x', 'z', 'y', 'a', 'q', 'w'].includes(key)) return null;
  if (event.ctrlKey && ['c', 'v', 'x', 'z', 'y', 'a', 'w'].includes(key)) return null;

  const parts: string[] = [];
  if (event.metaKey) parts.push('Cmd');
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push(options.isMac ? 'Option' : 'Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(recordedKeyNames[mainKey] ?? (mainKey.length === 1 ? mainKey.toUpperCase() : mainKey));
  return parts.join('+');
};

export const parseShortcut = (shortcut?: string): ParsedShortcut | null => {
  if (!shortcut) return null;
  const tokens = tokenizeShortcut(shortcut);

  if (tokens.length === 0) return null;

  const parsed: ParsedShortcut = {
    key: '',
    alt: false,
    ctrl: false,
    shift: false,
    meta: false,
    commandOrControl: false,
  };

  for (const token of tokens) {
    const normalized = normalizeToken(token);
    if (commandOrControlAliases.has(normalized)) {
      parsed.commandOrControl = true;
      continue;
    }
    const modifier = modifierAliases[normalized];
    if (modifier) {
      parsed[modifier] = true;
      continue;
    }
    parsed.key = normalizeKey(token);
  }

  if (!parsed.key) return null;
  return parsed;
};

// A shortcut carrying a Cmd/Ctrl modifier cannot be produced by plain typing,
// so it is safe to run while a text field is focused. Alt alone is excluded
// because Option+key inserts special characters on macOS.
export const isTextEditingSafeShortcut = (shortcut?: string): boolean => {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return false;
  return parsed.commandOrControl || parsed.ctrl || parsed.meta;
};

export const matchesShortcut = (event: KeyboardEvent, shortcut?: string): boolean => {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return false;
  const key = shortcutEventKey(event);
  if (!key || normalizeKey(key) !== parsed.key) return false;

  if (event.altKey !== parsed.alt) return false;
  if (event.shiftKey !== parsed.shift) return false;

  if (parsed.commandOrControl) {
    if (!event.ctrlKey && !event.metaKey) return false;
  } else {
    if (event.ctrlKey !== parsed.ctrl) return false;
    if (event.metaKey !== parsed.meta) return false;
  }

  return true;
};

const formatKeyForDisplay = (key: string): string => {
  const normalized = normalizeKey(key);
  const displayKeyMap: Record<string, string> = {
    ' ': 'Space',
    escape: 'Esc',
    enter: 'Enter',
    backspace: 'Backspace',
    delete: 'Delete',
    tab: 'Tab',
    arrowup: 'Up',
    arrowdown: 'Down',
    arrowleft: 'Left',
    arrowright: 'Right',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    home: 'Home',
    end: 'End',
    insert: 'Insert',
    ',': ',',
    '.': '.',
    '-': '-',
  };
  return displayKeyMap[normalized] ?? (normalized.length === 1 ? normalized.toUpperCase() : key);
};

const shortcutDisplayTokens = (shortcut: string | undefined, options: ShortcutPlatformOptions): string[] => {
  if (!shortcut) return [];
  return tokenizeShortcut(shortcut).map((token) => {
    const normalized = normalizeToken(token);
    if (commandOrControlAliases.has(normalized)) {
      return options.isMac ? 'Cmd' : 'Ctrl';
    }
    const modifier = modifierAliases[normalized];
    if (modifier === 'meta') return 'Cmd';
    if (modifier === 'ctrl') return 'Ctrl';
    if (modifier === 'alt') return options.isMac ? 'Option' : 'Alt';
    if (modifier === 'shift') return 'Shift';
    return formatKeyForDisplay(token);
  });
};

export const formatShortcutForDisplay = (
  shortcut?: string,
  options: ShortcutPlatformOptions = {},
): string => shortcutDisplayTokens(shortcut, options).join('+');

const parsePlatformShortcut = (shortcut: string | undefined, options: ShortcutPlatformOptions) => {
  const parsed = parseShortcut(shortcut);
  if (parsed?.commandOrControl) {
    parsed.ctrl = !options.isMac;
    parsed.meta = Boolean(options.isMac);
  }
  return parsed;
};

// A saved binding may predate window zoom or come from a different platform.
export const isWindowZoomShortcut = (shortcut: string, options: ShortcutPlatformOptions): boolean => {
  const parsed = parsePlatformShortcut(shortcut, options);
  if (!parsed) return false;
  return getWindowZoomAction({
    key: parsed.key, control: parsed.ctrl, meta: parsed.meta, alt: parsed.alt,
  }, Boolean(options.isMac)) !== null;
};

export const getShortcutConflictSignature = (
  shortcut?: string,
  options: ShortcutPlatformOptions = {},
): string | null => {
  const parsed = parsePlatformShortcut(shortcut, options);
  if (!parsed) return null;

  return [
    parsed.key,
    parsed.alt ? 'alt' : '',
    parsed.shift ? 'shift' : '',
    parsed.ctrl ? 'ctrl' : '',
    parsed.meta ? 'meta' : '',
  ].join('|');
};

const MAC_MODIFIER_GLYPHS: Record<string, string> = {
  Cmd: '⌘',
  Ctrl: '⌃',
  Option: '⌥',
  Shift: '⇧',
};

// Compact form for tooltips: "⌘K" on macOS, "Ctrl+K" elsewhere.
export const formatShortcutHint = (
  shortcut?: string,
  options: ShortcutPlatformOptions = {},
): string => {
  const tokens = shortcutDisplayTokens(shortcut, options);
  if (!options.isMac) return tokens.join('+');
  return tokens.map(token => MAC_MODIFIER_GLYPHS[token] ?? token).join('');
};
