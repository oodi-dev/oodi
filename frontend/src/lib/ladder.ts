import type {
  EpicView,
  PaneSnapshot,
  SessionSnapshot,
  TaskView as Task,
  WindowSnapshot,
  Workspace,
} from '../generated/protocol';
import { paneIdsInOrder } from '../state/layout';
import { sortEpics } from './epics';
import { groupTasks, taskGroup, taskRef, type TaskGroup } from './tasks';
import { pagePath, epicPath, sessionPath, sessionsPagePath, taskPath, workspacePath } from './views';

/**
 * The navigation ladder: Epic › Task › Workspace › Window › Pane. A workspace is one window, so the two are one
 * step; a window no workspace holds is a plain window, under its session. See docs/engineering/frontend.md.
 */
export type Place =
  | { kind: 'epic'; id: number }
  | { kind: 'task'; id: number }
  | { kind: 'workspace'; id: number }
  | { kind: 'session'; id: string }
  | { kind: 'window'; id: string }
  | { kind: 'pane'; id: string };

export type PlaceKind = Place['kind'];

/** The store's slices the ladder reads. */
export interface LadderState {
  epics: EpicView[];
  tasks: Task[];
  workspaces: Workspace[];
  allSessions: SessionSnapshot[];
  agentPanes: Set<string>;
}

export interface Step {
  /** A workspace's window resolves to the workspace. */
  place: Place;
  /** Monochrome kind tag: `E38`, `T264`, `W280`, `:dev`, `:dev.1`; a session's name. */
  label: string;
  /** The display title, empty for sessions and panes without a distinct title. */
  title: string;
  /** A workspace's live session and window. */
  windowName?: string;
  /** Whether the title is an identifier, shown in mono. */
  mono: boolean;
  route: string;
  /** A task's group, for its state shape. */
  state?: TaskGroup;
  /** A pane running a coding agent. */
  agent?: boolean;
}

/** Workspace context omitted when already used as its title. */
export const windowContext = (step: Step) => (step.windowName !== step.title ? step.windowName : undefined);

/** The list page a first step goes up to. */
export type ListPage = 'epics' | 'tasks' | 'workspaces' | 'sessions';

export const LIST_PAGE_TITLES: Record<ListPage, string> = {
  epics: 'Epics',
  tasks: 'Tasks',
  workspaces: 'Workspaces',
  sessions: 'Sessions',
};

/** Up a level: the step above, or for a first step its kind's list page with it selected. */
export type Parent = { step: Step } | { page: ListPage; selected: Place; route: string };

export interface Siblings {
  /** The parent's children, or a first step's places of the same kind and standing; the step itself included. */
  steps: Step[];
  /** For a first step, the kind's list page ("All tasks…"). */
  all: { page: ListPage; route: string } | null;
}

const PAGE_OF: Partial<Record<PlaceKind, ListPage>> = {
  epic: 'epics',
  task: 'tasks',
  workspace: 'workspaces',
  session: 'sessions',
};

/** A list page, with `selected` selected. */
export function pageRoute(page: ListPage, selected?: Step | null): string {
  const place = selected?.place;
  switch (page) {
    case 'epics':
      return place?.kind === 'epic' ? epicPath(place.id) : pagePath('epics');
    case 'tasks':
      return place?.kind === 'task' ? taskPath(place.id) : pagePath('tasks');
    case 'workspaces':
      return place?.kind === 'workspace' ? workspacePath(place.id) : pagePath('workspaces');
    case 'sessions':
      // Sessions select by name, as `/s/<name>` does.
      return place?.kind === 'session' ? sessionsPagePath(selected!.label) : pagePath('sessions');
  }
}

const windowRoute = (session: SessionSnapshot, win: WindowSnapshot) =>
  `/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(win.name)}`;

const basename = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

interface WindowAt {
  session: SessionSnapshot;
  win: WindowSnapshot;
}

interface PaneAt extends WindowAt {
  pane: PaneSnapshot;
  index: number;
}

export interface Ladder {
  /** The place's step, or null if it's gone. */
  step(place: Place): Step | null;
  /** Steps from the highest down to the place; empty if it's gone. */
  path(place: Place): Step[];
  /** What a step's menu lists. */
  siblings(place: Place): Siblings;
  /** The steps below: an epic's tasks then its planner workspaces, a task's workspace, a session's plain windows, panes. */
  children(place: Place): Step[];
  parent(place: Place): Parent | null;
  /** The plain windows of a session, as its window tabs list them. */
  plainWindows(sessionId: string): Step[];
}

export function createLadder({ epics, tasks, workspaces, allSessions, agentPanes }: LadderState): Ladder {
  const epicById = new Map(epics.map((e) => [e.id, e]));
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const wsById = new Map(workspaces.map((w) => [w.id, w]));
  const sessionById = new Map(allSessions.map((s) => [s.id, s]));
  const windowById = new Map<string, WindowAt>();
  const paneById = new Map<string, PaneAt>();
  // Panes in layout order, as display-panes numbers them; storage order differs after a left split or swap.
  const panesByWindow = new Map<string, PaneSnapshot[]>();
  for (const session of allSessions)
    for (const win of session.windows) {
      windowById.set(win.id, { session, win });
      const byId = new Map(win.panes.map((pane) => [pane.id, pane]));
      const ordered = paneIdsInOrder(win.layout).flatMap((id) => {
        const pane = byId.get(id);
        byId.delete(id);
        return pane ? [pane] : [];
      });
      ordered.push(...byId.values());
      panesByWindow.set(win.id, ordered);
      ordered.forEach((pane, index) => paneById.set(pane.id, { session, win, pane, index }));
    }
  // A cleaned-up workspace's window, if it's still there, is the user's.
  const wsByWindow = new Map<string, Workspace>();
  for (const ws of workspaces)
    if (ws.window_id && ws.phase !== 'cleaned_up' && windowById.has(ws.window_id)) wsByWindow.set(ws.window_id, ws);

  const live = (ws: Workspace) => ws.phase !== 'cleaned_up';
  const wsWindow = (ws: Workspace) => (ws.window_id && live(ws) ? windowById.get(ws.window_id) : undefined);
  const taskEpic = (task: Task) => (task.epic != null ? epicById.get(task.epic) : undefined);
  /** The task or epic it sits under, if the store knows it. */
  const wsOwner = (ws: Workspace): Place | null => {
    const owner = ws.owner;
    if (owner && 'task' in owner && taskById.has(owner.task)) return { kind: 'task', id: owner.task };
    if (owner && 'epic' in owner && epicById.has(owner.epic)) return { kind: 'epic', id: owner.epic };
    return null;
  };
  // Children by the same resolved owners `above` uses, so slices that arrive apart never disagree.
  const group = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const members = map.get(key);
    if (members) members.push(value);
    else map.set(key, [value]);
  };
  const tasksByEpic = new Map<number, Task[]>();
  for (const task of [...tasks].sort((a, b) => a.id - b.id)) if (taskEpic(task)) group(tasksByEpic, task.epic!, task);
  const liveWsByOwner = new Map<string, Workspace[]>();
  for (const ws of [...workspaces].sort((a, b) => a.id - b.id)) {
    const owner = wsOwner(ws);
    if (owner && live(ws)) group(liveWsByOwner, `${owner.kind}:${owner.id}`, ws);
  }

  const epicStep = (epic: EpicView): Step => ({
    place: { kind: 'epic', id: epic.id },
    label: `E${epic.id}`,
    title: epic.title,
    mono: false,
    route: epicPath(epic.id),
  });
  const taskStep = (task: Task): Step => ({
    place: { kind: 'task', id: task.id },
    label: taskRef(task.id),
    title: task.title,
    mono: false,
    route: taskPath(task.id),
    state: taskGroup(task),
  });
  const wsStep = (ws: Workspace): Step => {
    const at = wsWindow(ws);
    const windowName = at && `${at.session.name}:${at.win.name}`;
    const named = !!ws.title.trim();
    return {
      place: { kind: 'workspace', id: ws.id },
      label: `W${ws.id}`,
      title: named ? ws.title : windowName || ws.branch || ws.repo_name || 'Workspace',
      windowName,
      mono: !named && !!(windowName || ws.branch || ws.repo_name),
      route: at ? windowRoute(at.session, at.win) : workspacePath(ws.id),
    };
  };
  const sessionStep = (session: SessionSnapshot): Step => {
    // Its active plain window, else its first; task windows sit under their tasks.
    const active = session.windows[session.active_window];
    const win = active && !wsByWindow.has(active.id) ? active : session.windows.find((w) => !wsByWindow.has(w.id));
    return {
      place: { kind: 'session', id: session.id },
      label: session.name,
      title: '',
      mono: true,
      route: win ? windowRoute(session, win) : sessionPath(session),
    };
  };
  const windowStep = ({ session, win }: WindowAt): Step => ({
    place: { kind: 'window', id: win.id },
    label: `:${win.name}`,
    title: session.name,
    mono: true,
    route: windowRoute(session, win),
  });
  const paneStep = ({ session, win, pane, index }: PaneAt): Step => {
    const title = pane.title || (pane.cwd ? basename(pane.cwd) : '');
    return {
      place: { kind: 'pane', id: pane.id },
      label: `:${win.name}.${index}`,
      title: title === session.name || title === win.name ? '' : title,
      mono: true,
      route: windowRoute(session, win),
      agent: agentPanes.has(pane.id),
    };
  };
  const panesOf = (at: WindowAt) =>
    (panesByWindow.get(at.win.id) ?? []).map((pane, index) => paneStep({ ...at, pane, index }));

  function step(place: Place): Step | null {
    switch (place.kind) {
      case 'epic': {
        const epic = epicById.get(place.id);
        return epic ? epicStep(epic) : null;
      }
      case 'task': {
        const task = taskById.get(place.id);
        return task ? taskStep(task) : null;
      }
      case 'workspace': {
        const ws = wsById.get(place.id);
        return ws ? wsStep(ws) : null;
      }
      case 'session': {
        const session = sessionById.get(place.id);
        return session ? sessionStep(session) : null;
      }
      case 'window': {
        const ws = wsByWindow.get(place.id);
        if (ws) return wsStep(ws);
        const at = windowById.get(place.id);
        return at ? windowStep(at) : null;
      }
      case 'pane': {
        const at = paneById.get(place.id);
        return at ? paneStep(at) : null;
      }
    }
  }

  /** The place above, or null for a first step (or one that's gone). */
  function above(place: Place): Place | null {
    switch (place.kind) {
      case 'epic':
      case 'session':
        return null;
      case 'task': {
        const task = taskById.get(place.id);
        return task && taskEpic(task) ? { kind: 'epic', id: task.epic! } : null;
      }
      case 'workspace': {
        const ws = wsById.get(place.id);
        return ws ? wsOwner(ws) : null;
      }
      case 'window': {
        const ws = wsByWindow.get(place.id);
        if (ws) return above({ kind: 'workspace', id: ws.id });
        const at = windowById.get(place.id);
        return at ? { kind: 'session', id: at.session.id } : null;
      }
      case 'pane': {
        const at = paneById.get(place.id);
        if (!at) return null;
        const ws = wsByWindow.get(at.win.id);
        return ws ? { kind: 'workspace', id: ws.id } : { kind: 'window', id: at.win.id };
      }
    }
  }

  function path(place: Place): Step[] {
    const steps: Step[] = [];
    for (let at: Place | null = place; at; at = above(at)) {
      const found = step(at);
      if (!found) break;
      steps.unshift(found);
    }
    return steps;
  }

  function plainWindows(sessionId: string): Step[] {
    const session = sessionById.get(sessionId);
    return session
      ? session.windows.filter((win) => !wsByWindow.has(win.id)).map((win) => windowStep({ session, win }))
      : [];
  }

  function children(place: Place): Step[] {
    switch (place.kind) {
      case 'epic':
        return [
          ...(tasksByEpic.get(place.id) ?? []).map(taskStep),
          ...(liveWsByOwner.get(`epic:${place.id}`) ?? []).map(wsStep),
        ];
      case 'task':
        return (liveWsByOwner.get(`task:${place.id}`) ?? []).map(wsStep);
      case 'workspace': {
        const ws = wsById.get(place.id);
        const at = ws && wsWindow(ws);
        return at ? panesOf(at) : [];
      }
      case 'session':
        return plainWindows(place.id);
      case 'window': {
        const at = windowById.get(place.id);
        return at ? panesOf(at) : [];
      }
      case 'pane':
        return [];
    }
  }

  /** Places of the first step's kind and standing: nothing above them. */
  function firstSteps(kind: PlaceKind): Step[] {
    switch (kind) {
      case 'epic':
        return sortEpics(epics).map(epicStep);
      case 'task':
        return groupTasks(tasks.filter((t) => !taskEpic(t)))
          .flatMap(([, members]) => members)
          .map(taskStep);
      case 'workspace':
        return workspaces
          .filter((ws) => live(ws) && !wsOwner(ws))
          .sort((a, b) => b.created_at - a.created_at || b.id - a.id)
          .map(wsStep);
      case 'session':
        return allSessions.map(sessionStep);
      default:
        return [];
    }
  }

  function siblings(place: Place): Siblings {
    const own = step(place);
    if (!own) return { steps: [], all: null };
    const up = above(own.place);
    const page = PAGE_OF[own.place.kind]!;
    const steps = up ? children(up) : firstSteps(own.place.kind);
    // A cleaned-up workspace isn't listed, but is where you are.
    if (!steps.some((s) => samePlace(s.place, own.place))) {
      if (up) steps.push(own);
      else steps.unshift(own);
    }
    return { steps, all: up ? null : { page, route: pageRoute(page) } };
  }

  function parent(place: Place): Parent | null {
    const own = step(place);
    if (!own) return null;
    const up = above(own.place);
    const upStep = up && step(up);
    if (upStep) return { step: upStep };
    const page = PAGE_OF[own.place.kind]!;
    return { page, selected: own.place, route: pageRoute(page, own) };
  }

  return { step, path, siblings, children, parent, plainWindows };
}

export const samePlace = (a: Place, b: Place) => a.kind === b.kind && a.id === b.id;

let cached: { state: LadderState; ladder: Ladder } | null = null;

/** `createLadder`, kept while the slices are the same, so the location bar, Go to, and Recent share one. */
export function ladderOf(state: LadderState): Ladder {
  const last = cached?.state;
  if (
    cached &&
    last &&
    last.epics === state.epics &&
    last.tasks === state.tasks &&
    last.workspaces === state.workspaces &&
    last.allSessions === state.allSessions &&
    last.agentPanes === state.agentPanes
  )
    return cached.ladder;
  const { epics, tasks, workspaces, allSessions, agentPanes } = state;
  const ladder = createLadder(state);
  cached = { state: { epics, tasks, workspaces, allSessions, agentPanes }, ladder };
  return ladder;
}
