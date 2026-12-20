// The pure parts of the side nav's dot-matrix stats (`SysStatBar`).

/** Columns of the expanded plots. */
export const COLS = 53;
/** Rows of the CPU, memory, and disk plots. */
export const ROWS = 7;
/** Levels each network line has, on its side of the baseline. */
export const NETWORK_LEVELS = 5;
/** Upload's levels, the baseline, and download's. */
export const NETWORK_ROWS = 2 * NETWORK_LEVELS + 1;
/** Columns of the rail's meters. */
export const RAIL_COLS = 8;
/** Distance between dots, in px. */
export const PITCH = 3;

/** A dot's column and row. */
export type Dot = readonly [x: number, y: number];

/** A plot's dots by level. Dots in none of them aren't drawn. */
export interface Dots {
  lit: Dot[];
  half: Dot[];
  unlit: Dot[];
}

/** Bytes per second. */
export interface NetworkSample {
  rx: number;
  tx: number;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** An SVG path of near-zero-length lines, which round caps draw as dots. WebKit draws the caps of zero-length ones twice. */
export function dotPath(dots: Dot[]): string {
  return dots.map(([x, y]) => `M${(x + 0.5) * PITCH} ${(y + 0.5) * PITCH}h.001`).join('');
}

/** Per-core loads as at most `COLS` bars. Neighbors share one as the busiest of them, so a pinned core shows. */
export function cpuBars(cpu: number[]): number[] {
  const per = Math.ceil(cpu.length / COLS);
  if (per <= 1) return cpu;
  return Array.from({ length: Math.ceil(cpu.length / per) }, (_, i) => Math.max(...cpu.slice(i * per, (i + 1) * per)));
}

/** Columns of `n` equally wide bars, at most `COLS`, spanning the plot. */
export function cpuLayout(n: number): [x: number, width: number][] {
  if (n <= 18) {
    const w = Math.floor((COLS + 1 - n) / n);
    return Array.from({ length: n }, (_, i) => [n > 1 ? Math.round((i * (COLS - w)) / (n - 1)) : 0, w]);
  }
  // Evenly spaced single-dot bars pair up and read as two-dot ones, so they form groups.
  const step = n <= 27 ? 2 : 1; // a gap inside the groups while there is room
  // With few spare columns, each is a gap between larger groups.
  const size = [4, 8].find((g) => n + Math.ceil(n / g) - 1 <= COLS) ?? Math.ceil(n / (COLS - n + 1));
  const groups = Math.ceil(n / size);
  const used = n * step - (step - 1) * groups;
  return Array.from({ length: n }, (_, i) => {
    const g = Math.floor(i / size);
    return [i * step - g * (step - 1) + (groups > 1 ? Math.round((g * (COLS - used)) / (groups - 1)) : 0), 1];
  });
}

/** Per-core loads (0–100) as bars. An idle core's bottom dot is half lit. */
export function cpuDots(cpu: number[]): Dots {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  const bars = cpuBars(cpu);
  cpuLayout(bars.length).forEach(([x, width], i) => {
    const level = Math.round(clamp(bars[i] / 100) * ROWS);
    for (let row = 0; row < ROWS; row++) {
      const height = ROWS - row;
      const dot = height <= level ? dots.lit : height === 1 ? dots.half : dots.unlit;
      for (let col = x; col < x + width; col++) dot.push([col, row]);
    }
  });
  return dots;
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

const NETWORK_FLOOR_BPS = 1_000;
const NETWORK_FULL_BPS = 10_000_000;

/**
 * Bytes/s on a 0–1 scale. Rates span many orders of magnitude, so it is
 * logarithmic to show light interactive traffic beside sustained transfers.
 */
export function networkScale(bytesPerSecond: number): number {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return 0;
  return Math.min(1, Math.log1p(bytesPerSecond / NETWORK_FLOOR_BPS) / Math.log1p(NETWORK_FULL_BPS / NETWORK_FLOOR_BPS));
}

export function networkLevel(bytesPerSecond: number): number {
  return Math.round(networkScale(bytesPerSecond) * NETWORK_LEVELS);
}

/** `samples` with the newest added. Keeps one past the plot's left edge, which the first column's line joins. */
export function addSample(samples: NetworkSample[], sample: NetworkSample): NetworkSample[] {
  return [...samples.slice(-COLS), sample];
}

/** Upload's line above the baseline and download's below it, the newest sample at the right. */
export function networkDots(samples: NetworkSample[]): Dots {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  const levels = samples.map(({ rx, tx }) => [networkLevel(tx), networkLevel(rx)]);
  for (let col = 0; col < COLS; col++) {
    const i = levels.length - COLS + col;
    const lines = levels[i];
    (lines?.includes(0) ? dots.half : dots.unlit).push([col, NETWORK_LEVELS]);
    lines?.forEach((level, line) => {
      const from = levels[i - 1]?.[line] ?? level;
      // A jump's run starts beside the previous dot.
      const start = from === level ? level : from + Math.sign(level - from);
      for (let at = Math.min(start, level); at <= Math.max(start, level); at++)
        if (at > 0) dots.lit.push([col, NETWORK_LEVELS + (line ? at : -at)]);
    });
  }
  return dots;
}

/** Bytes/s in at most 4 characters, below 1000 GB/s. */
export function fmtRate(bytesPerSecond: number): string {
  for (const [unit, size] of [
    ['B', 1],
    ['K', 1e3],
    ['M', 1e6],
  ] as const) {
    const value = Math.round(bytesPerSecond / size);
    // Rounded first, so 999.9K is 1M rather than 1000K.
    if (value < 1000) return `${value}${unit}`;
  }
  const value = bytesPerSecond / 1e9;
  return `${value.toFixed(value < 9.95 ? 1 : 0)}G`;
}
