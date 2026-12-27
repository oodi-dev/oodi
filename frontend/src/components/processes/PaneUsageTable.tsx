import { FoldButton, ViewerPanel } from '@/ui/Viewer';
import { useLayoutEffect, useRef } from 'react';
import { ScrollArea } from '@/ui/ScrollArea';
import { StateDot } from '@/ui/StateDot';
import { Table, TableBody, TableCell, TableHeader, TableHead, TableRow } from '@/ui/Table';
import { Text } from '@/ui/Text';
import { Tooltip } from '@/ui/Tooltip';
import { clsx } from 'clsx';
import { formatBytes, formatCpu } from '@/lib/processFormat';
import { isUsageFolded, usagePortPane, type UsageRow } from '@/lib/paneUsage';
import { resolveFocusedRow } from '@/lib/utils';
import { useProcessStore } from '@/state/processStore';
import { Placeholder } from '../files/Placeholder';

const COLUMNS = [
  { label: 'CPU%', digits: 7, title: 'Sum over the processes; 100% is one core' },
  { label: 'MEM', digits: 7, title: 'Sum of resident memory; shared pages count once per process' },
  { label: 'READ/s', digits: 7, title: 'Disk bytes read per second' },
  { label: 'WRITE/s', digits: 8, title: 'Disk bytes written per second' },
  { label: 'PORTS', digits: 6, title: 'Listening TCP sockets, and UDP sockets below the ephemeral range' },
];

const INDENT = ['', 'pl-4', 'pl-8', 'pl-12'];

const rate = (bytes: number) => (bytes > 0 ? formatBytes(bytes) : '—');

function rowTitle(row: UsageRow): string | undefined {
  const count = row.usage?.processes;
  if (count === undefined) return row.detail ? `${row.label} (${row.detail})` : row.label;
  const processes = `${count} process${count === 1 ? '' : 'es'}`;
  return row.title ? `${row.title}\n${processes}` : processes;
}

export function PaneUsageTable({ rows }: { rows: UsageRow[] }) {
  const focused = useProcessStore((s) => s.focusedUsage);
  const panelActive = useProcessStore((s) => s.panel === 'usage');
  const foldToggles = useProcessStore((s) => s.usageFoldToggles);
  const portsError = useProcessStore((s) => s.snapshot?.ports_error);
  const setFocused = useProcessStore((s) => s.setFocusedUsage);
  const clearScope = useProcessStore((s) => s.clearScope);
  const toggleFold = useProcessStore((s) => s.toggleUsageFold);
  const tableRef = useRef<HTMLTableElement>(null);
  const focusIndexRef = useRef(0);
  const revealedRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    // A closed port leaves focus on its pane, so a scope on that pane stays.
    const target = rows.some((row) => row.key === focused) ? focused : usagePortPane(focused);
    const next = resolveFocusedRow(rows, (row) => row.key === target, focusIndexRef.current)?.key ?? null;
    if (next !== focused) {
      // The list mustn't move to a neighbor of what it was scoped to.
      if (next !== target && !panelActive) clearScope();
      setFocused(next);
      return;
    }
    const index = rows.findIndex((row) => row.key === focused);
    if (index >= 0) focusIndexRef.current = index;
    const row = tableRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    // A hidden list (narrow windows) can't scroll, and may lose its position.
    if (!row || row.offsetParent === null) {
      revealedRef.current = null;
      return;
    }
    // Only when focus moves: snapshots mustn't undo the user's scrolling.
    if (revealedRef.current === focused) return;
    revealedRef.current = focused;
    // Keep the row clear of the sticky header.
    row.style.scrollMarginTop = `${tableRef.current?.tHead?.offsetHeight ?? 0}px`;
    row.scrollIntoView({ block: 'nearest' });
  }, [focused, panelActive, rows, setFocused, clearScope]);

  return (
    <>
      {portsError && (
        <ViewerPanel className="flex flex-none px-2 py-1" edge="bottom">
          <Text variant="supporting" color="error" role="alert">
            <StateDot shape="error" className="me-1.5 align-middle" />
            {portsError}
          </Text>
        </ViewerPanel>
      )}
      <ScrollArea label="Pane usage list" axis="both" className="min-h-0 flex-1">
        <Table ref={tableRef} role="treegrid" aria-label="Pane usage">
          <TableHeader sticky>
            <TableRow>
              <TableHead column="truncate">PANE</TableHead>
              {COLUMNS.map(({ label, title, digits }) => (
                <TableHead key={label} column="fit" digits={digits} align="end">
                  <Tooltip content={title}>
                    <Text variant="inherit" color="inherit">
                      {label}
                    </Text>
                  </Tooltip>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const isCollapsed = isUsageFolded(row.key, foldToggles);
              const selected = row.key === focused;
              const highlighted = selected && panelActive;
              const { usage } = row;
              const idle = usage?.processes === 0;
              return (
                <TableRow
                  key={row.key}
                  data-usage-kind={row.kind}
                  aria-level={row.depth + 1}
                  aria-expanded={row.hasChildren ? !isCollapsed : undefined}
                  selected={selected && (panelActive || 'inactive')}
                  muted={!highlighted && (row.kind === 'port' || idle)}
                  emphasized={row.kind !== 'pane' && row.kind !== 'port'}
                  onClick={() => setFocused(row.key)}
                  onDoubleClick={() => row.hasChildren && toggleFold(row.key)}
                >
                  <TableCell column={usage ? 'truncate' : 'wrap'} colSpan={usage ? undefined : COLUMNS.length + 1}>
                    <div className={clsx('flex items-center', 'min-w-0', INDENT[row.depth])}>
                      {row.hasChildren ? (
                        <FoldButton
                          collapsed={isCollapsed}
                          label={row.label}
                          onToggle={() => {
                            setFocused(row.key);
                            toggleFold(row.key);
                          }}
                        />
                      ) : (
                        <span className="inline-block w-4 shrink-0 pointer-coarse:w-6" aria-hidden />
                      )}
                      <Tooltip
                        content={
                          <Text variant="inherit" color="inherit" className="whitespace-pre-line">
                            {rowTitle(row)}
                          </Text>
                        }
                      >
                        <Text variant="inherit" color="inherit" className="truncate">
                          {row.label}
                          {row.detail && (
                            <Text variant="inherit" color={highlighted ? 'inherit' : 'secondary'}>
                              {' '}
                              {row.detail}
                            </Text>
                          )}
                        </Text>
                      </Tooltip>
                    </div>
                  </TableCell>
                  {usage &&
                    [
                      idle ? '—' : formatCpu(usage.cpu),
                      idle ? '—' : formatBytes(usage.memory),
                      rate(usage.diskRead),
                      rate(usage.diskWrite),
                      portsError ? '?' : usage.ports || '—',
                    ].map((value, column) => (
                      <TableCell key={column} column="fit" digits={COLUMNS[column].digits} align="end">
                        {value}
                      </TableCell>
                    ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {rows.length === 0 && <Placeholder>No panes</Placeholder>}
      </ScrollArea>
    </>
  );
}
