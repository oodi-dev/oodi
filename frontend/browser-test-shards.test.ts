import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { shardRuns } from './browser-test-shards';
import timings from './browser-test-timings.json';
import { parseTimings } from './scripts/update-browser-timings';

test('assigns longest first to the lightest shard, estimating new files at the recorded median', () => {
  const tests = ['short', 'new', 'medium', 'long'];
  const durations = { short: 5, medium: 40, long: 70 };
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

test('averages the middle two timings for an even sample', () => {
  const runs = shardRuns(['long', 'a', 'b', 'short'], 1, { index: 1, count: 2 }, { short: 10, long: 60 });
  expect(runs.map((run) => run.test)).toEqual(['long', 'short']);
});

test('partial logs update successful files and preserve previous timings for the rest', () => {
  const previous = { 'a.ts': 10, 'b.ts': 20, 'c.ts': 30 };
  expect(parseTimings('ok a.ts (15s)\nFAIL b.ts (3s)\nok d.ts (4s)', previous)).toEqual({
    'a.ts': 15,
    'b.ts': 20,
    'c.ts': 30,
    'd.ts': 4,
  });
  expect(() => parseTimings('', previous)).toThrow('No browser test timings found');
});

test('equivalent file paths share timings without changing the path to execute', () => {
  const timings = { 'a.ts': 5, 'b.ts': 60 };
  const runs = shardRuns(['./a.ts', './b.ts'], 1, { index: 1, count: 2 }, timings);
  expect(runs).toEqual([{ test: './b.ts', run: 1 }]);
  expect(parseTimings('ok ./a.ts (7s)', timings)).toEqual({ 'a.ts': 7, 'b.ts': 60 });
});

/** The files the justfile's recipes run on browser stacks. */
function stackFiles(justfile: string) {
  const listed = /^browser_tests := "(.*)"$/m.exec(justfile)?.[1] ?? '';
  const files = new Set<string>();
  for (const line of justfile.split('\n')) {
    // Only recipe bodies are indented.
    if (!/^\s/.test(line)) continue;
    const code = line.replace(/(^|\s)#.*$/, '').replace('{{browser_tests}}', listed);
    for (const command of code.split(/&&|\|\||;/)) {
      const args = /^\s*@?(?:\w+=\S*\s+)*(?:bun browser-test-stack\.ts|just test-browser-files)\s(.*)$/.exec(command)?.[1];
      for (const file of args?.match(/[\w-]+\.ts\b/g) ?? []) files.add(file);
    }
  }
  return files;
}

test('only what recipes run on a stack counts as run', () => {
  const run = 'cd frontend && bun browser-test-stack.ts';
  const justfile = (line: string) => `browser_tests := "a.ts b.ts"\n\ntest:\n    ${line}\n`;
  expect([...stackFiles(justfile(`${run} --jobs 2 fish.ts nvim.ts`))]).toEqual(['fish.ts', 'nvim.ts']);
  expect([...stackFiles(justfile('just test-browser-files {{args}} {{browser_tests}}'))]).toEqual(['a.ts', 'b.ts']);
  for (const line of [`# ${run} fish.ts`, `${run} # fish.ts`, 'bun fish.ts', 'echo bun browser-test-stack.ts fish.ts'])
    expect([...stackFiles(justfile(line))]).toEqual([]);
});

test('every browser test runs from the justfile, and those of `test-browser` have a timing', () => {
  const justfile = readFileSync(path.join(import.meta.dir, '../justfile'), 'utf8');
  const listed = /^browser_tests := "(.*)"$/m.exec(justfile)![1].split(' ').sort();
  expect(new Set(listed).size).toBe(listed.length);
  // Estimate a new file's seconds in browser-test-timings.json, and remove a deleted one's.
  expect(Object.keys(timings).sort()).toEqual(listed);
  const run = stackFiles(justfile);
  const files = readdirSync(import.meta.dir).filter((file) => file.endsWith('-browser-test.ts'));
  expect(files.filter((file) => !run.has(file))).toEqual([]);
  expect(listed.filter((file) => !existsSync(path.join(import.meta.dir, file)))).toEqual([]);
});
