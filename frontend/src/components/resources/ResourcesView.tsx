import { Search } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePageFocus, usePageKeys, usePageKeysHost } from '../../hooks/usePageKeys';
import { useMemoryPressure } from '../../hooks/useSysStats';
import { useSelectedRowInView } from '../../hooks/useSelectedRowInView';
import { CONNECTION_STATE_LABEL } from '../../lib/connectionState';
import { ladderOf } from '../../lib/ladder';
import { openPlace } from '../../lib/openPlace';
import { controlStep, focusSection, sectionStep, tabbables, type PageKey, type PageKeyTable } from '../../lib/pageKeys';
import { formatBytes } from '../../lib/processFormat';
import {
  buildResources,
  count,
  RESOURCE_SORTS,
  type ResourceNode,
  type ResourceRow,
  type Resources,
} from '../../lib/resources';
import { sessionPath } from '../../lib/views';
import type { ClientMessage } from '../../protocol/messages';
import type { ProcessSignal, ProcessSnapshot } from '../../protocol/process-messages';
import { useStore } from '../../state/store';
import { AlertSign } from '../../ui/Badge';
import { Divider } from '../../ui/Divider';
import { TextInput } from '../../ui/Field';
import { InfoTip } from '../../ui/InfoTip';
import { LoadingText } from '../../ui/LoadingText';
import { ScrollArea } from '../../ui/ScrollArea';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { UsageBar, type UsagePart } from '../../ui/UsageBar';
import { FilterMiss } from '../tasks/FilterMiss';
import { MachinePlots, SwapInUse } from './MachinePlots';
import { goKind, ResourceDetails } from './ResourceDetails';
import { ResourceTable } from './ResourceTable';
import { useResources } from './useResources';
import { useResourceTree } from './useResourceTree';

const NOTHING = {
  processes: [],
  ports: null,
  uncounted_panes: [],
  outside: { cpu: 0, memory: 0, disk_read: 0, disk_write: 0, processes: 0, ports: 0 },
};
const formatCores = (cpu: number) => (cpu / 100).toFixed(1);
const formatMemory = (bytes: number) => formatBytes(Math.round(bytes));

/** What the server has of CPU and memory, split by the selected row, other panes and the rest, and its other readings. */
function MachineStrip({
  snapshot,
  resources: { panes, outside },
  selected,
}: {
  snapshot: ProcessSnapshot;
  resources: Resources;
  selected: ResourceNode | undefined;
}) {
  const pressure = useMemoryPressure();
  const alert = pressure === 'critical' ? 'error' : 'warning';
  const own = selected && selected.kind !== 'idle' && selected.kind !== 'outside' ? selected : undefined;
  const parts = (of: 'cpu' | 'memory'): UsagePart[] => [
    ...(own ? [{ kind: 'selected' as const, label: own.label, value: own.usage[of] }] : []),
    {
      kind: 'other',
      label: own ? 'Other panes' : 'Panes',
      value: Math.max(0, panes[of] - (own?.usage[of] ?? 0)),
    },
    { kind: 'outside', label: 'Outside panes', value: outside.usage[of] },
  ];
  return (
    <div className="flex shrink-0 flex-col gap-x-8 gap-y-4 p-4 @7xl:flex-row">
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-x-8 gap-y-4 @3xl:grid-cols-2">
        <UsageBar
          title="CPU"
          used={formatCores(panes.cpu + outside.usage.cpu)}
          of={count(snapshot.cpu_count, 'core')}
          total={snapshot.cpu_count * 100}
          parts={parts('cpu')}
          format={formatCores}
        />
        <UsageBar
          title="Memory"
          used={formatMemory(panes.memory + outside.usage.memory)}
          of={formatMemory(snapshot.mem_total)}
          total={snapshot.mem_total}
          parts={parts('memory')}
          format={formatMemory}
          tip={
            <InfoTip label="About memory">
              The resident memory of all processes. Memory that several share counts once for each, so the sum can be
              more than is really in use.
            </InfoTip>
          }
          aside={<SwapInUse />}
          note={
            pressure && (
              <Text variant="supporting" color={alert} className="flex items-center gap-1 whitespace-nowrap">
                <AlertSign alert={alert} />
                Pressure: {pressure}
              </Text>
            )
          }
        />
      </div>
      <MachinePlots />
    </div>
  );
}

interface ResourcesCtx {
  row: ResourceRow | undefined;
  node: ResourceNode | undefined;
  open: boolean;
  filtering: boolean;
  inFilter: boolean;
  /** A control on the page has focus, rather than the view. */
  inPage: boolean;
  /** Tab from it leaves the page. */
  last: boolean;
}

/** CPU, memory, disk and ports by session, window, pane and process. */
export function ResourcesView({
  send,
  onGoToPane,
}: {
  send: (msg: ClientMessage) => void;
  onGoToPane: (paneId: string) => void;
}) {
  const navigate = useNavigate();
  const host = usePageKeysHost();
  const sessions = useStore((s) => s.allSessions);
  const agentPanes = useStore((s) => s.agentPanes);
  const { snapshot, history, sendKill, state } = useResources();
  const resources = useMemo(
    () => buildResources(sessions, snapshot ?? NOTHING, agentPanes),
    [sessions, snapshot, agentPanes],
  );
  const portsKnown = !!snapshot?.ports;
  const tree = useResourceTree(resources, history, portsKnown);
  const { rows, index, row, node, filtering } = tree;

  const rootRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const { section, inFilter, updateFocus, onBlur } = usePageFocus(rootRef, true, true);
  const { viewportRef, select: follow } = useSelectedRowInView();
  const listRef = useCallback(
    (area: HTMLDivElement | null) => {
      treeRef.current = area;
      viewportRef(area);
    },
    [viewportRef],
  );
  // Not the row's index, as sorting moves rows.
  useLayoutEffect(() => follow(0));
  // A short window scrolls the page too, not just the list in it.
  const selectedKey = row?.node.key;
  useLayoutEffect(() => {
    detailsRef.current?.scrollTo(0, 0);
    const page = rootRef.current;
    const selected = treeRef.current?.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
    if (!page || !selected || page.scrollHeight <= page.clientHeight) return;
    const { top, bottom } = page.getBoundingClientRect();
    if (selected.bottom > bottom) page.scrollTop += selected.bottom - bottom;
    // Below the table's header, as tall as a row.
    else if (selected.top - selected.height < top) page.scrollTop -= top - selected.top + selected.height;
  }, [selectedKey]);

  const focusView = () => host?.focusView();
  // Another row or a new reading can remove the focused control, and the page's keys with it.
  useLayoutEffect(() => {
    if (section === null || (document.activeElement && document.activeElement !== document.body)) return;
    focusView();
    updateFocus(null);
  });
  const step = (by: number) => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, index + by))];
    if (next) tree.select(next.node.key);
  };
  const halfPage = () => {
    const list = treeRef.current;
    const height = list?.querySelector<HTMLElement>('[data-resource-row]')?.offsetHeight;
    return list && height ? Math.max(1, Math.floor(list.clientHeight / height / 2)) : 10;
  };
  const scrollDetails = (by: 1 | -1) => () => {
    detailsRef.current?.scrollIntoView({ block: 'nearest' });
    detailsRef.current?.scrollBy({ top: detailsRef.current.clientHeight * 0.8 * by });
  };
  const go = ({ target }: ResourceNode) => {
    const session = sessions.find((session) => session.id === target?.session);
    if (target?.pane) return onGoToPane(target.pane);
    const win = target?.window
      ? session?.windows.find((win) => win.id === target.window)
      : session?.windows[session.active_window];
    if (!session || !win) return useStore.getState().showToast('It is gone', 'error');
    openPlace(
      ladderOf(useStore.getState()),
      { place: { kind: 'window', id: win.id }, route: sessionPath(session, win) },
      send,
      navigate,
    );
  };

  const tab = (back: boolean) => (_ctx: ResourcesCtx, e: KeyboardEvent<HTMLElement> | null) => {
    const root = rootRef.current?.parentElement;
    const from = (e?.target as Element | undefined) ?? document.activeElement;
    if (!root || !from) return false;
    const to = sectionStep(root, from, back);
    if (to === null) {
      if (e?.nativeEvent.isTrusted !== false) return false;
      // A tapped hint's Tab moves no focus by itself.
      const control = controlStep(root, from, back);
      if (!control) return false;
      control.focus();
      return;
    }
    if (to === 'page') host?.cyclePage(back ? -1 : 1);
    else focusSection(to);
  };
  /** Whether a focused control takes the key itself. */
  const pressed = (e: KeyboardEvent<HTMLElement> | null) =>
    !!e?.nativeEvent.isTrusted && !!(e.target as Element).closest('button');
  const scrollsDetails = (e: KeyboardEvent<HTMLElement> | null) => e?.target === detailsRef.current;

  const ctx: ResourcesCtx = {
    row,
    node,
    open: !!row && row.node.children.length > 0 && tree.isOpen(row.node),
    filtering,
    inFilter,
    inPage: section !== null,
    last: section !== null && !!rootRef.current && tabbables(rootRef.current).pop() === document.activeElement,
  };
  const listed = (ctx: ResourcesCtx) => !!ctx.row && !ctx.inFilter;
  const signal = (action: string, key: string, name: ProcessSignal, label: string): PageKey<ResourcesCtx> => ({
    action,
    keys: [key],
    label: label.toLowerCase(),
    when: (ctx) => listed(ctx) && ctx.node?.kind === 'process',
    confirm: (ctx) => {
      const process = ctx.node!.process!;
      return {
        title: `${label} process?`,
        description: `${ctx.node!.label} (PID ${process.pid}) ${name === 'kill' ? 'ends at once, without saving.' : 'is asked to exit.'}`,
        actionLabel: label,
        subject: ctx.node!.key,
      };
    },
    run: (ctx) => {
      const process = ctx.node!.process!;
      sendKill(process.pid, process.start_time, name);
    },
  });
  const table: PageKeyTable<ResourcesCtx> = [
    {
      action: 'next-section',
      keys: ['tab'],
      label: (ctx) => (ctx.last ? 'next page' : 'next control'),
      when: (ctx) => ctx.inPage,
      inFilter: true,
      run: tab(false),
    },
    {
      action: 'previous-section',
      keys: ['shift+tab'],
      label: 'previous control',
      hidden: true,
      when: (ctx) => ctx.inPage,
      inFilter: true,
      run: tab(true),
    },
    {
      action: 'resource-filter-results',
      keys: ['enter', 'down'],
      label: 'results',
      inFilter: true,
      when: (ctx) => ctx.inFilter && !!ctx.row,
      run: focusView,
    },
    {
      action: 'resource-next',
      keys: ['j', 'down'],
      hintKeys: ['j', 'k'],
      label: 'select row',
      when: listed,
      run: (_ctx, e) => (scrollsDetails(e) && e?.key === 'ArrowDown' ? false : step(1)),
    },
    {
      action: 'resource-previous',
      keys: ['k', 'up'],
      label: 'select row',
      hidden: true,
      when: listed,
      run: (_ctx, e) => (scrollsDetails(e) && e?.key === 'ArrowUp' ? false : step(-1)),
    },
    {
      action: 'resource-fold',
      keys: ['h', 'left'],
      hintKeys: ['h', 'l'],
      label: 'fold/unfold',
      when: (ctx) => listed(ctx) && (!!ctx.row!.node.children.length || !!ctx.row!.parent),
      run: (ctx) => {
        if (ctx.open) tree.toggle(ctx.row!.node);
        else if (ctx.row!.parent) tree.select(ctx.row!.parent);
      },
    },
    {
      action: 'resource-unfold',
      keys: ['l', 'right'],
      label: 'unfold',
      hidden: true,
      when: (ctx) => listed(ctx) && !!ctx.row!.node.children.length,
      run: (ctx) => {
        if (ctx.open) step(1);
        else tree.toggle(ctx.row!.node);
      },
    },
    {
      action: 'resource-toggle',
      keys: ['space'],
      label: (ctx) => (ctx.open ? 'fold' : 'unfold'),
      hidden: true,
      when: (ctx) => listed(ctx) && !!ctx.row!.node.children.length,
      run: (ctx, e) => (pressed(e) ? false : tree.toggle(ctx.row!.node)),
    },
    {
      action: 'resource-first',
      keys: ['g'],
      hintKeys: ['g', 'G'],
      label: 'first/last',
      when: listed,
      run: () => step(-rows.length),
    },
    { action: 'resource-last', keys: ['G'], label: 'last', hidden: true, when: listed, run: () => step(rows.length) },
    {
      action: 'resource-half-page-down',
      keys: ['ctrl+d'],
      label: 'half a page down',
      hidden: true,
      when: listed,
      run: () => step(halfPage()),
    },
    {
      action: 'resource-half-page-up',
      keys: ['ctrl+u'],
      label: 'half a page up',
      hidden: true,
      when: listed,
      run: () => step(-halfPage()),
    },
    {
      action: 'resource-go',
      keys: ['enter'],
      label: (ctx) => `go to ${ctx.node ? goKind(ctx.node) : 'pane'}`,
      when: (ctx) => listed(ctx) && !!ctx.node?.target,
      run: (ctx, e) => (pressed(e) ? false : go(ctx.node!)),
    },
    {
      action: 'resource-filter',
      keys: ['/'],
      label: 'filter',
      when: (ctx) => !ctx.inFilter,
      run: () => {
        filterRef.current?.focus();
        filterRef.current?.select();
      },
    },
    {
      action: 'resource-sort',
      keys: ['s'],
      label: 'sort',
      when: (ctx) => !ctx.inFilter,
      run: () => tree.setSort(RESOURCE_SORTS[(RESOURCE_SORTS.indexOf(tree.sort) + 1) % RESOURCE_SORTS.length]),
    },
    signal('resource-terminate', 'x', 'term', 'Terminate'),
    signal('resource-kill', 'X', 'kill', 'Kill'),
    {
      action: 'resource-details-down',
      keys: ['PageDown'],
      label: 'scroll the details',
      hidden: true,
      when: listed,
      run: scrollDetails(1),
    },
    {
      action: 'resource-details-up',
      keys: ['PageUp'],
      label: 'scroll the details back',
      hidden: true,
      when: listed,
      run: scrollDetails(-1),
    },
    {
      action: 'resource-filter-clear',
      keys: ['esc'],
      label: 'clear filter',
      inFilter: true,
      when: (ctx) => ctx.filtering,
      run: () => tree.setQuery(''),
    },
    {
      action: 'resource-leave',
      keys: ['esc'],
      label: 'leave controls',
      inFilter: true,
      when: (ctx) => ctx.inPage && !ctx.filtering,
      run: focusView,
    },
  ];
  const { run, confirm } = usePageKeys(table, ctx, { register: true });

  const inPanes = sessions.reduce(
    (sum, session) => sum + session.windows.reduce((n, win) => n + win.panes.length, 0),
    0,
  );
  return (
    <div
      ref={rootRef}
      data-page-section="resources"
      data-page-section-tabs
      onFocus={(e) => updateFocus(e.target)}
      onBlur={onBlur}
      className="@container h-full overflow-auto"
    >
      {confirm}
      {!snapshot ? (
        <div className="flex h-full items-center justify-center">
          <LoadingText>
            {state === 'reconnecting' ? CONNECTION_STATE_LABEL.reconnecting : 'Loading resources…'}
          </LoadingText>
        </div>
      ) : (
        // Whatever wraps above it, the tree keeps some rows. A window too short for that scrolls the page.
        <div className="flex h-full flex-col">
          <MachineStrip snapshot={snapshot} resources={resources} selected={node} />
          <Divider />
          <div className="flex flex-1 @max-4xl:flex-col">
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center gap-3 px-4 py-2 @max-lg:flex-wrap">
                <Text color="secondary" lines={1} className="min-w-0 flex-1">
                  {[
                    count(sessions.length, 'session'),
                    count(inPanes, 'pane'),
                    count(resources.panes.processes, 'process', 'processes'),
                    ...(portsKnown ? [count(resources.panes.ports, 'port')] : []),
                  ].join(' · ')}
                </Text>
                {state !== 'connected' && <LoadingText>{CONNECTION_STATE_LABEL[state]}</LoadingText>}
                <div data-page-filter className="w-60 @max-lg:w-full">
                  <TextInput
                    ref={filterRef}
                    type="search"
                    label="Filter resources"
                    hideLabel
                    size="sm"
                    icon={<Search />}
                    clearable
                    placeholder="Name, command or port"
                    value={tree.query}
                    onChange={tree.setQuery}
                  />
                </div>
              </div>
              {snapshot.ports_error && (
                <Text variant="supporting" color="error" role="alert" className="shrink-0 px-4 pb-2">
                  <StateDot shape="error" className="me-1.5 align-middle" />
                  {snapshot.ports_error}
                </Text>
              )}
              {/* Its rows add nothing to the page's height. */}
              <div className="relative min-h-42 flex-1 pointer-coarse:min-h-66">
                <ScrollArea ref={listRef} label="Resources by session" className="absolute inset-0 @container">
                  {rows.length ? (
                    <ResourceTable
                      rows={rows}
                      selected={row?.node.key}
                      isOpen={tree.isOpen}
                      panes={resources.panes}
                      portsUnknown={!portsKnown}
                      sort={tree.sort}
                      onSort={tree.setSort}
                      onSelect={(key) => {
                        tree.select(key);
                        focusView();
                      }}
                      onToggle={(node) => {
                        tree.select(node.key);
                        tree.toggle(node);
                        focusView();
                      }}
                    />
                  ) : (
                    <FilterMiss
                      title="Nothing matches the filter."
                      onClear={() => {
                        tree.setQuery('');
                        filterRef.current?.focus();
                      }}
                    />
                  )}
                </ScrollArea>
              </div>
            </div>
            <Divider vertical className="@max-4xl:h-px @max-4xl:w-full" />
            {node && (
              <div className="relative w-104 shrink-0 @max-4xl:w-full">
                <ScrollArea
                  ref={detailsRef}
                  label="Details"
                  className="absolute inset-0 @max-4xl:relative @max-4xl:max-h-[max(--spacing(64),30vh)]"
                >
                  <ResourceDetails
                    key={node.key}
                    node={node}
                    history={history}
                    portsUnknown={!portsKnown}
                    sort={tree.sort}
                    onSelect={(key) => {
                      tree.reveal(key);
                      focusView();
                    }}
                    onGo={() => run('resource-go')}
                    onTerminate={() => run('resource-terminate')}
                  />
                </ScrollArea>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
