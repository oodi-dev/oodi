import { writeFileSync } from 'node:fs';
import { timingKey } from '../browser-test-shards';
import previousTimings from '../browser-test-timings.json';

export function parseTimings(log: string, previous: Record<string, number> = {}) {
  const timings = new Map<string, number>();
  // Accept both raw stack output and timestamped gh run view --log lines.
  for (const match of log.matchAll(/(?:^|\s)ok (\S+\.ts) \((\d+)s\)\r?$/gm)) {
    timings.set(timingKey(match[1]), Math.max(1, Number(match[2])));
  }
  if (!timings.size) throw new Error('No browser test timings found');
  const merged = new Map([...Object.entries(previous), ...timings]);
  return Object.fromEntries([...merged].sort(([a], [b]) => a.localeCompare(b)));
}

if (import.meta.main) {
  const timings = parseTimings(await Bun.stdin.text(), previousTimings);
  writeFileSync(new URL('../browser-test-timings.json', import.meta.url), JSON.stringify(timings, null, 2) + '\n');
  console.log(`Timing file now contains ${Object.keys(timings).length} browser tests`);
}
