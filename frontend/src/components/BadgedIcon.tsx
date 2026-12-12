import type { ReactNode } from 'react';
import { Badge } from '@astryxdesign/core/Badge';

/**
 * An icon with a warning count badge on its corner, for the collapsed side nav,
 * which clips an item's endContent. No badge below 1.
 */
export function BadgedIcon({
  icon,
  count,
  ...data
}: { icon: ReactNode; count: number } & Record<`data-${string}`, string | boolean>) {
  return (
    <span className="relative inline-flex">
      {icon}
      {count > 0 && (
        <Badge
          variant="warning"
          label={count}
          {...data}
          className="pointer-events-none absolute -end-2.5 -top-2"
          // Badge caps its width at its container's, here the icon, which clips the count.
          style={{ maxWidth: 'none' }}
        />
      )}
    </span>
  );
}
