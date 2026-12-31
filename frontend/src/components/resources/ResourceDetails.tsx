import { ArrowRight, OctagonX } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { UNCOUNTED } from '../../lib/paneUsage';
import { formatBytes, formatCpu, formatElapsed } from '../../lib/processFormat';
import {
  HISTORY,
  loadHistory,
  processesIn,
  sortNodes,
  type LoadSample,
  type Ranks,
  type ResourceNode,
  type ResourceSort,
} from '../../lib/resources';
import { Button } from '../../ui/Button';
import { CodeBlock } from '../../ui/Code';
import { HistoryPlot } from '../../ui/HistoryPlot';
import { MetadataItem, MetadataList } from '../../ui/MetadataList';
import { Table, TableBody, TableCell, TableRow } from '../../ui/Table';
import { Heading, Text } from '../../ui/Text';
import { formatRate } from './ResourceTable';

const KINDS: Record<ResourceNode['kind'], string> = {
  session: 'Session',
  window: 'Window',
  pane: 'Pane',
  process: 'Process',
  idle: 'Each under 1% CPU and 50 MB',
  outside: 'Everything else',
};

/** What Go to opens from a row. */
export const goKind = (node: ResourceNode) => (node.kind === 'process' ? 'pane' : node.kind);

const TOP = 6;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5">
      <Heading level={4}>{title}</Heading>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Text color="secondary">{label}</Text>
      {children}
    </div>
  );
}

/** The busiest of a row's processes, which keep their places while they are about as busy. */
function useTopProcesses(node: ResourceNode, sort: ResourceSort, history: (LoadSample | null)[]) {
  const ranks = useRef<{ sort: ResourceSort; ranks: Ranks }>({ sort, ranks: new Map() });
  if (ranks.current.sort !== sort) ranks.current = { sort, ranks: new Map() };
  const flat = processesIn(node).map((process) => ({ ...process, children: [] }));
  const sorted = sortNodes(flat, sort, history, ranks.current.ranks);
  ranks.current.ranks = sorted.ranks;
  return sorted.nodes;
}

export function ResourceDetails({
  node,
  history,
  portsUnknown,
  sort,
  onSelect,
  onGo,
  onTerminate,
}: {
  /** Another node needs another `key`. */
  node: ResourceNode;
  history: (LoadSample | null)[];
  portsUnknown: boolean;
  sort: ResourceSort;
  /** Selects a process's row. */
  onSelect: (key: string) => void;
  onGo: () => void;
  onTerminate: () => void;
}) {
  const processes = useTopProcesses(node, sort, history);
  const { usage } = node;
  const process = node.kind === 'process' ? node.process : undefined;
  const summary = node.kind === 'idle' || node.kind === 'outside';
  const loads = loadHistory(history, node);
  const place = process ? undefined : (node.cwd ?? node.detail);
  return (
    <div className="flex flex-col gap-5 p-4">
      <div className="flex flex-col gap-1">
        <Text variant="supporting">
          {KINDS[node.kind]}
          {node.kind === 'idle' && (portsUnknown ? ', ports unknown' : ', without ports')}
        </Text>
        <Heading level={2} mono={!summary} className="wrap-anywhere">
          {node.label}
        </Heading>
        {place && (
          <Text color="secondary" mono={!summary} className="wrap-anywhere">
            {place}
          </Text>
        )}
        {node.uncounted && <Text color="secondary">{UNCOUNTED}.</Text>}
      </div>
      {node.kind === 'outside' ? (
        <>
          <Text as="p" color="secondary">
            The system, other apps, oodi itself, and daemons that detached from the pane that started them. They are
            here so the totals add up.
          </Text>
          <div className="grid grid-cols-2 gap-4">
            <Fact label="CPU">
              <Text mono>{formatCpu(usage.cpu)}</Text>
            </Fact>
            <Fact label="Memory">
              <Text mono>{formatBytes(usage.memory)}</Text>
            </Fact>
          </div>
        </>
      ) : (
        <>
          {node.target && (
            <div className="flex flex-wrap gap-2">
              <Button icon={<ArrowRight />} data-page-action="resource-go" onClick={onGo}>
                {`Go to ${goKind(node)}`}
              </Button>
              {process && (
                <Button
                  variant="destructive"
                  icon={<OctagonX />}
                  data-page-action="resource-terminate"
                  onClick={onTerminate}
                >
                  Terminate
                </Button>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-4">
            <Fact label="CPU">
              <Heading level={3} mono>
                {formatCpu(usage.cpu)}
              </Heading>
              <HistoryPlot
                label="CPU"
                period="Last minute"
                values={loads.map((load) => load && load.cpu)}
                cols={HISTORY}
                floor={10}
                format={formatCpu}
              />
            </Fact>
            <Fact label="Memory">
              <Heading level={3} mono>
                {formatBytes(usage.memory)}
              </Heading>
              <HistoryPlot
                label="Memory"
                period="Last minute"
                values={loads.map((load) => load && load.memory)}
                cols={HISTORY}
                floor={2 ** 20}
                format={formatBytes}
              />
            </Fact>
            <Fact label="Disk read">
              <Text mono>{formatRate(usage.diskRead)}</Text>
            </Fact>
            <Fact label="Disk written">
              <Text mono>{formatRate(usage.diskWrite)}</Text>
            </Fact>
          </div>
          {node.ports.length > 0 && (
            <Section title="Ports">
              <ul className="flex flex-col gap-1">
                {node.ports.map((port) => (
                  <li
                    key={`${port.protocol} ${port.addresses.join()}`}
                    className="flex flex-wrap items-baseline gap-x-2"
                  >
                    <Text mono className="wrap-anywhere">
                      {port.addresses.join(', ')}
                    </Text>
                    <Text variant="supporting" mono className="wrap-anywhere">
                      {[port.protocol === 'TCP' ? '' : port.protocol, port.names.join(', ')].filter(Boolean).join(' ')}
                    </Text>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {process ? (
            <>
              <MetadataList dense aria-label="Process">
                <MetadataItem label="PID">
                  <Text mono>{process.pid}</Text>
                </MetadataItem>
                <MetadataItem label="Parent">
                  <Text mono>{process.parent_pid ?? '—'}</Text>
                </MetadataItem>
                <MetadataItem label="Running for">{formatElapsed(process)}</MetadataItem>
              </MetadataList>
              <Section title="Command">
                <CodeBlock code={process.command} label="Command" wrap size="sm" />
              </Section>
            </>
          ) : (
            processes.length > 0 && (
              <Section title={processes.length > TOP ? `Top processes of ${processes.length}` : 'Processes'}>
                <Table rounded aria-label="Top processes" className="-mx-2 w-auto">
                  <TableBody>
                    {processes.slice(0, TOP).map((row) => (
                      <TableRow key={row.key} onClick={() => onSelect(row.key)}>
                        <TableCell column="truncate">
                          <Text mono lines={1}>
                            {row.label}
                          </Text>
                        </TableCell>
                        <TableCell column="fit" align="end" digits={7}>
                          {formatCpu(row.usage.cpu)}
                        </TableCell>
                        <TableCell column="fit" align="end" digits={7}>
                          {formatBytes(row.usage.memory)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Section>
            )
          )}
        </>
      )}
    </div>
  );
}
