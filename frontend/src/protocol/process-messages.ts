export type { ListeningPort, OutsidePanes } from '../generated/protocol';
import type { ListeningPort, OutsidePanes } from '../generated/protocol';

/** A process in a pane. */
export interface ProcessSample {
  pid: number;
  parent_pid: number | null;
  name: string;
  command: string;
  cpu: number;
  memory: number;
  start_time: number;
  /** Bytes per second. */
  disk_read: number;
  disk_write: number;
  pane_id: string;
}

export interface ProcessInfo extends ProcessSample {
  run_time: number;
}

interface SampleStats {
  seq: number;
  sampled_at: number;
  /** Panes whose programs can't be attributed to them. */
  uncounted_panes: string[];
  outside: OutsidePanes;
  cpu_count: number;
  mem_total: number;
}

export interface ProcessSnapshotMessage extends SampleStats {
  type: 'snapshot';
  processes: ProcessSample[];
  ports: ListeningPort[] | null;
  ports_error: string | null;
}

export interface ProcessSnapshot extends ProcessSnapshotMessage {
  processes: ProcessInfo[];
}

export interface ProcessDelta extends SampleStats {
  type: 'delta';
  removed: number[];
  /** Full rows, including replacements for reused PIDs. */
  added: ProcessSample[];
  changed: (Pick<ProcessSample, 'pid'> & Partial<Omit<ProcessSample, 'pid' | 'start_time'>>)[];
  ports?: {
    removed: number[];
    added: [number, ListeningPort][];
    error: string | null;
  };
}

export interface ProcessKillResult {
  type: 'kill_result';
  pid: number;
  success: boolean;
  message: string;
}

export interface ProcessErrorMessage {
  type: 'error';
  message: string;
}

export type ProcessServerMessage = ProcessSnapshotMessage | ProcessDelta | ProcessKillResult | ProcessErrorMessage;

export type ProcessSignal = 'term' | 'kill';

export interface ProcessKillRequest {
  type: 'kill';
  pid: number;
  start_time: number;
  signal: ProcessSignal;
}
