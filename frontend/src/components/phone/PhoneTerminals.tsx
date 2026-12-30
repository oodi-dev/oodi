import { useLayoutEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import type { SessionSnapshot, WindowSnapshot } from '../../generated/protocol';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { agentGroup, AGENT_SHAPE, groupAgents } from '../../lib/agentGroups';
import { cliLabel } from '../../lib/agents';
import { ladderOf } from '../../lib/ladder';
import { openPlace } from '../../lib/openPlace';
import { shownPane } from '../../lib/phonePlaces';
import type { ClientMessage, ControlRequest } from '../../protocol/messages';
import { sessionsByLastUse } from '../../state/sessionMru';
import { useStore } from '../../state/store';
import { Card } from '../../ui/Card';
import { Collapsible } from '../../ui/Collapsible';
import { EmptyState } from '../../ui/EmptyState';
import { List, ListRow } from '../../ui/ListRow';
import { PaneMap } from '../../ui/PaneMap';
import { StateDot } from '../../ui/StateDot';
import { Heading, Text } from '../../ui/Text';
import { paneChoices } from '../PaneItems';
import { PhoneTabs } from './PhoneBar';
import { NewSheet } from './PhoneNew';
import { PhonePage } from './PhonePage';
import { useStill } from './useOverview';
import { useShown } from './usePageActions';

interface Group {
  session: SessionSnapshot;
  windows: WindowSnapshot[];
}

export function PhoneTerminals({ send, request }: { send: (message: ClientMessage) => void; request: ControlRequest }) {
  const shown = useShown();
  const navigate = useNavigate();
  const selection = useRef(0);
  const [expanded, setExpanded] = useKept('owned', false);
  const live = useLadderState();
  const snapshot = useStill({
    state: live,
    sessions: sessionsByLastUse(live.allSessions),
    loaded: useStore((s) => s.workspacesLoaded),
  });
  // Keep the list and its scroll position while a reconnect supplies new window owners.
  const previous = useRef<typeof snapshot | null>(null);
  useLayoutEffect(() => {
    if (snapshot.loaded) previous.current = snapshot;
  }, [snapshot]);
  const ready = snapshot.loaded ? snapshot : previous.current;
  const bar = <PhoneTabs current="Terminals" />;
  if (!ready)
    return (
      <PhonePage place={{ title: 'Loading terminals…' }} bar={bar}>
        {null}
      </PhonePage>
    );
  const { state, sessions } = ready;
  const ladder = ladderOf(state);
  const plain: Group[] = [];
  const owned: Group[] = [];
  let count = 0;
  for (const session of sessions) {
    const ids = new Set(ladder.plainWindows(session.id).map(({ place }) => place.id));
    const windows = session.windows.filter((win) => ids.has(win.id));
    const others = session.windows.filter((win) => !ids.has(win.id));
    if (windows.length) plain.push({ session, windows });
    if (others.length) owned.push({ session, windows: others });
    count += others.length;
  }
  const open = (id: string) => {
    selection.current++;
    // A window may have gone or changed names during the press.
    const current = ladderOf(useStore.getState());
    const step = current.step({ kind: 'window', id });
    if (step) openPlace(current, step, send, navigate);
  };
  // Wait for both broadcasts before showing a terminal. Otherwise the old pane can connect first.
  const openPane = async (sessionId: string, windowId: string, paneId: string) => {
    const choice = ++selection.current;
    const session = useStore.getState().allSessions.find((s) => s.id === sessionId);
    if (!session) return;
    const index = session.windows.findIndex((win) => win.id === windowId);
    if (index < 0 || !session.windows[index].panes.some((pane) => pane.id === paneId)) return;
    send({ type: 'switch_window', session_id: sessionId, index });
    const error = await request({ type: 'select_pane', session_id: sessionId, pane_id: paneId });
    if (error || choice !== selection.current || !shown()) return;
    const state = useStore.getState();
    const step = ladderOf(state).step({ kind: 'pane', id: paneId });
    if (step) navigate(step.route);
  };
  const row = (session: SessionSnapshot, win: WindowSnapshot, title: string) => {
    const pane = shownPane(win);
    const split = win.panes.length > 1;
    const agents = groupAgents(
      win.panes.filter((item) => state.agentPanes.has(item.id) || item.agent_status.state === 'blocked'),
      (item) => item.agent_status.state,
      (item) => item.agent_since,
    ).flatMap(([, panes]) => panes);
    const first = agents[0];
    const runs = agents.length
      ? agents
          .map(
            ({ agent_status: { agent, state } }) =>
              `${agent ? cliLabel(agent) : 'Agent'}, ${state === 'blocked' ? 'needs you' : agentGroup(state)}`,
          )
          .join(' · ')
      : pane?.title?.trim() || 'Shell';
    return (
      <ListRow
        key={win.id}
        align="start"
        media={
          first ? <StateDot shape={AGENT_SHAPE[agentGroup(first.agent_status.state)]} /> : <span className="size-2" />
        }
        title={
          <Text mono className="wrap-anywhere">
            {title}
          </Text>
        }
        description={
          <span className="wrap-anywhere">
            {runs}
            {split && ` · ${win.panes.length} panes`}
          </span>
        }
        actions={
          split && (
            <PaneMap
              name={win.name}
              layout={win.layout}
              {...paneChoices(win, state.agentPanes)}
              onSelect={(id) => openPane(session.id, win.id, id)}
            />
          )
        }
        onClick={() => open(win.id)}
      />
    );
  };
  const list = (groups: Group[], owned: boolean) => (
    <Card className="p-1">
      <List aria-label={owned ? 'Of tasks and workspaces' : 'Sessions'}>
        {groups.map(({ session, windows }) => {
          if (windows.length === 1) {
            const win = windows[0];
            return row(session, win, owned ? `${session.name} › ${win.name}` : session.name);
          }
          return (
            <li key={session.id}>
              <div className="flex items-start justify-between gap-2 ps-6 pe-2 pt-1.5">
                <Heading level={2} size={4} mono className="min-w-0 wrap-anywhere">
                  {session.name}
                </Heading>
                <Text variant="supporting" className="shrink-0">
                  {windows.length} windows
                </Text>
              </div>
              <List aria-label={session.name} className="ms-5">
                {windows.map((win) => row(session, win, win.name))}
              </List>
            </li>
          );
        })}
      </List>
    </Card>
  );
  return (
    <PhonePage
      place={{
        title: 'Terminals',
        actions: <NewSheet first="session" />,
        children: plain.length > 0 && (
          <Text variant="supporting">
            {plain.length === 1 ? '1 session' : `${plain.length} sessions, last used first`}
          </Text>
        ),
      }}
      bar={bar}
    >
      {plain.length ? (
        list(plain, false)
      ) : (
        <EmptyState compact title={count ? 'No sessions outside tasks and workspaces' : 'No sessions'} />
      )}
      {count > 0 && (
        <Collapsible
          className="mx-1"
          label={
            <span className="inline-flex min-h-12 items-center gap-1">
              Of tasks and workspaces <Text variant="supporting">{count}</Text>
            </span>
          }
          open={expanded}
          onOpenChange={setExpanded}
        >
          {expanded && list(owned, true)}
        </Collapsible>
      )}
    </PhonePage>
  );
}
