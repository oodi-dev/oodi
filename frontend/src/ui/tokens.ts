/**
 * oodi's design tokens: semantic colors derived from the terminal palette, and
 * the spacing, type, radius, density, and motion scales, all as CSS variables.
 * `theme.css` maps them to Tailwind utilities. See docs/engineering/design-system.md.
 */
import type { CSSProperties } from 'react';
import { scaledSize } from './textScale';
import { FALLBACK_DARK_THEME, FALLBACK_LIGHT_THEME } from '../state/startupTheme';
import type { BaseTheme, Theme } from '../state/types';
import { chartColor, contrastRatio, luminance, mix, parseHex, readableColor, toHex, withAlpha } from './color';

/** CSS variable names with their values. */
export type Tokens = Record<`--${string}`, string>;

export type ColorMode = 'light' | 'dark';

/** `color` as `#rrggbb`, or null if it is none. */
function hexColor(color: string | null | undefined): string | null {
  const rgb = parseHex(color ?? '');
  return rgb && toHex(...rgb);
}

const palettes = new WeakMap<Theme, Theme>();

/**
 * `palette` with the default scheme's color for each malformed one. Schemes come
 * from files and URLs, and the server doesn't check their colors, which would
 * otherwise go into the stylesheet as they are.
 */
function safePalette(palette: Theme): Theme {
  let safe = palettes.get(palette);
  if (!safe) {
    const [background, foreground] = [hexColor(palette.background), hexColor(palette.foreground)];
    const light = background
      ? luminance(background) > luminance(foreground ?? '#808080')
      : foreground !== null && luminance(foreground) < luminance('#808080');
    const fallback = light ? FALLBACK_LIGHT_THEME : FALLBACK_DARK_THEME;
    safe = Object.fromEntries(
      Object.entries(fallback).map(([name, color]) => [name, hexColor(palette[name as keyof Theme]) ?? color]),
    ) as unknown as Theme;
    palettes.set(palette, safe);
  }
  return safe;
}

export function terminalColorMode(palette: Theme): ColorMode {
  const { background, foreground } = safePalette(palette);
  return luminance(background) > luminance(foreground) ? 'light' : 'dark';
}

// ── Color ────────────────────────────────────────────────────────────────────

// Alpha of the translucent fills, drawn over whatever is below.
const HOVER = 0.06;
const PRESSED = 0.12;
const NEUTRAL = 0.12;
/** The palette color in badges, tokens, and status fills. */
const TINT = 0.18;
/** The text's own color behind a diff row (`DiffRows`). */
const DIFF_TINT = 0.15;
/** The bars' shift toward the text (`--btm-frame-shift` in `index.css`). */
const FRAME_SHIFT = 0.03;

/** Where status text and secondary text on special fills start, before the palette's contrast is checked. */
const TEXT = {
  light: { success: '#2f7d33', warning: '#836700', error: '#c0262c', secondary: '#474747' },
  dark: { success: '#90ca90', warning: '#eec448', error: '#ffaea7', secondary: '#c6c6c6' },
};
/** As `TEXT`, on a status's own muted fill. */
const TEXT_ON_MUTED = {
  light: { success: '#00490b', warning: '#4b3900', error: '#76000c' },
  dark: { success: '#90ca90', warning: '#eec448', error: '#ffaea7' },
};

/** The surfaces, their tint, and the text color, which the rest is checked against. */
function baseColors(palette: Theme) {
  const background = palette.background;
  const surface = mix(background, palette.foreground, 0.05);
  const popover = mix(background, palette.foreground, 0.08);
  // Tints the fills. The text colors are checked against those, so they can't be the tint.
  const veil = readableColor(palette.foreground, popover);
  const mutedSurface = mix(background, veil, 0.08);
  const surfaces = [background, surface, popover, mutedSurface];
  const over = (fills: string[], alpha: number, color = veil) => fills.map((fill) => mix(fill, color, alpha));
  /** `fills` at rest, hovered, and pressed. */
  const states = (fills: string[], color = veil) => [
    ...fills,
    ...over(fills, HOVER, color),
    ...over(fills, PRESSED, color),
  ];
  const neutral = over(surfaces, NEUTRAL);
  const selected = mix(background, palette.blue, 0.2);
  const rows = [...states(surfaces), selected];

  const foreground = readableColor(veil, [...rows, ...states(neutral)]);
  // The bars at toolbar opacity 0 and 1.
  const bars = [background, surface].map((fill) => mix(fill, foreground, FRAME_SHIFT));
  return {
    background,
    surface,
    popover,
    mutedSurface,
    veil,
    surfaces,
    over,
    states,
    neutral,
    selected,
    rows,
    foreground,
    bars,
  };
}

const activeLines = new WeakMap<Theme, string>();

const BACKDROP = 0.9;
/** A pane's cover at its darkest and lightest, as what it covers can have any color. */
export const covered = (background: string) =>
  ['#000000', '#ffffff'].map((content) => mix(content, background, BACKDROP));

/**
 * The active pane's top line, the status bar's window underline, and the
 * active pane's frame in window thumbnails: the text color, quieter, at 3:1 on
 * the panes, on dialogs, and on the bars, hovered and pressed.
 */
export function activeLineColor(palette: Theme): string {
  let line = activeLines.get(palette);
  if (line === undefined) {
    const base = baseColors(safePalette(palette));
    line = readableColor(
      mix(base.foreground, base.background, 0.35),
      [base.background, base.surface, ...base.states(base.bars)],
      3,
    );
    activeLines.set(palette, line);
  }
  return line;
}

/**
 * The semantic colors. Text has 4.5:1 and essential icons and control edges
 * 3:1 on every fill they are drawn on (`tokens.test.ts`).
 */
export function colorTokens(source: Theme, scheme?: BaseTheme | null): Tokens {
  const palette = safePalette(source);
  const mode = terminalColorMode(palette);
  const {
    background,
    surface,
    popover,
    mutedSurface,
    veil,
    surfaces,
    over,
    states,
    neutral,
    selected,
    rows,
    foreground,
    bars,
  } = baseColors(palette);
  // Passes on a neutral fill only at rest. Passing hovered and pressed would make it
  // almost the primary color, which controls with that fill use instead.
  const secondary = readableColor(mix(foreground, background, 0.25), [...states(surfaces), ...covered(background)]);
  const disabled = mix(foreground, background, 0.5);
  const ink = (fill: string) => readableColor(background, states([fill]));
  const accent = readableColor(palette.blue, surfaces, 3);
  const accentText = readableColor(palette.blue, [...rows, ...neutral, ...states(bars), ...over(bars, NEUTRAL)]);
  // Fainter until a slider's thumb stands out, but still visible.
  const track =
    [0.3, 0.28, 0.26, 0.24, 0.22, 0.2]
      .map((amount) => mix(background, veil, amount))
      .find((fill) => contrastRatio(accent, fill) >= 3) ?? mix(background, veil, 0.2);
  const tokens: Tokens = {
    '--color-background-body': background,
    '--color-background-surface': surface,
    '--color-background-card': surface,
    '--color-background-popover': popover,
    '--color-background-muted': mutedSurface,
    '--color-background-inverted': foreground,
    '--color-text-primary': foreground,
    '--color-text-bright': readableColor(palette.brightWhite, states(neutral)),
    '--color-text-secondary': secondary,
    '--color-text-disabled': disabled,
    '--color-icon-primary': foreground,
    '--color-icon-secondary': secondary,
    '--color-icon-disabled': disabled,
    '--color-accent': accent,
    '--color-accent-muted': selected,
    '--color-on-accent': ink(accent),
    '--color-text-accent': accentText,
    '--color-icon-accent': accentText,
    '--color-border': mix(background, veil, 0.2),
    '--color-border-emphasized': readableColor(palette.brightBlack, surfaces, 3),
    // Validated with the dataviz palette checks on the bundled schemes; keep this order and these shades.
    '--color-data-categorical-blue': chartColor(palette.blue, background, 0),
    '--color-data-categorical-green': chartColor(palette.green, background, 1),
    '--color-data-categorical-purple': chartColor(palette.magenta, background, 0.25),
    '--color-data-categorical-cyan': chartColor(palette.cyan, background, 0.75),
    '--color-data-categorical-orange': chartColor(palette.yellow, background, 0.5),
    '--color-neutral': withAlpha(veil, NEUTRAL),
    '--color-overlay': withAlpha(background, 0.7),
    // Over a pane's content that waits or failed, which stays just visible.
    '--color-backdrop': withAlpha(background, BACKDROP),
    '--color-overlay-hover': withAlpha(veil, HOVER),
    '--color-overlay-pressed': withAlpha(veil, PRESSED),
    // A destructive button's own, over `--color-error-muted`.
    '--color-error-overlay-hover': withAlpha(palette.red, HOVER),
    '--color-error-overlay-pressed': withAlpha(palette.red, PRESSED),
    '--color-tint-hover': foreground,
    '--color-track': track,
    // Where the track can't get lighter, the thumb gets darker.
    '--color-thumb': readableColor(accent, track, 3),
    '--color-skeleton': mix(background, veil, 0.2),
    '--color-shadow': withAlpha(background, 0.4),
  };
  for (const [status, color] of [
    ['success', palette.green],
    ['warning', palette.yellow],
    ['error', palette.red],
  ] as const) {
    const fill = readableColor(color, popover);
    const muted = mix(background, color, TINT);
    const text = readableColor(TEXT[mode][status], rows);
    tokens[`--color-${status}`] = fill;
    tokens[`--color-${status}-muted`] = muted;
    tokens[`--color-on-${status}`] = ink(fill);
    tokens[`--color-text-${status}`] = text;
    tokens[`--color-icon-${status}`] = text;
    tokens[`--color-border-${status}`] = text;
    // A destructive button's overlays are the error color.
    tokens[`--color-on-${status}-muted`] = readableColor(TEXT_ON_MUTED[mode][status], [
      ...states([muted]),
      ...states([muted], color),
      // A banner's neutral buttons.
      ...states(over([muted], NEUTRAL)),
    ]);
  }
  const hues = {
    blue: palette.blue,
    cyan: palette.cyan,
    gray: palette.brightBlack,
    green: palette.green,
    // base09; base16 bright colors repeat the normal ones.
    orange: hexColor(scheme?.base09) ?? palette.brightRed,
    pink: palette.magenta,
    purple: palette.brightMagenta,
    red: palette.red,
    teal: palette.brightCyan,
    yellow: palette.yellow,
  };
  for (const [name, color] of Object.entries(hues)) {
    const tint = mix(background, color, TINT);
    // Gray is only drawn on its tint. The others are also plain text in rows; green and red in diffs.
    const fixed = [...(name === 'gray' ? surfaces : rows), tint];
    const text = readableColor(
      color,
      name === 'green' || name === 'red' ? (candidate) => [...fixed, ...over(surfaces, DIFF_TINT, candidate)] : fixed,
    );
    if (name === 'green' || name === 'red') tokens[`--color-diff-${name}`] = withAlpha(text, DIFF_TINT);
    tokens[`--color-background-${name}`] = tint;
    tokens[`--color-border-${name}`] = readableColor(color, surface, 3);
    tokens[`--color-text-${name}`] = text;
    tokens[`--color-icon-${name}`] = text;
  }
  // The selected block of a dot display has the text's color. On it are text and state marks.
  tokens['--on-inverted-text'] = readableColor(background, foreground);
  for (const name of ['success', 'warning', 'error', 'accent'])
    tokens[`--on-inverted-${name}`] = readableColor(tokens[`--color-text-${name}`], foreground, 3);
  // A segmented control's options: secondary text on a neutral fill, also hovered and pressed.
  tokens['--on-neutral-text-secondary'] = readableColor(TEXT[mode].secondary, states(neutral));
  // Selected rows have their own text colors, as they are tinted and pressed too. Badges keep their tint there.
  const onSelected = (color: string, fills: string[]) => readableColor(color, [...states([selected]), ...fills]);
  for (const name of SELECTED_TEXT) {
    tokens[`--on-selected-text-${name}`] =
      name === 'primary'
        ? // Key caps and neutral tokens.
          onSelected(foreground, states(over([selected], NEUTRAL)))
        : name === 'secondary'
          ? // State shapes in a gray badge.
            onSelected(TEXT[mode].secondary, [tokens['--color-background-gray']])
          : onSelected(tokens[`--color-text-${name}`], name in hues ? [tokens[`--color-background-${name}`]] : []);
  }
  return tokens;
}

/** The text colors a selected row replaces (`on-selected` in `theme.css`). */
export const SELECTED_TEXT = [
  'primary',
  'secondary',
  'accent',
  'success',
  'warning',
  'error',
  'blue',
  'cyan',
  'green',
  'orange',
  'pink',
  'purple',
  'red',
  'teal',
  'yellow',
] as const;

// ── Type ─────────────────────────────────────────────────────────────────────

/** The UI's font. */
const UI_FONT = { family: 'Geist Variable', fallbacks: 'system-ui, sans-serif, Symbols Nerd Font Mono' };
/** After the configured terminal font. The bundled Nerd Font covers icons (e.g. from Neovim) it lacks. */
const CODE_FALLBACKS = 'Symbols Nerd Font Mono, monospace';

/** Quoted unless it is a plain identifier, which may be generic (`monospace`). */
const fontFamily = (family: string, fallbacks: string) =>
  `${/^-?[A-Za-z_][\w-]*$/.test(family) ? family : JSON.stringify(family)}, ${fallbacks}`;

const TYPE_STEPS = {
  '2xs': -3,
  xs: -2,
  sm: -1,
  base: 0,
  lg: 1,
  xl: 2,
  '2xl': 3,
  '3xl': 4,
  '4xl': 5,
  '5xl': 6,
} as const;

interface TypeScale {
  /** The `base` step in pixels. */
  base: number;
  /** Each step's size relative to the one below. */
  ratio: number;
  /** The line heights of the steps that text roles use, in pixels. */
  lines: Record<'xs' | 'sm' | 'base' | 'lg' | 'xl' | '2xl', number>;
}

const POINTER_TYPE: TypeScale = {
  base: 14,
  ratio: 1.2,
  lines: { xs: 16, sm: 20, base: 20, lg: 24, xl: 28, '2xl': 32 },
};
/** Body text and inputs at 16px, below which iOS zooms into a focused field, with flatter headings. */
const TOUCH_TYPE: TypeScale = {
  base: 16,
  ratio: 1.1736,
  lines: { xs: 20, sm: 20, base: 24, lg: 28, xl: 32, '2xl': 36 },
};
/** Phones and tablets, where `TOUCH_TYPE` applies. */
export const TOUCH_MEDIA = '(width < 1024px) and (pointer: coarse)';

const typeSize = ({ base, ratio }: Pick<TypeScale, 'base' | 'ratio'>, step: number) => base * ratio ** step;

const WEIGHTS = { normal: 400, medium: 500, semibold: 600, bold: 700 };

/** Each text role's size and weight (`type-*` in `theme.css`). */
const TEXT_ROLES: Record<string, [keyof TypeScale['lines'], keyof typeof WEIGHTS]> = {
  body: ['base', 'normal'],
  label: ['base', 'medium'],
  code: ['base', 'normal'],
  large: ['lg', 'semibold'],
  supporting: ['sm', 'normal'],
  'heading-1': ['2xl', 'semibold'],
  'heading-2': ['xl', 'semibold'],
  'heading-3': ['lg', 'bold'],
  'heading-4': ['base', 'bold'],
  'heading-5': ['sm', 'semibold'],
  'heading-6': ['xs', 'semibold'],
};

const round = (value: number, digits: number) => String(Number(value.toFixed(digits)));

/** The sizes and line heights, which differ on touch devices. */
function typeSizeTokens(scale: TypeScale): Tokens {
  const tokens: Tokens = {};
  const pixels = (step: keyof typeof TYPE_STEPS) => Math.round(typeSize(scale, TYPE_STEPS[step]));
  // Whole pixels, in rem so they follow the root font size.
  for (const step of Object.keys(TYPE_STEPS) as (keyof typeof TYPE_STEPS)[])
    tokens[`--font-size-${step}`] = `${pixels(step) / 16}rem`;
  for (const [role, [step]] of Object.entries(TEXT_ROLES))
    tokens[`--text-${role}-leading`] = round(scale.lines[step] / pixels(step), 4);
  return tokens;
}

/** The tokens that differ on touch devices (`TOUCH_MEDIA`). */
export const TOUCH_TOKENS = typeSizeTokens(TOUCH_TYPE);

function typeTokens(terminalFont: string): Tokens {
  const sans = fontFamily(UI_FONT.family, UI_FONT.fallbacks);
  const tokens: Tokens = {
    '--font-family-body': sans,
    '--font-family-heading': sans,
    '--font-family-code': fontFamily(terminalFont, CODE_FALLBACKS),
    ...typeSizeTokens(POINTER_TYPE),
  };
  for (const [name, weight] of Object.entries(WEIGHTS)) tokens[`--font-weight-${name}`] = String(weight);
  for (const [role, [step, weight]] of Object.entries(TEXT_ROLES)) {
    tokens[`--text-${role}-size`] = `var(--font-size-${step})`;
    tokens[`--text-${role}-weight`] = `var(--font-weight-${weight})`;
  }
  return tokens;
}

// Anchors the type tokens to the terminal font size so text in a file browser
// or process list matches inherited-size rows. Derived `--text-*` tokens are
// resolved where declared, so redeclare them.
export function terminalTypeScale(fontSize: number): CSSProperties {
  const style: Record<string, string> = { fontSize: `${fontSize}px` };
  for (const [name, step] of Object.entries(TYPE_STEPS)) {
    const size = `${round(typeSize({ base: fontSize, ratio: POINTER_TYPE.ratio }, step), 2)}px`;
    style[`--font-size-${name}`] = size;
    style[`--text-${name}`] = size;
  }
  for (const [role, [name]] of Object.entries(TEXT_ROLES)) {
    style[`--text-${role}-size`] = `var(--font-size-${name})`;
  }
  return style as CSSProperties;
}

/** The tokens' own scale; modals over a terminal-sized surface reset to it. */
export const DEFAULT_TYPE_SCALE = terminalTypeScale(POINTER_TYPE.base);

// ── Spacing, density, radius, elevation, focus, motion ───────────────────────

/** Multiples of 4px. */
const SPACING = [0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const edge = (dark: number) => `inset 0 0 0 1px light-dark(transparent, oklch(1 0 0 / ${dark}%))`;
const drop = (offset: string, light: number, dark: number) =>
  `${offset} light-dark(oklch(0 0 0 / ${light}%), oklch(0 0 0 / ${dark}%))`;

const STATIC_TOKENS: Tokens = {
  ...Object.fromEntries(SPACING.map((n) => [`--spacing-${String(n).replace('.', '-')}`, `${n / 4}rem`])),
  // Density: the heights of buttons, inputs, and other one-line controls.
  '--size-element-sm': '28px',
  '--size-element-md': '32px',
  '--size-element-lg': '36px',
  // 4px controls and 6px panels, beside square panes.
  '--radius-none': '0px',
  '--radius-inner': '2px',
  '--radius-element': '4px',
  '--radius-container': '6px',
  '--radius-page': '14px',
  '--radius-full': '9999px',
  '--shadow-low': [drop('0 2px 4px', 5, 25), drop('0 4px 8px', 10, 40), edge(8)].join(', '),
  '--shadow-med': [drop('0 2px 4px', 5, 35), drop('0 4px 12px', 10, 50), edge(12)].join(', '),
  '--shadow-high': [drop('0 4px 6px', 10, 50), drop('0 12px 24px', 15, 70), edge(15)].join(', '),
  '--border-width': '1px',
  '--focus-outline-width': '2px',
  '--focus-outline-style': 'solid',
  '--focus-outline-color': 'var(--color-accent)',
  '--focus-outline-offset': '3px',
  '--ease-standard': 'cubic-bezier(0.24, 1, 0.4, 1)',
  '--ease-exit': 'cubic-bezier(0.3, 0, 0.6, 0.6)',
};

/**
 * Durations: `fast` for feedback, `medium` for what enters, and `medium-min`
 * for layout changes. With `animations = false` they are 5 ms, not 0: a 0s
 * transition fires no `transitionend`, which some components wait for.
 */
function motionTokens(animations: boolean): Tokens {
  const [fast, layout, medium] = animations ? [125, 225, 300] : [5, 5, 5];
  return {
    '--duration-fast': `${fast}ms`,
    '--duration-medium-min': `${layout}ms`,
    '--duration-medium': `${medium}ms`,
  };
}

// ── All of them ──────────────────────────────────────────────────────────────

export interface TokenInputs {
  palette: Theme;
  /** The scheme `palette` comes from, for the hues a terminal palette lacks. */
  scheme?: BaseTheme | null;
  /** The configured terminal font. */
  fontFamily: string;
  animations: boolean;
}

export function createTokens({ palette, scheme, fontFamily, animations }: TokenInputs): Tokens {
  return {
    ...STATIC_TOKENS,
    ...typeTokens(fontFamily),
    ...motionTokens(animations),
    ...colorTokens(palette, scheme),
  };
}

/** Apply the same palette to the app and to popups portaled to the body. */
export function tokenStyleSheet(tokens: Tokens, mode: ColorMode): string {
  const declare = (values: Tokens) =>
    Object.entries(values)
      .map(([name, value]) => `${name}: ${scaledSize(name, value)};`)
      .join('\n');
  return `@layer theme {
:root {
color-scheme: ${mode};
${declare(tokens)}
}
@media ${TOUCH_MEDIA} {
:root {
${declare(TOUCH_TOKENS)}
}
}
}`;
}
