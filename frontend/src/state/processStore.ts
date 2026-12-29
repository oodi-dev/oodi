import { create } from 'zustand';
import type { ProcessInfo, ProcessSnapshot } from '../protocol/process-messages';
import { portKey, PORT_SORT_MODES, type PortSortMode } from '../lib/portRows';
import { nextProcessSortMode, type ProcessSortMode } from '../lib/processTree';

interface ProcessStore {
  /** Which half takes keys: the process or port list, or pane usage. */
  panel: 'list' | 'usage';
  setPanel: (panel: 'list' | 'usage') => void;
  togglePanel: () => void;
  /** The list shows only what the focused usage row covers. */
  scoped: boolean;
  clearScope: () => void;
  focusedUsage: string | null;
  /** Rows folded differently from their default; see `isUsageFolded`. */
  usageFoldToggles: Set<string>;
  setFocusedUsage: (key: string | null) => void;
  toggleUsageFold: (key: string) => void;
  snapshot: ProcessSnapshot | null;
  processes: ProcessInfo[];
  focusedPid: number | null;
  viewMode: 'processes' | 'ports';
  focusedPort: string | null;
  portSortMode: PortSortMode;
  portSortReversed: boolean;
  expandedPorts: Set<string>;
  /** Last known owner start time for each port group. */
  portStarts: Map<string, number>;
  togglePortExpanded: (key: string) => void;
  toggleViewMode: () => void;
  setFocusedPort: (key: string | null, pid: number | null) => void;
  setPortSortMode: (mode: PortSortMode) => void;
  /** Header click: select the column, or flip direction if already active. */
  sortPortsBy: (mode: PortSortMode) => void;
  cyclePortSortMode: () => void;
  followFocus: boolean;
  collapsedPids: Set<number>;
  sortMode: ProcessSortMode;
  sortReversed: boolean;
  treeMode: boolean;
  filterQuery: string;
  filterActive: boolean;
  setSnapshot: (snapshot: ProcessSnapshot) => void;
  setFocusedPid: (pid: number | null) => void;
  toggleFollowFocus: () => void;
  toggleCollapsed: (pid: number) => void;
  setSortMode: (sortMode: ProcessSortMode) => void;
  sortBy: (sortMode: ProcessSortMode) => void;
  cycleSortMode: () => void;
  toggleTreeMode: () => void;
  setFilterQuery: (query: string) => void;
  setFilterActive: (active: boolean) => void;
  reset: () => void;
}

export const useProcessStore = create<ProcessStore>((set, get) => ({
  panel: 'list',
  // The filter only applies to the list, and takes keys while active.
  // Leaving usage keeps the scope, so the list doesn't change under the move.
  setPanel: (panel) =>
    set(panel === 'usage' ? { panel, scoped: true, filterActive: false, filterQuery: '' } : { panel }),
  togglePanel: () => get().setPanel(get().panel === 'list' ? 'usage' : 'list'),
  scoped: false,
  clearScope: () => set({ scoped: false }),
  focusedUsage: null,
  usageFoldToggles: new Set(),
  setFocusedUsage: (focusedUsage) => set({ focusedUsage }),
  toggleUsageFold: (key) =>
    set((state) => {
      const usageFoldToggles = new Set(state.usageFoldToggles);
      if (!usageFoldToggles.delete(key)) usageFoldToggles.add(key);
      return { usageFoldToggles };
    }),
  snapshot: null,
  processes: [],
  focusedPid: null,
  viewMode: 'processes',
  focusedPort: null,
  portSortMode: 'listeners',
  portSortReversed: false,
  expandedPorts: new Set(),
  portStarts: new Map(),
  followFocus: false,
  collapsedPids: new Set(),
  sortMode: 'cpu',
  sortReversed: false,
  treeMode: false,
  filterQuery: '',
  filterActive: false,
  // Tables repair focus in displayed row order.
  setSnapshot: (snapshot) =>
    set((state) => {
      const starts = new Map(snapshot.processes.map((p) => [p.pid, p.start_time]));
      const collapsedPids = new Set<number>();
      let { focusedPid, focusedPort, expandedPorts, portStarts } = state;
      for (const { pid, start_time } of state.processes) {
        const start = starts.get(pid);
        if (start === undefined) continue;
        if (start === start_time) {
          if (state.collapsedPids.has(pid)) collapsedPids.add(pid);
        } else if (pid === focusedPid) {
          focusedPid = null;
          focusedPort = null;
        }
      }
      // Ports outlive individual process samples. Keep their owner through gaps.
      if (snapshot.ports) {
        expandedPorts = new Set();
        portStarts = new Map();
        for (const port of snapshot.ports) {
          const key = portKey(port);
          const previous = state.portStarts.get(key);
          const start = port.pid === null ? undefined : (starts.get(port.pid) ?? previous);
          if (start !== undefined) portStarts.set(key, start);
          if (previous !== undefined && previous !== start) {
            if (key === focusedPort) {
              focusedPort = null;
              if (state.viewMode === 'ports') focusedPid = null;
            }
          } else if (state.expandedPorts.has(key)) expandedPorts.add(key);
        }
      }
      return {
        snapshot,
        processes: snapshot.processes,
        collapsedPids,
        expandedPorts,
        portStarts,
        focusedPid,
        focusedPort,
      };
    }),
  setFocusedPid: (pid) => set({ focusedPid: pid }),
  toggleViewMode: () => set((state) => ({ viewMode: state.viewMode === 'processes' ? 'ports' : 'processes' })),
  setFocusedPort: (focusedPort, focusedPid) => set({ focusedPort, focusedPid }),
  togglePortExpanded: (key) =>
    set((state) => {
      const expandedPorts = new Set(state.expandedPorts);
      if (expandedPorts.has(key)) expandedPorts.delete(key);
      else expandedPorts.add(key);
      return { expandedPorts };
    }),
  setPortSortMode: (portSortMode) => set({ portSortMode, portSortReversed: false }),
  sortPortsBy: (mode) =>
    set((state) =>
      state.portSortMode === mode
        ? { portSortReversed: !state.portSortReversed }
        : { portSortMode: mode, portSortReversed: false },
    ),
  cyclePortSortMode: () =>
    set((state) => ({
      portSortMode: PORT_SORT_MODES[(PORT_SORT_MODES.indexOf(state.portSortMode) + 1) % PORT_SORT_MODES.length],
      portSortReversed: false,
    })),
  toggleFollowFocus: () => set((state) => ({ followFocus: !state.followFocus })),
  toggleCollapsed: (pid) => {
    const collapsedPids = new Set(get().collapsedPids);
    if (collapsedPids.has(pid)) collapsedPids.delete(pid);
    else collapsedPids.add(pid);
    set({ collapsedPids });
  },
  setSortMode: (sortMode) => set({ sortMode, sortReversed: false }),
  sortBy: (mode) =>
    set((state) =>
      state.sortMode === mode ? { sortReversed: !state.sortReversed } : { sortMode: mode, sortReversed: false },
    ),
  cycleSortMode: () => set((state) => ({ sortMode: nextProcessSortMode(state.sortMode), sortReversed: false })),
  toggleTreeMode: () => set((state) => ({ treeMode: !state.treeMode })),
  setFilterQuery: (filterQuery) => set({ filterQuery }),
  setFilterActive: (filterActive) => set({ filterActive, filterQuery: filterActive ? get().filterQuery : '' }),
  reset: () => {
    set({
      panel: 'list',
      scoped: false,
      focusedUsage: null,
      usageFoldToggles: new Set(),
      snapshot: null,
      processes: [],
      focusedPid: null,
      viewMode: 'processes',
      focusedPort: null,
      portSortMode: 'listeners',
      portSortReversed: false,
      expandedPorts: new Set(),
      portStarts: new Map(),
      followFocus: false,
      collapsedPids: new Set(),
      sortMode: 'cpu',
      sortReversed: false,
      treeMode: false,
      filterQuery: '',
      filterActive: false,
    });
  },
}));
