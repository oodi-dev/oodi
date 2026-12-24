import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';
import { StateDot, type StateShape } from './StateDot';

/** A sequence of steps. Only the controls in a step take focus. */
export function Stepper({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <ol role="list" aria-label={label} className={cn('min-w-0', className)}>
      {children}
    </ol>
  );
}

const states = {
  done: 'Done',
  working: 'In progress',
  pending: 'Planned',
  attention: 'Needs you',
  error: 'Failed',
} satisfies Partial<Record<StateShape, string>>;

export interface StepProps extends ComponentProps<'li'> {
  label: string;
  description?: ReactNode;
  status: keyof typeof states;
  /** A step may still be current when it needs attention. */
  current?: boolean;
  /** An age or an action beside the label. */
  end?: ReactNode;
}

export function Step({
  label,
  description,
  status,
  current = status === 'working',
  end,
  children,
  className,
  ...props
}: StepProps) {
  return (
    <li
      {...props}
      aria-current={current ? 'step' : undefined}
      className={cn('group/step flex gap-2 rounded-md focus-ring-inset', className)}
    >
      <div className="flex shrink-0 flex-col items-center">
        <StateDot shape={status} label={states[status]} className="my-1.5" />
        <span className="w-px flex-1 bg-border-strong group-last/step:hidden" />
      </div>
      <div className="min-w-0 flex-1 pb-3 group-last/step:pb-0">
        <div className="flex flex-wrap items-start justify-between gap-x-2">
          <div className="min-w-0 flex-1 wrap-anywhere">
            <div className="type-label text-primary">{label}</div>
            {description && <div className="type-supporting text-secondary">{description}</div>}
          </div>
          {end != null && <div className="flex items-center pointer-coarse:min-h-11">{end}</div>}
        </div>
        {children}
      </div>
    </li>
  );
}
