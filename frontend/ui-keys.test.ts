import { describe, expect, test } from 'bun:test';
import { chord } from './src/ui/KeyHint';
import { keyCaps, keyText } from './src/ui/keys';

const caps = (keys: string, isApple = false) => keyCaps(keys, isApple).map(({ cap }) => cap);

test('the location bar gets hint symbols as text', () => {
  expect(chord('ctrl+shift+up')).toBe('^⇧↑');
  expect(chord('alt+enter')).toBe('⌥↵');
  expect(chord('esc')).toBe('esc');
});

describe('key caps', () => {
  test('keep the case of a bind, and name the rest', () => {
    expect(['x', 'X', '+', '-', 'F5', 'G'].map((keys) => caps(keys))).toEqual([
      ['x'],
      ['X'],
      ['+'],
      ['-'],
      ['F5'],
      ['G'],
    ]);
    expect(['esc', 'Escape', 'enter', ' ', 'ArrowUp', 'up', 'PageDown'].map((keys) => caps(keys)[0])).toEqual([
      'Esc',
      'Esc',
      '↵',
      'Space',
      '↑',
      '↑',
      'PgDn',
    ]);
  });

  test("read hints' and tmux's chords", () => {
    expect(caps('ctrl+shift+f')).toEqual(['Ctrl', 'Shift', 'f']);
    expect(caps('C-M-p')).toEqual(['Ctrl', 'Alt', 'p']);
    expect(caps('C-Space')).toEqual(['Ctrl', 'Space']);
    // Not a chord: `b` is no modifier.
    expect(caps('a+b')).toEqual(['a+b']);
  });

  test("follow the platform's modifiers, and say glyphs in words", () => {
    expect(caps('mod+enter')).toEqual(['Ctrl', '↵']);
    expect(caps('mod+enter', true)).toEqual(['⌘', '↵']);
    expect(keyText('mod+enter', true)).toBe('Command+Enter');
    expect(keyText('C-p', false)).toBe('Ctrl+p');
    expect(keyText('left', false)).toBe('Left');
  });
});
