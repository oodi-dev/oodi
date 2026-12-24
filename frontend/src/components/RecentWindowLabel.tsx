import type { ReactNode, RefCallback } from 'react';
import { useTruncation } from '@astryxdesign/core/Text';
import { useTooltip } from '@astryxdesign/core/Tooltip';
import { RecentWindowName } from './RecentWindowName';

/** A window's name in navigation, in full in a tooltip where it is cut off. */
export function RecentWindowLabel({
  session,
  title,
  sharedPrefix,
  children,
}: {
  session: string;
  title: string;
  sharedPrefix?: string;
  /** The whole link triggers the tooltip, including on keyboard focus. */
  children: (label: ReactNode, ref: RefCallback<HTMLElement>) => ReactNode;
}) {
  const sessionName = useTruncation({ maxLines: 1 });
  const windowName = useTruncation({ maxLines: 1 });
  const ending = useTruncation({ maxLines: 1 });
  const tooltip = useTooltip({
    placement: 'end',
    isEnabled: sessionName.isTruncated || windowName.isTruncated || ending.isTruncated,
    touchTrigger: 'none',
  });
  const refs = { session: sessionName.ref, window: windowName.ref, ending: ending.ref };
  return (
    <>
      {children(
        <RecentWindowName session={session} title={title} sharedPrefix={sharedPrefix} refs={refs} />,
        tooltip.ref,
      )}
      {tooltip.renderTooltip(title)}
    </>
  );
}
