import { expect, test } from 'bun:test';
import { shardRuns } from './browser-test-shards';
import { parseTimings } from './scripts/update-browser-timings';

test('assigns longest first to the lightest shard, estimating new files at 26 seconds', () => {
  const tests = ['short', 'new', 'medium', 'long'];
  const durations = { short: 5, medium: 25, long: 50 };
  const files = (index: number) => shardRuns(tests, 1, { index, count: 2 }, durations).map((run) => run.test);
  expect(files(1)).toEqual(['long', 'short']);
  expect(files(2)).toEqual(['new', 'medium']);
  expect(tests).toEqual(['short', 'new', 'medium', 'long']);
});

test('spreads each file across shards even when loads differ and keeps run numbers', () => {
  const runs = [1, 2, 3].map((index) => shardRuns(['short', 'long'], 4, { index, count: 3 }, { short: 1, long: 60 }));
  const numbers = (file: string) => runs.map((shard) => shard.filter((r) => r.test === file).map((r) => r.run));
  expect(numbers('long')).toEqual([[1, 4], [2], [3]]);
  expect(numbers('short')).toEqual([[3], [1, 4], [2]]);
});

test('preserves command-line order without sharding', () => {
  expect(shardRuns(['a', 'b'], 2, { index: 1, count: 1 }, { a: 1, b: 2 })).toEqual([
    { test: 'a', run: 1 },
    { test: 'a', run: 2 },
    { test: 'b', run: 1 },
    { test: 'b', run: 2 },
  ]);
});

test('reads successful stack timings from plain and prefixed CI logs', () => {
  const log = 'Browser (1/6)\tTest\t2026-12-13T16:50:28Z ok a.ts (12s)\r\nok b.ts (0s)\nFAIL c.ts (9s)';
  expect(parseTimings(log)).toEqual({ 'a.ts': 12, 'b.ts': 1 });
  expect(() => parseTimings('no results')).toThrow('No browser test timings found');
});
