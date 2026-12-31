import { expect, test } from 'bun:test';
import {
  addLoadSample,
  buildResources,
  filterNodes,
  flattenNodes,
  foldIdle,
  HISTORY,
  idleSessions,
  loadHistory,
  pathTo,
  processesIn,
  processKey,
  settleOrder,
  sortNodes,
  type LoadSample,
  type ResourceNode,
} from './src/lib/resources';
import type { ListeningPort, OutsidePanes, ProcessInfo } from './src/protocol/process-messages';
import type { SessionState } from './src/state/types';
import { historyDots, usageSegments } from './src/ui/usageDots';

const MB = 2 ** 20;
const pane = (id: string, title: string | null = null, agent: string | null = null) => ({
  id,
  title,
  cwd: `/work/${id}`,
  agent_status: { agent, state: 'working' },
});
const leaf = (id: string) => ({ type: 'leaf', pane_id: id });
const windowOf = (id: string, panes: ReturnType<typeof pane>[]) => ({
  id,
  name: id,
  panes,
  layout: panes.map((p) => leaf(p.id)).reduce((a, b) => ({ type: 'split', first: a, second: b }) as never),
});
const session = (id: string, ...windows: ReturnType<typeof windowOf>[]) => ({ id, name: id, windows, active_window: 0 });
const sessionsOf = (...sessions: ReturnType<typeof session>[]) => sessions as unknown as SessionState[];

const proc = (pid: number, pane_id: string, over: Partial<ProcessInfo> = {}): ProcessInfo => ({
  pid,
  parent_pid: 1,
  name: `p${pid}`,
  command: `/bin/p${pid} --flag`,
  cpu: 1,
  memory: MB,
  start_time: pid,
  run_time: 1,
  disk_read: 0,
  disk_write: 0,
  pane_id,
  ...over,
});
const socket = (pid: number, local_port: number, over: Partial<ListeningPort> = {}): ListeningPort => ({
  pid,
  protocol: 'TCP',
  local_address: '127.0.0.1',
  local_port,
  ...over,
});
const NONE: OutsidePanes = { cpu: 0, memory: 0, disk_read: 0, disk_write: 0, processes: 0, ports: 0 };
const build = (
  sessions: SessionState[],
  processes: ProcessInfo[],
  ports: ListeningPort[] | null = [],
  uncounted_panes: string[] = [],
  agents: string[] = [],
  outside: Partial<OutsidePanes> = {},
) =>
  buildResources(sessions, { processes, ports, uncounted_panes, outside: { ...NONE, ...outside } }, new Set(agents));
const history = (...samples: ProcessInfo[][]) =>
  samples.reduce<(LoadSample | null)[]>(
    (all, processes, i) => addLoadSample(all, { processes, sampled_at: 100 + i }),
    [],
  );
const labels = (nodes: ResourceNode[]) => nodes.map((node) => node.label);

test('a lone window and pane have no rows of their own', () => {
  const { sessions } = build(
    sessionsOf(session('one', windowOf('main', [pane('p1', 'vim notes - fish')]))),
    [proc(1, 'p1', { parent_pid: null, name: 'fish' }), proc(2, 'p1', { parent_pid: 1, name: 'vim' })],
  );
  expect(sessions[0]).toMatchObject({ label: 'one', detail: 'main · vim notes', cwd: '/work/p1' });
  // The row stands for its shell too.
  expect(sessions[0].process?.name).toBe('fish');
  expect(sessions[0].usage).toMatchObject({ processes: 2, cpu: 2 });
  expect(labels(sessions[0].children)).toEqual(['vim']);
  expect(sessions[0].children[0].target).toEqual({ session: 'one', window: 'main', pane: 'p1' });
});

test('several windows and panes nest, and Go to leads to each', () => {
  const { sessions } = build(
    sessionsOf(
      session(
        'one',
        windowOf('split', [pane('p1', 'left'), pane('p2')]),
        windowOf('lone', [pane('p3', 'lone', 'claude')]),
      ),
    ),
    [proc(1, 'p1'), proc(2, 'p2'), proc(3, 'p3')],
    [],
    ['p2'],
    ['p3'],
  );
  const [split, lone] = sessions[0].children;
  expect(labels([split, lone])).toEqual(['split', 'lone']);
  expect(labels(split.children)).toEqual(['left', 'pane 1']);
  // The title says nothing the window's name doesn't.
  expect(lone.detail).toBeUndefined();
  expect(lone.agent?.agent).toBe('claude');
  expect(sessions[0].target).toEqual({ session: 'one' });
  expect(split.target).toEqual({ session: 'one', window: 'split' });
  expect(split.children[1].target).toEqual({ session: 'one', window: 'split', pane: 'p2' });
  expect([sessions[0], split, split.children[0], split.children[1]].map((node) => node.uncounted)).toEqual([
    'partial',
    'partial',
    undefined,
    'not counted',
  ]);
});

test('what the server counts outside and panes that aren’t listed are outside, so the totals add up', () => {
  const processes = [proc(1, 'p1', { cpu: 5 }), proc(3, 'closed', { cpu: 9 })];
  const { outside, panes } = build(
    sessionsOf(session('one', windowOf('main', [pane('p1')]))),
    processes,
    [socket(3, 631)],
    [],
    [],
    { cpu: 7, memory: 2 * MB, disk_write: 5, processes: 4, ports: 2 },
  );
  expect(outside).toMatchObject({
    detail: '5 processes',
    usage: { cpu: 16, memory: 3 * MB, diskRead: 0, diskWrite: 5, processes: 5, ports: 3 },
  });
  expect(outside.target).toBeUndefined();
  expect(panes.cpu + outside.usage.cpu).toBe(21);
});

test('orphans show beside the shell’s children, and loops of parents end', () => {
  const one = sessionsOf(session('one', windowOf('main', [pane('p1')])));
  const { sessions } = build(one, [
    proc(9, 'p1', { parent_pid: 1, start_time: 50, name: 'orphan' }),
    proc(20, 'p1', { parent_pid: 1, start_time: 10, name: 'fish' }),
    proc(21, 'p1', { parent_pid: 20, name: 'cargo' }),
    proc(22, 'p1', { parent_pid: 21, name: 'rustc' }),
  ]);
  expect(sessions[0].process?.name).toBe('fish');
  expect(labels(sessions[0].children).sort()).toEqual(['cargo', 'orphan']);
  expect(labels(processesIn(sessions[0])).sort()).toEqual(['cargo', 'orphan', 'rustc']);
  const loop = build(one, [
    proc(30, 'p1', { parent_pid: 1, name: 'fish' }),
    proc(31, 'p1', { parent_pid: 32 }),
    proc(32, 'p1', { parent_pid: 31 }),
  ]);
  expect(labels(processesIn(loop.sessions[0]))).toEqual(['p31', 'p32']);
});

test('a port counts once on two addresses and for the workers that share it', () => {
  const { sessions } = build(
    sessionsOf(session('one', windowOf('main', [pane('p1')]))),
    [proc(1, 'p1'), proc(2, 'p1', { parent_pid: 1 }), proc(3, 'p1', { parent_pid: 1 })],
    [
      socket(2, 5174),
      socket(2, 5174, { local_address: '::1' }),
      socket(3, 5174),
      socket(3, 5174, { local_address: '::1' }),
      socket(3, 8080, { local_address: '0.0.0.0' }),
    ],
  );
  expect(sessions[0].ports).toEqual([
    { protocol: 'TCP', port: 5174, addresses: ['127.0.0.1:5174', '[::1]:5174'], names: ['p2', 'p3'] },
    { protocol: 'TCP', port: 8080, addresses: ['0.0.0.0:8080'], names: ['p3'] },
  ]);
});

test('a reused PID is another row with its own history', () => {
  const one = sessionsOf(session('one', windowOf('main', [pane('p1')])));
  const shell = proc(1, 'p1', { parent_pid: null });
  const before = [shell, proc(2, 'p1', { start_time: 5, cpu: 80 })];
  const after = [shell, proc(2, 'p1', { start_time: 6, cpu: 3 })];
  const [was] = processesIn(build(one, before).sessions[0]);
  const [now] = processesIn(build(one, after).sessions[0]);
  expect(now.key).not.toBe(was.key);
  expect(loadHistory(history(before, after), now).map((load) => load?.cpu)).toEqual([0, 3]);
});

test('the history keeps a minute, with a gap where samples were lost', () => {
  let samples: (LoadSample | null)[] = [];
  const add = (sampled_at: number) => (samples = addLoadSample(samples, { processes: [], sampled_at }));
  add(100);
  add(101);
  // A second late is no gap.
  add(103);
  expect(samples.map((sample) => sample?.at ?? null)).toEqual([100, 101, 103]);
  add(107);
  expect(samples.map((sample) => sample?.at ?? null)).toEqual([100, 101, 103, null, null, null, 107]);
  add(100_000);
  expect(samples).toHaveLength(HISTORY);
  expect(samples.filter(Boolean)).toHaveLength(1);
});

test('rows trade places only for clear differences', () => {
  const settle = (values: Record<string, number>, was: string[]) =>
    settleOrder(
      Object.keys(values),
      (key) => values[key],
      (key) => (was.includes(key) ? was.indexOf(key) : undefined),
      1,
      (a, b) => a.localeCompare(b),
    );
  expect(settle({ a: 1, b: 9, c: 5 }, [])).toEqual(['b', 'c', 'a']);
  expect(settle({ a: 10, b: 10.5 }, ['a', 'b'])).toEqual(['a', 'b']);
  expect(settle({ a: 10, b: 20 }, ['a', 'b'])).toEqual(['b', 'a']);
  // One that is new goes where it belongs.
  expect(settle({ a: 10, b: 5, c: 7 }, ['a', 'b'])).toEqual(['a', 'c', 'b']);
});

test('sorting averages the last readings, by CPU, memory, disk or name', () => {
  const sessions = sessionsOf(
    session('b10', windowOf('main', [pane('p1')])),
    session('b9', windowOf('main', [pane('p2')])),
  );
  const processes = [
    proc(1, 'p1', { cpu: 50, memory: MB, disk_read: 0 }),
    proc(2, 'p2', { cpu: 2, memory: 90 * MB, disk_write: 5 * MB }),
  ];
  const nodes = build(sessions, processes).sessions;
  const order = (sort: 'cpu' | 'memory' | 'disk' | 'name') =>
    labels(sortNodes(nodes, sort, history(processes), new Map()).nodes);
  expect(order('cpu')).toEqual(['b10', 'b9']);
  expect(order('memory')).toEqual(['b9', 'b10']);
  expect(order('disk')).toEqual(['b9', 'b10']);
  expect(order('name')).toEqual(['b9', 'b10']);
  // One reading at zero doesn't move it.
  const calm = [proc(1, 'p1', { cpu: 0 }), processes[1]];
  const first = sortNodes(nodes, 'cpu', history(processes), new Map());
  expect(labels(sortNodes(nodes, 'cpu', history(processes, processes, calm), first.ranks).nodes)).toEqual([
    'b10',
    'b9',
  ]);
});

test('quiet sessions fold into one row, and come back only when clearly busy', () => {
  const names = ['a', 'b', 'c', 'busy'];
  const sessions = sessionsOf(...names.map((name) => session(name, windowOf('main', [pane(name)]))));
  const at = (cpu: number) => names.map((name, i) => proc(i + 1, name, { cpu: name === 'busy' ? 90 : cpu }));
  const nodes = build(sessions, at(0)).sessions;
  const none = () => false;
  const idle = idleSessions(nodes, history(at(0)), true, new Set(), none);
  expect([...idle]).toEqual(['session:a', 'session:b', 'session:c']);
  const folded = foldIdle(nodes, idle);
  expect(labels(folded)).toEqual(['busy', '3 idle sessions']);
  expect(folded[1].children).toHaveLength(3);
  expect(foldIdle(nodes, new Set())).toBe(nodes);
  // Between the limits, a session stays what it was.
  const between = history(at(0.9), at(0.9));
  expect(idleSessions(nodes, between, true, idle, none).size).toBe(3);
  expect(idleSessions(nodes, between, true, new Set(), none).size).toBe(0);
  expect(idleSessions(nodes, history(at(5), at(5)), true, idle, none).size).toBe(0);
  // A port is worth showing, and two are too few to fold.
  const serving = build(sessions, at(0), [socket(1, 3000)]).sessions;
  expect(idleSessions(serving, history(at(0)), true, idle, none).size).toBe(0);
});

test('a session the user looks at stays when others fold', () => {
  const names = ['a', 'b', 'c', 'd'];
  const sessions = sessionsOf(...names.map((name) => session(name, windowOf('main', [pane(name)]))));
  const processes = names.flatMap((name, i) => [
    proc(10 * i + 2, name, { cpu: 0, parent_pid: null }),
    proc(10 * i + 3, name, { cpu: 0, parent_pid: 10 * i + 2 }),
  ]);
  const nodes = build(sessions, processes).sessions;
  const quiet = history(processes, processes);
  for (const key of ['session:a', processKey(processes[1])]) {
    const keep = (node: ResourceNode) => pathTo([node], key).length > 0;
    const two = idleSessions(nodes.slice(0, 2), quiet, true, new Set(), keep);
    const three = idleSessions(nodes.slice(0, 3), quiet, true, two, keep);
    expect(three.size).toBe(0);
    const folded = idleSessions(nodes, quiet, true, three, keep);
    expect([...folded]).toEqual(['session:b', 'session:c', 'session:d']);
  }
  // One already folded stays in its row.
  const all = new Set(nodes.map((node) => node.key));
  expect(idleSessions(nodes, quiet, true, all, () => true)).toEqual(all);
});

test('sessions with unknown ports or programs are not idle', () => {
  const names = ['a', 'b', 'c', 'd'];
  const sessions = sessionsOf(...names.map((name) => session(name, windowOf('main', [pane(name)]))));
  const processes = names.map((name, i) => proc(i + 1, name, { cpu: 0 }));
  const none = () => false;
  const unread = build(sessions, processes, null).sessions;
  expect(idleSessions(unread, history(processes), false, new Set(), none).size).toBe(0);
  // Those that had none before stay folded.
  const before = new Set(['session:a', 'session:b', 'session:c']);
  expect(idleSessions(unread, history(processes, processes), false, before, none)).toEqual(before);
  const uncounted = build(sessions, processes, [], ['a']).sessions;
  const all = new Set(uncounted.map((node) => node.key));
  for (const was of [new Set<string>(), all])
    expect([...idleSessions(uncounted, history(processes), true, was, none)]).toEqual([
      'session:b',
      'session:c',
      'session:d',
    ]);
});

test('the filter keeps what contains a match', () => {
  const { sessions } = build(
    sessionsOf(
      session('one', windowOf('w1', [pane('p1', 'left'), pane('p2', null, 'claude')]), windowOf('w2', [pane('p3')])),
      session('two', windowOf('main', [pane('p4')])),
    ),
    [
      proc(1, 'p1', { parent_pid: null, name: 'fish' }),
      proc(12, 'p1', { parent_pid: 1, name: 'vite', command: 'node vite.js --port 5174' }),
      proc(4, 'p4', { parent_pid: null, name: 'zsh' }),
      proc(5174, 'p4', { parent_pid: 4, name: 'other' }),
    ],
    [socket(12, 5174)],
    [],
    ['p2'],
  );
  const matches = (query: string) => {
    const { nodes, matches } = filterNodes(sessions, query);
    return flattenNodes(nodes, () => true)
      .filter(({ node }) => matches.has(node.key))
      .map(({ node }) => node.label);
  };
  const { nodes, open } = filterNodes(sessions, 'vite');
  expect(flattenNodes(nodes, (node) => open.has(node.key)).map(({ node }) => node.label)).toEqual([
    'one',
    'w1',
    'left',
    'vite',
  ]);
  expect(matches(':5174')).toEqual(['vite']);
  // A number is a port, a PID, or text.
  expect(matches('5174')).toEqual(['vite', 'other']);
  expect(matches('Claude Code')).toEqual(['Claude Code']);
  expect(matches('/work/p4')).toEqual(['two']);
  expect(matches('nothing')).toEqual([]);
});

test('the way to a row starts at the top', () => {
  const { sessions } = build(
    sessionsOf(session('one', windowOf('w1', [pane('p1'), pane('p2')]))),
    [proc(1, 'p1'), proc(2, 'p1', { parent_pid: 1, start_time: 3 })],
  );
  expect(pathTo(sessions, 'process:2:3').map((node) => node.key)).toEqual(['session:one', 'pane:p1', 'process:2:3']);
  expect(pathTo(sessions, 'process:2:4')).toEqual([]);
});

test('a usage bar gives every part in use a column, with one between them', () => {
  expect(usageSegments([50, 25, 0], 100, 101)).toEqual({ parts: [[0, 50], [51, 75], null], free: [76, 101] });
  // Tiny parts still show.
  expect(usageSegments([0.1, 0.1, 0.1], 100, 100)).toEqual({ parts: [[0, 1], [2, 3], [4, 5]], free: [6, 100] });
  expect(usageSegments([0.01, 0, 50], 100, 100).parts[0]).toBeNull();
  // Shared memory can add up to more than there is.
  const { parts, free } = usageSegments([80, 1, 80], 100, 100);
  expect(free).toBeNull();
  expect(parts[2]?.[1]).toBe(100);
  expect(usageSegments([0, 0], 0, 10)).toEqual({ parts: [null, null], free: [0, 10] });
});

test('a history plot has a line over its area, the newest reading at the right', () => {
  const dots = historyDots([100, null, 50], 4, 10);
  expect(dots.lit.map(([x]) => x)).toEqual([1, 3]);
  expect(dots.lit[0][1]).toBeLessThan(dots.lit[1][1]);
  expect(dots.lit.length + dots.half.length + dots.unlit.length).toBe(4 * 12);
  // Readings below the floor stay low.
  expect(historyDots([1], 1, 100).lit).toEqual([[0, 11]]);
});
