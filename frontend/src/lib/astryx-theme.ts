import type { CSSProperties } from 'react';
import { defineTheme, type TokenName, type TokenValue } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral';
import type { BaseTheme, Theme } from '../state/types';
import { mix, withAlpha } from './chrome-colors';

function luminance(color: string): number {
  const channels = color
    .replace('#', '')
    .match(/.{2}/g)
    ?.map((channel) => {
      const value = parseInt(channel, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
  return channels?.length === 3 ? channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722 : 0;
}

export function contrastRatio(a: string, b: string): number {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

/** The least contrast `color` has with any of `fills`. */
function minContrast(color: string, fills: string[]): number {
  return Math.min(...fills.map((fill) => contrastRatio(color, fill)));
}

/**
 * `color`, moved toward white or black until it has `minimum` contrast on
 * every fill, or as near to it as any step gets. Fills mixed from the color
 * itself, such as a diff row's tint, come from a function.
 */
export function readableColor(
  color: string,
  background: string | string[] | ((color: string) => string[]),
  minimum = 4.5,
): string {
  const fills = typeof background === 'function' ? background : () => [background].flat();
  const contrast = (candidate: string) => minContrast(candidate, fills(candidate));
  let best = color;
  if (contrast(best) >= minimum) return best;
  const targets = ['#000000', '#ffffff'].sort((a, b) => contrast(b) - contrast(a));
  for (const target of targets) {
    for (let step = 1; step <= 20; step++) {
      const candidate = mix(color, target, step / 20);
      if (contrast(candidate) >= minimum) return candidate;
      if (contrast(candidate) > contrast(best)) best = candidate;
    }
  }
  return best;
}

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function toOklch(color: string): [number, number, number] {
  const [r, g, b] = (color.replace('#', '').match(/.{2}/g) ?? []).map((c) => toLinear(parseInt(c, 16) / 255));
  const [l, m, s] = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b2 = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(a, b2), Math.atan2(b2, a)];
}

function fromOklch(L: number, C: number, h: number): number[] {
  const [a, b] = [C * Math.cos(h), C * Math.sin(h)];
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/**
 * A theme hue as a chart mark, at `shade` (0 to 1) of the lightness range for
 * this background. Terminal palettes are often pastel and close in lightness,
 * which colorblind readers can't tell apart.
 */
export function chartColor(color: string, background: string, shade: number): string {
  const dark = contrastRatio('#ffffff', background) > contrastRatio('#000000', background);
  const [low, high] = dark ? [0.5, 0.665] : [0.45, 0.62];
  const target = low + shade * (high - low);
  const [, C, h] = toOklch(color);
  // Reduce chroma only as far as the hue needs to stay in sRGB.
  let chroma = Math.max(C, 0.14);
  let rgb = fromOklch(target, chroma, h);
  while (rgb.some((v) => v < 0 || v > 1) && chroma > 0.102) {
    chroma -= 0.002;
    rgb = fromOklch(target, chroma, h);
  }
  const hex = rgb
    .map((v) =>
      Math.round(fromLinear(Math.min(1, Math.max(0, v))) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
  return readableColor(`#${hex}`, background, 3);
}

export function terminalColorMode(palette: Theme): 'light' | 'dark' {
  return luminance(palette.background) > luminance(palette.foreground) ? 'light' : 'dark';
}

/** The bundled Nerd Font covers icons (e.g. from Neovim) the configured font lacks. */
const FONT_FALLBACKS = 'Symbols Nerd Font Mono, monospace';
const SANS_FALLBACKS = 'system-ui, sans-serif, Symbols Nerd Font Mono';
const UI_SANS = 'Geist Variable';

// Alpha of Astryx's translucent fills, drawn over whatever is below.
const HOVER = 0.06;
const PRESSED = 0.12;
const NEUTRAL = 0.12;
/** The palette color in badges, tokens, and status fills. */
const TINT = 0.18;
/** The text's own color behind a diff row (`DiffRows`). */
const DIFF_TINT = 0.15;
/** The bars' shift toward the text (`--btm-frame-shift` in `index.css`). */
const FRAME_SHIFT = 0.03;

/** The neutral theme's `light-dark()` color for `mode`. */
function neutralColor(value: unknown, mode: 'light' | 'dark'): string {
  const colors = String(value).match(/#[0-9a-f]{6}/gi) ?? ['#808080'];
  return mode === 'light' ? colors[0] : colors[colors.length - 1];
}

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
  };
}

/** The bars' fill (`.btm-toolbar-glass`) at toolbar opacity 0 and 1, at rest, hovered, and pressed. */
function frameFills({ background, surface, foreground, states }: ReturnType<typeof baseColors>): string[] {
  return states([background, surface].map((fill) => mix(fill, foreground, FRAME_SHIFT)));
}

const activeLines = new WeakMap<Theme, string>();

/**
 * The active pane's top line, the current window tab's underline, and the
 * active pane's frame in window thumbnails: the text color, quieter, at 3:1 on
 * the panes, on dialogs, and on the bars, hovered and pressed.
 */
export function activeLineColor(palette: Theme): string {
  let line = activeLines.get(palette);
  if (line === undefined) {
    const base = baseColors(palette);
    line = readableColor(
      mix(base.foreground, base.background, 0.35),
      [base.background, base.popover, ...frameFills(base)],
      3,
    );
    activeLines.set(palette, line);
  }
  return line;
}

export function createOodiTheme(palette: Theme, fontFamily: string, animations: boolean, scheme?: BaseTheme | null) {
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
  } = baseColors(palette);
  // Passes on a neutral fill only at rest. Passing hovered and pressed would make it
  // almost the primary color, which controls with that fill use instead.
  const secondary = readableColor(mix(foreground, background, 0.25), states(surfaces));
  const ink = (fill: string) => readableColor(background, states([fill]));
  const accent = readableColor(palette.blue, surfaces, 3);
  const accentText = readableColor(palette.blue, rows);
  // Fainter until a slider's thumb stands out, but still visible.
  const track =
    [0.3, 0.28, 0.26, 0.24, 0.22, 0.2]
      .map((amount) => mix(background, veil, amount))
      .find((fill) => contrastRatio(accent, fill) >= 3) ?? mix(background, veil, 0.2);
  const neutralSecondary = neutralColor(neutralTheme.components?.item?.selected?.['--color-text-secondary'], mode);
  const tokens: Partial<Record<TokenName, TokenValue>> = {
    '--color-background-body': background,
    '--color-background-surface': surface,
    '--color-background-card': surface,
    '--color-background-popover': popover,
    '--color-background-muted': mutedSurface,
    '--color-background-inverted': foreground,
    '--color-text-primary': foreground,
    '--color-text-secondary': secondary,
    '--color-text-disabled': mix(foreground, background, 0.5),
    '--color-icon-primary': foreground,
    '--color-icon-secondary': secondary,
    '--color-icon-disabled': mix(foreground, background, 0.5),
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
    '--color-overlay-hover': withAlpha(veil, HOVER),
    '--color-overlay-pressed': withAlpha(veil, PRESSED),
    '--color-tint-hover': foreground,
    '--color-track': track,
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
    tokens[`--color-${status}`] = fill;
    tokens[`--color-${status}-muted`] = muted;
    tokens[`--color-on-${status}`] = ink(fill);
    // The neutral theme's own colors, where they read on this palette.
    const text = neutralColor(neutralTheme.tokens[`--color-text-${status}`], mode);
    const onMuted = neutralColor(neutralTheme.tokens[`--color-on-${status}-muted`], mode);
    tokens[`--color-text-${status}`] = readableColor(text, rows);
    // A destructive button's overlays are the error color.
    tokens[`--color-on-${status}-muted`] = readableColor(onMuted, [...states([muted]), ...states([muted], color)]);
  }
  const colors = {
    blue: palette.blue,
    cyan: palette.cyan,
    gray: palette.brightBlack,
    green: palette.green,
    // base09; base16 bright colors repeat the normal ones.
    orange: scheme?.base09 ?? palette.brightRed,
    pink: palette.magenta,
    purple: palette.brightMagenta,
    red: palette.red,
    teal: palette.brightCyan,
    yellow: palette.yellow,
  };
  // The neutral theme fixes it at 28px.
  tokens['--radius-chat'] = 'var(--radius-container)';
  for (const [name, color] of Object.entries(colors)) {
    const tint = mix(background, color, TINT);
    // Gray is only drawn on its tint. The others are also plain text in rows; green and red in diffs.
    const text = readableColor(color, (candidate) => [
      ...(name === 'gray' ? surfaces : rows),
      tint,
      ...(name === 'green' || name === 'red' ? over(surfaces, DIFF_TINT, candidate) : []),
    ]);
    tokens[`--color-background-${name}` as TokenName] = tint;
    tokens[`--color-border-${name}` as TokenName] = readableColor(color, surface, 3);
    tokens[`--color-text-${name}` as TokenName] = text;
    tokens[`--color-icon-${name}` as TokenName] = text;
  }
  // Selected rows have their own text colors, as they are tinted and pressed too.
  const onSelected = (color: string, fills: string[] = []) => readableColor(color, [...states([selected]), ...fills]);
  const selectedRow = Object.fromEntries(
    Object.entries(tokens)
      .filter(([name]) => name.startsWith('--color-text-') && !/-(disabled|gray)$/.test(name))
      .map(([name, color]) => [name, onSelected(String(color))]),
  );
  // Key caps and neutral tokens.
  selectedRow['--color-text-primary'] = onSelected(foreground, states(over([selected], NEUTRAL)));
  selectedRow['--color-text-secondary'] = onSelected(neutralSecondary);
  return defineTheme({
    name: 'oodi',
    extends: neutralTheme,
    typography: {
      body: { family: UI_SANS, fallbacks: SANS_FALLBACKS },
      heading: { family: UI_SANS, fallbacks: SANS_FALLBACKS },
      code: { family: fontFamily, fallbacks: FONT_FALLBACKS },
    },
    // 4px controls and 6px panels, beside square panes.
    radius: { base: 4, multiplier: 0.5 },
    // 5 ms (Astryx rounds to 5), not 0: a 0s transition fires no `transitionend`, which its toasts wait for to leave.
    ...(animations ? {} : { motion: { fast: 5, medium: 5, ratio: 1 } }),
    tokens,
    components: {
      kbd: { base: { fontFamily: 'var(--font-family-code)' } },
      // `--btm-tab-line` grays the window tabs' underline (`StatusBar`).
      'tab-indicator': { selected: { backgroundColor: 'var(--btm-tab-line, var(--color-accent))' } },
      // Its placeholder and descriptions are on a neutral fill.
      selector: { 'variant:secondary': { '--color-text-secondary': 'var(--color-text-primary)' } },
      item: { selected: selectedRow },
      'segmented-control-item': {
        base: { '--color-text-secondary': readableColor(neutralSecondary, states(neutral)) },
      },
      // Where the track can't get lighter, the thumb gets darker.
      slider: { base: { '--color-accent': readableColor(accent, track, 3) } },
      // An opaque fill with its own ink, so initials read on any surface and theme.
      'avatar-fallback': {
        base: { backgroundColor: 'var(--color-accent)', color: 'var(--color-on-accent)' },
      },
      // Palette surfaces instead of the inverted foreground slab.
      toast: {
        base: {
          backgroundColor: 'var(--color-background-popover)',
          border: '1px solid var(--color-border)',
        },
        'type:error': {
          backgroundColor: 'var(--color-error-muted)',
          borderColor: 'var(--color-border-red)',
        },
      },
    },
    localTokens: {
      '--astryx-theme-neutral-color-status-fill-accent': accent,
      '--astryx-theme-neutral-color-status-fill-success': palette.green,
      '--astryx-theme-neutral-color-status-fill-warning': palette.yellow,
      '--astryx-theme-neutral-color-status-fill-error': palette.red,
      '--astryx-theme-neutral-color-status-muted-accent': selected,
      '--astryx-theme-neutral-color-destructive-overlay-hover': withAlpha(palette.red, HOVER),
      '--astryx-theme-neutral-color-destructive-overlay-pressed': withAlpha(palette.red, PRESSED),
    },
  });
}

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
const TEXT_ROLES = {
  body: 'base',
  label: 'base',
  code: 'base',
  large: 'lg',
  supporting: 'sm',
  'heading-1': '2xl',
  'heading-2': 'xl',
  'heading-3': 'lg',
  'heading-4': 'base',
  'heading-5': 'sm',
  'heading-6': 'xs',
} as const;

// Anchors Astryx and Tailwind type tokens to the terminal font size so
// Table/Text/Token content matches inherited-size rows (theme base is 14px).
// Derived `--text-*` tokens are resolved where declared, so redeclare them.
export function terminalTypeScale(fontSize: number): CSSProperties {
  const style: Record<string, string> = { fontSize: `${fontSize}px` };
  for (const [name, step] of Object.entries(TYPE_STEPS)) {
    const size = `${Math.round(fontSize * 1.2 ** step * 100) / 100}px`;
    style[`--font-size-${name}`] = size;
    style[`--text-${name}`] = size;
  }
  for (const [role, name] of Object.entries(TEXT_ROLES)) {
    style[`--text-${role}-size`] = `var(--font-size-${name})`;
  }
  return style as CSSProperties;
}

// Astryx's neutral theme anchors its scale at 14px; modals reset to it.
export const DEFAULT_TYPE_SCALE = terminalTypeScale(14);
