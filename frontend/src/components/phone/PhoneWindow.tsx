import { useEffect, useLayoutEffect, useRef } from 'react';
import { ChevronDown, Sigma } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLadderState } from '../../hooks/useLadderState';
import { usePlaceEntry } from '../../hooks/useLevel';
import { useWindowOrder } from '../../hooks/useWindowOrder';
import { hideSurface } from '../../lib/hideSurface';
import { ladderOf } from '../../lib/ladder';
import { openPlace } from '../../lib/openPlace';
import {
  paneParts,
  paneState,
  shownPane,
  showsTerminal,
  taskPlace,
  terminalPath,
  windowPlace,
} from '../../lib/phonePlaces';
import { unfinished } from '../../lib/tasks';
import { tabTrail } from '../../lib/trail';
import { sessionPath } from '../../lib/views';
import type { SessionSnapshot, WindowSnapshot } from '../../generated/protocol';
import type { ClientMessage } from '../../protocol/messages';
import { paneSurface, useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { useKeyboardOpen } from '../../ui/keyboard';
import { Menu, MenuGroup, MenuItem } from '../../ui/Menu';
import { DoneButton, Place } from '../../ui/Screen';
import { StateDot } from '../../ui/StateDot';
import { StripTab, TabStrip } from '../../ui/TabStrip';
import { Text } from '../../ui/Text';
import { PhoneChatSettings } from '../ChatSurface';
import { PaneItems } from '../PaneItems';
import { usePhoneBar } from './PhoneBar';

interface Props {
  session: SessionSnapshot;
  window: WindowSnapshot;
  send: (message: ClientMessage) => void;
}

export function PhoneWindowPlace({ session, window, send }: Props) {
  const state = useLadderState();
  const keyboard = useKeyboardOpen();
  const pane = shownPane(window);
  const paneId = pane?.id;
  const surface = useStore((s) => paneSurface(s, paneId));
  const chat = surface === 'chat' ? pane?.chat : null;
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const previous = tabTrail().previous();
  const chatPane = pane?.chat ? pane : window.panes.find((item) => item.chat);
  const backToChat = previous?.path === pathname && (previous.pane ?? paneId) === chatPane?.id;
  const latex = useStore((s) => (paneId ? (s.latexCounts.get(paneId) ?? 0) : 0));
  const latexOpen = useStore((s) => !!paneId && s.latexPanes.has(paneId));
  return (
    <Place
      {...windowPlace(session, window, state, !!chat)}
      actions={
        window.panes.length > 1 && (
          <div className="my-2">
            <PaneItems session={session} window={window} send={send} map />
          </div>
        )
      }
    >
      <div className="flex items-center justify-between gap-2">
        <Windows session={session} window={window} send={send} agent={chat?.agent} />
        {chat && pane ? (
          <div className="flex shrink-0 items-center gap-1 -me-3">
            <Button className="min-h-11 min-w-11" onClick={() => navigate(terminalPath(pathname))}>
              Terminal
            </Button>
            {keyboard ? <DoneButton /> : <PhoneChatSettings key={pane.id} paneId={pane.id} />}
          </div>
        ) : keyboard ? (
          <DoneButton className="-me-3" />
        ) : (
          <div className="flex shrink-0 items-center gap-1 empty:hidden">
            {!surface && chatPane && !backToChat && (
              <Button
                className="min-h-11 min-w-11"
                onClick={() => {
                  if (chatPane.id !== paneId)
                    send({ type: 'select_pane', session_id: session.id, pane_id: chatPane.id });
                  if (showsTerminal(search)) navigate(pathname, { replace: true });
                  else if (chatPane.id === paneId) useStore.getState().toggleChat(paneId, true);
                }}
              >
                Chat
              </Button>
            )}
            {(latex > 0 || latexOpen) && (
              <Button
                variant="ghost"
                className="-me-3 min-h-11 min-w-11"
                icon={<Sigma />}
                aria-label="Formulas in the output"
                aria-pressed={latexOpen}
                onClick={() => useStore.getState().toggleLatex(paneId!)}
              >
                {String(latex)}
              </Button>
            )}
          </div>
        )}
      </div>
      {pane?.editor.shown && !keyboard && <Text variant="supporting">Its editor is open on a computer.</Text>}
      {!keyboard && <WindowStrip key={session.id} session={session} window={window} send={send} />}
    </Place>
  );
}

function WindowStrip({ session, window, send }: Props) {
  const state = useLadderState();
  const loaded = useStore((s) => s.workspacesLoaded);
  const pending = useStore((s) => s.pendingWindowSwitches.get(session.id)?.windowId);
  const navigate = useNavigate();
  const ordered = useWindowOrder(session);
  const plain = new Set(
    ladderOf(state)
      .plainWindows(session.id)
      .map(({ place }) => place.id),
  );
  const tabs = ordered.flatMap(({ win }, number) =>
    plain.has(win.id) ? [{ id: win.id, label: `${number} ${win.name}` }] : [],
  );
  // Keep this session's last complete strip until the new workspace owners arrive.
  const previous = useRef<typeof tabs>([]);
  useLayoutEffect(() => {
    if (loaded) previous.current = tabs;
  }, [loaded, tabs]);
  const ready = loaded ? tabs : previous.current;
  if (ready.length < 2 || !ready.some((tab) => tab.id === window.id)) return null;
  const choose = (id: string) => {
    const live = useStore.getState();
    if (!live.workspacesLoaded || id === (live.pendingWindowSwitches.get(session.id)?.windowId ?? window.id)) return;
    const ladder = ladderOf(live);
    const step = ladder.plainWindows(session.id).find(({ place }) => place.id === id);
    if (step) openPlace(ladder, step, send, (path) => navigate(path, { replace: true }));
  };
  return (
    <TabStrip
      label={`Windows of ${session.name}`}
      value={pending ?? window.id}
      onChange={choose}
      className="-mx-3 -mb-2.5"
    >
      {ready.map(({ id, label }) => (
        <StripTab key={id} value={id} label={label} />
      ))}
    </TabStrip>
  );
}

/** The window's name, which opens the others. One takes this one's place, so Back still leaves. */
function Windows({ session, window, send, agent }: Props & { agent?: string }) {
  const state = useLadderState();
  const navigate = useNavigate();
  const parts = paneParts(session, window);
  const label = agent ? `Chat with ${agent}${window.panes.length > 1 ? ' · ' + parts[2] : ''}` : parts.join(' › ');
  const ladder = ladderOf(state);
  const replace = (path: string) => navigate(path, { replace: true });
  const here = <Text variant="supporting">Here</Text>;
  const windows = state.allSessions.flatMap((item) => item.windows.map((win) => ({ session: item, win })));
  const taskWindows = state.tasks
    .filter(unfinished)
    .sort((a, b) => b.id - a.id)
    .flatMap((task) => {
      const workspace = state.workspaces.find((item) => item.id === task.workspace && item.phase !== 'cleaned_up');
      const at = workspace && windows.find(({ win }) => win.id === workspace.window_id);
      return at ? [{ task, ...at }] : [];
    });
  const others = windows.filter(({ win }) => !taskWindows.some((item) => item.win.id === win.id));
  const open = (win: WindowSnapshot) => {
    const step = ladder.step({ kind: 'window', id: win.id });
    if (step) openPlace(ladder, step, send, replace);
  };
  return (
    <Menu
      sheet
      label="Go to another window"
      trigger={
        <Button
          variant="ghost"
          className="-ms-3 min-h-11 max-w-full shrink justify-start"
          aria-label={`${agent ? label : parts.join(', ')}. Go to another window`}
          data-phone-windows
        >
          {/* Laid out by itself, as a button's own label is cut off. */}
          <span className="flex items-center gap-1.5">
            <Text
              variant={agent ? 'supporting' : 'compact'}
              color="secondary"
              mono={!agent}
              className="text-start wrap-anywhere whitespace-normal"
            >
              {label}
            </Text>
            <ChevronDown aria-hidden />
          </span>
        </Button>
      }
    >
      <PaneItems session={session} window={window} send={send} />
      {taskWindows.length > 0 && (
        <MenuGroup label="Tasks">
          {taskWindows.map(({ task, session: at, win }) => {
            const place = taskPlace(task, state);
            return (
              <MenuItem
                key={task.id}
                wraps
                icon={<StateDot shape={place.state!.shape} label={place.state!.label} />}
                description={`${at.name} › ${win.name}`}
                meta={win.id === window.id && here}
                onClick={() => open(win)}
              >
                {`${place.id} ${task.title}`}
              </MenuItem>
            );
          })}
        </MenuGroup>
      )}
      {others.length > 0 && (
        <MenuGroup label="Not part of a running task">
          {others.map(({ session: at, win }) => {
            const { shape, label } = paneState(shownPane(win), state.agentPanes);
            return (
              <MenuItem
                key={win.id}
                wraps
                icon={<StateDot shape={shape} />}
                description={label}
                meta={win.id === window.id && here}
                onClick={() => open(win)}
              >
                {`Session ${at.name}, window ${win.name}`}
              </MenuItem>
            );
          })}
        </MenuGroup>
      )}
    </Menu>
  );
}

/** An address doesn't name the pane, so each entry keeps its own, which Back shows again. */
export function usePhonePane(session: SessionSnapshot | null | undefined, send: (message: ClientMessage) => void) {
  const { pathname } = useLocation();
  const { key, type } = usePlaceEntry();
  const window = session?.windows[session.active_window];
  const paneId = window && shownPane(window)?.id;
  // The address comes first as the window changes.
  const here = !!session && pathname === sessionPath(session);
  const seen = useRef(key);
  const address = useRef(pathname);
  const wanted = useRef<string | undefined>(undefined);
  const connected = useStore((s) => s.controlConnectionState === 'connected');
  useEffect(() => {
    if (seen.current !== key) {
      seen.current = key;
      const pane = wanted.current;
      const named = session?.windows.find((win) => sessionPath(session, win) === pathname);
      // A renamed window's new address, unlike a choice in the window, which may keep the address.
      const renamed =
        type === 'REPLACE' && address.current !== pathname && (!named || named.panes.some((item) => item.id === pane));
      if (type === 'POP') wanted.current = tabTrail().pane;
      else if (!renamed) wanted.current = undefined;
    }
    address.current = pathname;
    if (!here || !paneId) return;
    const pane = wanted.current;
    const other = pane && pane !== paneId && window.panes.some((item) => item.id === pane);
    if (other && !connected) return;
    // Another client can have selected one since the connection was lost.
    if (connected) wanted.current = undefined;
    if (other) {
      send({ type: 'select_pane', session_id: session.id, pane_id: pane });
      return;
    }
    tabTrail().pane = paneId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, type, here, session?.id, window?.id, paneId, connected, send]);
}

/** A window's bar: Type, or none over a chat, whose message has its own. */
export function usePhoneWindowBar(window: WindowSnapshot | undefined, send: (message: ClientMessage) => void) {
  const { pathname, search } = useLocation();
  const pane = window && shownPane(window);
  const paneId = pane?.id;
  const surface = useStore((s) => paneSurface(s, paneId));
  const chat = !!pane?.chat;
  const terminal = showsTerminal(search);
  // The address says which of the two shows, so Back returns to the chat.
  useLayoutEffect(() => {
    if (paneId && chat) useStore.getState().toggleChat(paneId, !terminal);
  }, [paneId, chat, terminal, pathname]);
  const bar = usePhoneBar(
    paneId &&
      (surface && surface !== 'chat' ? (
        // From before a tablet was folded.
        <Button size="lg" className="min-h-11" onClick={() => hideSurface(surface, paneId, send)}>
          Show terminal
        </Button>
      ) : (
        <TypeButton terminalId={paneId} />
      )),
  );
  return surface === 'chat' ? null : bar;
}

/** Opens the keyboard. iOS does so only for a focus within the tap that moves, so an old one goes first. */
export function TypeButton({ terminalId }: { terminalId: string }) {
  return (
    <Button
      size="lg"
      className="min-h-11 min-w-32"
      // Else the press itself moves the focus after the click's.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const terminal = useStore.getState().terminals.get(terminalId);
        terminal?.blur();
        terminal?.focus();
      }}
    >
      Type
    </Button>
  );
}
