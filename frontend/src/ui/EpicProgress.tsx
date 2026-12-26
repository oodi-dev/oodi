import { memo } from 'react';
import { cn } from './cn';
import { dotPath, type Dot } from './dots';
import { ProgressPlot, UNLIT } from './dotPaths';

export interface EpicProgressProps {
  total: number;
  finished: number;
  running: number;
  needs: number;
}

const groups = [
  { kind: 'finished', rows: [0, 1, 2], color: 'text-accent' },
  { kind: 'running', rows: [1, 2], color: 'text-purple-vivid' },
  { kind: 'needs', rows: [0, 2], color: 'text-warning' },
  { kind: 'remaining', rows: [0, 1, 2], color: 'text-primary' },
] as const;

/** Separate individual tasks while each can have two columns. Otherwise separate only the groups. */
export function epicDots({ total, finished, running, needs }: EpicProgressProps, cols: number) {
  const counts = { finished, running, needs, remaining: total - finished - running - needs };
  const active = groups.filter(({ kind }) => counts[kind] > 0);
  const separate = total * 3 - 1 <= cols;
  const units = separate ? total : active.length;
  const available = cols + 1 - units;
  let through = 0;
  let x = 0;
  let unit = 0;
  return active.map(({ kind, rows, color }) => {
    const dots: Dot[] = [];
    for (let i = 0; i < (separate ? counts[kind] : 1); i++) {
      through += separate ? 1 : counts[kind];
      // Reserve a column and a gap for each later unit, even a single decision among thousands.
      const limit = cols - 2 * (units - unit - 1);
      const end = Math.min(limit, Math.max(x + 1, Math.round((through / total) * available) + unit));
      for (; x < end; x++) for (const row of rows) dots.push([x, row]);
      x++;
      unit++;
    }
    return { kind, color, dots };
  });
}

/** The visible summary supplies the counts, including requests outside the task groups. */
export const EpicProgress = memo(function EpicProgress(counts: EpicProgressProps) {
  if (!counts.total) return null;
  return (
    <ProgressPlot rows={3}>
      {(cols) =>
        epicDots(counts, cols).map(({ kind, color, dots }) => (
          <path
            key={kind}
            data-group={kind}
            className={cn(color, 'forced-colors:text-inherit')}
            d={dotPath(dots)}
            strokeOpacity={kind === 'remaining' ? UNLIT : 1}
          />
        ))
      }
    </ProgressPlot>
  );
});
