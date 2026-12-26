import { useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { Activity, Cast, Ellipsis, FolderOpen, GitBranch, Globe, MessagesSquare } from 'lucide-react';
import { levelShape } from '../lib/notifications';
import { paneEditor, paneSurface, useStore, type FileBrowserMode } from '../state/store';
import { sortWindows, WINDOW_MRU_EVENT } from '../state/windowMru';
import { getAnimations, getWindowSort } from '../state/configDefaults';
import { openFileBrowserFiles } from '../lib/openFileBrowserFiles';
import { hideLabel, hideSurface } from '../lib/hideSurface';
import { confirmShutDownVscode } from '../lib/shutDownVscode';
import type { ClientMessage } from '../protocol/messages';
import type { SessionSnapshot } from '../generated/protocol';
import { editorButton } from './EditorIcon';
import { runAction } from '../hooks/useKeybindings';
import { EditorMenu } from './EditorMenu';
import { ChatMenu, useChatMenuState } from './ChatMenu';
import { PaneItems } from './PaneItems';
import { AGENTS } from './AgentIcon';
import { cliLabel } from '../lib/agents';
import { newChat } from '../lib/chat/agents';
import type { AgentCli } from '../generated/protocol';
import type { AgentState } from '../state/types';
import { AGENT_SHAPE } from '../lib/agentGroups';
import { IconButton } from '../ui/Button';
import { Menu, MenuGroup, MenuItem } from '../ui/Menu';
import { StateDot, type DotShape } from '../ui/StateDot';
import { StripTab, TabStrip } from '../ui/TabStrip';

/** A window shows its most urgent agent; a result to read outranks one that resumes by itself. */
const AGENT_ORDER: readonly AgentState[] = ['blocked', 'working', 'done', 'waiting', 'idle', 'unknown'];

const LEVEL_ORDER = ['error', 'attention', 'success', 'info'];

let mruVersion = 0;
window.addEventListener(WINDOW_MRU_EVENT, () => mruVersion++);

const closeModals = () => {
  const state = useStore.getState();
  state.setOverlay(null);
  state.setSettingsOpen(false);
  state.setGoToOpen(false);
  state.setRecentWindowsOpen(false);
};

/** A session's window tabs, numbered as `prefix 0`–`9` select them. */
export function WindowTabs({
  session,
  send,
  className,
  raised,
  maxWidth,
}: {
  session: SessionSnapshot;
  send: (message: ClientMessage) => void;
  className?: string;
  /** Keeps the current window's line apart from the active pane's below. */
  raised?: boolean;
  /** Narrower, the tabs scroll. */
  maxWidth?: number;
}) {
  const config = useStore((state) => state.config);
  const navigate = useNavigate();
  useSyncExternalStore(
    (callback) => {
      window.addEventListener(WINDOW_MRU_EVENT, callback);
      return () => window.removeEventListener(WINDOW_MRU_EVENT, callback);
    },
    () => mruVersion,
  );
  const animations = getAnimations(config);
  const activeWindow = session.windows[session.active_window];
  return (
    <TabStrip
      label="Windows"
      value={activeWindow?.id ?? null}
      onChange={(id) => {
        const index = session.windows.findIndex((item) => item.id === id);
        if (index < 0) return;
        const state = useStore.getState();
        state.setSettingsOpen(false);
        state.setRecentWindowsOpen(false, id);
        send({ type: 'switch_window', session_id: session.id, index });
        navigate(`/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(session.windows[index].name)}`);
      }}
      raised={raised}
      maxWidth={maxWidth}
      className={className}
    >
      {sortWindows(session.windows, getWindowSort(config)).map(({ win }, displayIndex) => {
        const notification = win.panes
          .map((pane) => pane.unread)
          .filter((item) => item != null)
          .sort(
            (a, b) =>
              LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level) || Number(a.neutral) - Number(b.neutral),
          )[0];
        const agent = [...win.panes].sort(
          (a, b) => AGENT_ORDER.indexOf(a.agent_status.state) - AGENT_ORDER.indexOf(b.agent_status.state),
        )[0];
        // What needs the user pulses. A blocked agent comes before other news, such as a finished turn.
        const urgent =
          notification?.level === 'error' || (notification?.level === 'attention' && !notification.neutral);
        const blocked = !urgent && agent?.agent_status.state === 'blocked';
        const state = agent?.agent_status.state;
        // Alerts keep their level; otherwise the agent's state shape.
        const shape: DotShape | null = blocked
          ? 'attention'
          : notification
            ? levelShape(notification.level, notification.neutral, true)
            : state === 'working' || state === 'waiting' || state === 'done'
              ? AGENT_SHAPE[state]
              : null;
        return (
          <StripTab
            key={win.id}
            value={win.id}
            label={`${displayIndex} · ${win.name}${win.zoomed_pane ? ' ⛶' : ''}`}
            end={
              shape && (
                <StateDot
                  shape={shape}
                  label={blocked ? 'Agent blocked' : (notification?.body ?? `Agent ${state}`)}
                  pulse={animations && (urgent || blocked)}
                />
              )
            }
          />
        );
      })}
    </TabStrip>
  );
}

/** A window's tools: editor, browser, chat, file browser, Git, processes, and pressed keys; `compact` is one menu. */
export function WindowTools({
  session,
  send,
  compact,
}: {
  session: SessionSnapshot;
  send: (message: ClientMessage) => void;
  compact?: boolean;
}) {
  const config = useStore((state) => state.config);
  const keyOverlay = useStore((state) => state.keyOverlay);
  const navigate = useNavigate();
  const activeWindow = session.windows[session.active_window];
  const pane = activeWindow?.panes[activeWindow.active_pane];
  const chatMenu = useChatMenuState(session);
  const state = useStore.getState;
  const openFiles = (mode: FileBrowserMode) => {
    if (!pane) return;
    closeModals();
    if (mode === 'files') void openFileBrowserFiles(pane.id, pane.cwd ?? null);
    else state().setFileBrowserOpen(true, pane.cwd ?? null, pane.id, mode);
  };
  const toSession = (name: string) => navigate(`/s/${encodeURIComponent(name)}`);
  const editor = config?.editor ?? 'native';
  const editorLabel = editorButton(editor);
  const toggleEditor = () => {
    closeModals();
    state().setFileBrowserOpen(false);
    runAction('editor', session.id, send, toSession);
  };
  const paneId = activeWindow?.zoomed_pane ?? pane?.id;
  const shownEditor = useStore((state) => paneEditor(state, paneId));
  const browserShown = useStore((state) => paneSurface(state, paneId) === 'browser');
  const hideEditor = () => {
    closeModals();
    state().setFileBrowserOpen(false);
    if (shownEditor && paneId) hideSurface(shownEditor, paneId, send);
  };
  const browserLabel = browserShown ? hideLabel('browser') : 'Browser';
  const toggleBrowser = () => {
    closeModals();
    state().setFileBrowserOpen(false);
    runAction('browser', session.id, send, toSession);
  };
  const chat = {
    ...chatMenu,
    onToggle: () => {
      closeModals();
      state().setFileBrowserOpen(false);
      runAction('toggle-chat', session.id, send, toSession);
    },
    onNew: (agent: AgentCli) => {
      closeModals();
      state().setFileBrowserOpen(false);
      newChat(session.id, agent);
    },
  };
  const keyOverlayLabel = keyOverlay ? 'Hide pressed keys' : 'Show pressed keys';
  if (compact)
    return (
      // One menu, so the window tabs keep their room.
      <Menu label="Tools" side="top" align="end" trigger={<IconButton label="Tools" size="sm" icon={<Ellipsis />} />}>
        {activeWindow && <PaneItems session={session} window={activeWindow} send={send} />}
        {shownEditor && (
          <MenuItem icon={editorButton(shownEditor).icon} onClick={hideEditor}>
            {hideLabel(shownEditor)}
          </MenuItem>
        )}
        {shownEditor !== editor && (
          <MenuItem icon={editorLabel.icon} onClick={toggleEditor}>
            {editorLabel.label}
          </MenuItem>
        )}
        {config?.browser && (
          <MenuItem icon={<Globe />} onClick={toggleBrowser}>
            {browserLabel}
          </MenuItem>
        )}
        {chat.hasChat && (
          <MenuItem icon={<MessagesSquare />} onClick={chat.onToggle}>
            {chat.shown ? 'Hide chat' : 'Show chat'}
          </MenuItem>
        )}
        {chat.agents.length > 0 && (
          <MenuGroup label="New chat">
            {chat.agents.map((agent) => {
              const Logo = AGENTS.get(agent)?.logo;
              return (
                <MenuItem key={agent} icon={Logo && <Logo />} onClick={() => chat.onNew(agent)}>
                  {cliLabel(agent)}
                </MenuItem>
              );
            })}
          </MenuGroup>
        )}
        <MenuItem icon={<FolderOpen />} onClick={() => openFiles('files')}>
          File browser
        </MenuItem>
        <MenuItem icon={<GitBranch />} onClick={() => openFiles('git')}>
          Git mode
        </MenuItem>
        <MenuItem icon={<Activity />} onClick={() => openFiles('process')}>
          Process viewer
        </MenuItem>
        <MenuItem icon={<Cast />} onClick={() => state().setKeyOverlay(!keyOverlay)}>
          {keyOverlayLabel}
        </MenuItem>
      </Menu>
    );
  return (
    <>
      {editor === 'pane' || editor === 'native' ? (
        <IconButton
          label={shownEditor ? hideLabel(shownEditor) : editorLabel.label}
          size="sm"
          icon={shownEditor ? editorButton(shownEditor).icon : editorLabel.icon}
          aria-pressed={shownEditor !== null}
          onClick={shownEditor ? hideEditor : toggleEditor}
        />
      ) : (
        <EditorMenu
          key={editor}
          editor={editor}
          shown={shownEditor}
          onToggle={toggleEditor}
          onHide={hideEditor}
          onShutDown={() =>
            editor === 'vscode' ? confirmShutDownVscode(send) : send({ type: 'shut_down_editor', editor })
          }
        />
      )}
      {config?.browser && (
        <IconButton
          label={browserLabel}
          size="sm"
          icon={<Globe />}
          aria-pressed={browserShown}
          onClick={toggleBrowser}
        />
      )}
      {(chat.hasChat || chat.agents.length > 0) && <ChatMenu {...chat} />}
      <IconButton label="File browser" size="sm" icon={<FolderOpen />} onClick={() => openFiles('files')} />
      <IconButton label="Git mode" size="sm" icon={<GitBranch />} onClick={() => openFiles('git')} />
      <IconButton label="Process viewer" size="sm" icon={<Activity />} onClick={() => openFiles('process')} />
      <IconButton
        label={keyOverlayLabel}
        aria-pressed={keyOverlay}
        size="sm"
        icon={<Cast />}
        onClick={() => state().setKeyOverlay(!keyOverlay)}
      />
    </>
  );
}
