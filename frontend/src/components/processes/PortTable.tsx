import { Fragment, useLayoutEffect, useRef } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { IconButton } from '@/ui/Button';
import { Text } from '@/ui/Text';
import { ScrollArea } from '@/ui/ScrollArea';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/ui/Table';
import { useProcessStore } from '@/state/processStore';
import {
  isPortSortDescending,
  PORT_SORT_LABELS,
  resolveFocusedPort,
  type PortRow,
  type PortSortMode,
} from '@/lib/portRows';

import { Placeholder } from '../files/Placeholder';
import type { RowScroll } from '@/hooks/useSelectedRowInView';

const COLUMNS: Array<{ label: string; mode: PortSortMode; fit?: boolean }> = [
  { label: 'PORT', mode: 'port', fit: true },
  { label: 'PROTO', mode: 'protocol', fit: true },
  { label: 'ADDRESS', mode: 'address' },
  { label: 'STATE', mode: 'state', fit: true },
  { label: 'PID', mode: 'pid', fit: true },
  { label: 'PROCESS', mode: 'command' },
  { label: 'CONNS', mode: 'connections', fit: true },
];

export function PortTable({
  rows,
  scroll: { viewportRef, select },
  onDetails,
}: {
  rows: PortRow[];
  scroll: RowScroll;
  /** Called when a row is tapped, to show its details. */
  onDetails?: () => void;
}) {
  const snapshot = useProcessStore((s) => s.snapshot);
  const focusedPort = useProcessStore((s) => s.focusedPort);
  const focusedPid = useProcessStore((s) => s.focusedPid);
  const followFocus = useProcessStore((s) => s.followFocus);
  const panelActive = useProcessStore((s) => s.panel === 'list');
  const sortMode = useProcessStore((s) => s.portSortMode);
  const sortReversed = useProcessStore((s) => s.portSortReversed);
  const setFocusedPort = useProcessStore((s) => s.setFocusedPort);
  const expandedPorts = useProcessStore((s) => s.expandedPorts);
  const togglePortExpanded = useProcessStore((s) => s.togglePortExpanded);
  const sortBy = useProcessStore((s) => s.sortPortsBy);
  const focusIndexRef = useRef(0);
  const portsRef = useRef(snapshot?.ports);

  useLayoutEffect(() => {
    // Keep process selection while the first ports snapshot loads.
    if (!snapshot?.ports) return;
    const changed = portsRef.current != null && portsRef.current !== snapshot.ports;
    portsRef.current = snapshot.ports;
    const row = resolveFocusedPort(rows, focusedPort, focusedPid, focusIndexRef.current, changed && !followFocus);
    if ((row?.key ?? null) !== focusedPort || (row?.port.pid ?? null) !== focusedPid) {
      setFocusedPort(row?.key ?? null, row?.port.pid ?? null);
      return;
    }
    const index = rows.findIndex((item) => item.key === focusedPort);
    if (index >= 0) focusIndexRef.current = index;
    select(index);
  }, [snapshot, focusedPort, focusedPid, followFocus, rows, setFocusedPort, select]);

  if (snapshot?.ports_error) return <Placeholder isError>{snapshot.ports_error}</Placeholder>;
  if (!snapshot?.ports) return <Placeholder isLoading>Loading ports</Placeholder>;
  if (!rows.length) return <Placeholder>No ports</Placeholder>;

  return (
    <div className="flex flex-col min-h-0 flex-1 overflow-hidden">
      <ScrollArea ref={viewportRef} label="Port list" axis="both" data-port-list className="min-h-0 flex-1">
        <Table aria-label="Ports">
          <TableHeader sticky>
            <TableRow>
              {COLUMNS.map(({ label, mode, fit }) => (
                <TableHead
                  key={mode}
                  column={fit ? 'fit' : 'truncate'}
                  onMouseDown={(event) => event.preventDefault()}
                  sortLabel={`Sort by ${PORT_SORT_LABELS[mode]}`}
                  onSort={() => sortBy(mode)}
                  sorted={
                    sortMode === mode
                      ? isPortSortDescending(mode, sortReversed)
                        ? 'descending'
                        : 'ascending'
                      : undefined
                  }
                >
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ key, port, process, sockets, connectionCount }) => (
              <Fragment key={key}>
                <TableRow
                  data-port-focused={key === focusedPort}
                  selected={key === focusedPort && (panelActive || 'inactive')}
                  aria-expanded={expandedPorts.has(key)}
                  onDoubleClick={() => togglePortExpanded(key)}
                  onClick={() => {
                    setFocusedPort(key, port.pid);
                    onDetails?.();
                  }}
                >
                  <TableCell column="fit">
                    <div className="flex gap-1 items-center">
                      <IconButton
                        label={`${expandedPorts.has(key) ? 'Hide' : 'Show'} connections for port ${port.local_port}, PID ${port.pid ?? 'unavailable'}`}
                        tooltip="Show individual sockets and remote endpoints"
                        icon={expandedPorts.has(key) ? <ChevronDown /> : <ChevronRight />}
                        variant="ghost"
                        size="sm"
                        aria-expanded={expandedPorts.has(key)}
                        onMouseDown={(event) => event.preventDefault()}
                        onDoubleClick={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          setFocusedPort(key, port.pid);
                          togglePortExpanded(key);
                        }}
                      />
                      <Text variant="inherit" color="inherit" mono>
                        {port.local_port}
                      </Text>
                    </div>
                  </TableCell>
                  <TableCell column="fit">{port.protocol}</TableCell>
                  <TableCell column="truncate">
                    {/* A group's addresses, one per line. */}
                    <div className="flex flex-col">
                      {port.local_address.split(', ').map((address) => (
                        <Text key={address} variant="inherit" color="inherit" lines={1}>
                          {address}
                        </Text>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell column="fit">{port.state}</TableCell>
                  <TableCell column="fit">{port.pid ?? '—'}</TableCell>
                  <TableCell column="truncate">
                    <Text variant="inherit" color="inherit" lines={1}>
                      {process?.name || (port.pid === null ? 'Unknown owner' : 'Process unavailable')}
                    </Text>
                  </TableCell>
                  <TableCell column="fit">{connectionCount}</TableCell>
                </TableRow>
                {expandedPorts.has(key) && (
                  <TableRow>
                    <TableCell colSpan={7}>
                      <div className="flex flex-col gap-2 px-3 py-2">
                        <Table aria-label={`Connections for port ${port.local_port}, PID ${port.pid ?? 'unavailable'}`}>
                          <TableHeader>
                            <TableRow>
                              <TableHead>PROTOCOL</TableHead>
                              <TableHead>LOCAL ADDRESS</TableHead>
                              <TableHead>STATE</TableHead>
                              <TableHead>REMOTE ADDRESS</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {sockets.map((socket) => (
                              <TableRow key={JSON.stringify(socket)}>
                                <TableCell>{socket.protocol}</TableCell>
                                <TableCell>{socket.local_address}</TableCell>
                                <TableCell>{socket.state}</TableCell>
                                <TableCell>
                                  {socket.remote_address ??
                                    (socket.state === 'LISTEN' ? 'Waiting for connections' : '—')}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </ScrollArea>
    </div>
  );
}
