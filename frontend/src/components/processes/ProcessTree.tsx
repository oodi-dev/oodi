import { Text } from '@/ui/Text';
import { ColumnHeader, SortButton, FoldButton, ViewerRow } from '@/ui/Viewer';
import { useLayoutEffect, useRef, useState } from 'react';
import { ScrollArea } from '@/ui/ScrollArea';
import { Placeholder } from '../files/Placeholder';
import { clsx } from 'clsx';
import { formatBytes, formatCpu, formatElapsed, formatMemoryPercent } from '@/lib/processFormat';
import {
  isProcessSortDescending,
  PROCESS_SORT_LABELS,
  resolveFocusedPid,
  type ProcessSortMode,
  type ProcessTreeRow,
} from '@/lib/processTree';
import { useProcessStore } from '@/state/processStore';
import type { RowScroll } from '@/hooks/useSelectedRowInView';

// Columns by list width, in pixels; the command takes the rest. CPU% fits
// three digits (more than one core) and MEM% two, at any font size.
const LAYOUTS = [
  {
    minWidth: 880,
    grid: 'grid gap-x-2 grid-cols-[3.5rem_5rem_max(4.5rem,7ch)_max(4.5rem,6ch)_5rem_5rem_5.5rem_minmax(0,1fr)]',
    labels: new Set(['PID', 'USER', 'CPU%', 'MEM%', 'RES', 'VIRT', 'ELAPSED']),
    compact: false,
  },
  {
    minWidth: 520,
    grid: 'grid gap-x-2 grid-cols-[3.5rem_5rem_max(4.5rem,7ch)_5rem_5.5rem_minmax(0,1fr)]',
    labels: new Set(['PID', 'USER', 'CPU%', 'RES', 'ELAPSED']),
    compact: false,
  },
  {
    minWidth: 0,
    grid: 'grid gap-x-2 grid-cols-[3.5rem_max(3.5rem,6ch)_max(3.5rem,6ch)_minmax(0,1fr)]',
    labels: new Set(['PID', 'CPU%', 'MEM%']),
    compact: true,
  },
];

const SORT_COLUMNS: Array<{ label: string; mode: ProcessSortMode }> = [
  { label: 'PID', mode: 'pid' },
  { label: 'USER', mode: 'user' },
  { label: 'CPU%', mode: 'cpu' },
  { label: 'MEM%', mode: 'memory' },
  { label: 'RES', mode: 'memory' },
  { label: 'VIRT', mode: 'virtual-memory' },
  { label: 'ELAPSED', mode: 'elapsed' },
];

function SortHeader({ label, mode, active }: { label: string; mode: ProcessSortMode; active: boolean }) {
  const sortBy = useProcessStore((s) => s.sortBy);
  const reversed = useProcessStore((s) => s.sortReversed);
  const descending = isProcessSortDescending(mode, reversed);
  return (
    <SortButton
      title={`Sort by ${PROCESS_SORT_LABELS[mode]}`}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => sortBy(mode)}
    >
      {label}
      {active && (
        <span
          aria-label={`sorted by ${PROCESS_SORT_LABELS[mode]}`}
          title={`sorted ${descending ? 'descending' : 'ascending'}`}
        >
          {descending ? '▼' : '▲'}
        </span>
      )}
    </SortButton>
  );
}

export function ProcessTree({
  rows,
  scroll: { viewportRef, select },
  onDetails,
}: {
  rows: ProcessTreeRow[];
  scroll: RowScroll;
  /** Called when a row is tapped, to show its details. */
  onDetails?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => setWidth(root.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  const { grid, labels, compact } = LAYOUTS.find((layout) => width >= layout.minWidth) ?? LAYOUTS[LAYOUTS.length - 1];
  const columns = SORT_COLUMNS.filter((column) => labels.has(column.label));
  const processes = useProcessStore((s) => s.processes);
  const focusedPid = useProcessStore((s) => s.focusedPid);
  const followFocus = useProcessStore((s) => s.followFocus);
  const panelActive = useProcessStore((s) => s.panel === 'list');
  const collapsedPids = useProcessStore((s) => s.collapsedPids);
  const sortMode = useProcessStore((s) => s.sortMode);
  const treeMode = useProcessStore((s) => s.treeMode);
  const memTotal = useProcessStore((s) => s.snapshot?.mem_total ?? 0);
  const loaded = useProcessStore((s) => s.snapshot !== null);
  const setFocusedPid = useProcessStore((s) => s.setFocusedPid);
  const toggleCollapsed = useProcessStore((s) => s.toggleCollapsed);
  const focusIndexRef = useRef(0);
  const processesRef = useRef(processes);

  useLayoutEffect(() => {
    const snapshotChanged = processesRef.current !== processes;
    processesRef.current = processes;
    const nextPid = resolveFocusedPid(rows, focusedPid, focusIndexRef.current, snapshotChanged && !followFocus);
    if (nextPid !== focusedPid) {
      setFocusedPid(nextPid);
      return;
    }
    const index = rows.findIndex((row) => row.process.pid === focusedPid);
    if (index >= 0) focusIndexRef.current = index;
    select(index);
  }, [focusedPid, followFocus, processes, rows, setFocusedPid, select]);

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ScrollArea
        ref={viewportRef}
        label="Process list"
        // Wide screens scroll to long commands; narrow ones truncate them.
        axis={compact ? 'y' : 'both'}
        className={clsx('min-h-0', loaded && 'flex-1')}
      >
        <ColumnHeader className={clsx(grid, 'px-2 py-1')}>
          {columns.map((column) => (
            <SortHeader key={column.label} label={column.label} mode={column.mode} active={sortMode === column.mode} />
          ))}
          <SortHeader label="COMMAND" mode="command" active={sortMode === 'command'} />
        </ColumnHeader>
        <div role={treeMode ? 'tree' : 'list'} aria-label="Processes" className="flex flex-1 flex-col">
          {rows.map(({ process, depth, hasChildren, match }) => {
            const collapsed = collapsedPids.has(process.pid);
            const selected = process.pid === focusedPid;
            const focused = selected && panelActive;
            return (
              <ViewerRow
                key={`${process.pid}:${process.start_time}`}
                data-process-pid={process.pid}
                role={treeMode ? 'treeitem' : 'listitem'}
                aria-level={treeMode ? depth + 1 : undefined}
                aria-expanded={hasChildren ? !collapsed : undefined}
                aria-selected={selected}
                selection={focused ? 'current' : selected ? 'inactive' : 'none'}
                muted={!match}
                className={clsx(grid, 'items-center px-2 pointer-coarse:py-1.5')}
                onClick={() => {
                  setFocusedPid(process.pid);
                  onDetails?.();
                }}
                onDoubleClick={() => hasChildren && toggleCollapsed(process.pid)}
              >
                <span className="truncate" title={String(process.pid)}>
                  {process.pid}
                </span>
                {labels.has('USER') && (
                  <span className="truncate" title={process.user ?? '—'}>
                    {process.user ?? '—'}
                  </span>
                )}
                <Text variant="inherit" color={process.cpu >= 80 && !focused ? 'red' : 'inherit'}>
                  {formatCpu(process.cpu)}
                </Text>
                {labels.has('MEM%') && (
                  <span title={`${formatMemoryPercent(process.memory, memTotal)} of system memory`}>
                    {formatMemoryPercent(process.memory, memTotal)}
                  </span>
                )}
                {labels.has('RES') && <span title={`${process.memory} bytes`}>{formatBytes(process.memory)}</span>}
                {labels.has('VIRT') && (
                  <span title={`${process.virtual_memory} bytes`}>{formatBytes(process.virtual_memory)}</span>
                )}
                {labels.has('ELAPSED') && (
                  <span className="truncate" title={formatElapsed(process)}>
                    {formatElapsed(process)}
                  </span>
                )}
                <span
                  className="flex min-w-0 items-center"
                  style={{ paddingLeft: treeMode ? `${depth * 1.1}rem` : undefined }}
                >
                  {treeMode &&
                    (hasChildren ? (
                      <FoldButton
                        collapsed={collapsed}
                        label={process.name || String(process.pid)}
                        onToggle={() => {
                          setFocusedPid(process.pid);
                          toggleCollapsed(process.pid);
                        }}
                      />
                    ) : (
                      <span className="inline-block w-4 shrink-0 pointer-coarse:w-6" aria-hidden />
                    ))}
                  <span className="truncate" title={process.command}>
                    {process.command || process.name}
                  </span>
                </span>
              </ViewerRow>
            );
          })}
          {loaded && rows.length === 0 && <Placeholder>No processes</Placeholder>}
        </div>
      </ScrollArea>
      {!loaded && <Placeholder isLoading>Loading processes</Placeholder>}
    </div>
  );
}
