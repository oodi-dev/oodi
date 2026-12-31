import { memo } from 'react';
import { dotStroke, PITCH } from './dots';
import { PROGRESS_ROWS, progressKinds, progressOff, ProgressSegments, type Segment } from './progressPatterns';
import { ProgressPlot } from './ProgressPlot';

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
export function epicSegments(progress: EpicProgressProps, cols: number) {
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
    const segments: Segment[] = [];
    for (let i = 0; i < (separate ? counts[kind] : 1); i++) {
      through += separate ? 1 : counts[kind];
      // Reserve a column and a gap for each later unit, even a single decision among thousands.
      const limit = cols - 2 * (units - unit - 1);
      const end = Math.min(limit, Math.max(x + 1, Math.round((through / total) * available) + unit));
      segments.push([x, end]);
      x = end + 1;
      unit++;
    }
    return { kind, segments };
  });
}

export const EpicProgress = memo(function EpicProgress({
  legend,
  ...counts
}: EpicProgressProps & { legend?: boolean }) {
  if (!counts.total) return null;
  const plot = (
    <ProgressPlot rows={PROGRESS_ROWS} segmented off={progressOff}>
      {(cols) => epicSegments(counts, cols).map((group) => <ProgressSegments key={group.kind} live {...group} />)}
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
            <svg aria-hidden width={8 * PITCH} height={PROGRESS_ROWS * PITCH} {...dotStroke}>
              <ProgressSegments kind={kind} segments={[[0, 8]]} />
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
