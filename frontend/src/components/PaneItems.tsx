import type { SessionSnapshot, WindowSnapshot } from '../generated/protocol';
import { paneState, shownPane } from '../lib/phonePlaces';
import type { ClientMessage } from '../protocol/messages';
import { paneIdsInOrder } from '../state/layout';
import { useStore } from '../state/store';
import { PaneItems as Items, PaneMap } from '../ui/PaneMap';

interface Props {
  window: WindowSnapshot;
  session: SessionSnapshot;
  send: (message: ClientMessage) => void;
}

export function paneChoices(window: WindowSnapshot, agentPanes: Set<string>) {
  const byId = new Map(window.panes.map((pane) => [pane.id, pane]));
  const panes = paneIdsInOrder(window.layout).map((id) => {
    const pane = byId.get(id);
    return { id, title: pane?.title?.trim() ?? '', ...paneState(pane, agentPanes) };
  });
  return { panes, active: shownPane(window)?.id };
}

/** In the active window, a pane selection leaves the address alone. */
export function PaneItems({ session, window, send, map }: Props & { map?: boolean }) {
  const agentPanes = useStore((s) => s.agentPanes);
  if (window.panes.length < 2) return null;
  const onSelect = (id: string) => {
    const live = useStore.getState().allSessions.find((s) => s.id === session.id);
    const win = live?.windows[live.active_window];
    if (win?.id === window.id && win.panes.some((pane) => pane.id === id))
      send({ type: 'select_pane', session_id: session.id, pane_id: id });
  };
  const choices = { ...paneChoices(window, agentPanes), onSelect };
  return map ? (
    <PaneMap key={window.id} name={window.name} header layout={window.layout} {...choices} />
  ) : (
    <Items {...choices} />
  );
}
