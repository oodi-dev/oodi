import { useNavigate } from 'react-router-dom';
import type { SessionSnapshot } from '../generated/protocol';
import { AGENT_SHAPE } from '../lib/agentGroups';
import { levelShape } from '../lib/notifications';
import type { ClientMessage } from '../protocol/messages';
import { useStore } from '../state/store';
import type { AgentState } from '../state/types';
import type { DotShape } from '../ui/StateDot';
import { useWindowOrder } from './useWindowOrder';

/** A window shows its most urgent agent; a result to read outranks one that resumes by itself. */
const AGENT_ORDER: readonly AgentState[] = ['blocked', 'working', 'done', 'waiting', 'idle', 'unknown'];

const LEVEL_ORDER = ['error', 'attention', 'success', 'info'];

export interface WindowItem {
  id: string;
  name: string;
  zoomed: boolean;
  /** Its most urgent alert or agent. */
  state?: { shape: DotShape; label: string };
}

function windowState({ panes }: SessionSnapshot['windows'][number]): WindowItem['state'] {
  const notification = panes
    .map((pane) => pane.unread)
    .filter((item) => item != null)
    .sort(
      (a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level) || Number(a.neutral) - Number(b.neutral),
    )[0];
  const agent = [...panes].sort(
    (a, b) => AGENT_ORDER.indexOf(a.agent_status.state) - AGENT_ORDER.indexOf(b.agent_status.state),
  )[0];
  const state = agent?.agent_status.state;
  // A blocked agent comes before other news, such as a finished turn.
  const urgent = notification?.level === 'error' || (notification?.level === 'attention' && !notification.neutral);
  if (!urgent && state === 'blocked') return { shape: 'attention', label: 'Agent blocked' };
  // Alerts keep their level; otherwise the agent's state shape.
  if (notification)
    return {
      shape: levelShape(notification.level, notification.neutral, true),
      label: notification.body ?? `Agent ${state}`,
    };
  if (state === 'working' || state === 'waiting' || state === 'done')
    return { shape: AGENT_SHAPE[state], label: `Agent ${state}` };
  return undefined;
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
      state: windowState(win),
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
