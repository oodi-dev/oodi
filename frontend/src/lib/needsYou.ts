import type {
  EpicView,
  PaneSnapshot,
  SessionSnapshot,
  TaskView,
  WindowSnapshot,
  Workspace,
} from '../generated/protocol';
import { paneIdsInOrder } from '../state/layout';
import { cliLabel } from './agents';
import { ownsAgentPane, paneRole, waitsOnUser } from './tasks';
import { ownerEpic } from './workspaces';

interface BlockedPane {
  session: SessionSnapshot;
  window: WindowSnapshot;
  pane: PaneSnapshot;
}

/** The unfiltered page and its badge. Check ownership against every task, including running ones. */
export function needsYouItems(tasks: TaskView[], sessions: SessionSnapshot[]) {
  return needsYouWithRequests(tasks, sessions).items;
}

/** A ready task can still have an agent waiting for an answer. */
export function needsYouWithRequests(tasks: TaskView[], sessions: SessionSnapshot[]) {
  const requesting = new Set<TaskView>();
  const agents: BlockedPane[] = [];
  for (const session of sessions)
    for (const window of session.windows)
      for (const pane of window.panes) {
        if (pane.agent_status.state !== 'blocked') continue;
        const owner = tasks.find((task) => ownsAgentPane(task, pane.id));
        if (owner) requesting.add(owner);
        else agents.push({ session, window, pane });
      }
  const listed = tasks.filter((task) => waitsOnUser(task) || requesting.has(task));
  return { requesting, items: { tasks: listed, agents, count: listed.length + agents.length } };
}

export function paneOwner(pane: PaneSnapshot, ws: Workspace | undefined, epics: EpicView[], tasks: TaskView[]) {
  const task = tasks.find((t) => ownsAgentPane(t, pane.id));
  const planner = epics.find((e) => e.planner_pane === pane.id);
  const epic = planner?.id ?? (ws?.agent?.pane_id === pane.id ? ownerEpic(ws) : null);
  const owner = task ? `T${task.id}` : epic != null ? `E${epic} planner` : ws ? `W${ws.id}` : null;
  const role = task
    ? paneRole(task, ws ?? null, pane.id).role
    : epic != null
      ? 'Planner'
      : pane.id === ws?.shell_pane && pane.id !== ws.agent?.pane_id
        ? 'Shell'
        : 'Agent';
  return { owner, epic, role, title: task?.title ?? planner?.title ?? ws?.title };
}

/** The planner can run in a split beside the workspace shell. */
export function blockedAgentRows(
  agents: BlockedPane[],
  workspaces: Workspace[],
  epics: EpicView[],
  names: Map<string, string>,
  filter: string,
) {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return agents.flatMap(({ session, window, pane }) => {
    const ws = workspaces.find((w) => w.phase !== 'cleaned_up' && w.window_id === window.id);
    const { owner, epic, title } = paneOwner(pane, ws, epics, []);
    const index = paneIdsInOrder(window.layout).indexOf(pane.id);
    const location = `${session.name}:${window.name}.${index}`;
    const { agent, message } = pane.agent_status;
    const context = [agent && cliLabel(agent), pane.owner && names.get(pane.owner)].filter(Boolean).join(' · ');
    const text = [owner, title, location, context, message, ws?.repo_name, ws?.branch].join('\n').toLowerCase();
    const matches = words.every((word) => {
      if (/^t\d+$/.test(word)) return false;
      if (/^e\d+$/.test(word)) return epic === Number(word.slice(1));
      if (/^w\d+$/.test(word)) return ws?.id === Number(word.slice(1));
      return text.includes(word);
    });
    return matches
      ? [
          {
            session,
            window,
            index,
            pane,
            owner,
            epic,
            title,
            location,
            context,
            question: message?.trim() || 'Waiting for input',
          },
        ]
      : [];
  });
}

/** What Needs you shows with the filter `E<id>`, counted for each epic: its tasks and its planner's request. */
export function needsYouByEpic(
  tasks: TaskView[],
  sessions: SessionSnapshot[],
  workspaces: Workspace[],
  epics: EpicView[],
): Map<number, number> {
  const items = needsYouItems(tasks, sessions);
  const counts = new Map<number, number>();
  for (const { epic } of [...items.tasks, ...blockedAgentRows(items.agents, workspaces, epics, new Map(), '')])
    if (epic != null) counts.set(epic, (counts.get(epic) ?? 0) + 1);
  return counts;
}
