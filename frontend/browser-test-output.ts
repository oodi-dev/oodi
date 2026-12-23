import path from 'node:path';

/** What `step()` prints after a step, with how long it took. */
export const passLine = (name: string, ms: number) => `PASS ${name} (${(ms / 1000).toFixed(1)}s)`;

/** Where a failed test's output says it stopped: its step, and its line in the test file. */
export function failedStep(test: string, output: string) {
  const where = whereStep(output);
  const file = path.basename(test);
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(`at (?:.*[/\\\\])?${escaped}:(\\d+)`).exec(output)?.[1];
  return line ? `${where} (${file}:${line})` : where;
}

function whereStep(output: string) {
  // Steps can nest or overlap.
  const open: string[] = [];
  let passed: string | undefined;
  for (const line of output.split('\n')) {
    const match = /^(STEP|PASS) (.+)$/.exec(line.trimEnd());
    if (!match) continue;
    if (match[1] === 'STEP') open.push(match[2]);
    else {
      // Without the duration `passLine` adds.
      passed = match[2].replace(/ \(\d+\.\ds\)$/, '');
      const at = open.lastIndexOf(passed);
      if (at >= 0) open.splice(at, 1);
    }
  }
  if (open.length) return `at step ${open.map((name) => `"${name}"`).join(', ')}`;
  if (passed) return `in the step after "${passed}"`;
  return 'before the first PASS';
}
