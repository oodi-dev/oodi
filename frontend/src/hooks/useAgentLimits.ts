import { useSyncExternalStore } from 'react';
import type { AgentLimits } from '../generated/protocol';
import { nextLimitsPoll } from '../lib/agentUsage';

type Reader = 'sidebar' | 'usage';
const listeners = new Map<() => void, Reader>();
let lastRead: AgentLimits[] | null = null;
let active: Reader | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let run = 0;

// One visible-tab poller. Opening Usage takes priority over a pending sidebar read.
function schedule() {
  clearTimeout(timer);
  const current = ++run;
  if (document.hidden || !active) return;
  let retries = 0;
  const read = async () => {
    let reply: AgentLimits[] = [];
    try {
      const response = await fetch(active === 'sidebar' ? '/api/agent-limits?sidebar=true' : '/api/agent-limits', {
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      reply = await response.json();
      if (current !== run) return;
      lastRead = reply;
    } catch {
      if (current !== run) return;
      lastRead ??= [];
    }
    const next = nextLimitsPoll(reply, retries);
    retries = next.retries;
    timer = setTimeout(read, next.delay);
    listeners.forEach((_, notify) => notify());
  };
  timer = setTimeout(read, 0);
}

function sync() {
  const next = Array.from(listeners.values()).includes('usage') ? 'usage' : listeners.size ? 'sidebar' : undefined;
  if (next === active) return;
  if (!active) document.addEventListener('visibilitychange', schedule);
  if (!next) document.removeEventListener('visibilitychange', schedule);
  // Leaving Usage keeps its pending reply and retries. The next request uses the sidebar cache.
  const leavingUsage = active === 'usage' && next === 'sidebar';
  active = next;
  if (!leavingUsage) schedule();
}

const subscribe = (reader: Reader) => (notify: () => void) => {
  listeners.set(notify, reader);
  sync();
  return () => {
    listeners.delete(notify);
    sync();
  };
};
const usage = subscribe('usage');
const sidebar = subscribe('sidebar');
const snapshot = () => lastRead;

export function useAgentLimits(reader: Reader = 'usage') {
  return useSyncExternalStore(reader === 'usage' ? usage : sidebar, snapshot);
}
