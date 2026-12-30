import { useNavigate } from 'react-router-dom';
import { Activity, Cast, Ellipsis, FolderOpen, GitBranch, Globe, MessagesSquare } from 'lucide-react';
import { chatOver, paneEditor, paneSurface, useStore, type FileBrowserMode } from '../state/store';
import { useWindowList } from '../hooks/useWindowList';
import { openFileBrowserFiles } from '../lib/openFileBrowserFiles';
import { hideLabel, hideSurface } from '../lib/hideSurface';
import type { ClientMessage } from '../protocol/messages';
import type { SessionSnapshot } from '../generated/protocol';
import { editorButton } from './EditorIcon';
import { runAction } from '../hooks/useKeybindings';
import { PaneItems } from './PaneItems';
import { AGENTS } from './AgentIcon';
import { cliLabel } from '../lib/agents';
import { chatAgents, newChat } from '../lib/chat/agents';
import type { AgentCli } from '../generated/protocol';
import { IconButton } from '../ui/Button';
import { Menu, MenuGroup, MenuItem } from '../ui/Menu';
import { StateDot } from '../ui/StateDot';
import { StripTab, TabStrip } from '../ui/TabStrip';

const closeModals = () => {
  const state = useStore.getState();
  state.setOverlay(null);
  state.setSettingsOpen(false);
  state.setGoToOpen(false);
  state.setRecentWindowsOpen(false);
};

export function useChatMenuState(session: SessionSnapshot | undefined) {
  const config = useStore((state) => state.config);
  const sandboxHealth = useStore((state) => state.sandboxHealth);
  const window = session?.windows[session.active_window];
  const pane = window?.zoomed_pane
    ? window.panes.find((item) => item.id === window.zoomed_pane)
    : window?.panes[window.active_pane];
  const shown = useStore((state) => chatOver(state, pane?.id));
  return { hasChat: !!pane?.chat, shown, agents: chatAgents(config, session, sandboxHealth) ?? [] };
}

/** A session's windows as tabs. */
export function WindowTabs({
  session,
  send,
  className,
}: {
  session: SessionSnapshot;
  send: (message: ClientMessage) => void;
  className?: string;
}) {
  const { windows, current, choose } = useWindowList(session, send);
  return (
    <TabStrip label="Windows" value={current} onChange={choose} className={className}>
      {windows.map(({ id, name, zoomed, state }, index) => (
        <StripTab
          key={id}
          value={id}
          label={`${index} · ${name}${zoomed ? ' ⛶' : ''}`}
          end={state && <StateDot {...state} />}
        />
      ))}
    </TabStrip>
  );
}

/** A menu of a window's tools: editor, browser, chat, file browser, Git, processes, and pressed keys. */
export function WindowTools({ session, send }: { session: SessionSnapshot; send: (message: ClientMessage) => void }) {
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
  return (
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
}
