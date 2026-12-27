import { memo } from 'react';
import { dotStroke, PITCH, type Dot } from './dots';
import { ProgressPlot } from './dotPaths';
import { progressKinds, ProgressPath, segmentDots } from './progressPatterns';

export interface EpicProgressProps {
  total: number;
  finished: number;
  running: number;
  needs: number;
}

function groupCounts({ total, finished, running, needs }: EpicProgressProps) {
  return { finished, running, needs, remaining: total - finished - running - needs };
}

/** Separate individual tasks while each can have two columns. Otherwise separate only the groups. */
export function epicDots(progress: EpicProgressProps, cols: number) {
  const { total } = progress;
  const counts = groupCounts(progress);
  const active = progressKinds.filter((kind) => counts[kind] > 0);
  const separate = total * 3 - 1 <= cols;
  const units = separate ? total : active.length;
  const available = cols + 1 - units;
  let through = 0;
  let x = 0;
  let unit = 0;
  return active.map((kind) => {
    const dots: Dot[] = [];
    for (let i = 0; i < (separate ? counts[kind] : 1); i++) {
      through += separate ? 1 : counts[kind];
      // Reserve a column and a gap for each later unit, even a single decision among thousands.
      const limit = cols - 2 * (units - unit - 1);
      const end = Math.min(limit, Math.max(x + 1, Math.round((through / total) * available) + unit));
      dots.push(...segmentDots(kind, x, end));
      x = end + 1;
      unit++;
    }
    return { kind, dots };
  });
}

export const EpicProgress = memo(function EpicProgress({
  legend,
  ...counts
}: EpicProgressProps & { legend?: boolean }) {
  if (!counts.total) return null;
  const plot = (
    <ProgressPlot rows={3}>
      {(cols) => epicDots(counts, cols).map((group) => <ProgressPath key={group.kind} {...group} />)}
    </ProgressPlot>
  );
  if (!legend) return plot;

  const totals = groupCounts(counts);
  return (
    <div role="group" aria-label="Epic progress" className="grid min-w-0 gap-2">
      {plot}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {progressKinds.map((kind) => (
          <span key={kind} className="flex items-center gap-1.5">
            <svg aria-hidden width={8 * PITCH} height={3 * PITCH} {...dotStroke}>
              <ProgressPath kind={kind} dots={segmentDots(kind, 0, 8)} />
            </svg>
            <span className="type-supporting text-secondary">
              {totals[kind]} {kind === 'needs' ? (counts.needs === 1 ? 'needs you' : 'need you') : kind}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
});
