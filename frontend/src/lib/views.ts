import { flushSync } from 'react-dom';
import type { SessionState } from '../state/types';
import { getSessionMruOrder } from '../state/sessionMru';

/** The pages (`PagesView`), in nav order, each at `/<page>`; Tasks is the default. */
export const PAGES = ['needs-you', 'epics', 'tasks', 'workspaces', 'sessions', 'live', 'usage'] as const;
export type PageName = (typeof PAGES)[number];

export interface PageRoute {
  page: PageName;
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
export const isPagePath = (pathname: string) => (PAGES as readonly string[]).includes(pathname.split('/')[1] ?? '');

/** The page and task, epic, workspace, or session a page path shows; null for other paths and unknown ones. */
export function parsePagePath(pathname: string): PageRoute | null {
  const session = /^\/sessions\/([^/]+)\/?$/.exec(pathname);
  if (session) {
    try {
      return { page: 'sessions', taskId: null, sessionName: decodeURIComponent(session[1]) };
    } catch {
      return null;
    }
  }
  const match = /^\/(needs-you|epics|tasks|workspaces|sessions|live|usage)(?:\/(\d+))?\/?$/.exec(pathname);
  if (!match) return null;
  const page = match[1] as PageName;
  const id = match[2] !== undefined ? Number(match[2]) : null;
  if (id !== null && (page === 'sessions' || page === 'live' || page === 'usage')) return null;
  return {
    page,
    taskId: page === 'tasks' || page === 'needs-you' ? id : null,
    workspaceId: page === 'workspaces' ? id : null,
    epicId: page === 'epics' ? id : null,
  };
}

export const pagePath = (page: PageName) => `/${page}`;
export const taskPath = (id: number) => `/tasks/${id}`;
export const needsYouPath = (id: number) => `/needs-you/${id}`;
/** What needs you in an epic: Needs you with its filter set. */
export const needsYouEpicPath = (epic: number) => `${pagePath('needs-you')}?filter=E${epic}`;
export const workspacePath = (id: number) => `/workspaces/${id}`;
export const epicPath = (id: number) => `/epics/${id}`;
export const sessionsPagePath = (name: string) => `/sessions/${encodeURIComponent(name)}`;

// The page an unknown page path opens, per browser (the fallback for a new browser tab).
const PAGE_KEY = 'oodi-page';
// The page path this browser tab showed last, so returning restores the task too.
const LAST_KEY = 'oodi-last-page';

/** Each page's nav title, also its header's. */
export const PAGE_TITLES: Record<PageName, string> = {
  'needs-you': 'Needs you',
  epics: 'Epics',
  tasks: 'Tasks',
  workspaces: 'Workspaces',
  sessions: 'Sessions',
  live: 'Live agents',
  usage: 'Usage',
};

// The path each page showed last in this browser tab, so going back restores its task, epic, or workspace.
const pagePaths = new Map<PageName, string>();

/** Where a page's nav item goes: the path it showed last; Needs you always opens its list, which changes. */
export const pageNavPath = (page: PageName) => (page !== 'needs-you' && pagePaths.get(page)) || pagePath(page);

export function rememberPageRoute(pathname: string, route: PageRoute) {
  // A named session is a one-off pointer (the ladder's "up"): its selection doesn't follow the URL, so
  // coming back opens on the session shown last instead.
  if (route.page === 'sessions') pathname = pagePath('sessions');
  pagePaths.set(route.page, pathname);
  try {
    localStorage.setItem(PAGE_KEY, route.page);
    sessionStorage.setItem(LAST_KEY, pathname);
  } catch {
    // Storage may be unavailable; the view still works.
  }
}

/** Whether the page lists tasks: Tasks, and Needs you. */
export const isTasksPage = (page: PageName | undefined) => page === 'tasks' || page === 'needs-you';

/** The page path this browser tab showed last, else the page this browser showed last, else Tasks. */
export function lastPagePath(): string {
  try {
    const last = sessionStorage.getItem(LAST_KEY);
    if (last && parsePagePath(last)) return last;
    const page = localStorage.getItem(PAGE_KEY);
    if (page && (PAGES as readonly string[]).includes(page)) return pagePath(page as PageName);
  } catch {
    // Fall through to the default page.
  }
  return pagePath('tasks');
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
export function lastWindowPath(sessions: SessionState[]): string {
  const session = lastSession(sessions);
  return session ? sessionPath(session) : '/';
}

/**
 * Leaves the pages for the last window route, rendered before this returns, so an
 * action that follows finds its panes shown. Does nothing in a window.
 */
export function showLastWindow(navigate: ((path: string) => void) | null, sessions: SessionState[]) {
  if (!navigate || !isPagePath(window.location.pathname)) return;
  flushSync(() => navigate(lastWindowPath(sessions)));
}
