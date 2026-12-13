import { writeFileSync } from 'node:fs';

export function parseTimings(log: string) {
  const timings = new Map<string, number>();
  // Accept both raw stack output and timestamped gh run view --log lines.
  for (const match of log.matchAll(/(?:^|\s)ok (\S+\.ts) \((\d+)s\)\r?$/gm)) {
    timings.set(match[1], Math.max(1, Number(match[2])));
  }
  if (!timings.size) throw new Error('No browser test timings found');
  return Object.fromEntries([...timings].sort(([a], [b]) => a.localeCompare(b)));
}

if (import.meta.main) {
  const timings = parseTimings(await Bun.stdin.text());
  writeFileSync(new URL('../browser-test-timings.json', import.meta.url), JSON.stringify(timings, null, 2) + '\n');
  console.log(`Recorded ${Object.keys(timings).length} browser test timings`);
}
