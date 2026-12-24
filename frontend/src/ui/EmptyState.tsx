import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';
import { Heading, Text } from './Text';

export interface EmptyStateProps extends Omit<ComponentProps<'div'>, 'title' | 'children'> {
  icon?: ReactNode;
  title: string;
  /** Why it is empty, or what fills it. */
  description?: ReactNode;
  /** The button that does. */
  actions?: ReactNode;
  /** In a section of a page, or for a filter without results. */
  compact?: boolean;
  /** The title's place in the page's outline. */
  level?: 2 | 3 | 4;
}

/** What a list or page shows without content. `flex-1` centers it in a column. */
export function EmptyState({
  icon,
  title,
  description,
  actions,
  compact = false,
  level = 3,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'gap-2 p-4' : 'gap-3 p-8',
        className,
      )}
      {...props}
    >
      {icon != null && (
        <span aria-hidden className="text-secondary [&_svg:not([class*='size-'])]:size-6">
          {icon}
        </span>
      )}
      <div className="flex max-w-sm flex-col gap-1 wrap-anywhere">
        <Heading level={level} size={compact ? 5 : 4}>
          {title}
        </Heading>
        {description != null && (
          <Text as="div" variant={compact ? 'supporting' : 'body'} color="secondary">
            {description}
          </Text>
        )}
      </div>
      {actions != null && <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  );
}
