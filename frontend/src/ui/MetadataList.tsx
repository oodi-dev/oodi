import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';

/**
 * Facts about one thing, as names and values. Name it with `aria-labelledby` and the heading before it.
 * It fills its container, which needs a width of its own: in one as wide as its content, it has none.
 */
export function MetadataList({ className, ...props }: ComponentProps<'dl'>) {
  return <dl className={cn('@container flex flex-col gap-2 type-body', className)} {...props} />;
}

export interface MetadataItemProps extends ComponentProps<'div'> {
  label: ReactNode;
}

/** The value is beside its label, or below it where the list is narrower than 28rem. */
export function MetadataItem({ label, className, children, ...props }: MetadataItemProps) {
  return (
    <div className={cn('flex flex-col gap-x-3 @md:flex-row', className)} {...props}>
      <dt className="shrink-0 wrap-anywhere text-secondary @md:w-36">{label}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere text-primary">{children}</dd>
    </div>
  );
}
