import { cn } from './cn';

/** A hairline between parts of a page, such as a list and its detail. In a flex row it is as high as the row. */
export function Divider({ vertical = false, className }: { vertical?: boolean; className?: string }) {
  return (
    <div aria-hidden className={cn('shrink-0 bg-border', vertical ? 'w-px self-stretch' : 'h-px w-full', className)} />
  );
}
