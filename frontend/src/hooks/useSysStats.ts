import { useSyncExternalStore } from 'react';
import type { ConnectionState } from '../lib/connectionState';
import { onWake, watchSocket } from '../lib/liveness';
import { addSample, type NetworkSample } from '../lib/sysStats';

export interface SysStats {
  cpu: number[];
  mem_used: number;
  mem_total: number;
  pressure?: 'normal' | 'warning' | 'critical';
  swap_used: number;
  net_rx: number;
  net_tx: number;
  /** The server's home volume; null when unknown or stale. */
  disk: { total: number; available: number } | null;
}

interface Snapshot {
  /** The last frame, kept while disconnected. */
  stats: SysStats | null;
  state: ConnectionState;
  /** `stats` came over the current connection. */
  live: boolean;
  /** About a minute, one per frame, oldest first. */
  network: NetworkSample[];
}

const WS_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/sysstat`;
const RECONNECT_MS = 2000;
/** How long the socket outlives its last reader, so a remount keeps it. */
const LINGER_MS = 1000;

// Shared by every reader, so each frame is one sample and the history outlives
// the nav's remounts.
let snapshot: Snapshot = { stats: null, state: 'connecting', live: false, network: [] };
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;
let lingerTimer: ReturnType<typeof setTimeout> | undefined;

function update(change: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...change };
  for (const listener of [...listeners]) listener();
}

/** Connects, and reconnects until the returned function is called. */
function start(): () => void {
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function connect() {
    timer = null;
    const ws = new WebSocket(WS_URL);
    socket = ws;

    ws.onopen = () => {
      if (socket === ws) update({ state: 'connected' });
    };

    ws.onmessage = (e) => {
      // One given up on can still deliver.
      if (socket !== ws) return;
      try {
        const stats = JSON.parse(e.data) as SysStats;
        update({ stats, live: true, network: addSample(snapshot.network, { rx: stats.net_rx, tx: stats.net_tx }) });
      } catch {}
    };

    const lost = () => {
      if (socket !== ws) return;
      socket = null;
      update({ state: 'reconnecting', live: false });
      timer = setTimeout(connect, RECONNECT_MS);
    };
    ws.onclose = lost;
    // Frames come every second, so no ping is needed.
    watchSocket(ws, null, () => {
      if (socket !== ws) return;
      lost();
      ws.close();
      if (timer) clearTimeout(timer);
      connect();
    });
  }

  connect();
  const offWake = onWake(() => {
    if (!timer) return;
    clearTimeout(timer);
    connect();
  });

  return () => {
    offWake();
    if (timer) clearTimeout(timer);
    const ws = socket;
    socket = null;
    ws?.close();
    update({ state: 'connecting', live: false });
  };
}

function subscribe(listener: () => void): () => void {
  clearTimeout(lingerTimer);
  listeners.add(listener);
  stop ??= start();
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearTimeout(lingerTimer);
    lingerTimer = setTimeout(() => {
      stop?.();
      stop = null;
    }, LINGER_MS);
  };
}

export function useSysStats(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}
