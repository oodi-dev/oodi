import { expect, test } from 'bun:test';
import { resolveDisplay, splitDisplayUpdate } from './src/state/displayPreferences';
import type { ClientConfig } from './src/state/types';

const server = {
  team_url: 'https://team.example',
  appearance: 'auto',
  animations: true,
  terminal: { fontSize: 17, fontFamily: 'Mono', fontWeight: 300, cursorBlink: true },
  fonts: [{ family: 'Fixed', weight_min: 400, weight_max: 400 }],
  dark_source: '[theme-dark]',
  light_source: 'day',
  dark_theme: { background: 'black' },
  light_theme: { background: 'white' },
  color_schemes: ['day', 'night'],
  color_scheme_themes: { night: { background: 'navy' }, day: { background: 'white' } },
  color_scheme_palettes: { night: { base09: 'orange' }, '[theme-dark]': { base09: 'red' } },
} as unknown as ClientConfig;

test('each display choice stays out of team file and socket updates', () => {
  const personal = {
    appearance: 'light' as const,
    animations: false,
    colors_dark: 'night',
    colors_light: 'day',
    font_size: 20,
    font_weight: 600,
    font_family: 'Fixed',
  };
  const shared = { cursor_blink: false, prefix: 'C-x', toolbar_blur: 0 };
  const update = { ...personal, ...shared };
  expect(splitDisplayUpdate(update, true)).toEqual({ personal, shared });
  expect(splitDisplayUpdate(update, false)).toEqual({ personal: {}, shared: update });
  expect(resolveDisplay({ ...server, team_url: null }, personal, 'dark').appearance).toBe('auto');
});

test('auto is local, missing schemes fall back and live defaults fill only unset fields', () => {
  const prefs = { animations: false, colors_dark: 'night', colors_light: 'gone', font_size: 17 };
  const dark = resolveDisplay(server, prefs, 'dark');
  expect(dark.theme).toEqual({ background: 'navy' });
  expect(dark.color_palette.base09).toBe('orange');
  expect(dark.color_scheme).toBe('night');
  expect(server.dark_theme.background).toBe('black');
  const next = { ...server, terminal: { ...server.terminal, fontSize: 23, fontWeight: 600 } };
  const light = resolveDisplay(next, prefs, 'light');
  expect(light.theme).toEqual(server.light_theme);
  expect(light.color_scheme).toBe('day');
  expect(light.animations).toBe(false);
  expect(light.terminal).toEqual({ ...server.terminal, fontWeight: 600 });
  const restored = resolveDisplay(next, {}, 'dark');
  expect(restored.color_palette.base09).toBe('red');
  expect(restored.terminal.fontSize).toBe(23);
  expect(restored.animations).toBe(true);
});

test('family weight limits affect rendering without pinning a server default', () => {
  expect(resolveDisplay(server, { font_family: 'Fixed' }, 'dark').terminal.fontWeight).toBe(400);
  expect(resolveDisplay(server, { font_family: 'My custom font' }, 'dark').terminal.fontWeight).toBe(300);
});
