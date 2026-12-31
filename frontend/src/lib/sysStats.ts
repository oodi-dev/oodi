// CPU and network plots, rate formatting, and sample history.

import { COLS, ROWS, type Dots } from '../ui/dots';

/** Levels each direction has, on its side of the middle row. */
export const NETWORK_LEVELS = 5;
/** Sent, the middle row, and received. */
export const NETWORK_ROWS = 2 * NETWORK_LEVELS + 1;

/** Bytes per second. */
export interface NetworkSample {
  rx: number;
  tx: number;
}

/** Null for a second without one. */
export type NetworkHistory = (NetworkSample | null)[];

const clamp = (value: number) => Math.min(1, Math.max(0, value));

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

const NETWORK_FLOOR_BPS = 1_000;
const NETWORK_FULL_BPS = 10_000_000;

/**
 * Bytes/s on a 0–1 scale. Rates span many orders of magnitude, so it is
 * logarithmic to show light interactive traffic beside sustained transfers.
 */
function networkScale(bytesPerSecond: number): number {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return 0;
  return Math.min(1, Math.log1p(bytesPerSecond / NETWORK_FLOOR_BPS) / Math.log1p(NETWORK_FULL_BPS / NETWORK_FLOOR_BPS));
}

export function networkLevel(bytesPerSecond: number): number {
  return Math.round(networkScale(bytesPerSecond) * NETWORK_LEVELS);
}

/** The last minute, a column per sample, with the newest added after `lost` seconds without one. */
export function addSample(samples: NetworkHistory, sample: NetworkSample, lost = 0): NetworkHistory {
  const gap = samples.length ? Array<null>(Math.min(COLS, Math.max(0, lost))).fill(null) : [];
  return [...samples, ...gap, sample].slice(-COLS);
}

/**
 * Sent above the middle row and received below it, as lines over dimmer areas, the newest sample at the right.
 * Every dot shows. Columns without a sample are unlit.
 */
export function networkDots(samples: NetworkHistory): Dots {
  const dots: Dots = { lit: [], half: [], unlit: [] };
  for (let col = 0; col < COLS; col++) {
    const sample = samples[samples.length - COLS + col];
    (sample ? dots.half : dots.unlit).push([col, NETWORK_LEVELS]);
    for (const [rate, up] of [
      [sample?.tx, -1],
      [sample?.rx, 1],
    ] as const) {
      const level = networkLevel(rate ?? 0);
      for (let at = 1; at <= NETWORK_LEVELS; at++)
        (at === level ? dots.lit : at < level ? dots.half : dots.unlit).push([col, NETWORK_LEVELS + up * at]);
    }
  }
  return dots;
}

/** Bytes, or bytes per second, in at most 4 characters, for any u64. Decimal units. */
export function fmtShort(bytes: number): string {
  let value = bytes;
  let unit = 0;
  // Compared rounded, so 999.9K is 1M rather than 1000K.
  while (Math.round(value) >= 1000) {
    value /= 1000;
    unit++;
  }
  // A decimal from G up, where it fits.
  return `${value.toFixed(unit >= 3 && value < 9.95 ? 1 : 0)}${'BKMGTPE'[unit]}`;
}
