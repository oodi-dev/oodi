import { describe, expect, test } from 'bun:test';
import type { LadderState } from './src/lib/ladder';
import { paneChipLabel, taskChips, workspaceChipLabel } from './src/lib/taskChips';
import type { Layout, SessionSnapshot, TaskView, Workspace } from './src/generated/protocol';

const task = (id: number, workspace: number | null, phase = 'running', extra: Partial<TaskView> = {}) =>
  ({
    id,
    title: `Task ${id}`,
    epic: 38,
    workspace,
    released_workspace: null,
    phase,
    attention: null,
    readiness: null,
    steps: [],
    check_rounds: [],
    implementer_pane: null,
    planner_pane: null,
    implementer: { cli: 'claude', model: null, effort: null },
    outcome: { type: 'pull_request' },
    ...extra,
  }) as unknown as TaskView;

const workspace = (id: number, owner: Workspace['owner'], window: string | null, phase = 'active') =>
  ({ id, title: `ws ${id}`, owner, session_id: 's-oodi', window_id: window, phase, created_at: id, shell_pane: null }) as unknown as Workspace;

const idle = { state: 'idle', agent: null, source: null, message: null, background: null };
const pane = (id: string, title: string | null, state = 'idle') => ({ id, title, cwd: null, agent_status: { ...idle, state } });
const leaf = (pane_id: string): Layout => ({ type: 'leaf', pane_id });

const state = (tasks: TaskView[], workspaces: Workspace[]): LadderState => ({
  epics: [{ id: 38, title: 'Revamp', state: 'open', closed_at: null } as never],
  tasks,
  workspaces,
  allSessions: [
    {
      id: 's-oodi',
      name: 'oodi',
      active_window: 0,
      owner: null,
      windows: [
        {
          id: 'w-264',
          name: 'task-264',
          active_pane: 0,
          // The review pane is stored last but laid out first.
          panes: [pane('p-impl', 'claude', 'working'), pane('p-shell', 'zsh'), pane('p-review', 'codex', 'blocked')],
          layout: {
            type: 'v_split',
            id: 'a',
            ratio: 0.5,
            left: leaf('p-review'),
            right: { type: 'v_split', id: 'b', ratio: 0.5, left: leaf('p-impl'), right: leaf('p-shell') },
          },
        },
      ],
    } as unknown as SessionSnapshot,
  ],
  agentPanes: new Set(['p-impl', 'p-review']),
});

describe('taskChips', () => {
  const ws = { ...workspace(281, { task: 264 }, 'w-264'), shell_pane: 'p-shell' } as Workspace;
  const t264 = task(264, 281, 'running', { implementer_pane: 'p-impl' });

  test('a task with a workspace has its window chip', () => {
    const chips = taskChips(state([t264], [ws]), t264, false);
    expect(chips.workspaces.map(({ step, panes }) => [step.label, step.windowName, step.title, step.route, panes])).toEqual([
      ['W281', 'oodi:task-264', 'ws 281', '/s/oodi/w/task-264', []],
    ]);
  });

  test("with panes, its window's panes in layout order, named by role, with their agents' states", () => {
    const [{ panes }] = taskChips(state([t264], [ws]), t264, true).workspaces;
    expect(panes.map((p) => [p.index, p.name, p.agent, p.step.place.id])).toEqual([
      [0, 'codex', 'blocked', 'p-review'],
      [1, 'Implementer', 'working', 'p-impl'],
      [2, 'Shell', null, 'p-shell'],
    ]);
  });

  test('names say what each does, with the state and window as they are now', () => {
    const live = state([t264], [ws]);
    const labels = () => {
      // The ladder caches by array, which the store replaces on every change.
      const [{ step, panes }] = taskChips({ ...live, allSessions: [...live.allSessions] }, t264, true).workspaces;
      return [workspaceChipLabel(step), ...panes.map(paneChipLabel)];
    };
    expect(labels()).toEqual([
      'Open workspace W281 — oodi:task-264',
      'Switch to pane 0 — codex (blocked)',
      'Switch to pane 1 — Implementer (working)',
      'Switch to pane 2 — Shell',
    ]);
    const [win] = live.allSessions[0].windows;
    win.name = 'notes';
    win.panes = [pane('p-impl', 'claude', 'done'), pane('p-shell', 'zsh'), pane('p-review', 'second look')] as typeof win.panes;
    expect(labels()).toEqual([
      'Open workspace W281 — oodi:notes',
      'Switch to pane 0 — second look (idle)',
      'Switch to pane 1 — Implementer (done)',
      'Switch to pane 2 — Shell',
    ]);
    const setup = workspace(282, { task: 265 }, null, 'setting_up');
    const [{ step }] = taskChips(state([task(265, 282)], [setup]), task(265, 282), true).workspaces;
    expect(workspaceChipLabel(step)).toBe('Open workspace W282');
  });

  test('a task without a workspace has no chips', () => {
    const draft = task(266, null, 'draft');
    expect(taskChips(state([draft], []), draft, true)).toEqual({ workspaces: [] });
  });

  test('a cleaned-up workspace has no chip', () => {
    const done = task(259, 283, 'done');
    const gone = workspace(283, { task: 259 }, 'w-264', 'cleaned_up');
    expect(taskChips(state([done], [gone]), done, true)).toEqual({ workspaces: [] });
  });

  test('a workspace without a window links its page and has no panes', () => {
    const setup = workspace(282, { task: 265 }, null, 'setting_up');
    const t265 = task(265, 282);
    const [{ step, panes }] = taskChips(state([t265], [setup]), t265, true).workspaces;
    expect([step.label, step.windowName, step.route, panes]).toEqual(['W282', undefined, '/workspaces/282', []]);
  });
});
