import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
  /** The whole link has the tooltip, also on keyboard focus. */
  children: (label: ReactNode, tooltip: string | undefined) => ReactNode;
}) {
  const name = useRef<HTMLSpanElement>(null);
  const [isCutOff, setCutOff] = useState(false);
  useLayoutEffect(() => {
    // The menu shows it later.
    if (!name.current) return;
    const parts = [...name.current.querySelectorAll('[data-recent-part]')];
    const observer = new ResizeObserver(() => setCutOff(parts.some((part) => part.scrollWidth > part.clientWidth)));
    observer.observe(name.current);
    for (const part of parts) observer.observe(part);
    return () => observer.disconnect();
  }, [session, title, sharedPrefix]);
  return children(
    <RecentWindowName ref={name} session={session} title={title} sharedPrefix={sharedPrefix} />,
    isCutOff ? title : undefined,
  );
}
