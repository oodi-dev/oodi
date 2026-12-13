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
          className="pointer-events-none absolute -end-[7px] -top-[7px] tabular-nums"
          style={{
            height: 14,
            minWidth: 14,
            maxWidth: 'none',
            width: 'max-content',
            paddingInline: 3,
            fontSize: 10,
            lineHeight: 1,
            fontWeight: 600,
            // Separate the opaque warning fill from a warning-colored icon.
            boxShadow: '0 0 0 1px var(--color-background-body)',
          }}
        />
      )}
    </span>
  );
}
