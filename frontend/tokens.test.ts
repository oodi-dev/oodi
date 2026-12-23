import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { BaseTheme, Theme } from './src/generated/protocol';
import { checks, parseScheme, type Check } from './src/ui/gallery/contrast';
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
    // At 7:1 no color works. Keep the best intermediate step.
    expect(readableColor('#ffffff', ['#000000', '#ffffff'], 7)).toBe('#737373');
    expect(readableColor('#767676', ['#000000', '#ffffff'])).toBe('#767676');
    expect(readableColor('nonsense', '#ffffff')).toBe('nonsense');
  });
});

const COLORS = path.join(import.meta.dir, '..', 'extras', 'colors');
const readScheme = (file: string) => parseScheme(readFileSync(path.join(COLORS, file), 'utf8'));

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

  test('reads on badges in a selected row whose tint is far from theirs', () => {
    for (const [name, colors] of [
      ['selected red', { background: '#1e8b14', foreground: '#77da9c', blue: '#3303dc', red: '#5574bd' }],
      ['selected secondary', { background: '#748116', foreground: '#8e1348', blue: '#e0f7ad', brightBlack: '#808080' }],
    ] as const) {
      const check = checks({ ...FALLBACK_DARK_THEME, ...colors }).filter((check) => check.name === name);
      expect(check).toHaveLength(1);
      expect(Object.keys(check[0].fills).some((fill) => fill.endsWith(' tint'))).toBe(true);
      expect(failures(check)).toEqual([]);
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
