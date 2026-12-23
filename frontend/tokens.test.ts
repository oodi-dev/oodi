import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { BaseTheme, Theme } from './src/generated/protocol';
import { createAstryxTheme } from './src/lib/astryx-theme';
import { contrastRatio, mix, readableColor } from './src/ui/color';
import {
  activeLineColor,
  colorTokens,
  createTokens,
  SELECTED_TEXT,
  terminalColorMode,
  tokenStyleSheet,
  TOUCH_MEDIA,
  TOUCH_TOKENS,
  type Tokens,
} from './src/ui/tokens';
import { FALLBACK_DARK_THEME, FALLBACK_LIGHT_THEME } from './src/state/startupTheme';

const inputs = (palette: Theme, scheme?: BaseTheme) => ({
  palette,
  scheme,
  fontFamily: 'JetBrains Mono',
  animations: true,
});

describe('tokens', () => {
  test('take the palette, sans for UI and headings, and the terminal font for code', () => {
    const tokens = createTokens(inputs(FALLBACK_DARK_THEME));
    expect(tokens['--color-background-body']).toBe(FALLBACK_DARK_THEME.background);
    expect(tokens['--color-accent']).toBe(FALLBACK_DARK_THEME.blue);
    expect(tokens['--font-family-body']).toStartWith('"Geist Variable", ');
    expect(tokens['--font-family-heading']).toStartWith('"Geist Variable", ');
    expect(tokens['--font-family-code']).toStartWith('"JetBrains Mono", ');
  });

  test('replace malformed colors, which could end a declaration', () => {
    const bad = [
      '#fff; } body { display: none',
      '#12;456',
      '#gggggg',
      'red',
      '',
      '#12345678',
      undefined as unknown as string,
    ];
    for (const [fallback, mode] of [
      [FALLBACK_DARK_THEME, 'dark'],
      [FALLBACK_LIGHT_THEME, 'light'],
    ] as const) {
      const expected = createTokens(inputs(fallback));
      for (const value of bad) {
        // One of them, while the rest still says light or dark.
        for (const name of Object.keys(fallback) as (keyof Theme)[]) {
          const palette = { ...fallback, [name]: value };
          expect(terminalColorMode(palette)).toBe(mode);
          expect(activeLineColor(palette)).toBe(activeLineColor(fallback));
          const tokens = createTokens(inputs(palette, { base09: value } as BaseTheme));
          expect(tokens).toEqual(expected);
          expect(createAstryxTheme(tokens, inputs(palette)).localTokens).toEqual(
            createAstryxTheme(expected, inputs(fallback)).localTokens,
          );
        }
      }
    }
    const all = Object.fromEntries(Object.keys(FALLBACK_DARK_THEME).map((name) => [name, bad[0]])) as unknown as Theme;
    expect(createTokens(inputs(all))).toEqual(createTokens(inputs(FALLBACK_DARK_THEME)));
  });

  test('quote font names, but not generic ones', () => {
    const code = (fontFamily: string) =>
      createTokens({ ...inputs(FALLBACK_DARK_THEME), fontFamily })['--font-family-code'].split(', ')[0];
    expect(code('monospace')).toBe('monospace');
    expect(code('0xProto')).toBe('"0xProto"');
    expect(code('a"; } b')).toBe('"a\\"; } b"');
  });

  test('keep durations above 0 without animations', () => {
    const tokens = createTokens({ ...inputs(FALLBACK_DARK_THEME), animations: false });
    const durations = Object.entries(tokens).filter(([name]) => name.startsWith('--duration-'));
    expect(durations.length).toBeGreaterThan(0);
    for (const [, value] of durations) expect(value).toBe('5ms');
  });

  test('are all set on the root, with the touch sizes in a media query', () => {
    const tokens = createTokens(inputs(FALLBACK_LIGHT_THEME));
    const [root, touch] = tokenStyleSheet(tokens, 'light').split(`@media ${TOUCH_MEDIA}`);
    expect(root).toContain('color-scheme: light;');
    for (const [name, value] of Object.entries(tokens)) expect(root).toContain(`\n${name}: ${value};`);
    for (const [name, value] of Object.entries(TOUCH_TOKENS)) expect(touch).toContain(`\n${name}: ${value};`);
    expect(Object.keys(tokens)).toContainValues(Object.keys(TOUCH_TOKENS));
  });

  test('adopt light palettes and maintain readable secondary and status text', () => {
    const palette = { ...FALLBACK_DARK_THEME, background: '#ffffff', foreground: '#333333' };
    expect(terminalColorMode(FALLBACK_DARK_THEME)).toBe('dark');
    expect(terminalColorMode(FALLBACK_LIGHT_THEME)).toBe('light');
    expect(terminalColorMode(palette)).toBe('light');
    const tokens = colorTokens(palette);
    for (const token of ['text-primary', 'text-secondary', 'text-accent', 'error', 'warning', 'success'] as const) {
      expect(contrastRatio(tokens[`--color-${token}`], tokens['--color-background-popover'])).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  test('keep avatar initials readable whatever the palette', () => {
    for (const palette of [FALLBACK_DARK_THEME, FALLBACK_LIGHT_THEME]) {
      for (const blue of [palette.blue, palette.background, '#808080']) {
        const tokens = colorTokens({ ...palette, blue });
        expect(contrastRatio(tokens['--color-on-accent'], tokens['--color-accent'])).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

// Until the migration to src/ui/ ends.
describe('the Astryx theme', () => {
  const tokens = createTokens(inputs(FALLBACK_DARK_THEME));
  const theme = createAstryxTheme(tokens, inputs(FALLBACK_DARK_THEME));

  test('has the same values', () => {
    for (const [name, value] of Object.entries(tokens)) expect((theme.tokens as Tokens)[name as '--']).toBe(value);
    expect(theme.localTokens?.['--astryx-theme-neutral-color-status-fill-error']).toBe(FALLBACK_DARK_THEME.red);
  });

  test('has the same type sizes on touch devices', () => {
    // The neutral theme's one adaptation, for `TOUCH_MEDIA`.
    const [rule] = theme.__adaptationRules!;
    expect(theme.__adaptationRules).toHaveLength(1);
    expect(rule.tokens as Tokens).toMatchObject(TOUCH_TOKENS);
  });

  test('takes the text colors of selected rows and segments, and the slider thumb', () => {
    const { item, slider, ...components } = theme.components!;
    for (const name of SELECTED_TEXT)
      expect((item!.selected as Tokens)[`--color-text-${name}`]).toBe(tokens[`--on-selected-text-${name}`]);
    expect((components['segmented-control-item']!.base as Tokens)['--color-text-secondary']).toBe(
      tokens['--on-neutral-text-secondary'],
    );
    expect((slider!.base as Tokens)['--color-accent']).toBe(tokens['--color-thumb']);
    // Gray, from `activeLineColor`.
    expect(components['tab-indicator']!.selected).toEqual({
      backgroundColor: 'var(--btm-tab-line, var(--color-accent))',
    });
  });
});

describe('readableColor', () => {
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

/** Each text, icon, and control color with the fills it is drawn on, computed from the tokens as the browser does. */
function checks(palette: Theme, base?: BaseTheme): Check[] {
  const tokens = colorTokens(palette, base);
  const token = (name: string) => tokens[`--color-${name}`];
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
    const button =
      status === 'error' ? states(muted, token('error-overlay-hover'), token('error-overlay-pressed')) : {};
    check(`on muted ${status}`, token(`on-${status}-muted`), { ...states(muted), ...suffix(', button', button) });
  }
  const onSelected = states(selected);
  const keyCaps = states(suffix(', neutral', under(token('neutral'), selected)));
  for (const name of SELECTED_TEXT) {
    const color = tokens[`--on-selected-text-${name}`];
    check(`selected ${name}`, color, name === 'primary' ? { ...onSelected, ...keyCaps } : onSelected);
  }
  check('segment', tokens['--on-neutral-text-secondary'], states(neutral));

  check('accent control', token('accent'), surfaces, 3);
  check('control border', token('border-emphasized'), surfaces, 3);
  check('secondary icon', token('icon-secondary'), { ...rows, ...states(neutral) }, 3);
  // State shapes cut a neutral StatusDot's plate with its ink.
  check(
    'state shape',
    token('icon-secondary'),
    { ink: token('background-surface'), 'gray token': token('background-gray') },
    3,
  );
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
  check('slider thumb', token('thumb'), { track: token('track') }, 3);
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
    const dark = colorTokens(FALLBACK_DARK_THEME);
    expect(dark['--color-text-primary']).toBe(FALLBACK_DARK_THEME.foreground);
    expect(dark['--color-text-green']).toBe(FALLBACK_DARK_THEME.green);
    expect(dark['--color-text-red']).toBe(FALLBACK_DARK_THEME.red);
    const light = colorTokens(FALLBACK_LIGHT_THEME);
    expect(light['--color-text-primary']).toBe(FALLBACK_LIGHT_THEME.foreground);
    for (const [tokens, { blue }] of [
      [dark, FALLBACK_DARK_THEME],
      [light, FALLBACK_LIGHT_THEME],
    ] as const) {
      expect(tokens['--color-accent']).toBe(blue);
      expect(tokens['--color-thumb']).toBe(blue);
    }
  });

  test('draws the active line gray, from the text color', () => {
    for (const palette of [FALLBACK_DARK_THEME, FALLBACK_LIGHT_THEME]) {
      const line = activeLineColor(palette);
      expect(contrastRatio(line, palette.foreground)).toBeGreaterThan(1.5);
      expect(line).not.toBe(palette.blue);
    }
  });

  test('keeps secondary text apart from primary', () => {
    for (const file of files) {
      const tokens = colorTokens(readScheme(file).palette);
      expect(contrastRatio(tokens['--color-text-primary'], tokens['--color-text-secondary'])).toBeGreaterThan(1.1);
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
      expect(() => colorTokens(fill(() => value))).not.toThrow();
    }
    // Below the minimum only where black and white are too.
    const reads = (text: string, { fills, minimum }: Check) =>
      Object.values(fills).every((background) => contrastRatio(text, background) >= minimum);
    for (let round = 0; round < 50; round++) {
      // The browser blends a hovered link itself.
      for (const check of checks(fill(color)).filter((check) => check.name !== 'hovered link')) {
        expect(check.color).toMatch(/^#[0-9a-f]{6}$/);
        const possible = reads('#000000', check) || reads('#ffffff', check);
        if (possible) expect(failures([check])).toEqual([]);
      }
    }
  });
});
