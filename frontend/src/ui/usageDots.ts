import type { Dots } from './dots';
import type { Segment } from './progressPatterns';

/** Below this share, a part counts as unused, so readings around zero don't blink. */
const LEAST = 0.0005;

/** Each part's columns, with one between neighbors, then the free ones. Anything in use gets a column. */
export function usageSegments(values: number[], total: number, cols: number) {
  const sum = values.reduce((a, b) => a + b, 0);
  // Shared memory counts once per process, so the parts can exceed the whole.
  const whole = Math.max(total, sum, Number.MIN_VALUE);
  const inUse = values.map((value) => value / whole > LEAST);
  let later = inUse.filter(Boolean).length;
  let through = 0;
  let x = 0;
  const parts = values.map((value, i): Segment | null => {
    if (!inUse[i]) return null;
    later--;
    through += value;
    const right = Math.round((through / whole) * cols);
    const end = Math.min(cols - 2 * later, Math.max(x + 1, right >= cols ? cols : right - 1));
    const segment: Segment = [x, end];
    x = end + 1;
    return segment;
  });
  return { parts, free: x < cols ? ([x, cols] as Segment) : null };
}

export const HISTORY_ROWS = 12;

/** One column per reading, the newest at the right. Columns without one are unlit. */
export function historyDots(values: (number | null)[], cols: number, floor: number): Dots {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  const recent = values.slice(-cols);
  // Room above the highest reading.
  const top = Math.max(floor, ...recent.map((value) => value ?? 0)) * 1.3;
  for (let x = 0; x < cols; x++) {
    const value = recent[x - cols + recent.length] ?? 0;
    const level = value > 0 ? Math.max(1, Math.round((value / top) * HISTORY_ROWS)) : 0;
    for (let y = 0; y < HISTORY_ROWS; y++) {
      const height = HISTORY_ROWS - y;
      (height === level ? dots.lit : height < level ? dots.half : dots.unlit).push([x, y]);
    }
  }
  return dots;
}
