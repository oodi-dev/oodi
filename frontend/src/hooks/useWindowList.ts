import { useNavigate } from 'react-router-dom';
import type { SessionSnapshot } from '../generated/protocol';
import type { ClientMessage } from '../protocol/messages';
import { useStore } from '../state/store';
import { useWindowOrder } from './useWindowOrder';

export interface WindowItem {
  id: string;
  name: string;
  zoomed: boolean;
}

/** A session's windows, in the order that numbers them as `prefix 0`–`9` select them. */
export function useWindowList(session: SessionSnapshot, send: (message: ClientMessage) => void) {
  const ordered = useWindowOrder(session);
  const navigate = useNavigate();
  return {
    windows: ordered.map(({ win }): WindowItem => ({
      id: win.id,
      name: win.name,
      zoomed: !!win.zoomed_pane,
    })),
    current: session.windows[session.active_window]?.id ?? null,
    choose: (id: string) => {
      const index = session.windows.findIndex((item) => item.id === id);
      if (index < 0) return;
      const state = useStore.getState();
      state.setSettingsOpen(false);
      state.setRecentWindowsOpen(false, id);
      send({ type: 'switch_window', session_id: session.id, index });
      navigate(`/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(session.windows[index].name)}`);
    },
  };
}
