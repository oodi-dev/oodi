import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';

const badge = cva(
  'inline-flex min-h-5 w-fit max-w-full min-w-0 shrink-0 items-center justify-center gap-1 rounded-full px-2 type-supporting ' +
    "font-medium whitespace-nowrap tabular-nums [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3",
  {
    variants: {
      variant: {
        /** A count, or a state that needs nothing. */
        neutral: 'bg-gray-subtle text-gray-vivid',
        /** Needs the user. */
        warning: 'bg-warning-muted text-on-warning-muted',
        error: 'bg-error-muted text-on-error-muted',
        /** Categories: an epic, the Admin role; a planner. */
        blue: 'bg-blue-subtle text-blue-vivid',
        purple: 'bg-purple-subtle text-purple-vivid',
      },
    },
    defaultVariants: { variant: 'neutral' },
  },
);

export interface BadgeProps extends ComponentProps<'span'>, VariantProps<typeof badge> {
  icon?: ReactNode;
}

/**
 * For what the user should notice or act on, category tags, and counts. Other
 * metadata is supporting `Text`. Beside other text, a long one needs `shrink`.
 */
export function Badge({ variant, icon, className, children, ...props }: BadgeProps) {
  return (
    <span data-badge={variant ?? 'neutral'} className={cn(badge({ variant }), className)} {...props}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}
