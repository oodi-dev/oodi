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

export const STEP_LABELS = {
  done: 'Done',
  working: 'In progress',
  ready: 'Ready',
  pending: 'Planned',
  attention: 'Needs you',
  error: 'Failed',
} satisfies Record<StateShape, string>;

export interface StepProps extends ComponentProps<'li'> {
  label: string;
  description?: ReactNode;
  status: StateShape;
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
      className={cn('group/step rounded-md focus-ring-inset', className)}
    >
      <div className="flex items-center gap-2">
        <StateDot shape={status} label={STEP_LABELS[status]} />
        <div className="min-w-0 flex-1 type-label wrap-anywhere text-primary">{label}</div>
        {end != null && <div className="flex items-center pointer-coarse:has-[button,a]:min-h-11">{end}</div>}
      </div>
      <div className="relative ps-4 pb-3 group-last/step:pb-0">
        <span className="absolute inset-y-0 start-1 w-px bg-border-strong group-last/step:hidden" />
        {description && <div className="type-supporting wrap-anywhere text-secondary">{description}</div>}
        {children}
      </div>
    </li>
  );
}
