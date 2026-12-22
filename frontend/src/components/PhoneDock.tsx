import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import {
  Activity,
  Bot,
  Command,
  FolderOpen,
  GitBranch,
  Grid2X2,
  Keyboard,
  KeyboardOff,
  Menu,
  Search,
} from 'lucide-react';
import { paneSurface, useStore, type FileBrowserMode } from '../state/store';
import { AGENT_SHAPE, agentGroup } from '../lib/agentGroups';
import { shapeDot } from '../lib/stateShapes';
import { getAnimations } from '../state/configDefaults';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { newChat } from '../lib/chat/agents';
import { openFileBrowserFiles } from '../lib/openFileBrowserFiles';
import { hideLabel, hideSurface } from '../lib/hideSurface';
import { computeRectsAndDividers, paneIdsInOrder } from '../state/layout';
import { STARTUP_THEME } from '../state/startupTheme';
import { useNavigate } from 'react-router-dom';
import { lastPagePath } from '../lib/views';
import { runAction } from '../hooks/useKeybindings';
import { editorButton, surfaceIcon } from './EditorIcon';
import { ChatMenu, useChatMenuState } from './ChatMenu';
import { TailscaleButton } from './TailscaleButton';
import { MultipassButton } from './MultipassButton';
import { MobileKeyBar, hideKeyboard, useModifiers, type Modifiers } from './MobileKeyBar';
import { PaneMinimap } from './PaneMinimap';
import { ReconnectingIndicator } from './ConnectionBanner';
import type { Theme } from '../generated/protocol';
import type { ClientMessage } from '../protocol/messages';

const KEYS_STORAGE = 'oodi-phone-keys';
const BUTTON = 44;
const GAP = 4;
const MENU_WIDTH = BUTTON * 2 + GAP;
const MENU_TEXT_WIDTH = 66;
const MENU_MAX = 200;
const DOCK_PADDING = 10;
const TOOLBAR_FRAME = 10;
const MAP_GAP = 10;
const MAP_MIN = 64;
const MAP_MAX = 160;
const NO_OVERRIDES = new Map<string, number>();

function fitToolbar(width: number, count: number, hasMinimap: boolean) {
  const room = width - TOOLBAR_FRAME - (hasMinimap ? MAP_GAP + MAP_MIN : 0);
  const perRow = Math.max(1, Math.floor((room + GAP) / (BUTTON + GAP)));
  // Keep the icon-only row count. Balance the rows with two slots for Menu.
  const rows = Math.ceil(count / perRow);
  const columns = Math.ceil((count + 1) / rows);
  const gap = columns > perRow ? 0 : GAP;
  const others = (columns - 2) * (BUTTON + gap);
  const remaining = room - others;
  // On one row give spare space to the names after reserving the full map.
  const spare = remaining - (hasMinimap ? MAP_MAX - MAP_MIN : 0);
  const limit = rows === 1 ? Math.max(MENU_TEXT_WIDTH, Math.min(MENU_MAX, spare)) : MENU_WIDTH;
  const menu = Math.min(remaining, limit);
  return { width: others + menu + TOOLBAR_FRAME, rows, gap, menu };
}

/** A card floating in the dock, over the wallpaper. */
const card = (theme: Theme): CSSProperties => ({
  borderRadius: 'var(--radius-element)',
  border: `1px solid ${theme.selectionBackground}`,
  boxShadow: '0 2px 8px rgb(0 0 0 / 0.35)',
});

type TouchProps = { sessionId: string; send: (message: ClientMessage) => void };

/** Rotation can pass through tablet dimensions. Keep Keys and armed modifiers across both layouts. */
export function TouchControls({ phone, ...props }: TouchProps & { phone: boolean }) {
  const [keysOpen, setKeysOpen] = useState(() => {
    try {
      return localStorage.getItem(KEYS_STORAGE) === 'true';
    } catch {
      return false;
    }
  });
  const modifiers = useModifiers();
  const toggleKeys = () => {
    setKeysOpen(!keysOpen);
    try {
      localStorage.setItem(KEYS_STORAGE, String(!keysOpen));
    } catch {}
  };
  return phone ? (
    <PhoneDock {...props} keysOpen={keysOpen} toggleKeys={toggleKeys} modifiers={modifiers} />
  ) : (
    <MobileKeyBar {...props} modifiers={modifiers} />
  );
}

/**
 * Phones have no key bar or status bar: large buttons open what they held, the
 * keys open in a panel above them, and a minimap of the window's panes switches
 * panes. They float below the panes, so they never cover terminal output.
 */
function PhoneDock({
  sessionId,
  send,
  keysOpen,
  toggleKeys,
  modifiers,
}: TouchProps & { keysOpen: boolean; toggleKeys: () => void; modifiers: Modifiers }) {
  const navigate = useNavigate();
  const editor = editorButton(useStore((state) => state.config?.editor) ?? 'native');
  const animations = useStore((state) => getAnimations(state.config));
  const theme = useStore((state) => state.config?.theme) ?? STARTUP_THEME;
  const session = useStore((state) => state.allSessions.find((item) => item.id === sessionId));
  const chatMenu = useChatMenuState(session);
  const recentWindowsOpen = useStore((state) => state.recentWindowsOpen);
  const win = session?.windows[session.active_window];
  const shownPaneId = win?.zoomed_pane ?? win?.panes[win.active_pane]?.id;
  // The editor or browser over the pane. Its chat has a menu.
  const covering = useStore((state) => {
    const surface = paneSurface(state, shownPaneId);
    return surface === 'chat' ? null : surface;
  });
  const dockRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<ReturnType<typeof fitToolbar>>();
  const hasMinimap = !!win && win.panes.length > 1;
  const [compact, setCompact] = useState(false);
  // Remember the height with one toolbar row. Actions can come and go even while compact.
  const baseHeights = useRef<{
    width: number;
    hasMinimap: boolean;
    open?: number;
    closed?: number;
  } | null>(null);
  useLayoutEffect(() => {
    const dock = dockRef.current;
    const shell = dock?.closest('.astryx-app-shell');
    const toolbar = toolbarRef.current;
    if (!dock || !shell || !toolbar) return;
    const keys = keysOpen ? 'open' : 'closed';
    const measure = () => {
      const width = dock.clientWidth - 2 * DOCK_PADDING;
      const available = shell.clientHeight / 2;
      if (width <= 0 || !available) return;
      // Rotation can change the width after the height has already forced one row.
      if (baseHeights.current?.width !== width || baseHeights.current.hasMinimap !== hasMinimap) {
        baseHeights.current = { width, hasMinimap };
      }
      // Skip empty popover nodes and the compact row's inline key panel.
      const items = [...toolbar.children].filter((child) => (child as HTMLElement).offsetWidth > 0);
      const count = items.length - (compact && keysOpen ? 1 : 0);
      if (count <= 0) return;
      const next = fitToolbar(width, count, hasMinimap);
      const extraRows = (next.rows - 1) * (BUTTON + GAP);
      if (compact) {
        const base = baseHeights.current[keys];
        if (base === undefined || base + extraRows <= available) setCompact(false);
        return;
      }
      // Measure only after the new wrapping has committed.
      if (fit?.width !== next.width || fit.gap !== next.gap || fit.menu !== next.menu) {
        setFit(next);
        return;
      }
      const fullHeight = dock.offsetHeight;
      baseHeights.current[keys] = fullHeight - extraRows;
      if (fullHeight > available) setCompact(true);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    observer.observe(dock);
    // Tailnet and sandbox buttons come and go.
    const mutations = new MutationObserver(measure);
    mutations.observe(toolbar, { childList: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
  }, [keysOpen, hasMinimap, compact, fit]);
  // An agent waiting on the user, else one with a result to read.
  const alert = useStore((state) => {
    let done = false;
    for (const session of state.allSessions)
      for (const win of session.windows)
        for (const pane of win.panes) {
          if (!state.agentPanes.has(pane.id)) continue;
          const group = agentGroup(pane.agent_status.state);
          if (group === 'blocked') return 'blocked';
          if (group === 'done') done = true;
        }
    return done ? 'done' : null;
  });
  const open = (surface: () => void) => {
    const state = useStore.getState();
    state.setOverlay(null);
    state.setSettingsOpen(false);
    state.setGoToOpen(false);
    state.setRecentWindowsOpen(false);
    state.setFileBrowserOpen(false);
    surface();
  };
  const openFiles = (mode: FileBrowserMode) =>
    open(() => {
      const pane = win?.panes[win.active_pane];
      if (!pane) return;
      if (mode === 'files') void openFileBrowserFiles(pane.id, pane.cwd ?? null);
      else useStore.getState().setFileBrowserOpen(true, pane.cwd ?? null, pane.id, mode);
    });
  const action = (label: string, icon: ReactNode, onClick: () => void) => (
    <IconButton key={label} label={label} variant="ghost" size="lg" icon={icon} onClick={onClick} />
  );
  const minimap = hasMinimap && (
    <PaneMinimap
      placement="dock"
      rects={computeRectsAndDividers(win.layout, { top: 0, left: 0, width: 100, height: 100 }, NO_OVERRIDES).rects}
      panes={win.panes}
      activePaneId={win.zoomed_pane ?? win.panes[win.active_pane]?.id ?? null}
      numbers={new Map(paneIdsInOrder(win.layout).map((id, i) => [id, i] as const))}
      theme={theme}
      onSelect={(paneId) => send({ type: 'select_pane', session_id: sessionId, pane_id: paneId })}
    />
  );
  const keys = (
    <IconButton
      key="Keys"
      label="Keys"
      variant={keysOpen ? 'secondary' : 'ghost'}
      size="lg"
      icon={<Keyboard />}
      aria-pressed={keysOpen}
      onClick={toggleKeys}
    />
  );
  const hide = action('Hide keyboard', <KeyboardOff />, hideKeyboard);
  const menuWidth = compact ? MENU_WIDTH : (fit?.menu ?? MENU_WIDTH);
  const menu = (
    <Button
      label={session && win ? `Menu, session ${session.name}, window ${win.name}` : 'Menu'}
      variant="ghost"
      size="lg"
      className="shrink-0 px-1!"
      style={{ width: 'max-content', minWidth: Math.min(menuWidth, MENU_WIDTH), maxWidth: menuWidth }}
      onClick={() => open(() => useStore.getState().setMobileNavOpen(true))}
    >
      <span className="flex items-center gap-1">
        {(menuWidth >= MENU_WIDTH || !win) && <Menu size={18} className="shrink-0" />}
        {session && win && (
          <span className="btm-mono min-w-0 text-left text-xs leading-4">
            <span className="block truncate text-secondary">{session.name}</span>
            <span className="block truncate">{win.name}</span>
          </span>
        )}
      </span>
    </Button>
  );
  const surfaces = [
    action('Go to', <Search />, () => open(() => useStore.getState().setGoToOpen(true))),
    // A toggle: phones may have no Esc key to close it.
    <IconButton
      key="Recent windows"
      label="Recent windows"
      variant={recentWindowsOpen ? 'secondary' : 'ghost'}
      size="lg"
      icon={<Grid2X2 />}
      aria-pressed={recentWindowsOpen}
      onClick={() =>
        recentWindowsOpen
          ? useStore.getState().setRecentWindowsOpen(false)
          : open(() =>
              runAction('recent-windows', sessionId, send, (name) => navigate(`/s/${encodeURIComponent(name)}`)),
            )
      }
    />,
    <IconButton
      key="Last page"
      // Named for where it goes; the dot is an agent's alert.
      label={alert ? `Last page, an agent is ${alert}` : 'Last page'}
      variant="ghost"
      size="lg"
      icon={
        <span className="relative">
          <Bot />
          {alert && (
            <StatusDot
              {...shapeDot(AGENT_SHAPE[alert])}
              // The button's label says it.
              label=""
              aria-hidden
              isPulsing={animations && alert === 'blocked'}
              className="absolute -top-0.5 -right-0.5"
              data-agent-state={alert}
            />
          )}
        </span>
      }
      onClick={() => open(() => navigate(lastPagePath()))}
    />,
    action('Commands', <Command />, () =>
      open(() => {
        const state = useStore.getState();
        state.setOverlay({ mode: 'command', title: 'Commands', commands: state.config?.commands ?? [] });
      }),
    ),
  ];
  const tools = [
    action('Git mode', <GitBranch />, () => openFiles('git')),
    action('File browser', <FolderOpen />, () => openFiles('files')),
    // One button for whatever covers the pane, so the dock and the panes keep their size.
    <IconButton
      key="Editor"
      label={covering ? hideLabel(covering) : editor.label}
      variant={covering ? 'secondary' : 'ghost'}
      size="lg"
      icon={covering ? surfaceIcon(covering) : editor.icon}
      aria-pressed={covering !== null}
      onClick={() =>
        open(() => {
          if (covering && shownPaneId) hideSurface(covering, shownPaneId, send);
          else runAction('editor', sessionId, send, (name) => navigate(`/s/${encodeURIComponent(name)}`));
        })
      }
    />,
    (chatMenu.hasChat || chatMenu.agents.length > 0) && (
      <ChatMenu
        key="Chat"
        size="lg"
        {...chatMenu}
        onToggle={() =>
          open(() => runAction('toggle-chat', sessionId, send, (name) => navigate(`/s/${encodeURIComponent(name)}`)))
        }
        onNew={(agent) => open(() => newChat(sessionId, agent))}
      />
    ),
    action('Process viewer', <Activity />, () => openFiles('process')),
    <MultipassButton key="Sandbox" size="lg" />,
    <TailscaleButton key="Tailnet" size="lg" />,
  ];
  // Floats just above the dock, so the dock (and the panes) keep their size.
  const reconnecting = (
    <ReconnectingIndicator
      className="btm-toolbar-glass pointer-events-none absolute left-1/2 -translate-x-1/2"
      style={{ ...card(theme), bottom: '100%', padding: '4px 10px' }}
    />
  );
  const keyPanel = (
    <MobileKeyBar sessionId={sessionId} send={send} layout={compact ? 'row' : 'panel'} modifiers={modifiers} />
  );

  if (compact) {
    // Short screens (the keyboard is up): one scrolling row, Hide keyboard and the keys first.
    return (
      <div
        ref={dockRef}
        data-phone-dock
        style={{ position: 'relative', padding: '4px 6px' }}
        onMouseDown={(event) => event.preventDefault()}
      >
        {reconnecting}
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label="Quick actions"
          // 40px keys: a little smaller, still easy to tap. Not in menu sheets or popovers rendered here.
          className="btm-toolbar-glass [&_button:not(:is(dialog,[popover])_button)]:size-10 [&>*]:shrink-0"
          style={{ ...card(theme), display: 'flex', alignItems: 'center', gap: 2, padding: 2, overflowX: 'auto' }}
        >
          {hide}
          {keys}
          {menu}
          {keysOpen && keyPanel}
          {surfaces}
          {tools}
        </div>
      </div>
    );
  }
  return (
    <div
      ref={dockRef}
      data-phone-dock
      style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 8, padding: DOCK_PADDING }}
      // Keep the keyboard open: a tap here mustn't take focus from the terminal.
      // Not on pointerdown, which cancels a tap's click in WebKit.
      onMouseDown={(event) => event.preventDefault()}
    >
      {reconnecting}
      {keysOpen && (
        <div className="btm-toolbar-glass self-start" style={card(theme)}>
          {keyPanel}
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: MAP_GAP }}>
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label="Quick actions"
          // Not in menu sheets or popovers rendered here.
          className="btm-toolbar-glass min-w-0 [&_button:not(:is(dialog,[popover])_button)]:size-11"
          style={{
            ...card(theme),
            display: 'flex',
            // Take the room beside the minimap before wrapping.
            flex: '0 1 auto',
            maxWidth: fit?.width,
            flexWrap: 'wrap',
            rowGap: GAP,
            columnGap: fit?.gap ?? GAP,
            padding: 4,
          }}
        >
          {menu}
          {surfaces}
          {keys}
          {hide}
          {tools}
        </div>
        {minimap && (
          // The buttons' height, and the width they leave: narrow beside two rows, wider beside one.
          <div className="ml-auto self-stretch" style={{ flex: `1 0 ${MAP_MIN}px`, maxWidth: MAP_MAX }}>
            {minimap}
          </div>
        )}
      </div>
    </div>
  );
}
