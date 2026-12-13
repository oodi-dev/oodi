import path from 'node:path';
import timings from './browser-test-timings.json';

export type Run = { test: string; run: number };

export function timingKey(test: string): string {
  return path
    .relative(import.meta.dir, path.resolve(import.meta.dir, test))
    .split(path.sep)
    .join('/');
}

export function shardRuns(
  tests: string[],
  repeat: number,
  shard: { index: number; count: number },
  timingsSeconds: Record<string, number> = timings,
): Run[] {
  const durations = Object.values(timingsSeconds).sort((a, b) => a - b);
  if (!durations.length) durations.push(1);
  const middle = Math.floor(durations.length / 2);
  const median = durations.length % 2 ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2;
  const seconds = (test: string) => timingsSeconds[timingKey(test)] ?? median;
  const ordered = shard.count === 1 ? tests : [...tests].sort((a, b) => seconds(b) - seconds(a));
  const loads = Array.from({ length: shard.count }, (_, i) => ({ index: i + 1, seconds: 0 }));
  const runs: Run[] = [];
  for (const test of ordered) {
    loads.sort((a, b) => a.seconds - b.seconds || a.index - b.index);
    // Give every shard a turn before reusing one. A full round adds the same load to each.
    for (let i = 0; i < repeat; i++) {
      const target = loads[i % shard.count];
      target.seconds += seconds(test);
      if (target.index === shard.index) runs.push({ test, run: i + 1 });
    }
  }
  return runs;
}
