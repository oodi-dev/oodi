import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import type { Ladder, Step } from './ladder';
import { openedSession } from './recent';

/**
 * Opens a ladder step: a page, or a window (and pane) through the control socket first, since a
 * window's URL alone doesn't switch a session already shown. `route` overrides the step's; one that
 * isn't a window's (a workspace's page) leaves the session's windows alone.
 */
export function openPlace(
  ladder: Ladder,
  step: Pick<Step, 'place' | 'route'>,
  send: (msg: ClientMessage) => void,
  navigate: (path: string) => void,
  route = step.route,
) {
  const { allSessions, workspaces } = useStore.getState();
  const showWindow = (windowId: string, paneId?: string) => {
    for (const session of allSessions) {
      const index = session.windows.findIndex((w) => w.id === windowId);
      if (index < 0) continue;
      // select_pane acts on the session's active window, so switch first.
      send({ type: 'switch_window', session_id: session.id, index });
      if (paneId) send({ type: 'select_pane', session_id: session.id, pane_id: paneId });
      // The recent windows view would cover it.
      useStore.getState().setRecentWindowsOpen(false, windowId);
      return;
    }
  };
  const place = step.place;
  if (!route.startsWith('/s/')) return navigate(route);
  switch (place.kind) {
    case 'workspace': {
      const ws = workspaces.find((w) => w.id === place.id);
      if (ws?.window_id && ws.phase !== 'cleaned_up') showWindow(ws.window_id);
      break;
    }
    case 'window':
      showWindow(place.id);
      break;
    case 'session': {
      const session = allSessions.find((s) => s.id === place.id);
      const plain = ladder.plainWindows(place.id);
      const active = session?.windows[session.active_window]?.id;
      // A session of task windows only opens its active one.
      const win = plain.find((w) => w.place.id === active) ?? plain[0];
      const id = win ? String(win.place.id) : active;
      if (id) showWindow(id);
      openedSession(place.id, id ?? null);
      break;
    }
    case 'pane': {
      const id = place.id;
      const win = allSessions.flatMap((s) => s.windows).find((w) => w.panes.some((p) => p.id === id));
      if (win) showWindow(win.id, id);
      break;
    }
  }
  navigate(route);
}
