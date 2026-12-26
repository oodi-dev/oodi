/** Key names in hints and binds: `ctrl+p`, tmux's `C-p`, `esc`, `G`. */
import type { KeyModifiers } from '../lib/paneTerminal';
import { IS_MAC } from '../lib/nvimKeys';

/** `KeyboardEvent.key` values with the names hints use. */
export const KEY_NAMES: Record<string, string> = {
  ' ': 'space',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

const MODIFIERS = new Set(['ctrl', 'alt', 'shift', 'mod']);
const TMUX_MODIFIERS: Record<string, string> = { C: 'ctrl', M: 'alt', S: 'shift' };

/** Split `ctrl+p` or tmux-style `C-p` into modifiers and the final key. */
export function parseKeys(keys: string): { modifiers: string[]; key: string } {
  const tmux = keys.match(/^((?:[CMS]-)+)(.+)$/);
  if (tmux) {
    const modifiers = tmux[1]
      .split('-')
      .filter(Boolean)
      .map((m) => TMUX_MODIFIERS[m]);
    return { modifiers, key: tmux[2] };
  }
  const parts = keys.length > 1 ? keys.split('+') : [keys];
  if (parts.length > 1 && parts.slice(0, -1).every((part) => MODIFIERS.has(part.toLowerCase()))) {
    return { modifiers: parts.slice(0, -1).map((part) => part.toLowerCase()), key: parts[parts.length - 1] };
  }
  return { modifiers: [], key: keys };
}

/** What a cap shows, and what it is called. */
type Key = { cap: string; name: string };
const key = (cap: string, name = cap): Key => ({ cap, name });

const modifierKeys = (isApple: boolean): Record<string, Key> =>
  isApple
    ? { ctrl: key('⌃', 'Control'), alt: key('⌥', 'Option'), shift: key('⇧', 'Shift'), mod: key('⌘', 'Command') }
    : { ctrl: key('Ctrl'), alt: key('Alt'), shift: key('Shift'), mod: key('Ctrl') };

const NAMED_KEYS: Record<string, Key> = {
  enter: key('↵', 'Enter'),
  return: key('↵', 'Enter'),
  backspace: key('⌫', 'Backspace'),
  esc: key('Esc'),
  escape: key('Esc'),
  tab: key('Tab'),
  space: key('Space'),
  up: key('↑', 'Up'),
  down: key('↓', 'Down'),
  left: key('←', 'Left'),
  right: key('→', 'Right'),
  plus: key('+', 'Plus'),
  pageup: key('PgUp', 'Page Up'),
  pagedown: key('PgDn', 'Page Down'),
};

/** The caps to draw, in order. Other keys stay as typed, as `x` and `X` are different binds. */
export function keyCaps(keys: string, isApple = IS_MAC): Key[] {
  const { modifiers, key: last } = parseKeys(keys);
  const named = KEY_NAMES[last] ?? last;
  const names = modifierKeys(isApple);
  return [...modifiers.map((modifier) => names[modifier]), NAMED_KEYS[named.toLowerCase()] ?? key(named)];
}

/** The keys in words: `Ctrl+P`, `Esc`. */
export const keyText = (keys: string, isApple = IS_MAC) =>
  keyCaps(keys, isApple)
    .map(({ name }) => name)
    .join('+');

// Hint key names as KeyboardEvent.key values.
const KEY_VALUES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(KEY_NAMES).map(([value, name]) => [name, value])),
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
};

/** The key and modifiers a hint key such as `ctrl+d`, `G`, or `esc` stands for. */
export function hintKey(keys: string): { key: string; modifiers: KeyModifiers } {
  const { modifiers, key } = parseKeys(keys);
  const value = KEY_VALUES[key.toLowerCase()] ?? key;
  return {
    key: value,
    modifiers: {
      ctrlKey: modifiers.includes('ctrl'),
      altKey: modifiers.includes('alt'),
      shiftKey: modifiers.includes('shift') || (value.length === 1 && value !== value.toLowerCase()),
    },
  };
}

/** The key belongs to an input method, such as Enter picking a conversion. Safari only says so by code 229. */
export const isComposing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
