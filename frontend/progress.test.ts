import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { progressDots } from './src/ui/dots';
import { chevronOpacity } from './src/ui/chevrons';
import { epicSegments } from './src/ui/EpicProgress';
import { ProgressBar } from './src/ui/ProgressBar';
import { sweep } from './src/ui/plotTurns';
import { chevronDots } from './src/ui/progressPatterns';
import { bloom } from './src/ui/Spinner';

test('each row keeps empty, in progress and complete distinct', () => {
  for (const cols of [7, 53, 512]) {
    expect(progressDots(0, cols).unlit).toHaveLength(2 * cols);
    expect(progressDots(1, cols).lit).toHaveLength(2 * cols);
    for (const value of [0.00001, 0.5, 0.99999]) {
      const { lit, half, unlit } = progressDots(value, cols);
      expect(lit.length).toBeGreaterThanOrEqual(2);
      expect(unlit.length).toBeGreaterThanOrEqual(2);
      expect(lit.length + half.length + unlit.length).toBe(2 * cols);
    }
  }
  expect(progressDots(0.25, 10).half).toEqual([
    [2, 0],
    [2, 1],
  ]);
});

test('default progress text limits decimal noise while the numeric reading stays exact', () => {
  for (const [value, text] of [
    [33.13953488372093, '33.14%'],
    [6.999999999999995, '7%'],
    [0.001, '&lt;0.01%'],
    [99.999, '&gt;99.99%'],
  ] as const) {
    const html = renderToStaticMarkup(createElement(ProgressBar, { label: 'Usage', value }));
    expect(html).toContain(`aria-valuenow="${value}"`);
    expect(html).toContain(`aria-valuetext="${text}"`);
    expect(html).toContain(`>${text}</span>`);
  }
});

test('clamp before formatting and keep the exact numeric value through rounding', () => {
  for (const [value, expected] of [
    [-5, 0],
    [110, 100],
    [24.75, 24.75],
  ]) {
    const html = renderToStaticMarkup(
      createElement(ProgressBar, {
        label: 'Usage',
        hideLabel: true,
        value,
        formatValue: (n) => `${Math.round(n)}% used`,
      }),
    );
    expect(html).toContain(`aria-valuenow="${expected}"`);
    expect(html).toContain(`aria-valuetext="${Math.round(expected)}% used"`);
  }
});

test('epic marks use one share per task and leave an empty epic blank', () => {
  const empty = { total: 0, finished: 0, running: 0, needs: 0 };
  expect(epicSegments(empty, 17)).toEqual([]);
  expect(epicSegments({ ...empty, total: 2 }, 17).map((g) => g.kind)).toEqual(['remaining']);
  const [done] = epicSegments({ ...empty, total: 2, finished: 2 }, 17);
  expect(done.kind).toBe('finished');
  expect(done.segments).toEqual([
    [0, 8],
    [9, 17],
  ]);
  const mixed = epicSegments({ total: 5, finished: 2, running: 1, needs: 1 }, 14);
  expect(mixed.map(({ segments }) => segments)).toEqual([
    [
      [0, 2],
      [3, 5],
    ],
    [[6, 8]],
    [[9, 11]],
    [[12, 14]],
  ]);
});

test('large totals keep small groups distinct with work bounded by the available columns', () => {
  const total = 1_000_000_000;
  for (const cols of [7, 8, 33, 512]) {
    for (const largest of ['finished', 'running', 'needs', 'remaining']) {
      const groups = epicSegments({ total, finished: 1, running: 1, needs: 1, [largest]: total - 3 }, cols);
      expect(groups.map((g) => g.kind)).toEqual(['finished', 'running', 'needs', 'remaining']);
      let start = 0;
      for (const { segments, kind } of groups) {
        const width = kind === largest ? cols - 6 : 1;
        expect(segments).toEqual([[start, start + width]]);
        start += width + 1;
      }
    }
  }
});

test('chevrons cover each segment once, one column further right in the middle row', () => {
  for (const width of [1, 2, 7, 53]) {
    const chevrons = chevronDots([10, 10 + width]);
    const dots = chevrons.flat();
    expect(new Set(dots.map(String)).size).toBe(3 * width);
    expect(dots).toHaveLength(3 * width);
    expect(dots.every(([x]) => x >= 10 && x < 10 + width)).toBe(true);
    chevrons.forEach((group, i) => {
      for (const [x, y] of group) expect(x - 10 + Math.abs(y - 1)).toBe(i);
    });
  }
});

test('chevrons repeat every eight columns and move right without a pause', () => {
  const frame = (step: number) => Array.from({ length: 54 }, (_, chevron) => chevronOpacity(step, chevron));
  // The wake follows on the left, also where the step is behind the chevron.
  expect(frame(0).slice(0, 17)).toEqual([0.3, 1, 1, 1, 1, 1, 1, 0.62, 0.3, 1, 1, 1, 1, 1, 1, 0.62, 0.3]);
  for (let step = 0; step < 130; step++) {
    expect(frame(step + 1).slice(1)).toEqual(frame(step).slice(0, -1));
    expect(frame(step + 8)).toEqual(frame(step));
  }
});

test('segments of any width light up at once, each from its left edge', () => {
  // Five, two and one columns wide, on two rows.
  const row = [1, 1, 1, 1, 1, 0, 2, 2, 0, 3];
  const delays = sweep(new Uint8Array([...row, ...row]), row.length, 200);
  expect(delays.slice(0, 5)).toEqual([0, 50, 100, 150, 200]);
  expect(delays.slice(6, 8)).toEqual([0, 200]);
  expect(delays[9]).toBe(0);
  // A plot without gaps is one segment.
  expect(sweep(new Uint8Array(5).fill(1), 5, 420)).toEqual([0, 105, 210, 315, 420]);
});

test('the spinner always fills its square and never goes quite dark', () => {
  for (const cols of [4, 6, 12]) {
    const frames = Array.from({ length: 16 }, (_, frame) => bloom(cols, frame));
    for (const { lit, half, unlit } of frames) {
      const dots = new Set([...lit, ...half, ...unlit].map(([x, y]) => y * cols + x));
      expect(dots.size).toBe(cols * cols);
      expect(lit.length).toBeGreaterThan(0);
    }
    // The one shown at rest has about half its dots lit.
    const share = frames[10].lit.length / cols ** 2;
    expect(share).toBeGreaterThan(0.4);
    expect(share).toBeLessThan(0.65);
  }
});
