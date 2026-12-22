import { describe, expect, test } from 'bun:test';
import type { LadderState } from './src/lib/ladder';
import { taskChips } from './src/lib/taskChips';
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
    expect(chips.none).toBe(false);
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

  test('a task without a workspace says so, unless it finished or released one', () => {
    const draft = task(266, null, 'draft');
    expect(taskChips(state([draft], []), draft, true)).toEqual({ workspaces: [], none: true });
    const canceled = task(267, null, 'canceled');
    expect(taskChips(state([canceled], []), canceled, true).none).toBe(false);
    const released = task(268, null, 'canceled', { released_workspace: 290 });
    expect(taskChips(state([released], []), released, true).none).toBe(false);
  });

  test('a cleaned-up workspace has no chip', () => {
    const done = task(259, 283, 'done');
    const gone = workspace(283, { task: 259 }, 'w-264', 'cleaned_up');
    expect(taskChips(state([done], [gone]), done, true)).toEqual({ workspaces: [], none: false });
  });

  test('a workspace without a window links its page and has no panes', () => {
    const setup = workspace(282, { task: 265 }, null, 'setting_up');
    const t265 = task(265, 282);
    const [{ step, panes }] = taskChips(state([t265], [setup]), t265, true).workspaces;
    expect([step.label, step.windowName, step.route, panes]).toEqual(['W282', undefined, '/workspaces/282', []]);
  });
});
