import { CHAT_AGENTS } from '../agents';
import type { AgentCli, ClientConfig, SandboxHealth } from '../../generated/protocol';
import type { SessionState } from '../../state/types';
import { findPaneState, useStore } from '../../state/store';
import { startChat } from './start';

/** Why New chat offers nothing: `agents` from `chatAgents`. */
export function noChatAgents(agents: AgentCli[] | null, session: SessionState | null | undefined): string {
  if (session?.runtime.type !== 'multipass')
    return (
      'No chat agent is installed: install ' +
      CHAT_AGENTS.map(({ label }, i) => (i === CHAT_AGENTS.length - 1 ? `or ${label}` : label)).join(', ')
    );
  return agents
    ? 'No chat agent is installed in the sandbox for this shell'
    : 'The sandbox hasn’t reported its chat agents yet: start it, or try again shortly';
}

/**
 * The agents New chat offers in a session, `[chat] default-agent` first. A
 * sandboxed session's chats run in its guest, which has its own.
 */
export function chatAgents(
  config: ClientConfig | null,
  session: SessionState | null | undefined,
  sandboxHealth: SandboxHealth | null,
): AgentCli[] | null {
  const agents =
    session?.runtime.type === 'multipass' ? sandboxHealth?.chat_agents[session.runtime.shell] : config?.chat_agents;
  if (!agents) return null;
  const first = config?.chat_default_agent;
  return [...agents].sort((a, b) => Number(b === first) - Number(a === first));
}

/** Starts a chat beside the session's active pane. */
export function newChat(sessionId: string, agent: AgentCli) {
  const session = useStore.getState().getSession(sessionId);
  const win = session?.windows[session.active_window];
  const paneId = win?.panes[win.active_pane]?.id ?? null;
  void startChat({ agent, pane_id: paneId, session_id: paneId ? null : sessionId });
}

/** How long a new chat's pane may take to come. */
const PANE_MS = 10_000;

/** Starts a chat in a window of its own, and shows it unless the user has gone elsewhere. */
export async function openNewChat(sessionId: string, agent: AgentCli) {
  const from = window.location.pathname;
  const paneId = await startChat({ agent, pane_id: null, session_id: sessionId });
  if (!paneId) return;
  const show = () => {
    const here = window.location.pathname === from;
    if (here && !findPaneState(useStore.getState(), paneId)) return;
    clearTimeout(timer);
    unsubscribe();
    if (here) useStore.getState().navigateToPane(paneId);
  };
  // The pane may come after the answer.
  const unsubscribe = useStore.subscribe(show);
  const timer = setTimeout(unsubscribe, PANE_MS);
  show();
}
