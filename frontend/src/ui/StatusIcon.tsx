import { CircleAlert, Check, Clock } from 'lucide-react';
import { cn } from './cn';
import { Spinner } from './Spinner';

const ICONS = {
  /** Waits, for example for a permission. Still, as nothing runs. */
  pending: [Clock, 'text-secondary'],
  done: [Check, 'text-secondary'],
  error: [CircleAlert, 'text-error'],
} as const;

interface StatusIconProps {
  status: keyof typeof ICONS | 'running';
  /** The status. Without it, the text beside the icon has to say it. */
  label?: string;
  className?: string;
}

/** How one step of some work goes, such as a tool call or an upload. A task, epic, or agent has a `StateDot`. */
export function StatusIcon({ status, label, className }: StatusIconProps) {
  if (status === 'running') return <Spinner size="sm" label={label} className={className} />;
  const [Icon, color] = ICONS[status];
  return (
    <Icon
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-status={status}
      className={cn('inline-block size-3.5 shrink-0 align-middle', color, className)}
    />
  );
}
