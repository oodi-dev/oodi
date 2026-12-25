import type { SessionSnapshot, TaskView as Task, WindowSnapshot } from '../generated/protocol';
import type { PaneState } from '../state/types';
import { paneIdsInOrder } from '../state/layout';
import type { DotShape } from '../ui/StateDot';
import { AGENT_GROUP_LABELS, AGENT_SHAPE, agentGroup } from './agentGroups';
import { cliLabel } from './agents';
import { epicStatus, epicTasks, EPIC_SHAPE, EPIC_STATUS_LABELS } from './epics';
import { ladderOf, type LadderState, type Step } from './ladder';
import { ownsAgentPane, taskRef, taskState } from './tasks';
import { PAGE_TITLES, epicPath, pagePath, parsePagePath, type PageRoute } from './views';

/**
 * What a phone's places are called, and what is above them: overview, epic, task, then its window. A
 * window's chat is above its terminal, which has the same path with `?terminal`.
 */

export const MORE_PATH = '/more';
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

/** Up a level, or null at the overview. */
export function placeAbove(path: string, state: LadderState): string | null {
  const { pathname, search } = new URL(path, 'http://oodi');
  if (pathname === '/') return null;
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
    const item = route.taskId ?? route.epicId ?? route.workspaceId;
    return item == null || route.page === 'epics' ? '/' : pagePath(route.page);
  }
  const at = windowAt(pathname, state.allSessions);
  return (at && windowOwner(at.window, state)?.route) ?? '/';
}

/** From the overview down to the place above `path`. */
export function placesAbove(path: string, state: LadderState): string[] {
  const above: string[] = [];
  for (let at = placeAbove(path, state); at !== null; at = placeAbove(at, state)) above.unshift(at);
  return above;
}

/** Marks a trail's path that has Find over it. */
export const FIND = '#find';

/** What Back calls a place, seen from `from`. `pane` is the one that a window showed. */
export function placeName(path: string, from: string, state: LadderState, pane?: string): string {
  const { pathname, search, hash } = new URL(path, 'http://oodi');
  if (hash === FIND) return 'Find';
  if (pathname === '/') return 'Overview';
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

/** A task as the overview, its page, and its windows show it. */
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
const taskAsks = (task: Task, sessions: SessionSnapshot[]) =>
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

/** A pane's agent, in words, or that there is none. */
export function paneState(pane: PaneState | undefined, agentPanes: Set<string>): { shape: DotShape; label: string } {
  if (!pane || !agentPanes.has(pane.id)) return { shape: 'done', label: 'Shell' };
  const { agent, state } = pane.agent_status;
  if (state === 'blocked') return NEEDS_YOU;
  const group = agentGroup(state);
  return { shape: AGENT_SHAPE[group], label: `${agent ? cliLabel(agent) : 'Agent'} ${group}` };
}

/** Where a page is. Lists have only their name. */
export function pagePlace(route: PageRoute, state: LadderState): PlaceText {
  if (route.taskId !== null) {
    const task = state.tasks.find((item) => item.id === route.taskId);
    return task ? taskPlace(task, state) : { id: taskRef(route.taskId), title: 'No such task' };
  }
  if (route.epicId != null) return epicPlace(route.epicId, state);
  if (route.workspaceId != null) {
    const workspace = state.workspaces.find((item) => item.id === route.workspaceId);
    return { id: `W${route.workspaceId}`, context: 'Workspace', title: workspace?.title || 'No such workspace' };
  }
  return { title: PAGE_TITLES[route.page] };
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
  const workspace = state.workspaces.find((item) => item.window_id === window.id && item.phase !== 'cleaned_up');
  if (workspace?.title)
    return { id: `W${workspace.id}`, context: 'Workspace, not part of a task', title: workspace.title, state: agent };
  return {
    context: 'Not part of a task',
    title: windowTitle(session, window),
    state: agent,
  };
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
