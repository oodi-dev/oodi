import type { Bind, ClientConfig } from '../generated/protocol';
import type { KeyView } from '../state/types';
import { isAgentsPath } from './views';
import { matchesPrefix, parsePrefix } from './prefixKey';
import { CONFIG_DEFAULTS, getPrefix } from '../state/configDefaults';

/** The Agents view's binds after the prefix: the server resolves the whole table. */
export function agentsViewBinds(config: ClientConfig | null): Bind[] {
  return config?.agents_binds ?? [];
}

/**
 * A view's binds after the prefix, for display: without keys that are the
 * prefix itself, since a second prefix sends the prefix instead.
 */
export function viewBinds(config: ClientConfig | null, view: KeyView): Bind[] {
  const binds = view === 'agents' ? agentsViewBinds(config) : (config?.binds ?? []);
  const prefix = parsePrefix(getPrefix(config)) ?? parsePrefix(CONFIG_DEFAULTS.prefix)!;
  return binds.filter((bind) => !isPrefixKey(bind.key, prefix));
}

/** Whether a bind's key is the prefix chord, as `useKeybindings`' `bindFor` would see it. */
export function isPrefixKey(key: string, prefix: NonNullable<ReturnType<typeof parsePrefix>>): boolean {
  const match = /^(C-)?(M-)?(.+)$/s.exec(key);
  if (!match) return false;
  const event = { ctrlKey: !!match[1], altKey: !!match[2], key: match[3], code: '' } as KeyboardEvent;
  return matchesPrefix(event, prefix);
}

/** A bind's key as text: `C-Space` rather than `C- `. */
export function keyText(key: string): string {
  return key.replace(/ $/, 'Space');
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
