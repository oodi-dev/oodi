import { expect, test } from 'bun:test';
import { applyProcessFrame } from './src/lib/processSnapshot';
import type { ProcessDelta, ProcessSnapshotMessage } from './src/protocol/process-messages';

const stats = {
  seq: 1,
  sampled_at: 100,
  uncounted_panes: [],
  cpu_count: 2,
  outside: { cpu: 1, memory: 10, disk_read: 0, disk_write: 0, processes: 3, ports: 1 },
  mem_total: 100,
};
const row = {
  pid: 2,
  parent_pid: 1,
  start_time: 90,
  command: 'sh -l',
  name: 'sh',
  cpu: 5,
  memory: 100,
  disk_read: 3,
  disk_write: 0,
  pane_id: 'pane',
};
const port = {
  pid: 2,
  protocol: 'TCP',
  local_address: '::1',
  local_port: 80,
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
    changed: [{ pid: 2, cpu: 0, disk_read: 0, parent_pid: null, pane_id: 'other' }],
    outside: { ...stats.outside, memory: 42 },
    uncounted_panes: ['pane'],
  });
  expect(next.processes).toEqual([
    { ...added, run_time: 1 },
    { ...row, cpu: 0, disk_read: 0, parent_pid: null, pane_id: 'other', run_time: 12 },
  ]);
  expect(next.ports).toBe(previous.ports);
  expect(next.outside.memory).toBe(42);
  expect(next.uncounted_panes).toEqual(['pane']);
  expect(previous.processes[0]).toEqual({ ...row, run_time: 10 });
});

test('PID reuse replaces the entire process', () => {
  const previous = applyProcessFrame(null, first);
  const replacement = { ...row, start_time: 101, name: 'new', command: 'new', parent_pid: null };
  const next = applyProcessFrame(previous, {
    ...delta,
    added: [replacement],
    ports: { removed: [1], added: [], error: null },
  });
  expect(next.processes[0]).toEqual({ ...replacement, run_time: 1 });
  expect(next.processes[1].run_time).toBe(12);
  expect(next.ports).toEqual([port]);
});

test('deltas preserve socket order across changes, failures, and recovery', () => {
  const previous = applyProcessFrame(null, first);
  const changed = { ...port, pid: 4 };
  const last = { ...port, local_port: 8004 };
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
