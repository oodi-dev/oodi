import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { progressDots } from './src/ui/dots';
import { epicDots } from './src/ui/EpicProgress';
import { ProgressBar } from './src/ui/ProgressBar';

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
  expect(epicDots(empty, 17)).toEqual([]);
  expect(epicDots({ ...empty, total: 2 }, 17).map((g) => g.kind)).toEqual(['remaining']);
  const [done] = epicDots({ ...empty, total: 2, finished: 2 }, 17);
  expect(done.kind).toBe('finished');
  expect([...new Set(done.dots.map(([x]) => x))]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16]);
  const mixed = epicDots({ total: 5, finished: 2, running: 1, needs: 1 }, 14);
  expect(mixed.map(({ dots }) => [...new Set(dots.map(([x]) => x))])).toEqual([
    [0, 1, 3, 4],
    [6, 7],
    [9, 10],
    [12, 13],
  ]);
});

test('large totals keep small groups distinct with work bounded by the available columns', () => {
  const total = 1_000_000_000;
  for (const cols of [7, 8, 33, 512]) {
    for (const largest of ['finished', 'running', 'needs', 'remaining']) {
      const groups = epicDots({ total, finished: 1, running: 1, needs: 1, [largest]: total - 3 }, cols);
      expect(groups.map((g) => g.kind)).toEqual(['finished', 'running', 'needs', 'remaining']);
      let start = 0;
      for (const { dots, kind } of groups) {
        const width = kind === largest ? cols - 6 : 1;
        expect(dots[0][0]).toBe(start);
        expect(dots.at(-1)![0]).toBe(start + width - 1);
        expect(dots.length).toBeLessThanOrEqual(3 * width);
        start += width + 1;
      }
    }
  }
});
