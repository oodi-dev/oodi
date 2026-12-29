import type {
  ProcessDelta,
  ProcessSample,
  ProcessSnapshot,
  ProcessSnapshotMessage,
} from '../protocol/process-messages';

function applyPorts(previous: ProcessSnapshot, delta: ProcessDelta['ports']) {
  if (!delta) return { ports: previous.ports, ports_error: previous.ports_error };
  if (delta.error !== null) return { ports: null, ports_error: delta.error };
  const ports = [...(previous.ports ?? [])];
  // Remove in reverse baseline order, then insert in final order.
  for (const index of [...delta.removed].reverse()) {
    if (!ports[index]) throw new Error('Unknown port');
    ports.splice(index, 1);
  }
  for (const [index, port] of delta.added) {
    if (index < 0 || index > ports.length) throw new Error('Invalid port position');
    ports.splice(index, 0, port);
  }
  return { ports, ports_error: null };
}

export function applyProcessFrame(
  previous: ProcessSnapshot | null,
  message: ProcessSnapshotMessage | ProcessDelta,
): ProcessSnapshot {
  const elapsed = (p: ProcessSample) => ({ ...p, run_time: Math.max(0, message.sampled_at - p.start_time) });
  if (message.type === 'snapshot') return { ...message, processes: message.processes.map(elapsed) };
  if (!previous || message.seq !== previous.seq + 1) throw new Error('Missing process update');

  const { type, added, changed, removed, ports, ...stats } = message;
  const byPid = new Map<number, ProcessSample>(previous.processes.map((p) => [p.pid, p]));
  for (const pid of removed) {
    if (!byPid.delete(pid)) throw new Error('Unknown process');
  }
  for (const process of added) byPid.set(process.pid, process);
  for (const patch of changed) {
    const process = byPid.get(patch.pid);
    if (!process || process.start_time !== patch.start_time) throw new Error('Unknown process');
    byPid.set(patch.pid, { ...process, ...patch });
  }
  const processes = Array.from(byPid.values(), elapsed);
  if (added.length) processes.sort((a, b) => a.pid - b.pid);
  return { ...stats, type: 'snapshot', processes, ...applyPorts(previous, ports) };
}
