// Adapted from shadcn/ui's alert; see third-party/shadcn-ui/NOTICE.
import { cva, type VariantProps } from 'class-variance-authority';
import { X } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { IconButton } from './Button';
import { cn } from './cn';
import { StateDot } from './StateDot';

const banner = cva(
  'flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2 px-3 py-2 type-body forced-colors:border [&_a]:underline',
  {
    variants: {
      status: {
        info: 'bg-accent-muted text-primary on-selected',
        success: 'bg-success-muted text-on-success-muted on-tint',
        /** Only for what the user should act on or know before going on. */
        warning: 'bg-warning-muted text-on-warning-muted on-tint',
        error: 'bg-error-muted text-on-error-muted on-tint',
      },
      /** At the edge of a pane or page, over its whole width. */
      edge: { true: '', false: 'rounded-md' },
    },
  },
);

export interface BannerProps extends Omit<ComponentProps<'div'>, 'title'>, VariantProps<typeof banner> {
  status: NonNullable<VariantProps<typeof banner>['status']>;
  title: ReactNode;
  /** Details below the title. */
  children?: ReactNode;
  /** Its buttons: `secondary` and `sm`. They go below the text where there is no room. */
  actions?: ReactNode;
  /** Shows a button that dismisses it. */
  onDismiss?: () => void;
}

/** A message in the page about what is around it. Pass `role="alert"` for one that appears after an action. */
export function Banner({
  status,
  title,
  edge = false,
  actions,
  onDismiss,
  className,
  children,
  ...props
}: BannerProps) {
  return (
    <div {...props} data-status={status} className={cn(banner({ status, edge }), className)}>
      {/* It takes a line of its own rather than getting narrower than 16rem. */}
      <div className="flex min-w-0 flex-1 basis-64 gap-2">
        <span className="flex h-lh w-4 shrink-0 items-center justify-center">
          <StateDot size="md" shape={status === 'warning' ? 'attention' : status} className="text-inherit" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
          <div className="type-label">{title}</div>
          {children != null && <div className="type-supporting">{children}</div>}
        </div>
      </div>
      {(actions != null || onDismiss) && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:ps-6">
          {actions}
          {onDismiss && <IconButton size="sm" icon={<X />} label="Dismiss" onClick={onDismiss} />}
        </div>
      )}
    </div>
  );
}
