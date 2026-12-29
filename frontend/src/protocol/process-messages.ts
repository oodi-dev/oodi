export type { PortInfo } from '../generated/protocol';
import type { PortInfo } from '../generated/protocol';

export interface ProcessSample {
  pid: number;
  parent_pid: number | null;
  name: string;
  command: string;
  /** File name of the executable, as the OS reports it. */
  binary: string | null;
  cpu: number;
  memory: number;
  virtual_memory: number;
  status: string;
  user: string | null;
  start_time: number;
  /** Bytes per second. */
  disk_read: number;
  disk_write: number;
  pane_id: string | null;
}

export interface ProcessInfo extends ProcessSample {
  run_time: number;
}

interface SampleStats {
  seq: number;
  sampled_at: number;
  /** Panes whose programs can't be attributed to them. */
  uncounted_panes: string[];
  cpu_count: number;
  mem_used: number;
  mem_total: number;
  load_average: [number, number, number];
}

export interface ProcessSnapshotMessage extends SampleStats {
  type: 'snapshot';
  processes: ProcessSample[];
  ports: PortInfo[] | null;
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
    added: [number, PortInfo][];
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
