import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { BaseTheme, Theme } from './src/generated/protocol';
import {
  activeLineColor,
  createOodiTheme,
  readableColor,
  contrastRatio,
  terminalColorMode,
} from './src/lib/astryx-theme';
import { mix } from './src/lib/chrome-colors';
import { FALLBACK_DARK_THEME, FALLBACK_LIGHT_THEME } from './src/state/startupTheme';

describe('terminal-derived Astryx theme', () => {
  test('uses the palette, sans for UI and headings, and the terminal font for code', () => {
    const theme = createOodiTheme(FALLBACK_DARK_THEME, 'JetBrains Mono', true);
    expect(theme.tokens['--color-background-body']).toBe(FALLBACK_DARK_THEME.background);
    expect(theme.tokens['--color-accent']).toBe(FALLBACK_DARK_THEME.blue);
    expect(theme.tokens['--font-family-body']).toContain('Geist Variable');
    expect(theme.tokens['--font-family-heading']).toContain('Geist Variable');
    expect(theme.tokens['--font-family-code']).toContain('JetBrains Mono');
    expect(theme.localTokens?.['--astryx-theme-neutral-color-status-fill-error']).toBe(FALLBACK_DARK_THEME.red);
  });

  test('adopts light palettes and maintains readable secondary and status text', () => {
    const palette = { ...FALLBACK_DARK_THEME, background: '#ffffff', foreground: '#333333' };
    expect(terminalColorMode(FALLBACK_DARK_THEME)).toBe('dark');
    expect(terminalColorMode(FALLBACK_LIGHT_THEME)).toBe('light');
    expect(terminalColorMode(palette)).toBe('light');
    const theme = createOodiTheme(palette, 'Fira Code', true);
    const background = theme.tokens['--color-background-popover'] as string;
    for (const token of [
      '--color-text-primary',
      '--color-text-secondary',
      '--color-text-accent',
      '--color-error',
      '--color-warning',
      '--color-success',
    ] as const) {
      expect(contrastRatio(theme.tokens[token] as string, background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('keeps avatar initials readable whatever the palette', () => {
    for (const palette of [FALLBACK_DARK_THEME, FALLBACK_LIGHT_THEME]) {
      for (const blue of [palette.blue, palette.background, '#808080']) {
        const { tokens } = createOodiTheme({ ...palette, blue }, 'Fira Code', true);
        const [ink, fill] = [tokens['--color-on-accent'] as string, tokens['--color-accent'] as string];
        expect(contrastRatio(ink, fill)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test('keeps sufficiently contrasted colors and repairs low contrast in either mode', () => {
    expect(readableColor('#ffffff', '#000000')).toBe('#ffffff');
    for (const background of ['#eeeeee', '#181818', '#808080']) {
      expect(contrastRatio(readableColor('#888888', background), background)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
  });

  test('checks every fill, and gets as close as it can', () => {
    const fills = ['#eeeeee', '#cccccc'];
    for (const fill of fills) expect(contrastRatio(readableColor('#888888', fills), fill)).toBeGreaterThanOrEqual(4.5);
    const onOwnTint = readableColor('#4272a4', (color) => [mix('#ffffff', color, 0.15)]);
    expect(contrastRatio(onOwnTint, mix('#ffffff', onOwnTint, 0.15))).toBeGreaterThanOrEqual(4.5);
    // Neither black nor white reads on both, so a color in between stays.
    expect(readableColor('#767676', ['#000000', '#ffffff'])).toBe('#767676');
    expect(readableColor('nonsense', '#ffffff')).toBe('nonsense');
  });
});

const COLORS = path.join(import.meta.dir, '..', 'extras', 'colors');
const HUES = ['blue', 'cyan', 'green', 'orange', 'pink', 'purple', 'red', 'teal', 'yellow'];

/** A base24 scheme's slots, and the palette the server maps them to (`BaseTheme::to_theme`). */
function readScheme(file: string): { base: BaseTheme; palette: Theme } {
  const slots = readFileSync(path.join(COLORS, file), 'utf8').matchAll(/^ +(base[0-9A-F]{2}): "(#[0-9a-f]{6})"/gim);
  const base = Object.fromEntries([...slots].map(([, slot, color]) => [slot.toLowerCase(), color])) as BaseTheme;
  expect(Object.keys(base)).toHaveLength(24);
  return { base, palette: toPalette(base as unknown as Record<string, string>) };
}

const toPalette = (b: Record<string, string>): Theme => ({
  foreground: b.base05,
  background: b.base00,
  cursor: b.base05,
  cursorAccent: b.base00,
  selectionBackground: b.base02,
  black: b.base00,
  red: b.base08,
  green: b.base0b,
  yellow: b.base0a,
  blue: b.base0d,
  magenta: b.base0e,
  cyan: b.base0c,
  white: b.base05,
  brightBlack: b.base03,
  brightRed: b.base12,
  brightGreen: b.base14,
  brightYellow: b.base13,
  brightBlue: b.base16,
  brightMagenta: b.base17,
  brightCyan: b.base15,
  brightWhite: b.base07,
});

type Fills = Record<string, string>;
interface Check {
  name: string;
  color: string;
  fills: Fills;
  minimum: number;
}

/** Each text, icon, and control color with the fills it is drawn on, computed from the theme as the browser does. */
function checks(palette: Theme, base?: BaseTheme): Check[] {
  const { tokens, components, localTokens } = createOodiTheme(palette, 'Fira Code', true, base);
  const token = (name: string) => (tokens as Record<string, string>)[`--color-${name}`];
  /** `fills` under a translucent one. */
  const under = (veil: string, fills: Fills): Fills => {
    const [r, g, b, alpha] = veil.match(/[\d.]+/g)!.map(Number);
    const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    return Object.fromEntries(Object.entries(fills).map(([name, fill]) => [name, mix(fill, hex, alpha)]));
  };
  const suffix = (text: string, fills: Fills): Fills =>
    Object.fromEntries(Object.entries(fills).map(([name, fill]) => [`${name}${text}`, fill]));
  const states = (fills: Fills, hover = token('overlay-hover'), pressed = token('overlay-pressed')): Fills => ({
    ...fills,
    ...suffix(', hovered', under(hover, fills)),
    ...suffix(', pressed', under(pressed, fills)),
  });
  const surfaces: Fills = {
    body: token('background-body'),
    surface: token('background-surface'),
    popover: token('background-popover'),
    muted: token('background-muted'),
  };
  const neutral = suffix(', neutral', under(token('neutral'), surfaces));
  const selected: Fills = { selected: token('accent-muted') };
  const rows = { ...states(surfaces), ...selected };
  const destructive = (state: string) =>
    (localTokens as Fills)[`--astryx-theme-neutral-color-destructive-overlay-${state}`];

  const list: Check[] = [];
  const check = (name: string, color: string, fills: Fills, minimum = 4.5) =>
    list.push({ name, color, fills, minimum });
  check('primary', token('text-primary'), { ...rows, ...states(neutral) });
  check('secondary', token('text-secondary'), { ...states(surfaces), ...neutral });
  check('gray', token('text-gray'), { ...surfaces, tint: token('background-gray') });
  for (const name of ['accent', 'success', 'warning', 'error']) check(name, token(`text-${name}`), rows);
  check('hovered link', mix(token('text-accent'), token('tint-hover'), 0.15), states(surfaces));
  for (const hue of HUES) {
    const color = token(`text-${hue}`);
    // Diffs tint added and removed lines with their own text color.
    const diff = ['green', 'red'].includes(hue)
      ? Object.fromEntries(Object.entries(surfaces).map(([name, fill]) => [name, mix(fill, color, 0.15)]))
      : {};
    check(hue, color, { ...rows, tint: token(`background-${hue}`), ...suffix(', diff row', diff) });
  }
  check('on accent', token('on-accent'), states({ accent: token('accent') }));
  for (const status of ['success', 'warning', 'error']) {
    const muted = { muted: token(`${status}-muted`) };
    check(`on ${status}`, token(`on-${status}`), { fill: token(status) });
    // A destructive button has overlays of its own.
    const button = status === 'error' ? states(muted, destructive('hover'), destructive('pressed')) : {};
    check(`on muted ${status}`, token(`on-${status}-muted`), { ...states(muted), ...suffix(', button', button) });
  }
  const onSelected = states(selected);
  const keyCaps = states(suffix(', neutral', under(token('neutral'), selected)));
  for (const [name, color] of Object.entries(components!.item!.selected as Fills))
    check(`selected ${name.slice(13)}`, color, name.endsWith('-primary') ? { ...onSelected, ...keyCaps } : onSelected);
  const segment = components!['segmented-control-item']!.base as Fills;
  check('segment', segment['--color-text-secondary'], states(neutral));

  check('accent control', token('accent'), surfaces, 3);
  check('control border', token('border-emphasized'), surfaces, 3);
  check('secondary icon', token('icon-secondary'), { ...rows, ...states(neutral) }, 3);
  // State shapes cut a neutral StatusDot's plate with its ink.
  check('state shape', token('icon-secondary'), { ink: token('background-surface'), 'gray token': token('background-gray') }, 3);
  // Amber in a blocked agent's yellow token.
  check('needs you shape', token('text-warning'), { 'yellow token': token('background-yellow') }, 3);
  // The bars shift 3% toward the text over the body (toolbar opacity 0) or a surface (1); tabs are hovered and pressed.
  const frame = (fill: string) => mix(token(fill), token('text-primary'), 0.03);
  check(
    'active line',
    activeLineColor(palette),
    {
      pane: token('background-body'),
      ...states({ bar: frame('background-body'), 'opaque bar': frame('background-surface') }),
      // Window thumbnails frame the active pane on a dialog and on the frame's 60% body fill.
      dialog: token('background-surface'),
      thumbnail: mix(token('background-surface'), token('background-body'), 0.6),
    },
    3,
  );
  check('slider thumb', (components!.slider!.base as Fills)['--color-accent'], { track: token('track') }, 3);
  return list;
}

const failures = (list: Check[]) =>
  list.flatMap(({ name, color, fills, minimum }) =>
    Object.entries(fills).flatMap(([fill, background]) => {
      const ratio = contrastRatio(color, background);
      return ratio >= minimum
        ? []
        : [`${name} (${color}) on ${fill} (${background}): ${ratio.toFixed(2)} < ${minimum}`];
    }),
  );

describe('contrast on every fill', () => {
  const files = readdirSync(COLORS).filter((file) => file.endsWith('.yml'));

  test('finds the bundled schemes', () => expect(files.length).toBeGreaterThanOrEqual(4));

  test.each(files)('%s', (file) => {
    const { base, palette } = readScheme(file);
    expect(failures(checks(palette, base))).toEqual([]);
  });

  test('keeps colors that already read', () => {
    const { tokens, components } = createOodiTheme(FALLBACK_DARK_THEME, 'Fira Code', true);
    expect(tokens['--color-text-primary']).toBe(FALLBACK_DARK_THEME.foreground);
    expect(tokens['--color-text-green']).toBe(FALLBACK_DARK_THEME.green);
    expect(tokens['--color-text-red']).toBe(FALLBACK_DARK_THEME.red);
    const light = createOodiTheme(FALLBACK_LIGHT_THEME, 'Fira Code', true);
    expect(light.tokens['--color-text-primary']).toBe(FALLBACK_LIGHT_THEME.foreground);
    for (const [theme, { blue }] of [
      [{ tokens, components }, FALLBACK_DARK_THEME],
      [light, FALLBACK_LIGHT_THEME],
    ] as const) {
      expect(theme.tokens['--color-accent']).toBe(blue);
      expect(theme.components!.slider!.base).toEqual({ '--color-accent': blue });
    }
  });

  test('draws the active line and tab underline gray, from the text color', () => {
    for (const palette of [FALLBACK_DARK_THEME, FALLBACK_LIGHT_THEME]) {
      const line = activeLineColor(palette);
      expect(contrastRatio(line, palette.foreground)).toBeGreaterThan(1.5);
      expect(line).not.toBe(palette.blue);
    }
    const { components } = createOodiTheme(FALLBACK_DARK_THEME, 'Fira Code', true);
    expect(components!['tab-indicator']!.selected).toEqual({
      backgroundColor: 'var(--btm-tab-line, var(--color-accent))',
    });
  });

  test('keeps secondary text apart from primary', () => {
    for (const file of files) {
      const { tokens } = createOodiTheme(readScheme(file).palette, 'Fira Code', true);
      const [primary, secondary] = ['primary', 'secondary'].map(
        (name) => (tokens as Record<string, string>)[`--color-text-${name}`],
      );
      expect(contrastRatio(primary, secondary)).toBeGreaterThan(1.1);
    }
  });

  test('takes any palette', () => {
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const color = () =>
      `#${Math.floor(random() * 0xffffff)
        .toString(16)
        .padStart(6, '0')}`;
    const keys = Object.keys(FALLBACK_DARK_THEME);
    const fill = (next: () => string) => Object.fromEntries(keys.map((key) => [key, next()])) as unknown as Theme;
    for (const value of ['#000000', '#ffffff', '#808080', '#777', '#12345678', 'red', '']) {
      expect(() =>
        createOodiTheme(
          fill(() => value),
          'Fira Code',
          true,
        ),
      ).not.toThrow();
    }
    // Below the minimum only where black and white are too.
    const reads = (text: string, { fills, minimum }: Check) =>
      Object.values(fills).every((background) => contrastRatio(text, background) >= minimum);
    for (let round = 0; round < 50; round++) {
      // Astryx blends a hovered link itself.
      for (const check of checks(fill(color)).filter((check) => check.name !== 'hovered link')) {
        expect(check.color).toMatch(/^#[0-9a-f]{6}$/);
        const possible = reads('#000000', check) || reads('#ffffff', check);
        if (possible) expect(failures([check])).toEqual([]);
      }
    }
  });
});
