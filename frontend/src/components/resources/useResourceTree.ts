import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  filterNodes,
  flattenNodes,
  foldIdle,
  idleSessions,
  pathTo,
  sortNodes,
  type LoadSample,
  type Ranks,
  type ResourceNode,
  type Resources,
  type ResourceSort,
} from '../../lib/resources';

const NONE: ReadonlySet<string> = new Set();

/** The keys with each of `changed` added, or removed if there. */
function flip(keys: ReadonlySet<string>, changed: string[]): ReadonlySet<string> {
  const next = new Set(keys);
  for (const key of changed) if (!next.delete(key)) next.add(key);
  return next;
}

/** The rows shown, and which one is selected. New readings change neither folds nor the selection. */
export function useResourceTree(resources: Resources, history: (LoadSample | null)[], portsKnown: boolean) {
  const [sort, setSort] = useState<ResourceSort>('cpu');
  const [query, setQueryText] = useState('');
  // Rows folded or unfolded against their default, without and with a filter.
  const [toggled, setToggled] = useState(NONE);
  const [filterToggled, setFilterToggled] = useState(NONE);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // A new query selects what it finds first.
  const [seeking, setSeeking] = useState(false);
  const loaded = history.length > 0 && resources.sessions.length > 0;

  const ranks = useRef<{ sort: ResourceSort; ranks: Ranks }>({ sort, ranks: new Map() });
  const sorted = useMemo(() => {
    const was = ranks.current.sort === sort ? ranks.current.ranks : new Map();
    const next = sortNodes(resources.sessions, sort, history, was);
    // Without readings the order means nothing, so the first ones sort exactly.
    if (history.length) ranks.current = { sort, ranks: next.ranks };
    return next.nodes;
  }, [resources, history, sort]);

  // The busiest session starts unfolded.
  const [busiest, setBusiest] = useState<string | null>(null);
  const first = busiest ?? (loaded ? sorted[0].key : null);
  if (first !== busiest) setBusiest(first);

  const idle = useRef(NONE);
  const nodes = useMemo(() => {
    const keep = (node: ResourceNode) =>
      node.key === first || toggled.has(node.key) || (!!selectedKey && pathTo([node], selectedKey).length > 0);
    idle.current = loaded ? idleSessions(sorted, history, portsKnown, idle.current, keep) : NONE;
    return [...foldIdle(sorted, idle.current), resources.outside];
  }, [sorted, history, loaded, portsKnown, first, toggled, selectedKey, resources]);

  const filtering = query.trim() !== '';
  const filtered = useMemo(() => (filtering ? filterNodes(sorted, query) : null), [filtering, sorted, query]);
  const openByDefault = (node: ResourceNode) => node.key === first || node.kind === 'window';
  const isUnfolded = (node: ResourceNode) => openByDefault(node) !== toggled.has(node.key);
  const isOpen = (node: ResourceNode) =>
    filtered ? filtered.open.has(node.key) !== filterToggled.has(node.key) : isUnfolded(node);
  const rows = flattenNodes(filtered?.nodes ?? nodes, isOpen);

  // Where the selected row was, for when it goes away.
  const last = useRef<{ path: string[]; index: number }>({ path: [], index: 0 });
  const at = (key: string | null | undefined) => rows.findIndex((row) => row.node.key === key);
  let index = seeking ? rows.findIndex((row) => filtered?.matches.has(row.node.key)) : at(selectedKey);
  // A row that goes away or folds out of view selects what contained it.
  for (let i = last.current.path.length - 1; index < 0 && i >= 0; i--) index = at(last.current.path[i]);
  if (index < 0) {
    index = Math.min(last.current.index, rows.length - 1);
    // Never another process, which the next key could signal. The first row is none.
    while (index > 0 && rows[index].node.kind === 'process') index--;
  }
  const row = rows[index];
  const key = row?.node.key;
  // Without the filter, which hides some of what is in it.
  const node = key === undefined ? undefined : (pathTo(nodes, key).pop() ?? row.node);

  useLayoutEffect(() => {
    if (!loaded || key === undefined) return;
    last.current = { path: pathTo(nodes, key).map((node) => node.key), index };
    if (seeking) setSeeking(false);
    if (key !== selectedKey) setSelectedKey(key);
  });

  /** Unfolds what contains a row, without the filter. */
  const unfoldTo = (key: string) => {
    const closed = pathTo(nodes, key)
      .slice(0, -1)
      .filter((node) => !isUnfolded(node));
    if (closed.length)
      setToggled((was) =>
        flip(
          was,
          closed.map((node) => node.key),
        ),
      );
  };
  const setQuery = (text: string) => {
    setQueryText(text);
    setFilterToggled(NONE);
    setSeeking(text.trim() !== '');
    // Clearing the filter keeps what it found.
    const found = key ?? selectedKey;
    if (text.trim() === '' && filtering && found) unfoldTo(found);
  };
  const toggle = (node: ResourceNode) => {
    if (!node.children.length) return;
    (filtered ? setFilterToggled : setToggled)((was) => flip(was, [node.key]));
  };
  const select = (key: string) => {
    setSeeking(false);
    setSelectedKey(key);
  };
  /** Selects a row that folds or the filter may hide. */
  const reveal = (key: string) => {
    const path = filtered ? pathTo(filtered.nodes, key).slice(0, -1) : [];
    if (path.length) {
      const closed = path.filter((node) => !isOpen(node));
      if (closed.length)
        setFilterToggled((was) =>
          flip(
            was,
            closed.map((node) => node.key),
          ),
        );
    } else {
      setQueryText('');
      unfoldTo(key);
    }
    select(key);
  };
  return {
    sort,
    setSort,
    query,
    setQuery,
    filtering,
    rows,
    index,
    row,
    /** The selected row's node, whole. */
    node,
    isOpen,
    toggle,
    select,
    reveal,
  };
}

export type ResourceTree = ReturnType<typeof useResourceTree>;
