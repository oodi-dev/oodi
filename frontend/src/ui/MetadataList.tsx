import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';

export interface MetadataListProps extends ComponentProps<'dl'> {
  /** In a page's detail: smaller labels, with the values beside them at any width. */
  dense?: boolean;
}

/**
 * Facts about one thing, as names and values. Name it with `aria-labelledby` and the heading before it.
 * It fills its container, which needs a width of its own: in one as wide as its content, it has none.
 */
export function MetadataList({ dense = false, className, ...props }: MetadataListProps) {
  return (
    <dl
      data-dense={dense || undefined}
      className={cn('group/metadata flex flex-col type-body', dense ? 'gap-1' : '@container gap-2', className)}
      {...props}
    />
  );
}

export interface MetadataItemProps extends ComponentProps<'div'> {
  label: ReactNode;
  /** The value has small buttons on its line, which take 44px of height on touchscreens. */
  controls?: boolean;
}

/** The value is beside its label, or below it where the list is narrower than 28rem. */
export function MetadataItem({ label, controls = false, className, children, ...props }: MetadataItemProps) {
  return (
    <div
      className={cn(
        'flex flex-col gap-x-3 @md:flex-row group-data-dense/metadata:flex-row group-data-dense/metadata:gap-x-2',
        controls && 'pointer-coarse:min-h-11 pointer-coarse:items-center',
        className,
      )}
      {...props}
    >
      <dt className="shrink-0 wrap-anywhere text-secondary @md:w-36 group-data-dense/metadata:w-28 group-data-dense/metadata:type-supporting">
        {label}
      </dt>
      <dd className="min-w-0 flex-1 wrap-anywhere text-primary">{children}</dd>
    </div>
  );
}
