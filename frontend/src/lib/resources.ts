import { paneIdsInOrder } from '../state/layout';
import type { PaneState, SessionState } from '../state/types';
import type { ListeningPort, ProcessInfo, ProcessSnapshot } from '../protocol/process-messages';
import { cliLabel } from './agents';
import { smartCase } from './smartCase';

/** The Resources page's tree: sessions, windows, panes and what runs in them. */

export interface Usage {
  cpu: number;
  memory: number;
  diskRead: number;
  diskWrite: number;
  processes: number;
  ports: number;
}

export const UNCOUNTED = "Git Bash and WSL programs aren't the shell's Windows children, so they aren't counted";

const emptyUsage = (): Usage => ({ cpu: 0, memory: 0, diskRead: 0, diskWrite: 0, processes: 0, ports: 0 });

function addUsage(total: Usage, usage: Usage) {
  total.cpu += usage.cpu;
  total.memory += usage.memory;
  total.diskRead += usage.diskRead;
  total.diskWrite += usage.diskWrite;
  total.processes += usage.processes;
  total.ports += usage.ports;
}

const processUsage = (process: ProcessInfo): Usage => ({
  cpu: process.cpu,
  memory: process.memory,
  diskRead: process.disk_read,
  diskWrite: process.disk_write,
  processes: 1,
  ports: 0,
});

const socketAddress = (address: string, port: number) => `${address.includes(':') ? `[${address}]` : address}:${port}`;

export type ResourceKind = 'session' | 'window' | 'pane' | 'process' | 'idle' | 'outside';

export interface ResourcePort {
  protocol: string;
  port: number;
  /** One per address family or interface. */
  addresses: string[];
  /** The processes that share it. */
  names: string[];
}

export interface ResourceNode {
  key: string;
  kind: ResourceKind;
  label: string;
  /** The only window or pane in it, which has no row of its own. */
  detail?: string;
  agent?: PaneState['agent_status'];
  cwd?: string;
  usage: Usage;
  ports: ResourcePort[];
  /** The panes it sums. */
  panes: string[];
  /** Why the numbers are low: some or all of its programs can't be counted. */
  uncounted?: 'partial' | 'not counted';
  /** A process row's own, or the shell that a pane's row stands for. */
  process?: ProcessInfo;
  /** What `process` listens on. */
  ownPorts: ResourcePort[];
  /** Where Go to leads. */
  target?: { session: string; window?: string; pane?: string };
  children: ResourceNode[];
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const EMPTY = { ownPorts: [], children: [] };

/** A reused PID is another process. */
export const processKey = (process: ProcessInfo) => `process:${process.pid}:${process.start_time}`;

/** What each process listens on. A port on IPv4 and IPv6 is one. */
function portsByPid(sockets: ListeningPort[], names: Map<number, string>): Map<number, ResourcePort[]> {
  const byPid = new Map<number, ResourcePort[]>();
  for (const socket of sockets) {
    const ports = byPid.get(socket.pid) ?? [];
    byPid.set(socket.pid, ports);
    const address = socketAddress(socket.local_address, socket.local_port);
    const same = ports.find((port) => port.port === socket.local_port && port.protocol === socket.protocol);
    if (!same) {
      const name = names.get(socket.pid);
      ports.push({
        protocol: socket.protocol,
        port: socket.local_port,
        addresses: [address],
        names: name ? [name] : [],
      });
    } else if (!same.addresses.includes(address)) same.addresses.push(address);
  }
  return byPid;
}

const portId = (port: ResourcePort) => `${port.protocol} ${port.port} ${port.addresses.join()}`;

/** Forked workers share a socket, so it counts once. */
function mergePorts(lists: ResourcePort[][]): ResourcePort[] {
  const merged = new Map<string, ResourcePort>();
  for (const port of lists.flat()) {
    const id = portId(port);
    const same = merged.get(id);
    merged.set(id, same ? { ...same, names: [...new Set([...same.names, ...port.names])].sort() } : port);
  }
  return [...merged.values()].sort((a, b) => a.port - b.port || portId(a).localeCompare(portId(b)));
}

/** What a pane runs: its shell, and the rest as a tree below it. */
function paneProcesses(processes: ProcessInfo[], ports: Map<number, ResourcePort[]>, target: ResourceNode['target']) {
  const pids = new Set(processes.map((process) => process.pid));
  const below = new Map<number | null, ProcessInfo[]>();
  for (const process of processes) {
    const parent =
      process.parent_pid !== null && process.parent_pid !== process.pid && pids.has(process.parent_pid)
        ? process.parent_pid
        : null;
    below.set(parent, [...(below.get(parent) ?? []), process]);
  }
  // Orphans stay in the shell's session. The shell was there first.
  const started = (process: ProcessInfo) => process.start_time || Infinity;
  const roots = (below.get(null) ?? []).sort((a, b) => started(a) - started(b) || a.pid - b.pid);
  const seen = new Set<number>();
  const shell = roots.shift();
  if (shell) seen.add(shell.pid);
  const nodes = (list: ProcessInfo[]): ResourceNode[] =>
    list.flatMap((process) => {
      if (seen.has(process.pid)) return [];
      seen.add(process.pid);
      const own = ports.get(process.pid) ?? [];
      return [
        {
          key: processKey(process),
          kind: 'process' as const,
          label: process.name || process.command || `PID ${process.pid}`,
          usage: { ...processUsage(process), ports: own.length },
          ports: own,
          ownPorts: own,
          panes: [],
          process,
          target,
          children: nodes(below.get(process.pid) ?? []),
        },
      ];
    });
  const children = nodes([...(shell ? (below.get(shell.pid) ?? []) : []), ...roots]);
  // Reused PIDs can make a loop of parents, which has no root.
  for (const process of processes) children.push(...nodes([process]));
  return { shell, children };
}

/** A pane's title without what the shell adds, else its agent's name. */
function paneTitle(pane: PaneState, agent: boolean): string | null {
  const name = agent ? pane.agent_status.agent : null;
  if (name && (!pane.title || pane.title.includes('task run-agent'))) return cliLabel(name);
  return pane.title?.replace(/ - (fish|bash|zsh|sh)$/, '') || null;
}

export interface Resources {
  sessions: ResourceNode[];
  /** What the server counts outside panes, and what runs in a pane that isn't listed yet or any more. */
  outside: ResourceNode;
  /** What all panes use. */
  panes: Usage;
}

export function buildResources(
  sessions: SessionState[],
  snapshot: Pick<ProcessSnapshot, 'processes' | 'ports' | 'uncounted_panes' | 'outside'>,
  agentPanes: ReadonlySet<string>,
): Resources {
  const uncounted = new Set(snapshot.uncounted_panes);
  const ports = portsByPid(
    snapshot.ports ?? [],
    new Map(snapshot.processes.map((process) => [process.pid, process.name])),
  );
  const listed = new Set(sessions.flatMap((s) => s.windows.flatMap((w) => w.panes.map((pane) => pane.id))));
  const byPane = new Map<string, ProcessInfo[]>();
  const others: ProcessInfo[] = [];
  for (const process of snapshot.processes) {
    const pane = process.pane_id;
    if (!listed.has(pane)) others.push(process);
    else if (byPane.has(pane)) byPane.get(pane)!.push(process);
    else byPane.set(pane, [process]);
  }
  const sum = (processes: ProcessInfo[]) => {
    const usage = emptyUsage();
    for (const process of processes) addUsage(usage, processUsage(process));
    const own = mergePorts(processes.map((process) => ports.get(process.pid) ?? []));
    usage.ports = own.length;
    return { usage, ports: own };
  };
  const inPanes = (panes: string[]) => panes.flatMap((id) => byPane.get(id) ?? []);

  /** What a row takes over from the only one in it. */
  const only = (node: ResourceNode) => ({
    agent: node.agent,
    cwd: node.cwd,
    process: node.process,
    ownPorts: node.ownPorts,
    uncounted: node.uncounted,
    children: node.children,
  });
  const several = (nodes: ResourceNode[]) => ({
    ...EMPTY,
    uncounted: nodes.some((node) => node.uncounted) ? ('partial' as const) : undefined,
    children: nodes,
  });

  const nodes = sessions.map((session): ResourceNode => {
    const windows = session.windows.map((window): ResourceNode & { title: string | null } => {
      const order = paneIdsInOrder(window.layout);
      const titles = new Map<string, string | null>();
      const panes = window.panes.map((pane, index): ResourceNode => {
        const processes = byPane.get(pane.id) ?? [];
        const target = { session: session.id, window: window.id, pane: pane.id };
        const { shell, children } = paneProcesses(processes, ports, target);
        const agent = agentPanes.has(pane.id);
        const title = paneTitle(pane, agent);
        titles.set(pane.id, title);
        const number = order.indexOf(pane.id);
        return {
          key: `pane:${pane.id}`,
          kind: 'pane',
          label: title ?? `pane ${number < 0 ? index : number}`,
          agent: agent ? pane.agent_status : undefined,
          cwd: pane.cwd ?? undefined,
          ...sum(processes),
          panes: [pane.id],
          uncounted: uncounted.has(pane.id) ? 'not counted' : undefined,
          process: shell,
          ownPorts: (shell && ports.get(shell.pid)) ?? [],
          target,
          children,
        };
      });
      const ids = window.panes.map((pane) => pane.id);
      const title = panes.length === 1 ? (titles.get(ids[0]) ?? null) : null;
      return {
        key: `window:${window.id}`,
        kind: 'window',
        label: window.name,
        detail: title && title !== window.name ? title : undefined,
        ...sum(inPanes(ids)),
        panes: ids,
        target: { session: session.id, window: window.id },
        title,
        ...(panes.length === 1 ? only(panes[0]) : several(panes)),
      };
    });
    const ids = windows.flatMap((window) => window.panes);
    const single = windows.length === 1 ? windows[0] : undefined;
    return {
      key: `session:${session.id}`,
      kind: 'session',
      label: session.name,
      detail: single && [single.label, single.detail].filter(Boolean).join(' · '),
      ...sum(inPanes(ids)),
      panes: ids,
      target: { session: session.id },
      ...(single ? only(single) : several(windows)),
    };
  });
  const outside = sum(others);
  const { disk_read: diskRead, disk_write: diskWrite, ...counted } = snapshot.outside;
  addUsage(outside.usage, { ...counted, diskRead, diskWrite });
  return {
    sessions: nodes,
    outside: {
      ...EMPTY,
      key: 'outside',
      kind: 'outside',
      label: 'Outside panes',
      detail: count(outside.usage.processes, 'process', 'processes'),
      panes: [],
      ...outside,
    },
    panes: sum([...byPane.values()].flat()).usage,
  };
}

export interface Load {
  cpu: number;
  memory: number;
  /** Read and written. */
  disk: number;
}

/** What panes and their processes used at one time. */
export interface LoadSample {
  at: number;
  panes: Map<string, Load>;
  processes: Map<string, Load>;
}

/** Samples kept, about a minute. */
export const HISTORY = 60;
/** The last samples that sorting averages. */
const STEADY = 10;

const loadOf = ({ cpu, memory, diskRead, diskWrite }: Usage): Load => ({ cpu, memory, disk: diskRead + diskWrite });
const sumLoads = (loads: (Load | undefined)[]): Load => {
  const total = { cpu: 0, memory: 0, disk: 0 };
  for (const load of loads) {
    if (!load) continue;
    total.cpu += load.cpu;
    total.memory += load.memory;
    total.disk += load.disk;
  }
  return total;
};

/** The history with a sample added, and null for each second lost while reconnecting. */
export function addLoadSample(
  history: (LoadSample | null)[],
  snapshot: Pick<ProcessSnapshot, 'processes' | 'sampled_at'>,
): (LoadSample | null)[] {
  const sample: LoadSample = { at: snapshot.sampled_at, panes: new Map(), processes: new Map() };
  for (const process of snapshot.processes) {
    const load = loadOf(processUsage(process));
    sample.processes.set(processKey(process), load);
    sample.panes.set(process.pane_id, sumLoads([sample.panes.get(process.pane_id), load]));
  }
  const last = history[history.length - 1];
  // A late sample is no gap.
  const lost = last ? sample.at - last.at - 1 : 0;
  const gap = lost > 1 ? Array<null>(Math.min(lost, HISTORY)).fill(null) : [];
  return [...history, ...gap, sample].slice(-HISTORY);
}

const loadAt = (sample: LoadSample, node: ResourceNode) =>
  node.kind === 'process'
    ? sumLoads([sample.processes.get(node.key)])
    : sumLoads(node.panes.map((pane) => sample.panes.get(pane)));

/** A row's last minute. */
export const loadHistory = (history: (LoadSample | null)[], node: ResourceNode) =>
  history.map((sample) => sample && loadAt(sample, node));

/** The mean of a row's last readings. */
export function steadyLoad(history: (LoadSample | null)[], node: ResourceNode): Load {
  const samples = history.slice(-STEADY).filter((sample) => sample !== null);
  if (!samples.length) return loadOf(node.usage);
  const { cpu, memory, disk } = sumLoads(samples.map((sample) => loadAt(sample, node)));
  return { cpu: cpu / samples.length, memory: memory / samples.length, disk: disk / samples.length };
}

export const RESOURCE_SORTS = ['cpu', 'memory', 'disk', 'name'] as const;
export type ResourceSort = (typeof RESOURCE_SORTS)[number];

const MB = 2 ** 20;
/** Differences too small to move a row. */
const NOISE = { cpu: 1, memory: 4 * MB, disk: 64 * 1024 };
const clearlyMore = (a: number, b: number, noise: number) => a > b * 1.1 + noise;

/**
 * Highest first. Items keep their earlier places until one has clearly more than another above it,
 * so readings that vary a little move nothing. Without earlier places, the order is exact.
 */
export function settleOrder<T>(
  items: T[],
  valueOf: (item: T) => number,
  rankOf: (item: T) => number | undefined,
  noise: number,
  tie: (a: T, b: T) => number,
): T[] {
  const entries = items.map((item) => ({ item, value: valueOf(item), rank: rankOf(item) }));
  const placed = entries.filter(({ rank }) => rank !== undefined).sort((a, b) => a.rank! - b.rank!);
  const added = entries
    .filter(({ rank }) => rank === undefined)
    .sort((a, b) => b.value - a.value || tie(a.item, b.item));
  if (!placed.length) return added.map(({ item }) => item);
  const order: typeof entries = [];
  for (const entry of placed) {
    const at = order.findIndex((above) => clearlyMore(entry.value, above.value, noise));
    order.splice(at < 0 ? order.length : at, 0, entry);
  }
  for (const entry of added) {
    const at = order.findIndex((above) => entry.value > above.value);
    order.splice(at < 0 ? order.length : at, 0, entry);
  }
  return order.map(({ item }) => item);
}

/** Each row's place among its siblings. */
export type Ranks = ReadonlyMap<string, number>;

export function sortNodes(
  nodes: ResourceNode[],
  sort: ResourceSort,
  history: (LoadSample | null)[],
  ranks: Ranks,
): { nodes: ResourceNode[]; ranks: Ranks } {
  const next = new Map<string, number>();
  const byName = (a: ResourceNode, b: ResourceNode) =>
    a.label.localeCompare(b.label, undefined, { numeric: true }) || a.key.localeCompare(b.key);
  const arrange = (siblings: ResourceNode[]): ResourceNode[] => {
    const sorted =
      sort === 'name'
        ? [...siblings].sort(byName)
        : settleOrder(
            siblings,
            (node) => steadyLoad(history, node)[sort],
            (node) => ranks.get(node.key),
            NOISE[sort],
            byName,
          );
    return sorted.map((node, rank) => {
      next.set(node.key, rank);
      return node.children.length ? { ...node, children: arrange(node.children) } : node;
    });
  };
  return { nodes: arrange(nodes), ranks: next };
}

const IDLE = { cpu: 1, memory: 50 * MB };

/** Fewer than this keep their rows. */
const LEAST_IDLE = 3;

/**
 * The sessions that only wait, to fold into one row: under 1% CPU and 50 MB, without ports. They take
 * a while below that to become idle again, and one that `keep` names, which the user looks at, doesn't
 * become it. Nor does one while its ports or programs are unknown.
 */
export function idleSessions(
  sessions: ResourceNode[],
  history: (LoadSample | null)[],
  portsKnown: boolean,
  /** Those folded so far. */
  was: ReadonlySet<string>,
  keep: (node: ResourceNode) => boolean,
): ReadonlySet<string> {
  const idle = sessions.filter((node) => {
    if (node.ports.length || node.uncounted) return false;
    const folded = was.has(node.key);
    if (!folded && (!portsKnown || keep(node))) return false;
    const { cpu, memory } = steadyLoad(history, node);
    const limit = folded || history.length <= 1 ? 1 : 0.8;
    return cpu < IDLE.cpu * limit && memory < IDLE.memory * limit;
  });
  return new Set(idle.length < LEAST_IDLE ? [] : idle.map((node) => node.key));
}

export function foldIdle(sessions: ResourceNode[], idle: ReadonlySet<string>): ResourceNode[] {
  const members = sessions.filter((node) => idle.has(node.key));
  if (!members.length) return sessions;
  const usage = emptyUsage();
  for (const node of members) addUsage(usage, node.usage);
  return [
    ...sessions.filter((node) => !idle.has(node.key)),
    {
      ...EMPTY,
      key: 'idle',
      kind: 'idle',
      label: `${members.length} idle sessions`,
      usage,
      ports: [],
      panes: members.flatMap((node) => node.panes),
      children: members,
    },
  ];
}

export interface Filtered {
  nodes: ResourceNode[];
  /** Rows that match themselves. The others contain one. */
  matches: ReadonlySet<string>;
  /** Rows with a match below them. */
  open: ReadonlySet<string>;
}

/** Rows whose name, command, directory, agent, PID or port matches, below what contains them. */
export function filterNodes(nodes: ResourceNode[], query: string): Filtered {
  const text = query.trim();
  const port = /^:?(\d+)$/.exec(text)?.[1];
  const contains = smartCase(text);
  const matches = new Set<string>();
  const open = new Set<string>();
  const matchesOwn = (node: ResourceNode) => {
    if (port && node.ownPorts.some((own) => String(own.port).startsWith(port))) return true;
    if (text.startsWith(':') && port) return false;
    if (port && String(node.process?.pid) === port) return true;
    const agent = node.agent?.agent;
    return [node.label, node.detail, node.cwd, node.process?.command, agent, agent && cliLabel(agent)].some(
      (value) => !!value && contains(value),
    );
  };
  const visit = (siblings: ResourceNode[]): ResourceNode[] =>
    siblings.flatMap((node) => {
      const own = matchesOwn(node);
      const children = visit(node.children);
      if (own) matches.add(node.key);
      if (!children.length) return own ? [node] : [];
      open.add(node.key);
      return [{ ...node, children }];
    });
  return { nodes: visit(nodes), matches, open };
}

export interface ResourceRow {
  node: ResourceNode;
  depth: number;
  /** The key of the row that contains it. */
  parent: string | null;
}

export function flattenNodes(
  nodes: ResourceNode[],
  isOpen: (node: ResourceNode) => boolean,
  depth = 0,
  parent: string | null = null,
): ResourceRow[] {
  return nodes.flatMap((node) => [
    { node, depth, parent },
    ...(node.children.length && isOpen(node) ? flattenNodes(node.children, isOpen, depth + 1, node.key) : []),
  ]);
}

/** The rows that contain `key`, from the top, ending with it. Empty if there is none. */
export function pathTo(nodes: ResourceNode[], key: string): ResourceNode[] {
  for (const node of nodes) {
    if (node.key === key) return [node];
    const below = pathTo(node.children, key);
    if (below.length) return [node, ...below];
  }
  return [];
}

/** The process rows below a row. */
export const processesIn = (node: ResourceNode): ResourceNode[] =>
  node.children.flatMap((child) => [...(child.kind === 'process' ? [child] : []), ...processesIn(child)]);
