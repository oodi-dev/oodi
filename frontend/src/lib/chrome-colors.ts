import type { Theme } from '../state/types';
import { STARTUP_THEME } from '../state/startupTheme';
import { mix, parseHex, toHex } from '../ui/color';

// Palette roles for specialized terminal, file, and preview rendering.

/** Perceived luminance of a hex color (0–255). */
function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}

/**
 * Nudge a color's brightness by `amount`, luminance-aware: dark colors get
 * lighter, light colors get darker. Used to lift the background into the
 * slightly-raised chrome surfaces (status bar, pane title bars).
 */
export function lift(hex: string, amount: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const dir = luminance(hex) > 128 ? -amount : amount;
  return toHex(rgb[0] + dir, rgb[1] + dir, rgb[2] + dir);
}

export interface ChromePalette {
  /** Primary accent (active pane, session segment, window index badge). */
  accent: string;
  /** Ink color for text/icons sitting on an accent fill. */
  accentInk: string;
  /** Warm accent for the prefix indicator. */
  warn: string;
  /** Ink color for text on the warm fill. */
  warnInk: string;
  /** Zoom indicator accent. */
  zoom: string;
  /** App/body background. */
  bodyBg: string;
  /** Slightly-raised surface for the status bar and inactive title bars. */
  barBg: string;
  /** Elevated surface for centered overlays/modals. */
  panelBg: string;
  /** Mid-tone fill for the active window segment and active pane title bar. */
  titleActiveBg: string;
  /** Fill for inactive pane title bars. */
  titleInactiveBg: string;
  /** Primary structural border. */
  border: string;
  /** Dimmer structural border / hairline. */
  borderDim: string;
  /** Selected-row highlight background. */
  selBg: string;
  /** Primary text. */
  fg: string;
  /** Brightest text (headings, active labels). */
  fgBright: string;
  /** Muted text (secondary labels). */
  fgMuted: string;
  /** Dimmest text (hints, meta). */
  fgDim: string;
}

/**
 * Derive the chrome palette from the resolved theme (falling back to the
 * startup theme before the server's config arrives).
 */
export function chromePalette(theme: Theme | null): ChromePalette {
  const t = theme ?? STARTUP_THEME;
  const accent = t.blue;
  const bodyBg = t.background;
  const barBg = lift(bodyBg, 10);
  const border = t.selectionBackground;

  return {
    accent,
    accentInk: bodyBg,
    warn: t.yellow,
    warnInk: bodyBg,
    zoom: t.magenta,
    bodyBg,
    barBg,
    panelBg: lift(bodyBg, 6),
    titleActiveBg: mix(barBg, accent, 0.26),
    titleInactiveBg: lift(bodyBg, 16),
    border,
    borderDim: mix(border, bodyBg, 0.5),
    selBg: t.selectionBackground,
    fg: t.foreground,
    fgBright: t.brightWhite,
    fgMuted: t.brightBlack,
    fgDim: mix(t.brightBlack, bodyBg, 0.4),
  };
}
