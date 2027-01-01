import type { SessionSnapshot, TaskView as Task, WindowSnapshot, Workspace } from '../generated/protocol';
import type { PaneState } from '../state/types';
import { paneIdsInOrder } from '../state/layout';
import type { DotShape } from '../ui/StateDot';
import { AGENT_GROUP_LABELS, AGENT_SHAPE, agentGroup } from './agentGroups';
import { cliLabel } from './agents';
import { epicStatus, epicTasks, EPIC_SHAPE, EPIC_STATUS_LABELS } from './epics';
import { ladderOf, LIST_PAGE_TITLES, type LadderState, type ListPage, type Step } from './ladder';
import { ownsAgentPane, taskRef, taskState } from './tasks';
import { PAGE_TITLES, epicPath, parsePagePath, taskPath, workspacePath } from './views';
import { workspaceStatus } from './workspaces';

/**
 * What a phone's places are called, and what is above them: Now, epic, task, then its window. A
 * window's chat is above its terminal, which has the same path with `?terminal`.
 */

export const MORE_PATH = '/more';
export const FIND_PATH = '/find';
export const TERMINALS_PATH = '/terminals';
export const PHONE_TABS = {
  Now: '/',
  Agents: '/live',
  Work: '/epics',
  Terminals: TERMINALS_PATH,
  Find: FIND_PATH,
} as const;
export const workKind = (pathname: string) =>
  (Object.keys(LIST_PAGE_TITLES) as ListPage[]).find((kind) => pathname === `/${kind}`);
export const rootName = (pathname: string) =>
  workKind(pathname) ? 'Work' : Object.entries(PHONE_TABS).find(([, path]) => path === pathname)?.[0];
/** Those that only phones have. */
export const isPhonePlace = (pathname: string) =>
  [MORE_PATH, '/', TERMINALS_PATH, FIND_PATH].includes(withoutSlash(pathname));

/** The router ignores a slash at the end. Two at the start would be another site's. */
const withoutSlash = (pathname: string) => pathname.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');

/** Find, with words to start from. */
export const findPath = (words = '') => FIND_PATH + (words && `?${new URLSearchParams({ words })}`);
export const findWords = (search: string) => new URLSearchParams(search).get('words') ?? '';

/** Filtered links still open their epic or a search. Desktop-only pages open Now. Null if the address stays. */
export function phoneRoute(pathname: string, search: string): string | null {
  const path = withoutSlash(pathname);
  if (path !== pathname) return phoneRoute(path, search) ?? path + search;
  const route = parsePagePath(pathname);
  if (route?.page === 'resources' || route?.page === 'recent-windows') return '/';
  if (!route || route.page === 'live' || route.page === 'usage') return null;
  if (route.taskId !== null) return route.page === 'needs-you' ? taskPath(route.taskId) + search : null;
  if (route.epicId != null || route.workspaceId != null) return null;
  const words = new URLSearchParams(search).get('filter')?.trim();
  if (!words) return route.page === 'needs-you' ? '/' : null;
  const epic = /^E(\d+)$/i.exec(words);
  return epic ? epicPath(Number(epic[1])) : findPath(words);
}

const TERMINAL = 'terminal';

export const terminalPath = (pathname: string) => `${pathname}?${TERMINAL}`;
export const showsTerminal = (search: string) => new URLSearchParams(search).has(TERMINAL);

/** What a task's or an epic's page opens, as its address with a query, such as `/tasks/12?report`. */
const SUBPAGES = { report: 'Report', changes: 'Changes', docs: 'Docs', doc: 'Doc' };
export type Subpage = keyof typeof SUBPAGES;

export const subpagePath = (pathname: string, name: Subpage, value?: string) =>
  `${pathname}?${name}${value === undefined ? '' : `=${encodeURIComponent(value)}`}`;

/** `value` is the report's step or the doc's path. */
export function subpage(pathname: string, search: string): { name: Subpage; value: string } | null {
  const route = parsePagePath(pathname);
  const names: Subpage[] = route?.taskId != null ? ['report', 'changes'] : route?.epicId != null ? ['docs', 'doc'] : [];
  const query = new URLSearchParams(search);
  const name = names.find((item) => query.has(item));
  return name ? { name, value: query.get(name)! } : null;
}

interface WindowAt {
  session: SessionSnapshot;
  window: WindowSnapshot;
}

/** The window a path shows; a session's active one, if it names none. */
function windowAt(pathname: string, sessions: SessionSnapshot[]): WindowAt | null {
  const [, base, sessionName, , windowName] = pathname.split('/');
  if (base !== 's' || !sessionName) return null;
  const session = sessions.find((item) => item.name === decodeURIComponent(sessionName));
  const window = windowName
    ? session?.windows.find((item) => item.name === decodeURIComponent(windowName))
    : session?.windows[session.active_window];
  return session && window ? { session, window } : null;
}

/** The pane that shows on a phone. */
export const shownPane = (window: WindowSnapshot): PaneState | undefined =>
  window.panes.find((pane) => pane.id === window.zoomed_pane) ?? window.panes[window.active_pane];

/** The task or epic that a window belongs to. */
function windowOwner(window: WindowSnapshot, state: LadderState): Step | undefined {
  return ladderOf(state)
    .path({ kind: 'window', id: window.id })
    .filter(({ place }) => place.kind === 'task' || place.kind === 'epic')
    .pop();
}

const windowWorkspace = (window: WindowSnapshot, { workspaces }: LadderState) =>
  workspaces.find((item) => item.window_id === window.id && item.phase !== 'cleaned_up');

/** Up a level, or null at a tab root. */
export function placeAbove(path: string, state: LadderState): string | null {
  const { pathname, search } = new URL(path, 'http://oodi');
  if (rootName(pathname)) return null;
  if (showsTerminal(search)) return pathname;
  const sub = subpage(pathname, search);
  if (sub) return sub.name === 'doc' ? subpagePath(pathname, 'docs') : pathname;
  const route = parsePagePath(pathname);
  if (route) {
    if (route.page === 'tasks' && route.taskId !== null) {
      const epic = state.tasks.find((task) => task.id === route.taskId)?.epic;
      if (epic != null) return epicPath(epic);
      return '/';
    }
    return route.page === 'usage' ? MORE_PATH : '/';
  }
  const at = windowAt(pathname, state.allSessions);
  const owner = at && windowOwner(at.window, state);
  if (owner) return owner.route;
  const workspace = at && windowWorkspace(at.window, state);
  return workspace ? workspacePath(workspace.id) : '/';
}

/** From a tab root down to the place above `path`. */
export function placesAbove(path: string, state: LadderState): string[] {
  const above: string[] = [];
  for (let at = placeAbove(path, state); at !== null; at = placeAbove(at, state)) above.unshift(at);
  return above;
}

/** What Back calls a place, seen from `from`. `pane` is the one that a window showed. */
export function placeName(path: string, from: string, state: LadderState, pane?: string): string {
  const { pathname, search } = new URL(path, 'http://oodi');
  const tab = rootName(pathname);
  if (tab) return tab;
  if (pathname === MORE_PATH) return 'More';
  const sub = subpage(pathname, search);
  if (sub) return sub.name === 'doc' ? sub.value.split('/').pop()! : SUBPAGES[sub.name];
  const route = parsePagePath(pathname);
  if (route) {
    if (route.taskId !== null) return taskRef(route.taskId);
    if (route.epicId != null) return `E${route.epicId}`;
    if (route.workspaceId != null) return `W${route.workspaceId}`;
    return PAGE_TITLES[route.page];
  }
  const at = windowAt(pathname, state.allSessions);
  if (new URL(from, 'http://oodi').pathname !== pathname) return at?.window.name ?? 'Window';
  const shown = at?.window.panes.find((item) => item.id === pane) ?? (at && shownPane(at.window));
  return showsTerminal(search) || !shown?.chat ? 'Terminal' : 'Chat';
}

export interface PlaceText {
  id?: string;
  context?: string;
  title: string;
  state?: { shape: DotShape; label: string };
}

const NEEDS_YOU = { shape: 'attention', label: 'Needs you' } as const;

/** A task as Now, its page, and its windows show it. */
export function taskPlace(task: Task, state: LadderState): PlaceText {
  const epic = state.epics.find((item) => item.id === task.epic);
  return {
    id: taskRef(task.id),
    context: epic && `in E${epic.id} ${epic.title}`,
    title: task.title,
    state: taskAsks(task, state.allSessions) ? NEEDS_YOU : taskState(task),
  };
}

/** Whether one of its agents waits for an answer. */
export const taskAsks = (task: Task, sessions: SessionSnapshot[]) =>
  sessions.some((session) =>
    session.windows.some((window) =>
      window.panes.some((pane) => pane.agent_status.state === 'blocked' && ownsAgentPane(task, pane.id)),
    ),
  );

export function epicPlace(id: number, state: LadderState): PlaceText {
  const epic = state.epics.find((item) => item.id === id);
  if (!epic) return { id: `E${id}`, title: 'No such epic' };
  const status = epicStatus(epic, epicTasks(id, state.tasks));
  return {
    id: `E${id}`,
    context: 'Epic',
    title: epic.title,
    state: { shape: EPIC_SHAPE[status], label: EPIC_STATUS_LABELS[status] },
  };
}

/** A task or planner agent whose role is already visible. */
export function agentState(state: PaneState['agent_status']['state']) {
  const group = agentGroup(state);
  const label = group === 'blocked' ? 'Waiting for an answer' : AGENT_GROUP_LABELS[group === 'done' ? 'idle' : group];
  return { shape: AGENT_SHAPE[group], label };
}

/** A pane's agent, in words, or that there is none. */
export function paneState(pane: PaneState | undefined, agentPanes: Set<string>): { shape: DotShape; label: string } {
  if (pane?.agent_status.state === 'blocked') return NEEDS_YOU;
  if (!pane || !agentPanes.has(pane.id)) return { shape: 'done', label: 'Shell' };
  const { agent, state } = pane.agent_status;
  const group = agentGroup(state);
  return { shape: AGENT_SHAPE[group], label: `${agent ? cliLabel(agent) : 'Agent'} ${group}` };
}

export function workspacePlace(id: number, state: LadderState): PlaceText {
  const workspace = state.workspaces.find((item) => item.id === id);
  if (!workspace) return { id: `W${id}`, title: 'No such workspace' };
  const context = workspace.owner ? 'Workspace' : 'Workspace, not part of a task';
  return { id: `W${id}`, context, title: workspace.title, state: workspaceState(workspace, state) };
}

/** Its agent's pane, or once that closed its shell. */
export function workspacePane({ agent, shell_pane }: Workspace, sessions: SessionSnapshot[]): PaneState | undefined {
  const panes = sessions.flatMap((session) => session.windows.flatMap((window) => window.panes));
  const live = (id: string | null | undefined) => panes.find((pane) => pane.id === id);
  return live(agent?.pane_id) ?? live(shell_pane);
}

/** Its agent's state, or what is wrong with it. */
export function workspaceState(workspace: Workspace, state: LadderState): { shape: DotShape; label: string } {
  const { phase, missing, agent } = workspace;
  const label = workspaceStatus(workspace);
  if (phase === 'setup') return { shape: 'working', label };
  if (phase === 'cleaned_up') return { shape: 'done', label };
  if (phase === 'error' || missing || agent?.error) return { shape: 'error', label };
  return paneState(workspacePane(workspace, state.allSessions), state.agentPanes);
}

/** Where a window is, by what it belongs to. */
export function windowPlace(
  session: SessionSnapshot,
  window: WindowSnapshot,
  state: LadderState,
  chat = false,
): PlaceText {
  const pane = shownPane(window);
  const owner = windowOwner(window, state);
  const task = owner?.place.kind === 'task' && state.tasks.find((item) => item.id === owner.place.id);
  if (task) return taskPlace(task, state);
  const status = pane && agentGroup(pane.agent_status.state);
  const agent =
    chat && status && status !== 'blocked'
      ? { shape: AGENT_SHAPE[status], label: AGENT_GROUP_LABELS[status] }
      : paneState(pane, state.agentPanes);
  if (owner) return { id: owner.label, context: 'Planner', title: owner.title, state: agent };
  const workspace = windowWorkspace(window, state);
  if (workspace?.title) return { ...workspacePlace(workspace.id, state), state: agent };
  return { context: 'Not part of a task', title: windowTitle(session, window), state: agent };
}

export function windowTitle(session: SessionSnapshot, window: WindowSnapshot, index?: number) {
  const pane = index != null && window.panes.length > 1 ? `, pane ${index}` : '';
  return `Session ${session.name}, window ${window.name}${pane}`;
}

/** `oodi › task-464 › pane 1`, as the parts. */
export function paneParts(session: SessionSnapshot, window: WindowSnapshot): string[] {
  const pane = shownPane(window);
  const number = pane ? paneIdsInOrder(window.layout).indexOf(pane.id) : 0;
  return [session.name, window.name, `pane ${number}`];
}
