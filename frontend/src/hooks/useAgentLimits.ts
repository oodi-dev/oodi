import { useSyncExternalStore } from 'react';
import type { AgentLimits } from '../generated/protocol';
import { LIMITS_POLL_MS, nextLimitsPoll } from '../lib/agentUsage';

const listeners = new Set<() => void>();
let lastRead: AgentLimits[] | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let run = 0;

// One poller for all readers, while the tab is visible.
function schedule() {
  clearTimeout(timer);
  const current = ++run;
  if (document.hidden || !listeners.size) return;
  let retries = 0;
  const read = async () => {
    // A stalled connection must not block the next poll.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), LIMITS_POLL_MS);
    let reply: AgentLimits[] = [];
    try {
      const response = await fetch('/api/agent-limits', {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      reply = await response.json();
      if (current !== run) return;
      lastRead = reply;
    } catch {
      if (current !== run) return;
      lastRead ??= [];
    } finally {
      clearTimeout(timeout);
    }
    const next = nextLimitsPoll(reply, retries);
    retries = next.retries;
    timer = setTimeout(read, controller.signal.aborted ? 0 : next.delay);
    listeners.forEach((notify) => notify());
  };
  timer = setTimeout(read, 0);
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', schedule);
    schedule();
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size) return;
    document.removeEventListener('visibilitychange', schedule);
    schedule();
  };
}

const snapshot = () => lastRead;

export const useAgentLimits = () => useSyncExternalStore(subscribe, snapshot);
