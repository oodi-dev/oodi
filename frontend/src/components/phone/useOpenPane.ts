import { useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { commandNotSent } from '../../lib/connectionState';
import { sessionPath } from '../../lib/views';
import type { ClientMessage, ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { useShown } from './usePageActions';

/** Wait for selection before mounting a terminal, even within one split. */
export function useOpenPane(send: (message: ClientMessage) => void, request: ControlRequest) {
  const navigate = useNavigate();
  const shown = useShown();
  const selection = useRef(0);
  const cancel = () => ++selection.current;
  const openPane = async (sessionId: string, windowId: string, paneId: string) => {
    const choice = ++selection.current;
    const current = useStore.getState();
    const session = current.getSession(sessionId);
    if (!session) return;
    const index = session.windows.findIndex((win) => win.id === windowId);
    if (index < 0 || !session.windows[index].panes.some((pane) => pane.id === paneId)) return;
    if (current.controlConnectionState !== 'connected') {
      current.showToast(commandNotSent(current.controlOutage), 'error');
      return;
    }
    send({ type: 'switch_window', session_id: sessionId, index });
    const error = await request({ type: 'select_pane', session_id: sessionId, pane_id: paneId });
    if (error || choice !== selection.current || !shown()) return;
    const live = useStore.getState();
    const selected = live.getSession(sessionId);
    if (selected && live.getShownPaneId(sessionId) === paneId) navigate(sessionPath(selected));
  };
  return { openPane, cancel };
}
