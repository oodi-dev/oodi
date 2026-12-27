import type { NavigateOptions } from 'react-router-dom';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import type { Ladder, Step } from './ladder';

/**
 * Opens a ladder step: a page, or a window (and pane) through the control socket first, since a
 * window's URL alone doesn't switch a session already shown.
 */
export function openPlace(
  ladder: Ladder,
  step: Pick<Step, 'place' | 'route'>,
  send: (msg: ClientMessage) => void,
  navigate: (path: string, options?: NavigateOptions) => void,
) {
  const { allSessions, workspaces } = useStore.getState();
  let switchSentTo: string | undefined;
  const showWindow = (windowId: string, paneId?: string) => {
    for (const session of allSessions) {
      const index = session.windows.findIndex((w) => w.id === windowId);
      if (index < 0) continue;
      // select_pane acts on the session's active window, so switch first.
      send({ type: 'switch_window', session_id: session.id, index });
      switchSentTo = windowId;
      if (paneId) send({ type: 'select_pane', session_id: session.id, pane_id: paneId });
      // The recent windows view would cover it.
      useStore.getState().setRecentWindowsOpen(false, windowId);
      return;
    }
  };
  const { place, route } = step;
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
      break;
    }
    case 'pane': {
      const id = place.id;
      const win = allSessions.flatMap((s) => s.windows).find((w) => w.panes.some((p) => p.id === id));
      if (win) showWindow(win.id, id);
      break;
    }
  }
  navigate(route, { state: { switchSentTo } });
}
