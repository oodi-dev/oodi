import type { Bind, ClientConfig } from '../generated/protocol';
import type { KeyView } from '../state/types';
import { actionLabel, popupIndex } from './actionLabel';
import { isPrefixKey, keyText } from './viewKeys';
import { parsePrefix } from './prefixKey';

/**
 * Settings' key editor: the server's `resolve_table`, run on the draft's
 * overrides, so clashes show as they will once applied.
 */

/**
 * A pressed key as a bind: `C-` and `M-` in `bindFor`'s order, then the
 * event's key as typed. Cmd chords never run a bind, so they record nothing.
 */
export function recordedKey(e: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'metaKey' | 'key'>): string | null {
  if (e.metaKey) return null;
  return (e.ctrlKey ? 'C-' : '') + (e.altKey ? 'M-' : '') + e.key;
}

type Candidate = { action: string; key: string; explicit: boolean };

/** A bind's key as the browser looks it up: `Space` after modifiers is " " (`bind_key`). */
export function bindKey(key: string): string {
  const match = /^((?:C-|M-)*)(.*)$/s.exec(key)!;
  return match[2].toLowerCase() === 'space' ? `${match[1]} ` : key;
}

/**
 * Overridden actions drop their defaults; a key goes to the first candidate
 * claiming it, so overrides (listed first) drop defaults on their keys.
 */
export function resolveTable(candidates: Candidate[]): Bind[] {
  const overridden = new Set(candidates.filter((c) => c.explicit).map((c) => c.action));
  const binds: Bind[] = [];
  for (const c of candidates) {
    const key = bindKey(c.key);
    if ((!c.explicit && overridden.has(c.action)) || binds.some((b) => b.key === key)) continue;
    binds.push({ key, action: c.action });
  }
  return binds;
}

const explicit = (table: Record<string, string>, known: (action: string) => boolean): Candidate[] =>
  Object.entries(table)
    .filter(([action]) => known(action))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([action, key]) => ({ action, key, explicit: true }));

const defaults = (table: Bind[], known: (action: string) => boolean): Candidate[] =>
  table.filter((b) => known(b.action)).map((b) => ({ action: b.action, key: b.key, explicit: false }));

export type KeyDraft = { keys: Record<string, string>; agentsKeys: Record<string, string> };

/** A view's candidates in the server's priority order. */
function candidates(config: ClientConfig, draft: KeyDraft, view: KeyView): Candidate[] {
  const shared = (action: string) => config.shared_actions.includes(action);
  if (view === 'panes') return [...explicit(draft.keys, () => true), ...defaults(config.default_binds, () => true)];
  return [
    ...explicit(draft.agentsKeys, (action) => config.agents_actions.includes(action)),
    ...explicit(draft.keys, shared),
    ...defaults(config.agents_default_binds, () => true),
    ...defaults(config.default_binds, shared),
  ];
}

/**
 * A view's table for the draft, as `resolve_binds` builds it. In Panes,
 * aliases (hjkl) take keys nothing else has, then `[[popup]]` keys win over any other.
 */
function table(config: ClientConfig, draft: KeyDraft, view: KeyView): Bind[] {
  const binds = resolveTable(candidates(config, draft, view));
  if (view === 'agents') return binds;
  for (const alias of config.alias_binds) if (!binds.some((b) => b.key === alias.key)) binds.push(alias);
  const popups = config.binds.filter((bind) => popupIndex(bind.action) !== null);
  return [...binds.filter((bind) => !popups.some((popup) => popup.key === bind.key)), ...popups];
}

export type KeyGroup = 'panes' | 'agents' | 'shared';

export type KeyRow = {
  group: KeyGroup;
  action: string;
  /** The key shown: the first it asks for and runs on, else any it runs on (an alias), else the one it asks for. */
  key: string;
  /** Whether the key runs the action in no view (its key is taken everywhere it applies). */
  unbound: boolean;
  /** Keys it asks for that run another action instead, per view. */
  taken: { view: KeyView; key: string; by: string }[];
};

const VIEW_NAMES: Record<KeyView, string> = { panes: 'Panes', agents: 'Agents' };

/**
 * "T runs New epic instead", per view for shared actions, and a key that is
 * `prefix` itself, which can't follow the prefix (a second one sends it).
 */
export function takenNote(row: KeyRow, config: ClientConfig, prefix: string = config.prefix): string {
  const notes = row.taken.map(({ view, key, by }) => {
    const where = row.group === 'shared' ? `In ${VIEW_NAMES[view]}, ` : '';
    return `${where}${keyText(key)} runs ${actionLabel(by, config.popups)} instead`;
  });
  const parsed = parsePrefix(prefix);
  if (!row.unbound && parsed && isPrefixKey(row.key, parsed))
    notes.push(`${keyText(row.key)} is the prefix, so it can't follow it`);
  return notes.join('. ');
}

/**
 * The editor's rows by group, as the docs list them: the Panes view's own
 * actions (`[keys]`), the Agents view's (`[agents-keys]`), and the shared
 * ones (`[keys]`, used by both). An action is listed if it has a key to
 * show; one whose key another took says so rather than vanishing.
 */
export function keyRows(config: ClientConfig, draft: KeyDraft): KeyRow[] {
  const tables = { panes: table(config, draft, 'panes'), agents: table(config, draft, 'agents') };
  const all = { panes: candidates(config, draft, 'panes'), agents: candidates(config, draft, 'agents') };
  const shared = new Set(config.shared_actions);

  const row = (group: KeyGroup, action: string, views: KeyView[]): KeyRow | null => {
    const asked = views
      .map((view) => {
        const own = all[view].filter((c) => c.action === action);
        // Overrides drop the action's defaults.
        const live = own.some((c) => c.explicit) ? own.filter((c) => c.explicit) : own;
        return { view, keys: live.map((c) => bindKey(c.key)) };
      })
      .filter((v) => v.keys.length > 0);
    if (asked.length === 0) return null;
    const holds = (view: KeyView, key: string) => tables[view].some((b) => b.action === action && b.key === key);
    const bound = asked.flatMap(({ view }) => tables[view].filter((b) => b.action === action).map((b) => b.key));
    const key =
      asked.flatMap(({ view, keys }) => keys.filter((k) => holds(view, k)))[0] ?? bound[0] ?? asked[0].keys[0];
    const taken = asked.flatMap(({ view, keys }) =>
      keys.flatMap((k) => {
        const holder = holds(view, k) ? undefined : tables[view].find((b) => b.key === k);
        return holder ? [{ view, key: k, by: holder.action }] : [];
      }),
    );
    return { group, action, key, unbound: bound.length === 0, taken };
  };

  const actionsOf = (binds: Bind[], keys: Record<string, string>) =>
    [...new Set([...binds.map((b) => b.action), ...Object.keys(keys)])].sort();
  const panes = actionsOf(config.default_binds, draft.keys).filter(
    (action) => !shared.has(action) && popupIndex(action) === null,
  );
  const agents = [...config.agents_actions].sort();
  const sharedRows = actionsOf([...config.default_binds, ...config.agents_default_binds], draft.keys).filter((action) =>
    shared.has(action),
  );
  return [
    ...panes.map((action) => row('panes', action, ['panes'])),
    ...agents.map((action) => row('agents', action, ['agents'])),
    ...sharedRows.map((action) => row('shared', action, ['panes', 'agents'])),
  ].filter((r): r is KeyRow => r !== null);
}
