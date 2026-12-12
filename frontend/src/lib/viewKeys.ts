import type { Bind, ClientConfig } from '../generated/protocol';
import type { KeyView } from '../state/types';
import { isAgentsPath } from './views';

/** The Agents view's binds after the prefix: the server resolves the whole table. */
export function agentsViewBinds(config: ClientConfig | null): Bind[] {
  return config?.agents_binds ?? [];
}

/** A view's binds after the prefix. */
export function viewBinds(config: ClientConfig | null, view: KeyView): Bind[] {
  return view === 'agents' ? agentsViewBinds(config) : (config?.binds ?? []);
}

/** The view this tab shows, whose keys apply. */
export function currentKeyView(): KeyView {
  return isAgentsPath(window.location.pathname) ? 'agents' : 'panes';
}

/**
 * Whether `action` runs in the Agents view, rather than showing Panes first.
 * Membership is the action's, whatever keys the tables give it.
 */
export function runsInAgents(action: string, config: ClientConfig | null): boolean {
  if (!config) return true;
  return config.shared_actions.includes(action) || config.agents_actions.includes(action);
}
