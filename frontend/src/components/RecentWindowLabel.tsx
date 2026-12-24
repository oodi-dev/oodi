import { useTruncation } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';

/** Keep the session and the part that distinguishes windows with similar names. */
export function RecentWindowLabel({
  session,
  title,
  sharedPrefix,
}: {
  session: string;
  title: string;
  sharedPrefix?: string;
}) {
  const sessionName = useTruncation({ maxLines: 1 });
  const windowName = useTruncation({ maxLines: 1 });
  const ending = useTruncation({ maxLines: 1 });
  const start = session.length + 1;
  const split = sharedPrefix && sharedPrefix.length > start ? sharedPrefix.length : title.length;
  const distinct = title.slice(split);
  // Reserve the colon and either a short name or an ellipsis and the distinct ending.
  const reserve = distinct ? 2 + [...distinct].length : 1 + Math.min(5, [...title.slice(start)].length);
  return (
    <Tooltip
      content={title}
      placement="end"
      isEnabled={sessionName.isTruncated || windowName.isTruncated || ending.isTruncated}
      touchTrigger="none"
      hasHoverIndication={false}
    >
      <span className="btm-mono flex w-full min-w-0" data-recent-tag>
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
          <span ref={windowName.ref} className="truncate">
            {title.slice(start, split)}
          </span>
          {distinct && (
            <span ref={ending.ref} className="max-w-[calc(100%-1ch)] shrink-0 truncate" data-recent-distinct>
              {distinct}
            </span>
          )}
        </span>
      </span>
    </Tooltip>
  );
}
