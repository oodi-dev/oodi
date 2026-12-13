import timings from './browser-test-timings.json';

export type Run = { test: string; run: number };

export function shardRuns(
  tests: string[],
  repeat: number,
  shard: { index: number; count: number },
  timingsSeconds: Record<string, number> = timings,
): Run[] {
  const seconds = (test: string) => timingsSeconds[test] ?? 26;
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
