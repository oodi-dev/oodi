import { Text } from '@/ui/Text';
import { Tooltip } from '@/ui/Tooltip';
import { gitIndicators, type GitCounts } from '../lib/gitStatus';

/** Git status symbols, with counts in the tooltip, after an optional branch. */
export function GitIndicators({
  counts,
  branch,
  plain,
}: {
  counts: GitCounts;
  branch?: string | null;
  /** Inherit the text color, as on a colored badge or a focused row. */
  plain?: boolean;
}) {
  const indicators = gitIndicators(counts);
  if (!branch && indicators.length === 0) return null;
  const labels = [...(branch ? [`branch ${branch}`] : []), ...indicators.map((indicator) => indicator.label)].join(
    ', ',
  );
  return (
    <Tooltip content={labels}>
      <Text variant="inherit" color="inherit" className="inline-flex shrink-0 items-center gap-0.5" aria-label={labels}>
        {branch && (
          <Text variant="supporting" color={plain ? 'inherit' : 'secondary'} className="min-w-0 max-w-48 truncate">
            ⎇ {branch}
          </Text>
        )}
        {indicators.map((indicator) => (
          <Text key={indicator.symbol} variant="supporting" color={plain ? 'inherit' : indicator.color}>
            {indicator.symbol}
          </Text>
        ))}
      </Text>
    </Tooltip>
  );
}
