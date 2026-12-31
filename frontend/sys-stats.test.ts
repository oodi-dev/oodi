import { describe, expect, test } from 'bun:test';
import { formatBytes } from './src/lib/processFormat';
import {
  addSample,
  cpuBars,
  cpuDots,
  cpuLayout,
  fmtShort,
  networkDots,
  networkLevel,
  NETWORK_LEVELS,
  NETWORK_ROWS,
  type NetworkHistory,
} from './src/lib/sysStats';
import { COLS, dotPath, meterDots, railDots, ROWS, type Dot } from './src/ui/dots';

/** Rates drawn at each level, 0 to 5. */
const RATE = [0, 5e3, 4e4, 2.5e5, 1.6e6, 1e7];
const samples = (up: number[], down = up.map(() => 0)): NetworkHistory =>
  up.map((level, i) => ({ tx: RATE[level], rx: RATE[down[i]] }));
/** Rows drawn in column `x`, top first. */
const column = (dots: Dot[], x: number) =>
  dots
    .filter(([col]) => col === x)
    .map(([, row]) => row)
    .sort((a, b) => a - b);

describe('CPU bars', () => {
  test('span the plot for every count, equally wide and apart', () => {
    for (let n = 1; n <= COLS; n++) {
      const bars = cpuLayout(n);
      expect(bars).toHaveLength(n);
      const [[first, width]] = bars;
      expect(width).toBeGreaterThanOrEqual(1);
      expect(first).toBe(0);
      expect(bars[n - 1][0] + width, `${n} bars' right edge`).toBe(COLS);
      for (const [i, [x, w]] of bars.entries()) {
        expect(Number.isInteger(x)).toBe(true);
        expect(w).toBe(width);
        if (i) expect(x, `bar ${i} of ${n}`).toBeGreaterThanOrEqual(bars[i - 1][0] + width);
        // Up to 27, every bar has a gap beside it.
        if (i && n <= 27) expect(x).toBeGreaterThan(bars[i - 1][0] + width);
      }
    }
  });

  test('form groups where they touch', () => {
    const groups = (n: number) => {
      const sizes = [1];
      const bars = cpuLayout(n);
      for (let i = 1; i < n; i++) {
        if (bars[i][0] === bars[i - 1][0] + 1) sizes[sizes.length - 1]++;
        else sizes.push(1);
      }
      return sizes;
    };
    expect(groups(32)).toEqual(Array(8).fill(4));
    expect(groups(48)).toEqual(Array(6).fill(8));
    expect(groups(49)).toEqual([10, 10, 10, 10, 9]);
    expect(groups(50)).toEqual([13, 13, 13, 11]);
    expect(groups(51)).toEqual([17, 17, 17]);
    expect(groups(52)).toEqual([26, 26]);
    expect(groups(53)).toEqual([53]);
  });

  test('are shared by the busiest of neighboring cores past 53', () => {
    const cpu = Array.from({ length: 128 }, () => 1);
    cpu[4] = 100;
    const bars = cpuBars(cpu);
    expect(bars).toHaveLength(43);
    expect(bars.map((load, i) => [load, i]).filter(([load]) => load === 100)).toEqual([[100, 1]]);
    expect(cpuBars(cpu.slice(0, 53))).toEqual(cpu.slice(0, 53));
    expect(cpuBars(cpu.slice(0, 54))).toHaveLength(27);
  });

  test('light a dot per seventh, and half light an idle core', () => {
    const { lit, half, unlit } = cpuDots([0, 50, 100, 140]);
    const x = cpuLayout(4).map(([start]) => start);
    expect([column(lit, x[0]), column(half, x[0])]).toEqual([[], [6]]);
    expect([column(lit, x[1]), column(half, x[1])]).toEqual([[3, 4, 5, 6], []]);
    expect(column(unlit, x[1])).toEqual([0, 1, 2]);
    expect(column(lit, x[2])).toHaveLength(ROWS);
    expect(column(lit, x[3])).toHaveLength(ROWS);
    expect(cpuDots([])).toEqual({ lit: [], half: [], unlit: [] });
  });
});

describe('meters', () => {
  test('light up to the fraction', () => {
    for (const [fraction, columns] of [
      [0, 0],
      [0.5, 27],
      [1, 53],
      [2, 53],
    ]) {
      const { lit, half, unlit } = meterDots(fraction);
      expect([lit.length, half.length, unlit.length]).toEqual([columns * 2, 0, (COLS - columns) * 2]);
    }
  });

  test('step by half dots on the rail', () => {
    const counts = (fraction: number) => {
      const { lit, half, unlit } = railDots(fraction);
      return [lit.length, half.length, unlit.length];
    };
    expect(counts(0)).toEqual([0, 0, 8]);
    expect(counts(0.5)).toEqual([4, 0, 4]);
    expect(counts(0.55)).toEqual([4, 1, 3]);
    expect(counts(1)).toEqual([8, 0, 0]);
  });
});

describe('network lines', () => {
  test('have five logarithmic levels', () => {
    expect(RATE.map(networkLevel)).toEqual([0, 1, 2, 3, 4, 5]);
    expect([-1, NaN, 200, 1e12].map(networkLevel)).toEqual([0, 0, 0, 5]);
  });

  test('show every dot, unlit without a sample, and fill from the right', () => {
    const all = COLS * NETWORK_ROWS;
    const empty = networkDots([]);
    expect([empty.lit.length, empty.half.length, empty.unlit.length]).toEqual([0, 0, all]);
    const { lit, half, unlit } = networkDots(samples([2], [3]));
    // Sent above the middle row and received below it, over dimmer areas.
    expect(lit).toEqual([
      [52, 3],
      [52, 8],
    ]);
    expect(column(half, 52)).toEqual([4, 5, 6, 7]);
    expect(column(unlit, 52)).toEqual([0, 1, 2, 9, 10]);
    expect(lit.length + half.length + unlit.length).toBe(all);
  });

  test('an idle second lights only the middle row', () => {
    const { lit, half } = networkDots(samples([0]));
    expect(lit).toEqual([]);
    expect(half).toEqual([[52, NETWORK_LEVELS]]);
  });

  test('keep a minute, with seconds lost between connections unlit', () => {
    let history: NetworkHistory = [];
    for (const sample of samples([5, ...Array(COLS).fill(1)])) history = addSample(history, sample!);
    expect(history).toHaveLength(COLS);
    expect(column(networkDots(history).lit, 0)).toEqual([4]);
    const [next] = samples([3]);
    const late = networkDots(addSample(history, next!, 2));
    expect([49, 50, 51, 52].map((x) => column(late.lit, x))).toEqual([[4], [], [], [2]]);
    expect([49, 50, 51].map((x) => column(late.half, x))).toEqual([[5], [], []]);
    expect(addSample(history, next!, -1)).toHaveLength(COLS);
    expect(addSample(history, next!, 1e6).filter(Boolean)).toEqual([next!]);
    // Nothing is lost before the first.
    expect(addSample([], next!, 1e6)).toEqual([next]);
  });
});

test('a path has one line per dot', () => {
  expect(
    dotPath([
      [0, 0],
      [52, 6],
    ]),
  ).toBe('M1.5 1.5h.001M157.5 19.5h.001');
  expect(dotPath([])).toBe('');
});

test('rates fit 4 characters', () => {
  for (const [rate, text] of [
    [0, '0B'],
    [999, '999B'],
    [1000, '1K'],
    [999_499, '999K'],
    [999_500, '1M'],
    [12.4e6, '12M'],
    [999.5e6, '1.0G'],
    [1.2e9, '1.2G'],
    [9.96e9, '10G'],
    [12e9, '12G'],
    [999.4e9, '999G'],
    [999.5e9, '1.0T'],
    [999.5e12, '1.0P'],
    [999.5e15, '1.0E'],
    [2 ** 64, '18E'],
  ] as const)
    expect(fmtShort(rate)).toBe(text);
});

test('memory and swap use the process header’s binary units', () => {
  expect(formatBytes(0)).toBe('0B');
  expect(formatBytes(1024)).toBe('1.0K');
  expect(formatBytes(1024 ** 2)).toBe('1.0M');
  expect(formatBytes(24 * 1024 ** 3)).toBe('24.0G');
  expect(formatBytes(Math.round(7.4 * 1024 ** 3))).toBe('7.4G');
});
