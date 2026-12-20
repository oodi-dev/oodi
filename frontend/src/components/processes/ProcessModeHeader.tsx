import { Activity, Network } from 'lucide-react';
import { clsx } from 'clsx';
import { HStack } from '@astryxdesign/core/Layout';
import { Icon } from '@astryxdesign/core/Icon';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import { Button } from '@astryxdesign/core/Button';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { NARROW_QUERY, TOUCH_QUERY } from '@/lib/touch';
import { useProcessStore } from '@/state/processStore';
import { formatBytes } from '@/lib/processFormat';
import { isPortSortDescending, PORT_SORT_LABELS } from '@/lib/portRows';
import { isProcessSortDescending, PROCESS_SORT_LABELS } from '@/lib/processTree';
import { LoadingText } from '../LoadingText';
import { CONNECTION_STATE_LABEL, type ConnectionState } from '@/lib/connectionState';

/** What the list is restricted to, which the list can clear. */
export function ScopeToken({ label, className }: { label: string; className?: string }) {
  const listActive = useProcessStore((s) => s.panel === 'list');
  const clearScope = useProcessStore((s) => s.clearScope);
  return (
    <Token size="sm" color="blue" label={label} className={className} onRemove={listActive ? clearScope : undefined} />
  );
}

/** The server's cores, memory, and load. */
function HostSummary({ className }: { className?: string }) {
  const snapshot = useProcessStore((s) => s.snapshot);
  if (!snapshot) return null;
  const memoryPercent = snapshot.mem_total > 0 ? (snapshot.mem_used / snapshot.mem_total) * 100 : 0;
  return (
    <Text size="sm" color="secondary" hasTabularNumbers className={className}>
      <span className="whitespace-nowrap">{snapshot.cpu_count} cores ·</span>{' '}
      <span className="whitespace-nowrap">
        {memoryPercent.toFixed(0)}% / {formatBytes(snapshot.mem_total)} ·
      </span>{' '}
      <span className="whitespace-nowrap">load {snapshot.load_average[0].toFixed(2)}</span>
    </Text>
  );
}

/** The header's second line on narrow screens: the summary, or the connection's state in its place. */
export function ProcessSummaryLine({ connectionState }: { connectionState: ConnectionState }) {
  return (
    // Keeps a line before the first snapshot, so the list doesn't move.
    <HStack vAlign="center" className="min-h-[1.5em] min-w-0 basis-full" data-process-summary>
      {connectionState === 'connected' ? (
        <HostSummary />
      ) : (
        <LoadingText>{CONNECTION_STATE_LABEL[connectionState]}</LoadingText>
      )}
    </HStack>
  );
}

export function ProcessModeHeader({
  connectionState,
  count,
  scope,
}: {
  connectionState: ConnectionState;
  /** Listed processes or ports, before any filter; null until known. */
  count: number | null;
  /** What the list is restricted to, if the header shows it. */
  scope?: string;
}) {
  const viewMode = useProcessStore((s) => s.viewMode);
  const touch = useMediaQuery(TOUCH_QUERY);
  // Narrow screens have no room for the sort, which the column headers show,
  // and put the rest in a `ProcessSummaryLine`.
  const narrow = useMediaQuery(NARROW_QUERY);
  const portSortMode = useProcessStore((s) => s.portSortMode);
  const portSortReversed = useProcessStore((s) => s.portSortReversed);
  const setPortSortMode = useProcessStore((s) => s.setPortSortMode);
  const sortMode = useProcessStore((s) => s.sortMode);
  const sortReversed = useProcessStore((s) => s.sortReversed);
  const treeMode = useProcessStore((s) => s.treeMode);
  const followFocus = useProcessStore((s) => s.followFocus);
  const filterQuery = useProcessStore((s) => s.filterQuery);
  const filterActive = useProcessStore((s) => s.filterActive);

  const listenersFirst = viewMode === 'ports' && portSortMode !== 'listeners' && (
    <Button
      label="Sort by listeners first"
      variant="ghost"
      size="sm"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setPortSortMode('listeners')}
    >
      Listeners first
    </Button>
  );

  return (
    <HStack
      gap={2}
      vAlign="center"
      wrap={narrow ? 'wrap' : 'nowrap'}
      className={clsx('min-w-0 flex-1 overflow-hidden', narrow && 'min-h-7 gap-y-0.5')}
    >
      <Icon icon={viewMode === 'ports' ? Network : Activity} size="sm" color="secondary" />
      <Text weight="medium" textWrap="nowrap">
        {viewMode === 'ports' ? 'Ports' : 'Processes'}
      </Text>
      {count !== null && (
        <Text size="sm" color="secondary" textWrap="nowrap" data-process-count>
          {count}
        </Text>
      )}
      {!narrow && (
        <Token
          size="sm"
          label={
            viewMode === 'ports'
              ? `sort: ${PORT_SORT_LABELS[portSortMode]}${portSortMode === 'listeners' ? '' : isPortSortDescending(portSortMode, portSortReversed) ? ' ▼' : ' ▲'}`
              : `sort: ${PROCESS_SORT_LABELS[sortMode]} ${isProcessSortDescending(sortMode, sortReversed) ? '▼' : '▲'}`
          }
        />
      )}
      {!narrow && listenersFirst}
      {viewMode === 'processes' && <Token size="sm" label={treeMode ? 'tree' : 'flat'} />}
      {followFocus && <Token size="sm" color="blue" label="follow" />}
      {scope && <ScopeToken label={scope} className="max-w-[20ch] flex-none" />}
      {/* Touch screens show the filter's input instead. */}
      {filterActive && !touch && (
        <Text size="sm" color="secondary" textWrap="nowrap" className={narrow ? 'max-w-full truncate' : undefined}>
          Filter: <Text size="sm">{filterQuery || '…'}</Text>
        </Text>
      )}
      {/* Too wide to share a line at 320px. */}
      {narrow && listenersFirst}
      {!narrow && (
        <>
          {connectionState !== 'connected' && <LoadingText>{CONNECTION_STATE_LABEL[connectionState]}</LoadingText>}
          <HostSummary className="ml-auto min-w-0 truncate" />
        </>
      )}
    </HStack>
  );
}
