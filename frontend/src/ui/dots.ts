/** Columns of small plots. */
export const COLS = 53;
/** Rows of the plots of the cores and of memory. */
export const ROWS = 7;
/** Distance between dots, in px. */
export const PITCH = 3;
export const RADIUS = 1.23;
/** Opacity of a dot that is off. */
export const UNLIT = 0.13;
export const dotStroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2 * RADIUS,
  strokeLinecap: 'round',
} as const;

/** A dot's column and row. */
export type Dot = readonly [x: number, y: number];

/** A plot's dots by level. Dots in none of them aren't drawn. */
export interface Dots {
  lit: Dot[];
  half: Dot[];
  unlit: Dot[];
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/**
 * An SVG path of tiny lines, which round caps draw as dots. WebKit draws the
 * caps of zero-length ones twice, which darkens translucent dots.
 */
export function dotPath(dots: Dot[]): string {
  return dots.map(([x, y]) => `M${(x + 0.5) * PITCH} ${(y + 0.5) * PITCH}h.001`).join('');
}

/** Keep both ends visible until the reading really is empty or complete. */
export function progressDots(fraction: number, cols: number): Dots {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  const rounded = Math.round(clamp(fraction) * cols * 2) / 2;
  const filled = fraction > 0 && fraction < 1 ? Math.max(1, Math.min(cols - 1, rounded)) : rounded;
  for (let x = 0; x < cols; x++) {
    const level = x + 1 <= filled ? dots.lit : x < filled ? dots.half : dots.unlit;
    level.push([x, 0], [x, 1]);
  }
  return dots;
}
