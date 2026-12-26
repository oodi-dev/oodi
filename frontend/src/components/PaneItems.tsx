import type { SessionSnapshot, WindowSnapshot } from '../generated/protocol';
import { paneState, shownPane } from '../lib/phonePlaces';
import type { ClientMessage } from '../protocol/messages';
import { paneIdsInOrder } from '../state/layout';
import { useStore } from '../state/store';
import { MenuGroup, MenuItem } from '../ui/Menu';
import { StateDot } from '../ui/StateDot';
import { Text } from '../ui/Text';

interface Props {
  session: SessionSnapshot;
  window: WindowSnapshot;
  send: (message: ClientMessage) => void;
}

/** A menu's panes of a window, where only one shows at a time. */
export function PaneItems({ session, window, send }: Props) {
  const agentPanes = useStore((s) => s.agentPanes);
  const shown = shownPane(window)?.id;
  const panes = paneIdsInOrder(window.layout).flatMap((id, number) => {
    const pane = window.panes.find((item) => item.id === id);
    return pane ? [{ pane, number }] : [];
  });
  if (panes.length < 2) return null;
  return (
    <MenuGroup label="Panes in this window">
      {panes.map(({ pane, number }) => {
        const { shape, label } = paneState(pane, agentPanes);
        return (
          <MenuItem
            key={pane.id}
            wraps
            icon={<StateDot shape={shape} />}
            description={label}
            meta={pane.id === shown && <Text variant="supporting">Here</Text>}
            onClick={() => send({ type: 'select_pane', session_id: session.id, pane_id: pane.id })}
          >
            {`Pane ${number}${pane.title ? `, ${pane.title}` : ''}`}
          </MenuItem>
        );
      })}
    </MenuGroup>
  );
}
