import { cn } from './cn';
import { dotPath, dotStroke, PITCH, type Dot } from './dots';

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

const COLUMNS = 9;

// All three rows from the left, just the outer rows from the right.
function segments(rows: number[], fromRight: boolean) {
  const dots: Dot[] = [];
  const paths = [''];
  for (let width = 1; width <= COLUMNS; width++) {
    const x = fromRight ? COLUMNS - width : width - 1;
    for (const row of rows) dots.push([x, row]);
    paths.push(dotPath(dots));
  }
  return paths;
}

const added = segments([0, 1, 2], false);
const removed = segments([0, 2], true);

// A gap between two nonempty groups. Even one line gets a column.
function changeWidths(additions: number, deletions: number) {
  if (!additions) return [0, COLUMNS];
  if (!deletions) return [COLUMNS, 0];
  const available = COLUMNS - 1;
  const share = Math.round((available * additions) / (additions + deletions));
  const plus = Math.max(1, Math.min(available - 1, share));
  return [plus, available - plus];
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
  const label = `${additions} addition${additions === 1 ? '' : 's'}, ${deletions} deletion${deletions === 1 ? '' : 's'}`;
  const [plus, minus] = changeWidths(additions, deletions);
  const green = selected ? undefined : 'text-green-vivid forced-colors:text-inherit';
  const red = selected ? undefined : 'text-red-vivid forced-colors:text-inherit';
  return (
    <span
      role="img"
      data-git-diffstat
      className="inline-flex shrink-0 items-center gap-1 type-supporting tabular-nums whitespace-nowrap"
      title={label}
      aria-label={label}
    >
      {total > 0 && (
        <svg aria-hidden width={COLUMNS * PITCH} height={3 * PITCH} {...dotStroke}>
          {additions > 0 && <path className={green} d={added[plus]} />}
          {deletions > 0 && <path className={red} d={removed[minus]} />}
        </svg>
      )}
      {(additions > 0 || showZeroes) && <span className={green}>+{additions}</span>}
      {(deletions > 0 || showZeroes) && <span className={red}>-{deletions}</span>}
    </span>
  );
}
