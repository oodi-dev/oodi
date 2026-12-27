import { cn } from './cn';
import { CHECK, CROSS, mark } from './dotPaths';
import { dotStroke, PITCH } from './dots';
import { Spinner, spinnerFrame } from './Spinner';

// A five-column grid like small Orbit. Keep the clock hands continuous.
const ICONS = {
  pending: (
    <>
      {mark([1, 0], [2, 0], [3, 0], [0, 1], [4, 1], [0, 2], [4, 2], [0, 3], [4, 3], [1, 4], [2, 4], [3, 4])}
      <path d="M7.5 4.5v3l2 1" strokeWidth="1.5" />
    </>
  ),
  done: CHECK,
  error: CROSS,
};

interface StatusIconProps {
  status: keyof typeof ICONS | 'running';
  /** The status. Without it, the text beside the icon has to say it. */
  label?: string;
  className?: string;
}

/** How one step of some work goes, such as a tool call or an upload. A task, epic, or agent has a `StateDot`. */
export function StatusIcon({ status, label, className }: StatusIconProps) {
  if (status === 'running') return <Spinner size="sm" label={label} className={className} />;
  return (
    <svg
      viewBox={`0 0 ${5 * PITCH} ${5 * PITCH}`}
      {...dotStroke}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-status={status}
      className={cn(
        spinnerFrame({ size: 'sm', color: 'inherit' }),
        status === 'error' ? 'text-error' : 'text-secondary',
        'forced-colors:text-inherit',
        className,
      )}
    >
      {ICONS[status]}
    </svg>
  );
}
