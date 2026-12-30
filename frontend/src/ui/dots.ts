/** Columns of the expanded plots. */
export const COLS = 53;
/** Rows of the CPU, memory, and disk plots. */
export const ROWS = 7;
/** Columns of the rail's meters. */
export const RAIL_COLS = 8;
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

/** A bar two dots thick, ending near the reading's baseline, lit up to `fraction`. */
export function meterDots(fraction: number): Dots {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  const filled = Math.round(clamp(fraction) * COLS);
  for (const row of [3, 4])
    for (let col = 0; col < COLS; col++) (col < filled ? dots.lit : dots.unlit).push([col, row]);
  return dots;
}

/** The rail's meters, a dot high with an empty row between them, in half-dot steps of at least `least`. */
export function railDots(fractions: number[], least = 0): Dots {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  fractions.forEach((fraction, i) => {
    const filled = Math.max(least, Math.round(clamp(fraction) * RAIL_COLS * 2) / 2);
    for (let col = 0; col < RAIL_COLS; col++)
      (col + 1 <= filled ? dots.lit : col < filled ? dots.half : dots.unlit).push([col, i * 2]);
  });
  return dots;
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
