import { SessionState, SessionSort } from './types';

export const SESSION_MRU_EVENT = 'oodi-session-mru-change';

const SESSION_MRU_KEY = 'oodi-session-mru';

export function getSessionMruOrder(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_MRU_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordSessionMruVisit(sessionId: string): void {
  const order = getSessionMruOrder().filter((id) => id !== sessionId);
  order.unshift(sessionId);
  try {
    localStorage.setItem(SESSION_MRU_KEY, JSON.stringify(order.slice(0, 64)));
  } catch {
    return;
  }
  recordSessionUse(sessionId);
  window.dispatchEvent(new Event(SESSION_MRU_EVENT));
}

// When this browser last showed each session, in Unix ms.
const SESSION_USED_KEY = 'oodi-session-used';

export function getSessionLastUsed(): Record<string, number> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_USED_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Marks the session used now: on showing it, and on leaving it. */
export function recordSessionUse(sessionId: string): void {
  try {
    const used = getSessionLastUsed();
    used[sessionId] = Date.now();
    // The 64 latest, as the MRU keeps.
    const kept = Object.entries(used)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 64);
    localStorage.setItem(SESSION_USED_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage may be unavailable.
  }
}

/** Sessions in `sort` order, system sessions after the user's. */
export function sortSessions(sessions: SessionState[], sort: SessionSort | string): SessionState[] {
  const sorted = sortedBy(sessions, sort);
  return [...sorted.filter((s) => !s.owner), ...sorted.filter((s) => s.owner)];
}

function sortedBy(sessions: SessionState[], sort: SessionSort | string): SessionState[] {
  if (sort === 'alphabetical') {
    return [...sessions].sort((a, b) => a.name.localeCompare(b.name));
  }
  if (sort === 'mru') {
    const order = getSessionMruOrder();
    return [...sessions].sort((a, b) => {
      const ai = order.indexOf(a.id);
      const bi = order.indexOf(b.id);
      if (ai === -1 && bi === -1) return 0;
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  }
  return sessions;
}
