import type { ReactNode, RefCallback } from 'react';
import { useTruncation } from '@astryxdesign/core/Text';
import { useTooltip } from '@astryxdesign/core/Tooltip';

/** Keep the session and the part that distinguishes windows with similar names. */
export function RecentWindowLabel({
  session,
  title,
  sharedPrefix,
  children,
}: {
  session: string;
  title: string;
  sharedPrefix?: string;
  /** In navigation the whole link triggers the tooltip, including on keyboard focus. */
  children?: (label: ReactNode, ref: RefCallback<HTMLElement>) => ReactNode;
}) {
  const sessionName = useTruncation({ maxLines: 1 });
  const windowName = useTruncation({ maxLines: 1 });
  const ending = useTruncation({ maxLines: 1 });
  const tooltip = useTooltip({
    placement: 'end',
    isEnabled: sessionName.isTruncated || windowName.isTruncated || ending.isTruncated,
    touchTrigger: 'none',
  });
  const start = session.length + 1;
  const split = sharedPrefix && sharedPrefix.length > start ? sharedPrefix.length : title.length;
  const prefix = title.slice(start, split);
  const distinct = title.slice(split);
  // A 1ch clipped prefix can show its first letter without an ellipsis.
  const keep = distinct ? Math.min(3, [...prefix].length) : 0;
  const reserve = 1 + keep + Math.min(5, [...(distinct || prefix)].length);
  const label = (
    <span ref={children ? undefined : tooltip.ref} className="btm-mono flex w-full min-w-0" data-recent-tag>
      <span
        ref={sessionName.ref}
        className="shrink-0 truncate"
        style={{ maxWidth: `calc(100% - min(50%, ${reserve}ch))` }}
        data-recent-session
      >
        {session}
      </span>
      <span className="shrink-0">:</span>
      <span className="flex min-w-0">
        <span ref={windowName.ref} className="truncate" data-recent-prefix>
          {prefix}
        </span>
        {distinct && (
          <span
            ref={ending.ref}
            className="shrink-0 truncate"
            style={{ maxWidth: `calc(100% - ${keep}ch)` }}
            data-recent-distinct
          >
            {distinct}
          </span>
        )}
      </span>
    </span>
  );
  return (
    <>
      {children ? children(label, tooltip.ref) : label}
      {tooltip.renderTooltip(title)}
    </>
  );
}
