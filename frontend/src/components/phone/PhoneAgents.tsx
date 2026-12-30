import { Bot, Rows3 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ComponentProps } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { PaneSnapshot } from '../../generated/protocol';
import { useChat } from '../../hooks/useChat';
import { useLadderState } from '../../hooks/useLadderState';
import { AGENT_GROUP_LABELS, formatSince, groupAgents } from '../../lib/agentGroups';
import { cliLabel } from '../../lib/agents';
import { chatConnection } from '../../lib/chat/connection';
import { paneOwner } from '../../lib/needsYou';
import { sessionPath } from '../../lib/views';
import type { ClientMessage, ControlRequest } from '../../protocol/messages';
import { paneIdsInOrder } from '../../state/layout';
import { findPaneState, useStore } from '../../state/store';
import { AgentRow } from '../../ui/AgentRow';
import { IconButton } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { LoadingText } from '../../ui/LoadingText';
import { Text } from '../../ui/Text';
import { AGENTS } from '../AgentIcon';
import { useSettled } from './AgentAsk';
import { PhoneTabs } from './PhoneBar';
import { NewSheet } from './PhoneNew';
import { PhonePage, PhoneSection } from './PhonePage';
import { useLastLines } from './useLastLine';
import { useOverviewTime, useStill } from './useOverview';
import { useShown } from './usePageActions';

const OUTPUT = 'oodi-phone-agent-output';

function showOutput() {
  try {
    return localStorage.getItem(OUTPUT) !== 'off';
  } catch {
    return true;
  }
}

interface Props {
  send: (message: ClientMessage) => void;
  request: ControlRequest;
}

export function PhoneAgents({ send, request }: Props) {
  const navigate = useNavigate();
  const shown = useShown();
  const selection = useRef(0);
  // Wait for the selection broadcast before mounting a terminal, even within one split.
  const open = async (sessionId: string, paneId: string) => {
    const choice = ++selection.current;
    const current = useStore.getState();
    const session = current.getSession(sessionId);
    if (!session || !current.agentPanes.has(paneId) || current.controlConnectionState !== 'connected') return;
    const index = session.windows.findIndex((win) => win.panes.some((pane) => pane.id === paneId));
    if (index < 0) return;
    send({ type: 'switch_window', session_id: sessionId, index });
    const error = await request({ type: 'select_pane', session_id: sessionId, pane_id: paneId });
    if (error || choice !== selection.current || !shown()) return;
    const live = useStore.getState();
    const selected = live.getSession(sessionId);
    if (selected && live.getShownPaneId(sessionId) === paneId) navigate(sessionPath(selected));
  };
  const [output, setOutput] = useState(showOutput);
  const toggle = () => {
    setOutput(!output);
    try {
      localStorage.setItem(OUTPUT, output ? 'off' : 'on');
    } catch {
      // Storage can be unavailable.
    }
  };
  const loaded = useStore((s) => s.tasksLoaded && s.epicsLoaded && s.workspacesLoaded);
  const snapshot = useStill({
    loaded,
    state: useLadderState(),
    memberNames: useStore((s) => s.memberNames),
    now: useOverviewTime(),
  });
  // Keep the last complete list until the new connection supplies the owners.
  const previous = useRef<typeof snapshot | null>(null);
  useLayoutEffect(() => {
    if (snapshot.loaded) previous.current = snapshot;
  }, [snapshot]);
  const { state, memberNames, now } = snapshot.loaded ? snapshot : (previous.current ?? snapshot);
  const loading = !snapshot.loaded && !previous.current;
  const [creating, setCreating] = useState(false);
  const covered = !!useLocation().state?.level || creating;
  const connected = useStore((s) => s.controlConnectionState === 'connected');
  const entries = loading
    ? []
    : state.allSessions.flatMap((session) =>
        session.windows.flatMap((win) =>
          win.panes.filter((pane) => state.agentPanes.has(pane.id)).map((pane) => ({ session, win, pane })),
        ),
      );
  const groups = groupAgents(
    entries,
    (item) => item.pane.agent_status.state,
    (item) => item.pane.agent_since,
  );
  const blocked = groups.find(([group]) => group === 'blocked')?.[1] ?? [];
  const needs = blocked.length;
  const { observe, layout, changed } = useAnswerLayout(blocked.map(({ pane }) => pane.id).join(','));
  const working = groups.find(([group]) => group === 'working')?.[1].length ?? 0;
  return (
    <PhonePage
      place={{
        title: 'Agents',
        actions: (
          <>
            {!!working && (
              <IconButton
                label="Show output"
                tooltip={false}
                aria-pressed={output}
                icon={<Rows3 />}
                className="min-h-11 min-w-11"
                onClick={toggle}
              />
            )}
            <NewSheet first="chat" onOpenChange={setCreating} />
          </>
        ),
        children: !!entries.length && (
          <Text variant="supporting">
            {working} working, {needs} {needs === 1 ? 'needs' : 'need'} you
          </Text>
        ),
      }}
      bar={<PhoneTabs current="Agents" />}
    >
      {!entries.length &&
        (connected && !loading ? (
          <EmptyState
            className="flex-1"
            title="No live agents"
            actions={<NewSheet first="chat" label="Start an agent" />}
          />
        ) : (
          <LoadingText>Loading agents…</LoadingText>
        ))}
      {groups.map(([group, items]) => (
        <PhoneSection
          key={group}
          title={group === 'blocked' ? 'Needs you' : AGENT_GROUP_LABELS[group]}
          count={items.length}
        >
          {items.map(({ session, win, pane }) => {
            const ws = state.workspaces.find((w) => w.window_id === win.id && w.phase !== 'cleaned_up');
            const { owner, title, role } = paneOwner(pane, ws, state.epics, state.tasks);
            const { agent, message, background } = pane.agent_status;
            const name = agent ? cliLabel(agent) : 'Agent';
            const Logo = (agent && AGENTS.get(agent)?.logo) || Bot;
            const context = [
              owner,
              pane.owner && memberNames.get(pane.owner),
              owner ? name : win.name,
              role !== 'Agent' && role !== 'Planner' && role,
              win.panes.length > 1 && `Pane ${paneIdsInOrder(win.layout).indexOf(pane.id)}`,
            ]
              .filter(Boolean)
              .join(' · ');
            const props = {
              ref: group === 'blocked' ? observe : undefined,
              logo: <Logo aria-hidden className="size-5" />,
              title: title || `${name} in ${session.name}`,
              context,
              age: pane.agent_since == null ? undefined : formatSince(pane.agent_since, now),
              message: message || background,
              onOpen: () => open(session.id, pane.id),
            };
            if (group === 'blocked' && pane.chat)
              return (
                <Asking
                  key={pane.id}
                  pane={pane}
                  changed={changed}
                  layout={connected && loaded ? layout : null}
                  {...props}
                />
              );
            if (group === 'working' && output)
              return <Working key={pane.id} pane={pane} visible={!covered && connected && loaded} {...props} />;
            return <AgentRow key={pane.id} {...props} />;
          })}
        </PhoneSection>
      ))}
    </PhonePage>
  );
}

type RowProps = ComponentProps<typeof AgentRow> & { pane: PaneSnapshot };

function Working({ pane, visible, ...props }: RowProps & { visible: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        setInView(entry.isIntersecting && entry.intersectionRatio > 0);
      },
      { threshold: 0.001 },
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const output = useLastLines(visible && inView ? pane.id : null);
  return <AgentRow {...props} ref={ref} output={output} />;
}

/** A settled request can move under a tap meant for a different agent. */
function useAnswerLayout(order: string) {
  const [revision, changed] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(changed, [order]);
  // Also catch reflow from names, terminal messages and phone rotation.
  const observe = useCallback((row: HTMLLIElement) => {
    const observer = new ResizeObserver(changed);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  return { observe, changed, layout: useSettled(revision) ? revision : null };
}

function Asking({ pane, layout, changed, ...props }: RowProps & { layout: number | null; changed: () => void }) {
  const { view, connected } = useChat(pane.id);
  const connection = chatConnection(pane.id);
  // Chat views mutate in place. Hold the occurrence, not the view or the reusable request ID.
  const { row, more } = useStill({ row: view?.pending[0], more: Math.max(0, (view?.pending.length ?? 0) - 1) });
  // Disable the rows below before painting a new request, even before the resize observer runs.
  useLayoutEffect(changed, [changed, row, more]);
  const settled = useSettled(row);
  const ready =
    row &&
    settled &&
    layout !== null &&
    connected &&
    view?.live &&
    view.id === pane.chat?.id &&
    view.pending[0] === row &&
    !connection.isAnswering(row);
  // A press that began while disabled cannot become an answer.
  const pressedLayout = useStill(ready ? layout : -1);
  // A focused button can still have Space held when the next request arrives.
  return (
    <AgentRow
      key={`${pane.chat?.id}/${row?.key}`}
      {...props}
      request={row}
      more={more}
      onAnswer={
        ready && pressedLayout === layout
          ? (answer) => {
              const state = useStore.getState();
              const live = findPaneState(state, pane.id);
              if (
                state.controlConnectionState === 'connected' &&
                state.workspacesLoaded &&
                state.agentPanes.has(pane.id) &&
                live?.agent_status.state === 'blocked' &&
                live.chat?.id === view.id &&
                connection.state.view?.live &&
                connection.state.view.pending[0] === row
              )
                connection.answer(row, answer);
            }
          : undefined
      }
    />
  );
}
