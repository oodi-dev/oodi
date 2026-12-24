import { cn } from './cn';

/** Keep the sign out of copied text. Both spans inherit the same ink on the row's tint. */
export function DiffLine({ origin, content }: { origin: string; content: string }) {
  const change = origin === '+' ? 'added' : origin === '-' ? 'removed' : undefined;
  return (
    <div
      data-diff-change={change}
      className={cn(
        'flex px-2 leading-5',
        change === 'added' && 'bg-diff-green text-green-vivid',
        change === 'removed' && 'bg-diff-red text-red-vivid',
      )}
    >
      <span className="w-4 shrink-0 select-none">{origin}</span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">{content}</span>
    </div>
  );
}

export function DiffHeader({ first, children }: { first: boolean; children: string }) {
  return <div className={cn('mb-1 leading-5 text-purple-vivid wrap-anywhere', !first && 'mt-4')}>{children}</div>;
}

export function DiffStat({
  additions,
  deletions,
  selected = false,
  showZeroes = false,
}: {
  additions: number;
  deletions: number;
  selected?: boolean;
  showZeroes?: boolean;
}) {
  const total = additions + deletions;
  if (!total && !showZeroes) return null;
  const label = `${additions} additions, ${deletions} deletions`;
  return (
    <span
      data-git-diffstat
      className="inline-flex shrink-0 items-center gap-1 type-supporting tabular-nums whitespace-nowrap"
      title={label}
      aria-label={label}
    >
      {total > 0 && (
        <span data-git-change-bar aria-hidden className="inline-flex h-1.5 w-8 overflow-hidden rounded-full">
          {additions > 0 && (
            <span className={selected ? 'bg-on-accent' : 'bg-green-vivid'} style={{ flex: additions }} />
          )}
          {deletions > 0 && (
            <span className={selected ? 'border-y-2 border-on-accent' : 'bg-red-vivid'} style={{ flex: deletions }} />
          )}
        </span>
      )}
      {(additions > 0 || showZeroes) && (
        <span className={!selected ? 'text-green-vivid' : undefined}>+{additions}</span>
      )}
      {(deletions > 0 || showZeroes) && <span className={!selected ? 'text-red-vivid' : undefined}>-{deletions}</span>}
    </span>
  );
}
