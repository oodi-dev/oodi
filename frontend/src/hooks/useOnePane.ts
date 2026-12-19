import { useMediaQuery } from '@astryxdesign/core/hooks';
import { NARROW_QUERY, PHONE_QUERY } from '../lib/touch';
import type { WindowState } from '../state/types';

/** Whether only the active pane shows, as on narrow screens and phones. */
export function useOnePane(): boolean {
  const narrow = useMediaQuery(NARROW_QUERY);
  const phone = useMediaQuery(PHONE_QUERY);
  return narrow || phone;
}

/** The pane filling the window: the zoomed one, or where only one shows, the active one of several. */
export function filledBy(window: WindowState | undefined, onePane: boolean): string | null {
  if (!window) return null;
  return (
    window.zoomed_pane ?? (onePane && window.panes.length > 1 ? (window.panes[window.active_pane]?.id ?? null) : null)
  );
}
