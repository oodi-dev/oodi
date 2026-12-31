import { Bot } from 'lucide-react';
import type { ReactNode } from 'react';
import { cliLabel } from '../../lib/agents';
import { UNCOUNTED, type Usage } from '../../lib/paneUsage';
import { formatBytes, formatCpu } from '../../lib/processFormat';
import type { ResourceNode, ResourceRow, ResourceSort } from '../../lib/resources';
import { progressDots } from '../../ui/dots';
import { DotPlot } from '../../ui/MeterRow';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../ui/Table';
import { Text } from '../../ui/Text';
import { Token } from '../../ui/Token';
import { Tooltip } from '../../ui/Tooltip';
import { FoldButton } from '../../ui/Viewer';
import { AGENTS } from '../AgentIcon';

export const formatRate = (bytes: number) => (bytes >= 1024 ? `${formatBytes(bytes)}/s` : '—');

const SHARE_COLS = 16;
/** A smaller share shows no dots. */
const LEAST_SHARE = 0.004;

/** A reading, and its share of what all panes use. */
function Reading({ text, share }: { text: string; share: number }) {
  return (
    <span className="flex items-center justify-end gap-2.5">
      {text}
      <span className="@max-3xl:hidden">
        <DotPlot
          name="share"
          dots={progressDots(share > LEAST_SHARE ? Math.min(1, share) : 0, SHARE_COLS)}
          cols={SHARE_COLS}
          rows={2}
          live
        />
      </span>
    </span>
  );
}

function Ports({ node, unknown }: { node: ResourceNode; unknown: boolean }) {
  if (unknown) return node.kind === 'process' ? null : '?';
  if (node.kind === 'outside') return <Text variant="supporting">{node.usage.ports || ''}</Text>;
  const numbers = [...new Set(node.ports.map((port) => port.port))];
  return (
    <span className="flex gap-1">
      {numbers.slice(0, 2).map((port) => (
        <Token key={port} color="blue">{`:${port}`}</Token>
      ))}
      {numbers.length > 2 && <Token>{`+${numbers.length - 2}`}</Token>}
    </span>
  );
}

const COLUMNS: { sort: ResourceSort; label: string; tip?: string; digits?: number; className?: string }[] = [
  { sort: 'name', label: 'Session' },
  { sort: 'disk', label: 'Disk', tip: 'Read and written', digits: 10, className: '@max-2xl:hidden' },
  {
    sort: 'cpu',
    label: 'CPU',
    tip: '100% is one core. The bar is the share of what all panes use.',
    digits: 7,
  },
  {
    sort: 'memory',
    label: 'Memory',
    tip: 'Resident memory. The bar is the share of what all panes use.',
    digits: 7,
  },
];

export function ResourceTable({
  rows,
  selected,
  isOpen,
  panes,
  portsUnknown,
  sort,
  onSort,
  onSelect,
  onToggle,
}: {
  rows: ResourceRow[];
  /** The selected row's key. */
  selected: string | undefined;
  isOpen: (node: ResourceNode) => boolean;
  /** What all panes use. */
  panes: Usage;
  portsUnknown: boolean;
  sort: ResourceSort;
  onSort: (sort: ResourceSort) => void;
  onSelect: (key: string) => void;
  onToggle: (node: ResourceNode) => void;
}) {
  const head = ({ sort: by, label, tip, digits, className }: (typeof COLUMNS)[number]) => {
    const name: ReactNode = tip ? (
      <Tooltip content={tip}>
        <span>{label}</span>
      </Tooltip>
    ) : (
      label
    );
    return (
      <TableHead
        key={by}
        data-page-action="resource-sort"
        column={by === 'name' ? 'truncate' : 'fit'}
        align={by === 'name' ? 'start' : 'end'}
        digits={digits}
        className={className}
        onSort={() => onSort(by)}
        sorted={sort !== by ? undefined : by === 'name' ? 'ascending' : 'descending'}
      >
        {name}
      </TableHead>
    );
  };
  return (
    <Table rounded role="treegrid" aria-label="Resources by session" className="px-2">
      <TableHeader sticky>
        <TableRow>
          {head(COLUMNS[0])}
          <TableHead column="fit" className="@max-lg:hidden">
            Ports
          </TableHead>
          {COLUMNS.slice(1).map(head)}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ node, depth }) => {
          const { usage, agent, uncounted } = node;
          const summary = node.kind === 'idle' || node.kind === 'outside';
          const Agent = agent && ((agent.agent && AGENTS.get(agent.agent)?.icon) || Bot);
          const open = isOpen(node);
          const share = (part: number, whole: number) => (node.kind === 'outside' || !whole ? 0 : part / whole);
          return (
            <TableRow
              key={node.key}
              data-resource-row={node.key}
              aria-level={depth + 1}
              aria-expanded={node.children.length ? open : undefined}
              selected={node.key === selected}
              muted={summary}
              emphasized={node.kind === 'session'}
              onClick={() => onSelect(node.key)}
              onDoubleClick={() => node.children.length && onToggle(node)}
            >
              <TableCell column="truncate">
                <div
                  data-page-action="resource-toggle"
                  className="flex min-w-0 items-center gap-1.5"
                  // Deep trees leave room for the name in a narrow window.
                  style={{ paddingInlineStart: `min(${depth}rem, 40%)` }}
                >
                  {node.children.length ? (
                    <FoldButton collapsed={!open} label={node.label} onToggle={() => onToggle(node)} />
                  ) : (
                    <span aria-hidden className="w-4 shrink-0 pointer-coarse:w-6" />
                  )}
                  <Text variant="inherit" mono={!summary} lines={1}>
                    {node.label}
                  </Text>
                  {Agent && (
                    <Tooltip content={`${agent.agent ? cliLabel(agent.agent) : 'Agent'}, ${agent.state}`}>
                      <Text color="secondary" className="flex shrink-0">
                        <Agent className="size-3.5" />
                      </Text>
                    </Tooltip>
                  )}
                  {uncounted && (
                    <Tooltip content={UNCOUNTED}>
                      <Text variant="supporting" lines={1}>
                        {uncounted}
                      </Text>
                    </Tooltip>
                  )}
                  {/* Only takes what the others leave. */}
                  <Text variant="supporting" mono={!summary} lines={1} className="flex-1">
                    {node.kind === 'process' ? node.process?.command : node.detail}
                  </Text>
                </div>
              </TableCell>
              <TableCell column="fit" className="@max-lg:hidden">
                <Ports node={node} unknown={portsUnknown} />
              </TableCell>
              <TableCell column="fit" align="end" digits={10} className="@max-2xl:hidden">
                {formatRate(usage.diskRead + usage.diskWrite)}
              </TableCell>
              <TableCell column="fit" align="end" digits={7}>
                <Reading text={usage.processes ? formatCpu(usage.cpu) : '—'} share={share(usage.cpu, panes.cpu)} />
              </TableCell>
              <TableCell column="fit" align="end" digits={7}>
                <Reading
                  text={usage.processes ? formatBytes(usage.memory) : '—'}
                  share={share(usage.memory, panes.memory)}
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
