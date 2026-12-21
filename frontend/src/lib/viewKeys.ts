import type { Bind, ClientConfig } from '../generated/protocol';
import type { KeyView } from '../state/types';
import { isPagePath } from './views';
import { matchesPrefix, parsePrefix } from './prefixKey';
import { CONFIG_DEFAULTS, getPrefix } from '../state/configDefaults';

/** The pages' binds after the prefix: the server resolves the whole table. */
export function pageBinds(config: ClientConfig | null): Bind[] {
  return config?.page_binds ?? [];
}

/**
 * A view's binds after the prefix, for display: without keys that are the
 * prefix itself, since a second prefix sends the prefix instead.
 */
export function viewBinds(config: ClientConfig | null, view: KeyView): Bind[] {
  const binds = view === 'pages' ? pageBinds(config) : (config?.binds ?? []);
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
  return isPagePath(window.location.pathname) ? 'pages' : 'windows';
}

/**
 * Whether `action` runs on a page, rather than showing the last window first.
 * Membership is the action's, whatever keys the tables give it.
 */
export function runsOnPages(action: string, config: ClientConfig | null): boolean {
  if (!config) return true;
  return config.shared_actions.includes(action) || config.page_actions.includes(action);
}
