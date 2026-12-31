import { cva, type VariantProps } from 'class-variance-authority';
import { OctagonAlert, TriangleAlert } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { cn } from './cn';
import { StateDot } from './StateDot';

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
      /** Extends the padding into the space around, so the text lines up with plain text above or below. */
      hanging: { true: '-mx-2 max-w-none' },
    },
    defaultVariants: { variant: 'neutral' },
  },
);

function badgeIcon(variant: BadgeProps['variant']) {
  if (variant === 'warning' || variant === 'error')
    return <StateDot shape={variant === 'warning' ? 'attention' : 'error'} className="text-inherit" />;
}

interface BadgeLook extends VariantProps<typeof badge> {
  /** Override the status mark. Pass null for a count or an already marked row. */
  icon?: ReactNode;
}

export type BadgeProps = ComponentProps<'span'> & BadgeLook;

/**
 * For what the user should notice or act on, category tags, and counts. Other
 * metadata is supporting `Text`. Beside other text, a long one needs `shrink`.
 */
export function Badge({ variant, hanging, icon = badgeIcon(variant), className, children, ...props }: BadgeProps) {
  return (
    <span data-badge={variant ?? 'neutral'} className={cn(badge({ variant, hanging }), className)} {...props}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

export interface BadgeLinkProps extends Omit<ComponentProps<'a'>, 'href'>, BadgeLook {
  /** A page of oodi. */
  to: string;
  children: string;
}

/** A badge that opens what it names, such as a row's epic. */
export function BadgeLink({
  variant,
  hanging,
  icon = badgeIcon(variant),
  className,
  children,
  ...props
}: BadgeLinkProps) {
  return (
    <RouterLink
      data-badge={variant ?? 'neutral'}
      className={cn(
        badge({ variant, hanging }),
        // A line, as the text doesn't read on a tint over its tint.
        'focus-ring touch-target relative inset-ring-current hover:inset-ring active:inset-ring-2',
        className,
      )}
      {...props}
    >
      {icon}
      <span className="truncate">{children}</span>
    </RouterLink>
  );
}

export interface CornerCountProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** Without one, only the icon. */
  count: number;
  /** The icon. */
  children: ReactNode;
}

/** What needs the user, on an icon's corner where a `Badge` has no room beside it. Its control's name says the count. */
export function CornerCount({ count, children, className, ...props }: CornerCountProps) {
  return (
    <span className="relative inline-flex">
      {children}
      {count > 0 && (
        <span
          {...props}
          aria-hidden
          className={cn(
            // The ring parts it from the icon.
            'pointer-events-none absolute -end-1.75 -top-1.75 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-warning px-0.75 ' +
              'text-xs leading-none font-semibold text-on-warning tabular-nums ring-1 ring-body forced-colors:outline',
            className,
          )}
        >
          {count}
        </span>
      )}
    </span>
  );
}

export type Alert = 'warning' | 'error';

/** The sign of a level, in the color around it. Its shape tells them apart too. The text beside it says the level. */
export function AlertSign({ alert, className }: { alert: Alert; className?: string }) {
  const Icon = alert === 'warning' ? TriangleAlert : OctagonAlert;
  return <Icon aria-hidden className={cn('size-3 shrink-0', className)} />;
}

/** An `AlertSign` on the corner of a sidebar icon. The name of its link or meter says the level. */
export function CornerSign({ alert }: { alert: Alert }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute -top-1.5 -end-1.5 rounded-full bg-[var(--btm-frame,var(--color-background-surface))] ring-1 ring-[var(--btm-frame,var(--color-background-surface))]"
    >
      <AlertSign alert={alert} className="size-2.5" />
    </span>
  );
}
