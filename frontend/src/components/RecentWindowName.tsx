import type { Ref } from 'react';

interface RecentWindowNameProps {
  session: string;
  title: string;
  sharedPrefix?: string;
  ref?: Ref<HTMLSpanElement>;
}

/** Keeps the session and the part that distinguishes windows with similar names. */
export function RecentWindowName({ session, title, sharedPrefix, ref }: RecentWindowNameProps) {
  const start = session.length + 1;
  const split = sharedPrefix && sharedPrefix.length > start ? sharedPrefix.length : title.length;
  const prefix = title.slice(start, split);
  const distinct = title.slice(split);
  // A 1ch clipped prefix can show its first letter without an ellipsis.
  const keep = distinct ? Math.min(3, [...prefix].length) : 0;
  const reserve = 1 + keep + Math.min(5, [...(distinct || prefix)].length);
  return (
    <span ref={ref} className="btm-mono flex w-full min-w-0" data-recent-tag>
      <span
        className="shrink-0 truncate"
        style={{ maxWidth: `calc(100% - min(50%, ${reserve}ch))` }}
        data-recent-part
        data-recent-session
      >
        {session}
      </span>
      <span className="shrink-0">:</span>
      <span className="flex min-w-0">
        <span className="truncate" data-recent-part data-recent-prefix>
          {prefix}
        </span>
        {distinct && (
          <span
            className="shrink-0 truncate"
            style={{ maxWidth: `calc(100% - ${keep}ch)` }}
            data-recent-part
            data-recent-distinct
          >
            {distinct}
          </span>
        )}
      </span>
    </span>
  );
}
