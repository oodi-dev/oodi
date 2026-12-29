import { expect, test } from 'bun:test';
import { applyProcessFrame } from './src/lib/processSnapshot';
import { portKey } from './src/lib/portRows';
import { buildProcessRows } from './src/lib/processTree';
import type { ProcessDelta, ProcessSnapshotMessage } from './src/protocol/process-messages';
import { useProcessStore } from './src/state/processStore';

const stats = {
  seq: 1,
  sampled_at: 100,
  uncounted_panes: [],
  cpu_count: 2,
  mem_used: 10,
  mem_total: 100,
  load_average: [1, 2, 3] as [number, number, number],
};
const row = {
  pid: 2,
  parent_pid: 1,
  start_time: 90,
  command: 'sh -l',
  name: 'sh',
  binary: 'sh',
  cpu: 5,
  memory: 100,
  virtual_memory: 200,
  disk_read: 3,
  disk_write: 0,
  status: 'Run',
  pane_id: 'pane',
  user: 'demo',
};
const port = {
  pid: 2,
  protocol: 'TCP',
  local_address: '::1',
  local_port: 80,
  remote_address: null,
  state: 'LISTEN',
};
const first: ProcessSnapshotMessage = {
  ...stats,
  type: 'snapshot',
  processes: [row, { ...row, pid: 4 }],
  ports: [port, { ...port, local_port: 443 }],
  ports_error: null,
};
const delta: ProcessDelta = {
  ...stats,
  type: 'delta',
  seq: 2,
  sampled_at: 102,
  removed: [],
  added: [],
  changed: [],
};

test('a delta rebuilds the full view, advances elapsed time, and keeps unsampled ports', () => {
  const previous = applyProcessFrame(null, first);
  const added = { ...row, pid: 1, start_time: 101 };
  const next = applyProcessFrame(previous, {
    ...delta,
    removed: [4],
    added: [added],
    changed: [{ pid: 2, cpu: 0, disk_read: 0, parent_pid: null, pane_id: null }],
    mem_used: 42,
    uncounted_panes: ['pane'],
  });
  expect(next.processes).toEqual([
    { ...added, run_time: 1 },
    { ...row, cpu: 0, disk_read: 0, parent_pid: null, pane_id: null, run_time: 12 },
  ]);
  expect(next.ports).toBe(previous.ports);
  expect(next.mem_used).toBe(42);
  expect(next.uncounted_panes).toEqual(['pane']);
  expect(previous.processes[0]).toEqual({ ...row, run_time: 10 });
  expect(buildProcessRows(next.processes, new Set(), 'elapsed', false, '-l').map((r) => r.process.pid)).toEqual([2, 1]);
});

test('PID reuse replaces the entire process and discards the old tree fold', () => {
  const store = useProcessStore.getState();
  const previous = applyProcessFrame(null, first);
  store.setSnapshot(previous);
  store.toggleCollapsed(2);
  store.setFocusedPort(portKey(port), 2);
  store.togglePortExpanded(portKey(port));
  try {
    const replacement = { ...row, start_time: 101, name: 'new', command: 'new', user: null, pane_id: null };
    const next = applyProcessFrame(previous, {
      ...delta,
      added: [replacement],
      ports: { removed: [1], added: [], error: null },
    });
    store.setSnapshot(next);
    expect(useProcessStore.getState().collapsedPids.size).toBe(0);
    expect(useProcessStore.getState().expandedPorts.size).toBe(0);
    expect(useProcessStore.getState().focusedPid).toBeNull();
    expect(useProcessStore.getState().focusedPort).toBeNull();
    expect(next.processes[0]).toEqual({ ...replacement, run_time: 1 });
    expect(next.processes[1].run_time).toBe(12);
    expect(next.ports).toEqual([port]);
  } finally {
    store.reset();
  }
});

for (const gap of ['missing process', 'port error']) {
  test(`port selection and expansion survive a ${gap} only for the same owner`, () => {
    const store = useProcessStore.getState();
    const key = portKey(port);
    const initial = applyProcessFrame(null, first);
    for (const reused of [false, true]) {
      try {
        store.setSnapshot(initial);
        store.toggleViewMode();
        store.toggleFollowFocus();
        store.setFocusedPort(key, row.pid);
        store.togglePortExpanded(key);

        const owner = { ...initial.processes[0], start_time: reused ? 101 : row.start_time };
        const next = { ...initial, seq: 2, processes: [owner] };
        store.setSnapshot(
          gap === 'missing process' ? { ...next, processes: [] } : { ...next, ports: null, ports_error: 'unavailable' },
        );
        store.setSnapshot({ ...next, seq: 3 });
        const state = useProcessStore.getState();
        expect(state.expandedPorts.has(key)).toBe(!reused);
        expect(state.focusedPort).toBe(reused ? null : key);
        expect(state.focusedPid).toBe(reused ? null : row.pid);
      } finally {
        store.reset();
      }
    }
  });
}

test('deltas preserve socket order across state changes, failures, and recovery', () => {
  const previous = applyProcessFrame(null, first);
  const changed = { ...port, state: 'CLOSED' };
  const last = { ...port, pid: null, local_port: 8004 };
  const next = applyProcessFrame(previous, {
    ...delta,
    ports: {
      removed: [0],
      added: [
        [0, changed],
        [2, last],
      ],
      error: null,
    },
  });
  expect(next.ports).toEqual([changed, first.ports![1], last]);
  expect(previous.ports).toEqual(first.ports);
  const failed = applyProcessFrame(next, {
    ...delta,
    seq: 3,
    ports: { removed: [0, 1, 2], added: [], error: 'unavailable' },
  });
  const retained = applyProcessFrame(failed, { ...delta, seq: 4 });
  expect(retained.ports).toBeNull();
  expect(retained.ports_error).toBe('unavailable');
  const recovered = applyProcessFrame(retained, {
    ...delta,
    seq: 5,
    ports: { removed: [], added: [[0, port]], error: null },
  });
  expect(recovered.ports).toEqual([port]);
  expect(recovered.ports_error).toBeNull();
});

test('a missing or mismatched baseline requires a new snapshot', () => {
  const previous = applyProcessFrame(null, first);
  expect(() => applyProcessFrame(null, delta)).toThrow();
  expect(() => applyProcessFrame(previous, { ...delta, seq: 3 })).toThrow();
  expect(() => applyProcessFrame(previous, { ...delta, changed: [{ pid: 99, cpu: 20 }] })).toThrow();
  expect(() => applyProcessFrame(previous, { ...delta, ports: { removed: [2], added: [], error: null } })).toThrow();
  const fresh = { ...first, processes: [], ports: [] };
  expect(applyProcessFrame(previous, fresh)).toEqual(fresh);
});
