import { flushSync } from 'react-dom';
import type { SessionState } from '../state/types';
import { getSessionMruOrder } from '../state/sessionMru';

/** The pages (`AgentsView`), in nav order, each at `/<page>`; Tasks is the default. Needs you is the Tasks page, filtered. */
export const AGENTS_TABS = ['needs-you', 'epics', 'tasks', 'workspaces', 'sessions', 'live', 'usage'] as const;
export type AgentsTab = (typeof AGENTS_TABS)[number];

export interface AgentsRoute {
  tab: AgentsTab;
  /** The task `/tasks/:id` or `/needs-you/:id` selects. */
  taskId: number | null;
  /** The workspace `/workspaces/:id` selects. */
  workspaceId?: number | null;
  /** The epic `/epics/:id` selects. */
  epicId?: number | null;
  /** The session `/sessions/:name` selects, by name as `/s/:name`. */
  sessionName?: string | null;
}

/** Whether a path is under a page's, known or not; windows are under `/s/`. */
export const isAgentsPath = (pathname: string) =>
  (AGENTS_TABS as readonly string[]).includes(pathname.split('/')[1] ?? '');

/** The page and task, epic, workspace, or session a page path shows; null for other paths and unknown ones. */
export function parseAgentsPath(pathname: string): AgentsRoute | null {
  const session = /^\/sessions\/([^/]+)\/?$/.exec(pathname);
  if (session) {
    try {
      return { tab: 'sessions', taskId: null, sessionName: decodeURIComponent(session[1]) };
    } catch {
      return null;
    }
  }
  const match = /^\/(needs-you|epics|tasks|workspaces|sessions|live|usage)(?:\/(\d+))?\/?$/.exec(pathname);
  if (!match) return null;
  const tab = match[1] as AgentsTab;
  const id = match[2] !== undefined ? Number(match[2]) : null;
  if (id !== null && (tab === 'sessions' || tab === 'live' || tab === 'usage')) return null;
  return {
    tab,
    taskId: tab === 'tasks' || tab === 'needs-you' ? id : null,
    workspaceId: tab === 'workspaces' ? id : null,
    epicId: tab === 'epics' ? id : null,
  };
}

export const agentsTabPath = (tab: AgentsTab) => `/${tab}`;
export const taskPath = (id: number) => `/tasks/${id}`;
export const needsYouPath = (id: number) => `/needs-you/${id}`;
export const workspacePath = (id: number) => `/workspaces/${id}`;
export const epicPath = (id: number) => `/epics/${id}`;
export const sessionsPagePath = (name: string) => `/sessions/${encodeURIComponent(name)}`;

// The page an unknown page path opens, per browser.
const TAB_KEY = 'oodi-page';
// The page path this browser tab showed last, so returning restores the task too.
const LAST_KEY = 'oodi-last-page';

/** Each page's nav title, also its header's. */
export const AGENTS_PAGE_TITLES: Record<AgentsTab, string> = {
  'needs-you': 'Needs you',
  epics: 'Epics',
  tasks: 'Tasks',
  workspaces: 'Workspaces',
  sessions: 'Sessions',
  live: 'Live agents',
  usage: 'Usage',
};

// The path each page showed last in this browser tab, so going back restores its task, epic, or workspace.
const lastPagePaths = new Map<AgentsTab, string>();

/** Where a page's nav item goes: the path it showed last; Needs you always opens its list, which changes. */
export const agentsPagePath = (tab: AgentsTab) => (tab !== 'needs-you' && lastPagePaths.get(tab)) || agentsTabPath(tab);

export function rememberAgentsRoute(pathname: string, route: AgentsRoute) {
  // A named session is a one-off pointer (the ladder's "up"): its selection doesn't follow the URL, so
  // coming back opens on the session shown last instead.
  if (route.tab === 'sessions') pathname = agentsTabPath('sessions');
  lastPagePaths.set(route.tab, pathname);
  try {
    localStorage.setItem(TAB_KEY, route.tab);
    sessionStorage.setItem(LAST_KEY, pathname);
  } catch {
    // Storage may be unavailable; the view still works.
  }
}

/** Whether the page lists tasks: Tasks, and Needs you, its filtered copy. */
export const isTasksTab = (tab: AgentsTab | undefined) => tab === 'tasks' || tab === 'needs-you';

/** The page path this tab showed last, else the last page. */
export function lastAgentsPath(): string {
  try {
    const last = sessionStorage.getItem(LAST_KEY);
    if (last && parseAgentsPath(last)) return last;
    const tab = localStorage.getItem(TAB_KEY);
    if (tab && (AGENTS_TABS as readonly string[]).includes(tab)) return agentsTabPath(tab as AgentsTab);
  } catch {
    // Fall through to the default tab.
  }
  return agentsTabPath('tasks');
}

export function sessionPath(session: SessionState): string {
  const win = session.windows[session.active_window];
  const base = `/s/${encodeURIComponent(session.name)}`;
  return win ? `${base}/w/${encodeURIComponent(win.name)}` : base;
}

/**
 * Keeps this tab's remembered sessions (`oodi-last-session`, `oodi-prev-session`,
 * stored by name with their `-id`) under their current names, as a rename
 * elsewhere (the Sessions page) changes them, perhaps to a name the server made
 * unique. One known only by name gets its ID.
 */
export function followRenames(sessions: SessionState[]) {
  try {
    for (const key of ['oodi-last-session', 'oodi-prev-session']) {
      const name = sessionStorage.getItem(key);
      const byId = sessions.find((s) => s.id === sessionStorage.getItem(`${key}-id`));
      if (byId) {
        if (byId.name !== name) sessionStorage.setItem(key, byId.name);
        continue;
      }
      const byName = sessions.find((s) => s.name === name);
      if (byName) sessionStorage.setItem(`${key}-id`, byName.id);
    }
  } catch {
    // Storage may be unavailable.
  }
}

/** This tab's last session, else the previous one, else the most recently used. */
export function lastSession(sessions: SessionState[]): SessionState | undefined {
  const byName = (name: string | null) => sessions.find((s) => s.name === name);
  return (
    byName(sessionStorage.getItem('oodi-last-session')) ??
    byName(sessionStorage.getItem('oodi-prev-session')) ??
    getSessionMruOrder()
      .map((id) => sessions.find((s) => s.id === id))
      .find((s) => s != null) ??
    sessions[0]
  );
}

/** The window route this tab showed last: its last session's active window. */
export function panesPath(sessions: SessionState[]): string {
  const session = lastSession(sessions);
  return session ? sessionPath(session) : '/';
}

/**
 * Leaves the pages for the last window route, rendered before this returns, so an
 * action that follows finds its panes shown. Does nothing in a window.
 */
export function showPanes(navigate: ((path: string) => void) | null, sessions: SessionState[]) {
  if (!navigate || !isAgentsPath(window.location.pathname)) return;
  flushSync(() => navigate(panesPath(sessions)));
}
