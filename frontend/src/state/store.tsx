import type { StepRange } from '../protocol/file-messages';
import { create } from 'zustand';
import { type Notification, showNotification } from '../lib/notifications';
import type { PaneTerminal as Terminal } from '../lib/paneTerminal';
import { SessionState, SessionSummary, ClientConfig, LayoutRect, Overlay, SandboxAction } from './types';
import type { ClientMessage, NotificationLevel } from '../protocol/messages';
import type { ConnectionState, ControlOutage } from '../lib/connectionState';
import type {
  AgentTelemetry,
  ConnectStatus,
  Editor,
  EpicView,
  ForgeStatus,
  MemberName,
  TeamMe,
  PaneContext,
  TaskView as Task,
  TaskProfile,
  Workspace,
  PopupSummary,
  TailscaleStatus,
  SandboxHealth,
  Slots,
  UpdateStatus,
  WidgetSummary,
} from '../generated/protocol';
import { mergeTelemetry } from '../lib/agentUsage';
import { isInstalled } from '../lib/installedFont';
import { cacheDisplay, systemColorMode } from './startupTheme';
import {
  readDisplayPreferences,
  resolveDisplay,
  writeDisplayPreferences,
  type DisplayPreferences,
} from './displayPreferences';
import { sameBounds } from './layout';
import { isPhone } from '../lib/touch';
import { taskPath } from '../lib/views';
import type { NewRequest } from '../lib/newItem';
import type { DotSlotHandle } from '../ui/DotDisplay';

export const forgeKey = (repoId: string, branch: string) => `${repoId}\n${branch}`;

export type FileBrowserMode = 'files' | 'git' | 'branch' | 'process' | StepRange;

interface AppStore {
  // All sessions from server (broadcast to all tabs)
  sessions: SessionSummary[];
  allSessions: SessionState[];
  /** This tab's last unanswered window switch per session. */
  pendingWindowSwitches: Map<string, { windowId: string }>;
  serverConfig: ClientConfig | null;
  displayPreferences: DisplayPreferences;
  // Server defaults plus this browser's choices, before Settings previews.
  config: ClientConfig | null;
  // Local-only settings preview. It never crosses the control socket and is
  // cleared when the settings overlay unmounts.
  configPreview: ClientConfig | null;
  settingsOpen: boolean;
  // Settings owns the drafts and decides when a notification may close it.
  requestSettingsClose: ((proceed: () => void) => void) | null;
  /** The tab Settings opens on; null for General. */
  settingsTab: 'account' | 'members' | null;
  prefixActive: boolean;
  overlay: Overlay | null;
  // The window view's recent windows (prefix + w). `recentWindowsMounted` flips true on
  // first open and stays true, so its thumbnail mirrors stay warm.
  recentWindowsOpen: boolean;
  recentWindowsMounted: boolean;
  /** The window the recent windows view zooms into as it closes; the shown one if null. */
  recentWindowsTarget: string | null;
  /** Clean up stale is working through the workspaces, also while its page is closed. */
  cleaningUpStale: boolean;
  /** Whether the recent windows view hides the panes, which then can't take focus. */
  panesHidden: boolean;
  /** Panes whose agent hooks report a running session. */
  agentPanes: Set<string>;
  /** Whether this client shows pressed keys. Local UI state. */
  keyOverlay: boolean;
  setKeyOverlay: (on: boolean) => void;
  /** Open `oodi pick`, `confirm`, and `input` widgets. */
  widgets: WidgetSummary[];
  /** Open `oodi popup` popups, over their panes. */
  popups: PopupSummary[];
  /** The popup this tab shows, which owns the keyboard. */
  popupShown: PopupSummary | null;
  /** Pull request and CI status by `forgeKey(repo_id, branch)`. */
  forges: Map<string, ForgeStatus>;
  /** Every task, as the server last sent them. */
  tasks: Task[];
  /** Keeps `taskSlots` without `slots`. */
  setTasks: (tasks: Task[], slots?: Slots | null) => void;
  /** The slots tasks share; null without `[tasks] max-active`. */
  taskSlots: Slots | null;
  /** The server has sent the tasks since this page loaded. */
  tasksLoaded: boolean;
  workspaces: Workspace[];
  workspacesLoaded: boolean;
  setWorkspaces: (workspaces: Workspace[]) => void;
  epics: EpicView[];
  /** Whether the server has sent its epics yet. */
  epicsLoaded: boolean;
  setEpics: (epics: EpicView[]) => void;
  /** Epic actions this tab awaits a reply to, as `id:type`; kept while the Epics page is closed. */
  epicActionsPending: ReadonlySet<string>;
  setEpicActionPending: (key: string, pending: boolean) => void;
  taskProfiles: TaskProfile[];
  setTaskProfiles: (taskProfiles: TaskProfile[]) => void;
  /** Team members' names by id, to name pane owners (team mode only). */
  memberNames: Map<string, string>;
  /** The version of each member's photo by id, for those with one. */
  memberPhotos: Map<string, string>;
  setMembers: (members: MemberName[]) => void;
  /** Who this tab is signed in as; null until known (team mode only, `useTeamMe`). */
  teamMe: TeamMe | null;
  setForges: (statuses: ForgeStatus[]) => void;
  agentTelemetry: Record<string, AgentTelemetry>;
  updateAgentTelemetry: (panes: AgentTelemetry[], replace?: boolean, removed?: string[]) => void;
  /** Chats' context windows by pane, for views not following the chat. */
  chatContexts: Record<string, PaneContext>;
  updateChatContexts: (contexts: PaneContext[], replace: boolean) => void;
  // The server's `--tailscale` status; null without it.
  tailscale: TailscaleStatus | null;
  // How the server's version compares to the latest release; null until known.
  updateStatus: UpdateStatus | null;
  // The Multipass sandbox's heartbeat, while a session uses it.
  sandboxHealth: SandboxHealth | null;
  /** What this tab does with it now. Its panel can close meanwhile. */
  sandboxAction: SandboxAction | null;
  // The server's oodi connect status; null without a registration.
  connect: ConnectStatus | null;
  // display-panes (prefix + q): briefly overlays each pane's index on the active
  // window. While true the keybinding hook captures digit presses to select a
  // pane by number (and any other key dismisses it); it auto-hides on a timer.
  paneNumbersVisible: boolean;
  // Go to (prefix + s / choose-tree): one search over every level of the ladder. Like the
  // recent windows view it takes over the keyboard while open (the keybinding hook early-returns).
  goToOpen: boolean;
  // The New dialog, asked for by the new-* actions and the nav's "+", which the pages open once they show.
  newRequested: NewRequest | null;
  // The sidebar drawer of narrow windows, opened from the status bar.
  mobileNavOpen: boolean;
  // Where pages portal their actions: the location bar's end, while it shows.
  locationActionsSlot: DotSlotHandle | null;
  // Neovim surface (prefix + e with editor = neovim), pinned over nvimPaneId.
  nvimOpen: boolean;
  nvimPaneId: string | null;
  // The pinned pane's rect in the shown window, published by the active SessionPane.
  nvimRect: LayoutRect | null;
  // VS Code surface (prefix + e with editor = vscode), pinned like Neovim.
  vscodeOpen: boolean;
  vscodePaneId: string | null;
  vscodeRect: LayoutRect | null;
  // Bumped when VS Code's server stops, so the surface drops its stale iframe.
  vscodeEpoch: number;
  // The id of the last VS Code shutdown this tab applied.
  vscodeShutdown: string | null;
  // The folder VS Code shows, from its address.
  vscodeFolder: string | null;
  // Bumped each time the surface is shown, which may switch it to its pane's folder.
  vscodeShown: number;
  browserOpen: boolean;
  browserPaneId: string | null;
  browserRect: LayoutRect | null;
  // A pane divider is being dragged: terminals keep their grids until it ends.
  dividerDragging: boolean;
  setDividerDragging: (dragging: boolean) => void;
  // File browser overlay (prefix + f / g)
  fileBrowserOpen: boolean;
  fileBrowserCwd: string | null;
  fileBrowserInitialMode: FileBrowserMode;
  fileBrowserFocusFile: string | null;
  // The pane whose slot the file browser occupies. Null when closed.
  fileBrowserPaneId: string | null;
  // State of the /ws/control socket. The frontend holds no canonical state, so
  // while this isn't 'connected' the UI is showing stale data.
  controlConnectionState: ConnectionState;
  // The control socket's current outage, if any.
  controlOutage: ControlOutage | null;
  // Live emulator per mounted pane, registered by TerminalPane.
  // Non-reactive (mutated in place, nothing subscribes): it exists so actions
  // that run outside the pane tree — e.g. capture-pane in useKeybindings — can
  // read a pane's emulator buffer. SessionPane's registryRef is for focus only.
  terminals: Map<string, Terminal>;
  // Panes whose LaTeX overlay is open. Local UI state, never sent to the server.
  latexPanes: Set<string>;
  // Formulas found in each pane's output, where a phone's place offers the overlay.
  latexCounts: Map<string, number>;
  setLatexCount: (paneId: string, count: number) => void;
  // Chat panes rendering `$…$` and `$$…$$` math. Local UI state.
  chatMath: Set<string>;
  setChatMath: (paneId: string, on: boolean) => void;
  // Chat panes showing their terminal instead of the chat. Local UI state.
  chatHidden: Set<string>;
  toggleChat: (paneId: string, shown?: boolean) => void;
  // Pane whose native editor an epic's page shows, which the window view then leaves to it. Local UI state.
  pageEditorPaneId: string | null;
  setPageEditorPaneId: (paneId: string | null) => void;
  // Pane whose scrollback search bar is open (prefix + /), if any.
  searchPaneId: string | null;
  setSearchPaneId: (paneId: string | null) => void;
  // Router navigate fn, registered by AppInner (which lives inside <BrowserRouter>).
  // Lets code outside the router — the control socket's OS-notification onclick —
  // do SPA navigation. Non-reactive (set once, read on demand).
  navigateFn: Navigate | null;
  // Control sender paired with navigateFn so notification clicks can activate
  // the server-authoritative window and pane before changing the route.
  controlSendFn: ((message: ClientMessage) => void) | null;
  setSessions: (sessions: SessionSummary[]) => void;
  setAllSessions: (allSessions: SessionState[]) => void;
  setConfig: (config: ClientConfig) => void;
  refreshDisplay: () => void;
  updateDisplay: (patch: DisplayPreferences | null, send: (message: ClientMessage) => void) => void;
  setConfigPreview: (config: ClientConfig | null) => void;
  setSettingsOpen: (open: boolean, tab?: 'account' | 'members') => void;
  setControlConnectionState: (state: ConnectionState, outage?: ControlOutage | null) => void;
  registerTerminal: (paneId: string, term: Terminal) => void;
  unregisterTerminal: (paneId: string, term: Terminal) => void;
  setPrefixActive: (active: boolean) => void;
  setOverlay: (overlay: Overlay | null) => void;
  setRecentWindowsOpen: (open: boolean, target?: string) => void;
  setPanesHidden: (hidden: boolean) => void;
  setCleaningUpStale: (cleaning: boolean) => void;
  setAgentPanes: (paneIds: string[]) => void;
  setWidgets: (widgets: WidgetSummary[]) => void;
  setPopups: (popups: PopupSummary[]) => void;
  setPopupShown: (popup: PopupSummary | null) => void;
  setTailscale: (status: TailscaleStatus | null) => void;
  setUpdateStatus: (status: UpdateStatus | null) => void;
  setSandboxHealth: (health: SandboxHealth | null) => void;
  setSandboxAction: (action: SandboxAction | null) => void;
  setConnect: (status: ConnectStatus | null) => void;
  setPaneNumbersVisible: (visible: boolean) => void;
  setGoToOpen: (open: boolean) => void;
  setNewRequested: (requested: NewRequest | null) => void;
  setMobileNavOpen: (open: boolean) => void;
  setLocationActionsSlot: (slot: DotSlotHandle | null) => void;
  showToast: (
    message: string,
    level?: NotificationLevel,
    opts?: Pick<
      Notification,
      'hasOtherTrace' | 'neutral' | 'literalBody' | 'body' | 'paneId' | 'taskId' | 'persistent' | 'id' | 'action'
    >,
  ) => void;
  toggleLatex: (paneId: string) => void;
  setFileBrowserOpen: (
    open: boolean,
    cwd?: string | null,
    paneId?: string | null,
    initialMode?: FileBrowserMode,
    focusFile?: string | null,
  ) => void;
  // Opening pins the surface to paneId (default: the current pin).
  setNvimOpen: (open: boolean, paneId?: string | null) => void;
  setNvimRect: (rect: LayoutRect | null) => void;
  setVscodeOpen: (open: boolean, paneId?: string | null) => void;
  setVscodeRect: (rect: LayoutRect | null) => void;
  setVscodeFolder: (folder: string | null) => void;
  /** Close the surface of an editor whose server was shut down; false if VS Code's `id` was already applied. */
  editorShutDown: (editor: Editor, id: string | null) => boolean;
  setBrowserOpen: (open: boolean, paneId?: string | null) => void;
  setBrowserRect: (rect: LayoutRect | null) => void;
  // Hide the editor surfaces over paneId, revealing its terminal.
  hideEditorSurfaces: (paneId: string) => void;
  setNavigateFn: (fn: Navigate | null) => void;
  setControlSendFn: (fn: ((message: ClientMessage) => void) | null) => void;
  // Navigate to the window containing a pane, if it can be located.
  /** `replace` takes the place of the browser's history entry shown. */
  navigateToPane: (paneId: string, options?: { replace?: boolean }) => void;
  /** As the user chose, such as in a notification: also closes what covers it. */
  showPane: (paneId: string, onNavigate?: () => void) => void;
  /** Shows a task on its page, closing what would cover it. */
  navigateToTask: (taskId: number, onNavigate?: () => void) => void;
  // Derive a session snapshot by id from allSessions
  getSession: (sessionId: string) => SessionState | null;
  getActivePaneId: (sessionId: string) => string | null;
  /** The pane with the keyboard: the zoomed one, which needn't be active, else the active one. */
  getShownPaneId: (sessionId: string) => string | null;
}

/** Closes whichever surface covers `paneId`: only one can. */
const surfacesOff = (s: AppStore, paneId: string | null): Partial<AppStore> => ({
  ...(s.nvimOpen && s.nvimPaneId === paneId && { nvimOpen: false }),
  ...(s.vscodeOpen && s.vscodePaneId === paneId && { vscodeOpen: false }),
  ...(s.browserOpen && s.browserPaneId === paneId && { browserOpen: false }),
});

const sameRect = (a: LayoutRect | null, b: LayoutRect | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.paneId === b.paneId &&
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.height === b.height &&
    a.raised === b.raised &&
    // A consumed `from` must not start a motion when the surface shows again.
    (a.from === b.from || (!!a.from && !!b.from && sameBounds(a.from, b.from))));

/**
 * Team mode turns the browser, Neovim, and VS Code off, and relayed tabs get no
 * browser or VS Code; the server refuses them (`surfaces.rs`).
 */
function surfaceOff(config: ClientConfig | null, surface: 'browser' | 'neovim' | 'vscode', name: string): boolean {
  if (config?.team_url) {
    showNotification({ message: `${name} is off in team mode`, level: 'info' });
    return true;
  }
  if (config?.relayed && surface !== 'neovim') {
    showNotification({ message: `${name} isn't available over oodi connect`, level: 'info' });
    return true;
  }
  return false;
}

/** The pane's snapshot, from any session. */
export function findPaneState(s: { allSessions: SessionState[] }, paneId: string | null | undefined) {
  if (!paneId) return undefined;
  for (const session of s.allSessions)
    for (const win of session.windows) {
      const pane = win.panes.find((p) => p.id === paneId);
      if (pane) return pane;
    }
  return undefined;
}

/** Whether the native editor is shown over the pane (shared server state). */
export const editorShown = (s: { allSessions: SessionState[] }, paneId: string | null | undefined) =>
  !!findPaneState(s, paneId)?.editor.shown;

/** Whether the recent windows view has the keyboard: from opening until the panes show again. */
export const recentWindowsCover = (s: AppStore) => s.recentWindowsOpen || s.panesHidden;

/** The router's, for code outside it. */
type Navigate = (path: string, options?: { replace?: boolean }) => void;

export type PaneSurface = 'browser' | 'vscode' | 'neovim' | 'native' | 'chat';

/** What this tab shows over a pane's terminal. Phones have only the chat. */
export function paneSurface(s: AppStore, paneId: string | null | undefined): PaneSurface | null {
  if (!paneId) return null;
  if (s.browserOpen && s.browserPaneId === paneId) return 'browser';
  if (s.vscodeOpen && s.vscodePaneId === paneId) return 'vscode';
  if (s.nvimOpen && s.nvimPaneId === paneId) return 'neovim';
  const pane = findPaneState(s, paneId);
  if (pane?.chat && !s.chatHidden.has(paneId)) return 'chat';
  return pane?.editor.shown && !isPhone() ? 'native' : null;
}

export type EditorSurface = Exclude<PaneSurface, 'browser' | 'chat'>;

/** The editor among them, whichever one `editor` configures. */
export function paneEditor(s: AppStore, paneId: string | null | undefined): EditorSurface | null {
  const surface = paneSurface(s, paneId);
  return surface === 'browser' || surface === 'chat' ? null : surface;
}

/** Whether this tab shows the pane's chat over it. */
export const chatOver = (s: AppStore, paneId: string | null | undefined) => paneSurface(s, paneId) === 'chat';

/** The chat's message input over the pane. */
export const chatInput = (paneId: string) =>
  document.querySelector(`[data-chat-pane="${CSS.escape(paneId)}"] [data-chat-input] textarea`);

/** Whether this tab shows the native editor over the pane. */
export const nativeEditorOver = (s: AppStore, paneId: string | null | undefined) => paneSurface(s, paneId) === 'native';

/** The native editor's input over the pane. */
export const nativeEditorInput = (paneId: string) =>
  document.querySelector(`[data-native-editor][data-pane-id="${CSS.escape(paneId)}"]`);

const KEY_OVERLAY_STORAGE = 'oodi.keyOverlay';

/** On with `?keys` in the URL (for recordings), else as this browser last left it. */
function initialKeyOverlay(): boolean {
  if (typeof window === 'undefined') return false;
  if (new URLSearchParams(window.location.search).has('keys')) return true;
  try {
    return localStorage.getItem(KEY_OVERLAY_STORAGE) === '1';
  } catch {
    return false;
  }
}

// Terminals of a pane that a later one replaced in `terminals`, oldest first.
const replacedTerminals = new Map<string, Terminal[]>();

/** The registered terminal rendered into `element`, whichever `terminals` lists for its pane. */
export function terminalAt(element: Element | null | undefined): Terminal | undefined {
  if (!element) return undefined;
  for (const term of useStore.getState().terminals.values()) if (term.element === element) return term;
  for (const list of replacedTerminals.values()) for (const term of list) if (term.element === element) return term;
  return undefined;
}

function browserDisplay(serverConfig: ClientConfig, displayPreferences: DisplayPreferences) {
  const family = displayPreferences.font_family;
  const unavailable = family && !serverConfig.fonts.some((entry) => entry.family === family) && !isInstalled(family);
  return resolveDisplay(
    serverConfig,
    unavailable ? { ...displayPreferences, font_family: undefined } : displayPreferences,
    systemColorMode(),
  );
}

function displayState(serverConfig: ClientConfig, previous: DisplayPreferences) {
  if (!serverConfig.team_url) {
    cacheDisplay(serverConfig);
    return { serverConfig, displayPreferences: {}, config: serverConfig };
  }
  const { stored, current: displayPreferences } = readDisplayPreferences(previous);
  const config = browserDisplay(serverConfig, displayPreferences);
  // A tab-only change must never leak into another tab's first paint.
  if (stored) cacheDisplay(stored === displayPreferences ? config : browserDisplay(serverConfig, stored));
  return { serverConfig, displayPreferences, config };
}

/** Closes what covers the place shown, and goes on. Settings may keep its changes instead. */
function leaveSurfaces(proceed: () => void) {
  const { settingsOpen, requestSettingsClose } = useStore.getState();
  const leave = () => {
    useStore.setState({
      overlay: null,
      settingsOpen: false,
      settingsTab: null,
      goToOpen: false,
      mobileNavOpen: false,
      fileBrowserOpen: false,
      fileBrowserPaneId: null,
      prefixActive: false,
    });
    proceed();
  };
  if (settingsOpen && requestSettingsClose) requestSettingsClose(leave);
  else leave();
}

export const useStore = create<AppStore>((set, get) => ({
  sessions: [],
  allSessions: [],
  pendingWindowSwitches: new Map(),
  serverConfig: null,
  displayPreferences: {},
  config: null,
  configPreview: null,
  settingsOpen: false,
  requestSettingsClose: null,
  settingsTab: null,
  prefixActive: false,
  overlay: null,
  recentWindowsOpen: false,
  recentWindowsMounted: false,
  recentWindowsTarget: null,
  cleaningUpStale: false,
  panesHidden: false,
  agentPanes: new Set(),
  keyOverlay: initialKeyOverlay(),
  setKeyOverlay: (keyOverlay) => {
    try {
      localStorage.setItem(KEY_OVERLAY_STORAGE, keyOverlay ? '1' : '');
    } catch {
      // Not remembered without storage.
    }
    set({ keyOverlay });
  },
  widgets: [],
  popups: [],
  popupShown: null,
  forges: new Map(),
  tasks: [],
  tasksLoaded: false,
  setTasks: (tasks, slots) =>
    set((state) => ({ tasks, tasksLoaded: true, taskSlots: slots === undefined ? state.taskSlots : slots })),
  taskSlots: null,
  workspaces: [],
  workspacesLoaded: false,
  setWorkspaces: (workspaces) => set({ workspaces, workspacesLoaded: true }),
  epics: [],
  epicsLoaded: false,
  setEpics: (epics) => set({ epics, epicsLoaded: true }),
  epicActionsPending: new Set(),
  setEpicActionPending: (key, pending) =>
    set((s) => {
      const next = new Set(s.epicActionsPending);
      if (pending) next.add(key);
      else next.delete(key);
      return { epicActionsPending: next };
    }),
  taskProfiles: [],
  setTaskProfiles: (taskProfiles) => set({ taskProfiles }),
  memberNames: new Map(),
  memberPhotos: new Map(),
  teamMe: null,
  setMembers: (members) =>
    set({
      memberNames: new Map(members.map((m) => [m.id, m.name])),
      memberPhotos: new Map(members.flatMap((m) => (m.photo ? [[m.id, m.photo]] : []))),
    }),
  setForges: (statuses) => set({ forges: new Map(statuses.map((s) => [forgeKey(s.repo_id, s.branch), s])) }),
  agentTelemetry: {},
  updateAgentTelemetry: (panes, replace = false, removed = []) =>
    set((state) => {
      const agentTelemetry = replace ? {} : { ...state.agentTelemetry };
      for (const pane of panes) agentTelemetry[pane.pane_id] = mergeTelemetry(agentTelemetry[pane.pane_id], pane);
      for (const id of removed) delete agentTelemetry[id];
      return { agentTelemetry };
    }),
  chatContexts: {},
  updateChatContexts: (contexts, replace) =>
    set((state) => {
      const chatContexts = replace ? {} : { ...state.chatContexts };
      for (const context of contexts) chatContexts[context.pane_id] = context;
      return { chatContexts };
    }),
  tailscale: null,
  updateStatus: null,
  sandboxHealth: null,
  sandboxAction: null,
  connect: null,
  paneNumbersVisible: false,
  goToOpen: false,
  newRequested: null,
  mobileNavOpen: false,
  locationActionsSlot: null,
  nvimOpen: false,
  nvimPaneId: null,
  nvimRect: null,
  vscodeOpen: false,
  vscodePaneId: null,
  vscodeRect: null,
  vscodeEpoch: 0,
  vscodeShutdown: null,
  vscodeFolder: null,
  vscodeShown: 0,
  browserOpen: false,
  browserPaneId: null,
  browserRect: null,
  dividerDragging: false,
  setDividerDragging: (dragging) => set({ dividerDragging: dragging }),
  fileBrowserOpen: false,
  fileBrowserCwd: null,
  fileBrowserInitialMode: 'files',
  fileBrowserFocusFile: null,
  fileBrowserPaneId: null,
  controlConnectionState: 'connecting',
  controlOutage: null,
  terminals: new Map(),
  latexPanes: new Set(),
  latexCounts: new Map(),
  setLatexCount: (paneId, count) =>
    set((s) => {
      if ((s.latexCounts.get(paneId) ?? 0) === count) return s;
      const next = new Map(s.latexCounts);
      if (count) next.set(paneId, count);
      else next.delete(paneId);
      return { latexCounts: next };
    }),
  chatMath: new Set(),
  setChatMath: (paneId, on) =>
    set((s) => {
      if (s.chatMath.has(paneId) === on) return s;
      const next = new Set(s.chatMath);
      if (on) next.add(paneId);
      else next.delete(paneId);
      return { chatMath: next };
    }),
  chatHidden: new Set(),
  toggleChat: (paneId, shown) =>
    set((s) => {
      const next = new Set(s.chatHidden);
      const show = shown ?? next.has(paneId);
      if (show) next.delete(paneId);
      else next.add(paneId);
      return { chatHidden: next };
    }),
  pageEditorPaneId: null,
  setPageEditorPaneId: (paneId) => set({ pageEditorPaneId: paneId }),
  searchPaneId: null,
  setSearchPaneId: (paneId) => set({ searchPaneId: paneId }),
  navigateFn: null,
  controlSendFn: null,
  setSessions: (sessions) => set({ sessions }),
  setAllSessions: (allSessions) => set({ allSessions }),
  setConfig: (server) => {
    const { serverConfig, displayPreferences } = get();
    set(displayState(server, serverConfig?.team_url === server.team_url ? displayPreferences : {}));
  },
  refreshDisplay: () => {
    const { serverConfig, displayPreferences } = get();
    if (serverConfig?.team_url) set(displayState(serverConfig, displayPreferences));
  },
  updateDisplay: (patch, send) => {
    const { serverConfig, displayPreferences, showToast } = get();
    if (!serverConfig) return;
    if (!serverConfig.team_url) {
      if (patch) send({ type: 'update_config', update: patch });
      return;
    }
    const prefs = patch ? { ...displayPreferences, ...patch } : {};
    if (!writeDisplayPreferences(patch)) {
      showToast('Browser storage unavailable. Display changes apply only in this tab until reload.', 'error');
    }
    set(displayState(serverConfig, prefs));
  },
  setConfigPreview: (configPreview) => set({ configPreview }),
  setSettingsOpen: (settingsOpen, tab) => set({ settingsOpen, settingsTab: tab ?? null, prefixActive: false }),
  setControlConnectionState: (controlConnectionState, controlOutage = null) =>
    set({ controlConnectionState, controlOutage }),
  registerTerminal: (paneId, term) => {
    const map = get().terminals;
    const previous = map.get(paneId);
    if (previous && previous !== term)
      replacedTerminals.set(paneId, [...(replacedTerminals.get(paneId) ?? []), previous]);
    map.set(paneId, term);
  },
  // A stale unmount mustn't clobber a remounted pane's entry; a second
  // terminal of a pane (the Tasks tab's) hands the entry back as it goes.
  unregisterTerminal: (paneId, term) => {
    const map = get().terminals;
    const replaced = (replacedTerminals.get(paneId) ?? []).filter((other) => other !== term);
    if (map.get(paneId) === term) {
      const previous = replaced.pop();
      if (previous) map.set(paneId, previous);
      else map.delete(paneId);
    }
    if (replaced.length) replacedTerminals.set(paneId, replaced);
    else replacedTerminals.delete(paneId);
  },
  setPrefixActive: (active) => set({ prefixActive: active }),
  setOverlay: (overlay) => set({ overlay }),
  setFileBrowserOpen: (open, cwd, paneId, initialMode = 'files', focusFile = null) =>
    set({
      fileBrowserOpen: open,
      fileBrowserCwd: cwd ?? null,
      fileBrowserInitialMode: open ? initialMode : 'files',
      fileBrowserFocusFile: open ? focusFile : null,
      fileBrowserPaneId: paneId ?? null,
    }),
  setRecentWindowsOpen: (open, target) =>
    set((state) =>
      state.recentWindowsOpen === open
        ? state
        : {
            recentWindowsOpen: open,
            recentWindowsMounted: state.recentWindowsMounted || open,
            recentWindowsTarget: target ?? null,
            // Its dialog would cover the recent windows view, hidden with the panes.
            ...(open && { fileBrowserOpen: false }),
          },
    ),
  setPanesHidden: (panesHidden) => set((state) => (state.panesHidden === panesHidden ? state : { panesHidden })),
  setCleaningUpStale: (cleaningUpStale) => set({ cleaningUpStale }),
  setAgentPanes: (paneIds) => set({ agentPanes: new Set(paneIds) }),
  setWidgets: (widgets) => set({ widgets }),
  setPopups: (popups) => set({ popups }),
  setPopupShown: (popupShown) => set({ popupShown }),
  setTailscale: (tailscale) => set({ tailscale }),
  setUpdateStatus: (updateStatus) => set({ updateStatus }),
  setSandboxHealth: (sandboxHealth) => set({ sandboxHealth }),
  setSandboxAction: (sandboxAction) => set({ sandboxAction }),
  setConnect: (connect) => set({ connect }),
  setPaneNumbersVisible: (visible) => set({ paneNumbersVisible: visible }),
  setGoToOpen: (open) => set({ goToOpen: open }),
  setNewRequested: (newRequested) => set({ newRequested }),
  setMobileNavOpen: (open) => set({ mobileNavOpen: open }),
  setLocationActionsSlot: (locationActionsSlot) => set({ locationActionsSlot }),
  // One surface per pane: opening one over another's pane closes the other.
  setNvimOpen: (open, paneId) => {
    if (open && surfaceOff(get().config, 'neovim', 'Neovim')) return;
    set((s) => {
      const nvimPaneId = open && paneId !== undefined ? paneId : s.nvimPaneId;
      return { ...(open && surfacesOff(s, nvimPaneId)), nvimOpen: open, nvimPaneId };
    });
  },
  setNvimRect: (rect) => set((s) => (sameRect(s.nvimRect, rect) ? s : { nvimRect: rect })),
  setVscodeOpen: (open, paneId) => {
    if (open && surfaceOff(get().config, 'vscode', 'VS Code')) return;
    set((s) => {
      const vscodePaneId = open && paneId !== undefined ? paneId : s.vscodePaneId;
      return {
        ...(open && surfacesOff(s, vscodePaneId)),
        vscodeOpen: open,
        vscodePaneId,
        vscodeShown: s.vscodeShown + (open ? 1 : 0),
      };
    });
  },
  setVscodeRect: (rect) => set((s) => (sameRect(s.vscodeRect, rect) ? s : { vscodeRect: rect })),
  setVscodeFolder: (vscodeFolder) => set({ vscodeFolder }),
  editorShutDown: (editor, id) => {
    if (editor === 'neovim') set({ nvimOpen: false });
    else if (editor === 'vscode') {
      if (id === get().vscodeShutdown) return false;
      set((s) => ({ vscodeOpen: false, vscodeEpoch: s.vscodeEpoch + 1, vscodeShutdown: id }));
    }
    return true;
  },
  setBrowserOpen: (open, paneId) => {
    if (open && surfaceOff(get().config, 'browser', 'The browser')) return;
    set((s) => {
      const browserPaneId = open && paneId !== undefined ? paneId : s.browserPaneId;
      return { ...(open && surfacesOff(s, browserPaneId)), browserOpen: open, browserPaneId };
    });
  },
  setBrowserRect: (rect) => set((s) => (sameRect(s.browserRect, rect) ? s : { browserRect: rect })),
  hideEditorSurfaces: (paneId) => set((s) => surfacesOff(s, paneId)),
  showToast: (message, level = 'info', opts) => showNotification({ message, level, ...opts }),
  // A chat shown over the pane renders math inline; a terminal gets the overlay.
  toggleLatex: (paneId) =>
    set((s) => {
      const key = chatOver(s, paneId) ? 'chatMath' : 'latexPanes';
      const next = new Set(s[key]);
      if (!next.delete(paneId)) next.add(paneId);
      return { [key]: next };
    }),
  setNavigateFn: (fn) => set({ navigateFn: fn }),
  setControlSendFn: (fn) => set({ controlSendFn: fn }),
  navigateToPane: (paneId, options) => {
    const { allSessions, navigateFn, controlSendFn } = get();
    if (!navigateFn || !controlSendFn) return;
    for (const session of allSessions) {
      for (const [windowIndex, win] of session.windows.entries()) {
        if (win.panes.some((p) => p.id === paneId)) {
          // select_pane targets the session's active window, so these commands
          // must stay ordered on the same control socket.
          controlSendFn({ type: 'switch_window', session_id: session.id, index: windowIndex });
          controlSendFn({ type: 'select_pane', session_id: session.id, pane_id: paneId });
          navigateFn(`/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(win.name)}`, options);
          // The recent windows view would cover the pane.
          get().setRecentWindowsOpen(false, win.id);
          return;
        }
      }
    }
  },
  showPane: (paneId, onNavigate) =>
    leaveSurfaces(() => {
      onNavigate?.();
      get().navigateToPane(paneId);
    }),
  navigateToTask: (taskId, onNavigate) =>
    leaveSurfaces(() => {
      const { navigateFn } = get();
      if (!navigateFn) return;
      onNavigate?.();
      set({ recentWindowsOpen: false });
      navigateFn(taskPath(taskId));
    }),
  getSession: (sessionId) => {
    return get().allSessions.find((s) => s.id === sessionId) ?? null;
  },
  getActivePaneId: (sessionId) => {
    const session = get().allSessions.find((s) => s.id === sessionId);
    if (!session) return null;
    const window = session.windows[session.active_window];
    if (!window) return null;
    return window.panes[window.active_pane]?.id ?? null;
  },
  getShownPaneId: (sessionId) => {
    const session = get().allSessions.find((s) => s.id === sessionId);
    return session?.windows[session.active_window]?.zoomed_pane ?? get().getActivePaneId(sessionId);
  },
}));
