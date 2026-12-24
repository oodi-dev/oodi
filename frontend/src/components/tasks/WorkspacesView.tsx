import { paneOwner } from '../../lib/needsYou';
import { taskRef, taskStatus } from '../../lib/tasks';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { FilterMiss } from './FilterMiss';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { Banner } from '@astryxdesign/core/Banner';
import { Badge } from '@astryxdesign/core/Badge';
import { Link } from '@astryxdesign/core/Link';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { ArrowLeft, FolderGit2, Plus } from 'lucide-react';
import { NARROW_QUERY } from '../../lib/touch';
import type { CleanupReason, Workspace, WorkspaceAction } from '../../generated/protocol';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { formatSince } from '../../lib/agentGroups';
import { epicPath, taskPath } from '../../lib/views';
import {
  WORKSPACE_GROUP_LABELS,
  describeReason,
  groupWorkspaces,
  isStale,
  matchesWorkspaceFilter,
  nextStale,
  ownerEpic,
  ownerTask,
  workspaceAction,
  workspaceAgentLabel,
  workspaceRef,
  workspaceStatus,
} from '../../lib/workspaces';
import type { NewRequest } from '../../lib/newItem';
import { NewTaskDialog } from './NewTaskDialog';
import { useNavigate } from 'react-router-dom';
import { TaskAgent } from './TaskAgent';
import { AgentSplit } from './AgentSplit';
import { CollapsibleText } from './TasksView';
import { RouterLink } from '../RouterLink';
import { EpicBadge, TaskBadge, useRemember } from './References';
import { AgentStatusBadge } from '../PaneTitleBar';
import { usePageFocus, usePageKeys, usePageKeysHost } from '../../hooks/usePageKeys';
import {
  controlStep,
  focusedRow,
  focusSection,
  referenceKeys,
  sectionStep,
  type PageKeyTable,
} from '../../lib/pageKeys';

interface Props {
  send: (msg: ClientMessage) => void;
  request: (msg: ClientMessage) => Promise<string | null>;
  /** Shows the pane in its window. */
  onGoToPane: (paneId: string) => void;
  /** The workspace the URL selects. */
  selectedId: number | null;
  onSelect: (id: number | null, replace?: boolean) => void;
  /** Opens the New dialog. */
  onNew: (request: NewRequest) => void;
}

/** A cleanup refused, for the user to force or keep: what it would lose. */
interface Refusal {
  reasons: CleanupReason[];
}

// Whether the Stale group is collapsed, per browser tab.
const STALE_COLLAPSED_KEY = 'oodi-workspaces-stale-collapsed';

function loadStaleCollapsed(): boolean {
  try {
    return sessionStorage.getItem(STALE_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveStaleCollapsed(collapsed: boolean) {
  try {
    if (collapsed) sessionStorage.setItem(STALE_COLLAPSED_KEY, '1');
    else sessionStorage.removeItem(STALE_COLLAPSED_KEY);
  } catch {
    // Storage may be unavailable; collapsing still works for this page.
  }
}

/** The time in Unix seconds, updated each minute and at `wake`, when a workspace turns stale. */
function useNow(wake: (now: number) => number | null) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  const next = wake(now);
  useEffect(() => {
    const update = () => setNow(Date.now() / 1000);
    const timer = window.setInterval(update, 60_000);
    // Capped, as setTimeout overflows past about 24 days.
    const at = next == null ? null : window.setTimeout(update, Math.min(next * 1000 - Date.now() + 50, 2 ** 30));
    return () => {
      window.clearInterval(timer);
      if (at != null) window.clearTimeout(at);
    };
  }, [next]);
  return now;
}

/** What the selected workspace allows, as its buttons show it. */
interface Allowed {
  open: boolean;
  promote: boolean;
  retry: boolean;
  cleanUp: boolean;
  keepBranch: boolean;
  delete: boolean;
}

function allowed(ws: Workspace | undefined, epicState: string | undefined): Allowed {
  if (!ws) return { open: false, promote: false, retry: false, cleanUp: false, keepBranch: false, delete: false };
  const cleanedUp = ws.phase === 'cleaned_up';
  const standalone = ws.owner == null;
  // A planner's goes with its epic: retried while it's open, cleaned up once it closed.
  const planner = ownerEpic(ws) != null;
  const released = planner && epicState !== 'open';
  const usable = ws.phase === 'active' && !ws.missing;
  const cleanUp = (standalone || released) && !cleanedUp && ws.phase !== 'setup';
  return {
    open: usable,
    promote: standalone && usable,
    retry:
      (standalone || (planner && !released)) && (ws.phase === 'error' || (ws.phase === 'active' && !!ws.agent?.error)),
    cleanUp,
    keepBranch: cleanUp && ws.own_branch && !!ws.branch && !ws.missing,
    delete: (standalone || planner) && cleanedUp,
  };
}

interface WorkspacesCtx {
  selected: Workspace | undefined;
  can: Allowed;
  /** Its prompt: whether it has a Show more toggle, and whether it shows whole. */
  prompt: { toggle: boolean; open: boolean };
  /** Its agent's chat is hidden, for its terminal. */
  chatHidden: boolean;
  /** Fit to this screen, when its agent's terminal offers it. */
  fit: { fit: () => void } | null;
  /** What sent the selected workspace's request of this type, while it runs. */
  busy: (type: WorkspaceAction['type']) => string | undefined;
  refusal: Refusal | undefined;
  agentPane: string | null;
  /** The stale workspaces listed, which Clean up stale takes. */
  stale: Workspace[];
  /** Clean up stale is under way. */
  cleaningUpStale: boolean;
  /** The section with focus. */
  section: string | null;
  /** A link in a row has focus. */
  inReference: boolean;
  /** The filter field has focus. */
  inFilter: boolean;
  filtering: boolean;
  narrow: boolean;
  showList: boolean;
  showDetail: boolean;
}

/** The Workspaces page: worktrees and windows oodi tracks, standalone ones and tasks'. */
export function WorkspacesView({ send, request, onGoToPane, selectedId, onSelect, onNew }: Props) {
  const navigate = useNavigate();
  const host = usePageKeysHost();
  const workspaces = useStore((s) => s.workspaces);
  const allSessions = useStore((s) => s.allSessions);
  const epics = useStore((s) => s.epics);
  const tasks = useStore((s) => s.tasks);
  const names = useStore((s) => s.memberNames);
  const agentPanes = useStore((s) => s.agentPanes);
  const cleaningUpStale = useStore((s) => s.cleaningUpStale);
  const staleDays = useStore((s) => s.config?.workspace_stale_after_days ?? 3);
  const now = useNow((now) => nextStale(workspaces, staleDays, now));
  const [filter, setFilter] = useState(() => host?.restored()?.filter ?? '');
  useEffect(() => host?.keep({ filter }));
  const filtering = filter.trim() !== '';
  const shown = useMemo(() => workspaces.filter((ws) => matchesWorkspaceFilter(ws, filter)), [workspaces, filter]);
  const groups = useMemo(() => groupWorkspaces(shown, staleDays, now), [shown, staleDays, now]);
  const [staleCollapsed, setStaleCollapsed] = useState(loadStaleCollapsed);
  const staleMembers = groups.find(([group]) => group === 'stale')?.[1] ?? [];
  // A filter holds the Stale group open; a selected stale workspace stays selected while it's hidden.
  const staleForced = filtering;
  const staleShown = !staleCollapsed || staleForced;
  const toggleStale = () => {
    setStaleCollapsed(staleShown);
    saveStaleCollapsed(staleShown);
    // A hidden row's focus goes to the list.
    const row = document.activeElement?.closest('[data-workspace-group="stale"] [data-workspace-row]');
    if (row && staleShown)
      requestAnimationFrame(() => {
        const list = sectionNamed('list');
        if (list) focusSection(list);
      });
  };
  const ordered = useMemo(
    () => groups.flatMap(([group, members]) => (group === 'stale' && !staleShown ? [] : members)),
    [groups, staleShown],
  );
  const narrow = useMediaQuery(NARROW_QUERY);
  const selected = workspaces.find((ws) => ws.id === selectedId) ?? (narrow ? undefined : ordered[0]);
  const workspacesLoaded = useStore((s) => s.workspacesLoaded);
  const nothing = workspacesLoaded && workspaces.length === 0;
  const showList = !nothing && (!narrow || !selected);
  const showDetail = !!selected || nothing || !narrow;
  const epicState = (ws: Workspace | undefined) => {
    const epic = ws && ownerEpic(ws);
    return epic == null ? undefined : epics.find((e) => e.id === epic)?.state;
  };

  const windows = allSessions.flatMap((s) => s.windows);
  const panes = new Map(windows.flatMap((w) => w.panes.map((p) => [p.id, p] as const)));
  const findPane = (id: string | null | undefined) => (id ? panes.get(id) : undefined);
  const activity = (ws: Workspace, detail = false) => {
    const task = tasks.find((t) => t.id === ownerTask(ws));
    const live = ws.phase !== 'cleaned_up';
    const primary = live && ws.agent?.pane_id;
    const agents = live
      ? (windows.find((w) => w.id === ws.window_id)?.panes ?? [])
          .filter((p) => p.id === primary || agentPanes.has(p.id) || p.agent_status.state === 'blocked')
          .sort((a, b) => Number(b.agent_status.state === 'blocked') - Number(a.agent_status.state === 'blocked'))
      : [];
    const status = workspaceStatus(ws);
    const message = task?.attention?.message;
    return (
      <>
        <HStack gap={1.5} wrap="wrap" vAlign="center">
          {/* A row is a button: it has the link beside it. */}
          {detail && <OwnerBadge ws={ws} />}
          {task && (
            <Text type="supporting" className="min-w-0 [overflow-wrap:anywhere]">
              {taskStatus(task)}
            </Text>
          )}
          {primary && !panes.has(primary) && (
            <span data-workspace-agent="closed">
              <Badge label="Agent closed" variant="neutral" />
            </span>
          )}
          {((!task && !agents.length) || status !== 'Active') && (
            <Text type="supporting" data-workspace-status>
              {status}
            </Text>
          )}
        </HStack>
        {task && task.title !== ws.title && (
          <Text type="supporting" maxLines={detail ? undefined : 1} className="[overflow-wrap:anywhere]">
            {task.title}
          </Text>
        )}
        {message && !agents.some((p) => p.agent_status.message === message) && (
          <Text type="supporting" maxLines={detail ? undefined : 2} className="[overflow-wrap:anywhere]">
            {message}
          </Text>
        )}
        {agents.map((pane) => {
          const status = pane.agent_status;
          const { role } = paneOwner(pane, ws, epics, tasks);
          const label = [role, pane.owner && names.get(pane.owner)].filter(Boolean).join(' · ');
          const text = status.message?.trim() || (status.state === 'blocked' ? 'Waiting for input' : status.background);
          return (
            <VStack gap={0.5} key={pane.id} data-workspace-pane={pane.id}>
              <HStack gap={1} vAlign="center" wrap="wrap">
                <span data-workspace-agent={status.state} className="flex min-w-0">
                  <AgentStatusBadge status={status} className="min-w-0" />
                </span>
                <Text type="supporting" maxLines={detail ? undefined : 1} className="min-w-0 [overflow-wrap:anywhere]">
                  {label}
                </Text>
                {detail && status.state === 'blocked' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    label={`Open ${role.toLowerCase()}`}
                    onClick={() => onGoToPane(pane.id)}
                  />
                )}
              </HStack>
              {text && (
                <Text type="supporting" maxLines={detail ? undefined : 2} className="[overflow-wrap:anywhere]">
                  {text}
                </Text>
              )}
            </VStack>
          );
        })}
      </>
    );
  };
  const paneExists = (paneId: string | null | undefined) => !!findPane(paneId);

  // Actions awaiting their result, so a second click doesn't send another.
  // Each has what sent it: cleanups name their key table action, as only its button shows loading.
  const sent = useRef(new Map<string, string>());
  const [busy, setBusy] = useState<ReadonlyMap<string, string>>(sent.current);
  // Refused cleanups by workspace, to clean up anyway or keep.
  const [refusals, setRefusals] = useState<ReadonlyMap<number, Refusal>>(new Map());
  const setRefusal = (id: number, refusal: Refusal | null) =>
    setRefusals((all) => {
      const next = new Map(all);
      if (refusal) next.set(id, refusal);
      else next.delete(id);
      return next;
    });
  // Whether cleanup keeps the selected workspace's branch.
  const [keepBranch, setKeepBranch] = useState<{ id: number; keep: boolean } | null>(null);
  const keepsBranch = !!selected && keepBranch?.id === selected.id && keepBranch.keep;
  // Whether the selected workspace's prompt shows whole, and whether it has a toggle.
  const [promptOpen, setPromptOpen] = useState<{ id: number; open: boolean } | null>(null);
  const [promptToggle, setPromptToggle] = useState<{ id: number; shown: boolean } | null>(null);
  // Fit to this screen, while the agent's terminal offers it.
  const [agentClaim, setAgentClaim] = useState<{ fit: () => void } | null>(null);
  const chatHidden = useStore((s) => s.chatHidden);
  // A workspace whose window is being reopened, to go to once its shell shows.
  const [opening, setOpening] = useState<number | null>(null);
  // The workspace being made a task.
  const [promoting, setPromoting] = useState<number | null>(null);

  const act = async (id: number, action: WorkspaceAction, by: string = action.type) => {
    const key = `${id}:${action.type}`;
    if (sent.current.has(key)) return null;
    sent.current.set(key, by);
    setBusy(new Map(sent.current));
    try {
      return await workspaceAction(id, action);
    } finally {
      sent.current.delete(key);
      setBusy(new Map(sent.current));
    }
  };

  // Whether the page still shows: Clean up stale goes on after it closes.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Cleans up each in turn; refusals are kept on each workspace, to force or keep. */
  const cleanUp = async (ids: number[], force: boolean, keepBranch: boolean, batch = false) => {
    const by = batch ? 'workspaces-clean-up-stale' : force ? 'workspace-clean-up-anyway' : 'workspace-clean-up';
    let cleaned = 0;
    let failed = 0;
    const refused: number[] = [];
    for (const id of ids) {
      const result = await act(id, { type: 'clean_up', force, keep_branch: keepBranch }, by);
      // Already under way.
      if (!result) continue;
      if (result.ok) {
        cleaned++;
        setRefusal(id, null);
        continue;
      }
      // Only reasons can be overridden; other errors are reported.
      if (result.reasons.length === 0) {
        failed++;
        useStore.getState().showToast(result.error, 'error');
      } else {
        refused.push(id);
        setRefusal(id, { reasons: result.reasons });
      }
    }
    if (!batch) return;
    const toast = useStore.getState().showToast;
    const total = ids.length;
    if (refused.length > 0) {
      toast(
        `${refused.length} of ${total} ${total === 1 ? 'workspace wasn’t' : 'workspaces weren’t'} cleaned up: see what ${refused.length === 1 ? 'it' : 'each'} would lose`,
        'attention',
      );
      // The first, to see what it would lose, unless the user left the page meanwhile.
      if (mounted.current) onSelect(refused[0], true);
    } else if (cleaned === total) toast(`Cleaned up ${total} ${total === 1 ? 'workspace' : 'workspaces'}`, 'success');
    else if (cleaned > 0) toast(`Cleaned up ${cleaned} of ${total} workspaces; ${failed} failed`, 'error');
  };

  const cleanUpStale = async (ids: number[]) => {
    const { cleaningUpStale, setCleaningUpStale } = useStore.getState();
    if (cleaningUpStale) return;
    setCleaningUpStale(true);
    try {
      await cleanUp(ids, false, false, true);
    } finally {
      setCleaningUpStale(false);
    }
  };

  const open = async (ws: Workspace) => {
    const pane = ws.shell_pane ?? null;
    if (paneExists(pane)) {
      onGoToPane(pane!);
      return;
    }
    const result = await act(ws.id, { type: 'open' });
    if (result && !result.ok) useStore.getState().showToast(result.error, 'error');
    else setOpening(ws.id);
  };
  // The reopened window reaches the store with the next state push.
  const reopened = opening === null ? null : workspaces.find((ws) => ws.id === opening);
  useEffect(() => {
    if (!reopened?.shell_pane || !paneExists(reopened.shell_pane)) return;
    setOpening(null);
    onGoToPane(reopened.shell_pane);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reopened?.shell_pane, allSessions]);

  const simple = async (id: number, action: WorkspaceAction) => {
    const result = await act(id, action);
    if (result && !result.ok) useStore.getState().showToast(result.error, 'error');
  };

  // Its Git state when shown, as it may have changed since the last check;
  // tasks' aren't checked, planners' are, as standalone ones.
  const checked = !!selected && (selected.owner == null || ownerEpic(selected) != null);
  useEffect(() => {
    if (selected && selected.phase === 'active' && checked) void workspaceAction(selected.id, { type: 'refresh' });
  }, [selected?.id, selected?.phase, checked]); // eslint-disable-line react-hooks/exhaustive-deps

  const rootRef = useRef<HTMLDivElement>(null);
  const { section, inFilter, inReference, updateFocus, onBlur } = usePageFocus(rootRef, showList, showDetail);
  const filterRef = useRef<HTMLDivElement>(null);
  const sectionNamed = (name: string) =>
    rootRef.current?.querySelector<HTMLElement>(`[data-page-section="${name}"]`) ?? null;

  /** Moves the selection, keeping focus on its row; narrow screens hide the list: keys stay on the view. */
  const moveTo = (next: Workspace | undefined) => {
    if (!next) return;
    onSelect(next.id, true);
    if (narrow) return;
    requestAnimationFrame(() => {
      const row = rootRef.current?.querySelector<HTMLElement>(`[data-workspace-row="${next.id}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      row?.querySelector<HTMLElement>('button')?.focus();
    });
  };
  const step = (by: 1 | -1) => () => {
    const from = ordered.find((ws) => ws.id === focusedRow('data-workspace-row')) ?? selected;
    const index = from ? ordered.indexOf(from) : -1;
    moveTo(index < 0 ? ordered[by > 0 ? 0 : ordered.length - 1] : ordered[index + by]);
  };
  /** From the filter into what it matches, keeping the query: the selected workspace if listed, else the first. */
  const enterResults = () => moveTo(selected && ordered.includes(selected) ? selected : ordered[0]);
  const tab = (back: boolean) => (ctx: WorkspacesCtx, e: KeyboardEvent<HTMLElement> | null) => {
    const root = rootRef.current;
    const from = (e?.target as Element | undefined) ?? document.activeElement;
    if (!root || !from) return false;
    if (!back && ctx.inFilter && ordered.length) return enterResults();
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

  const agentPane =
    selected && selected.phase === 'active' && paneExists(selected.agent?.pane_id) ? selected.agent!.pane_id : null;
  const agent = findPane(agentPane);
  const agentChat = !!agent?.chat;
  const ctx: WorkspacesCtx = {
    selected,
    prompt: {
      toggle: !!selected?.agent?.prompt && promptToggle?.id === selected.id && promptToggle.shown,
      open: !!selected && promptOpen?.id === selected.id && promptOpen.open,
    },
    chatHidden: !!agentPane && agentChat && chatHidden.has(agentPane),
    fit: agentPane && !(agentChat && !chatHidden.has(agentPane)) ? agentClaim : null,
    can: allowed(selected, epicState(selected)),
    busy: (type) => (selected ? busy.get(`${selected.id}:${type}`) : undefined),
    // Only while it can still be cleaned up: one cleaned up elsewhere (the CLI) drops it.
    refusal: selected && allowed(selected, epicState(selected)).cleanUp ? refusals.get(selected.id) : undefined,
    agentPane,
    stale: staleMembers,
    cleaningUpStale,
    section,
    inReference,
    inFilter,
    filtering,
    narrow,
    showList,
    showDetail,
  };
  const table: PageKeyTable<WorkspacesCtx> = [
    {
      action: 'next-section',
      keys: ['tab'],
      label: (ctx) =>
        ctx.inFilter && ordered.length
          ? 'results'
          : ctx.section === 'detail'
            ? 'next control'
            : ctx.showDetail
              ? 'next section'
              : 'next page',
      when: (ctx) => ctx.section !== null,
      inFilter: true,
      run: tab(false),
    },
    {
      action: 'previous-section',
      keys: ['shift+tab'],
      label: 'previous section',
      hidden: true,
      when: (ctx) => ctx.section !== null,
      inFilter: true,
      run: tab(true),
    },
    {
      action: 'workspace-filter-results',
      keys: ['down', 'enter'],
      hintKeys: ['down'],
      label: 'results',
      inFilter: true,
      when: (ctx) => ctx.inFilter && ordered.length > 0,
      run: enterResults,
    },
    {
      action: 'workspace-previous',
      keys: ['up', 'k'],
      label: 'select workspace',
      hidden: true,
      when: () => ordered.length > 0,
      run: step(-1),
    },
    {
      action: 'workspace-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: 'select workspace',
      when: () => ordered.length > 0,
      run: step(1),
    },
    ...referenceKeys<WorkspacesCtx>((ctx) => {
      const id = ctx.section === 'list' ? (focusedRow('data-workspace-row') ?? ctx.selected?.id) : undefined;
      return id === undefined ? null : (sectionNamed('list')?.querySelector(`[data-workspace-row="${id}"]`) ?? null);
    }),
    {
      action: 'workspace-open',
      keys: ['enter'],
      label: 'open',
      // In the detail, a focused control activates itself.
      when: (ctx) => !!ctx.selected && ctx.section !== 'detail' && !ctx.inReference,
      run: (ctx, e) => {
        const target = e?.target as Element | undefined;
        if (target?.closest('button, a[href]') && !target.closest('[data-workspace-row]')) return false;
        onSelect(focusedRow('data-workspace-row') ?? ctx.selected!.id);
        requestAnimationFrame(() => {
          const detail = sectionNamed('detail');
          if (detail) focusSection(detail);
        });
      },
    },
    { action: 'workspace-new', keys: ['n'], label: 'new workspace', run: () => onNew({ kind: 'workspace' }) },
    {
      action: 'workspace-filter',
      keys: ['/'],
      label: 'filter',
      when: (ctx) => ctx.showList,
      run: () => filterRef.current?.querySelector('input')?.focus(),
    },
    {
      action: 'workspace-filter-clear',
      keys: ['esc'],
      label: 'clear filter',
      when: (ctx) => ctx.showList && ctx.filtering,
      run: () => setFilter(''),
    },
    {
      action: 'workspaces-back',
      keys: ['esc'],
      label: 'all workspaces',
      when: (ctx) => ctx.narrow && !!ctx.selected,
      run: () => {
        onSelect(null);
        host?.focusView();
      },
    },
    {
      action: 'workspaces-toggle-stale',
      keys: ['v'],
      label: () => (staleShown ? 'hide stale' : 'show stale'),
      when: (ctx) => ctx.showList && ctx.stale.length > 0 && !staleForced,
      run: toggleStale,
    },
    {
      action: 'workspace-go',
      keys: ['g'],
      label: 'go to window',
      when: (ctx) => ctx.can.open && !ctx.busy('open'),
      run: (ctx) => void open(ctx.selected!),
    },
    {
      action: 'workspace-promote',
      keys: ['t'],
      label: 'make a task',
      when: (ctx) => ctx.can.promote,
      run: (ctx) => setPromoting(ctx.selected!.id),
    },
    {
      action: 'workspace-agent',
      keys: ['o'],
      label: 'open agent',
      when: (ctx) => !!ctx.agentPane,
      run: (ctx) => onGoToPane(ctx.agentPane!),
    },
    {
      action: 'workspace-agent-chat',
      keys: ['h'],
      label: 'show the chat',
      when: (ctx) => ctx.chatHidden,
      run: (ctx) => useStore.getState().toggleChat(ctx.agentPane!, true),
    },
    {
      action: 'workspace-agent-fit',
      keys: ['='],
      label: 'fit to this screen',
      when: (ctx) => !!ctx.fit,
      run: (ctx) => ctx.fit!.fit(),
    },
    {
      action: 'workspace-prompt',
      keys: ['p'],
      label: (ctx) => (ctx.prompt.open ? 'shorter prompt' : 'whole prompt'),
      when: (ctx) => ctx.prompt.toggle,
      run: (ctx) => setPromptOpen({ id: ctx.selected!.id, open: !ctx.prompt.open }),
    },
    {
      action: 'workspace-retry',
      keys: ['r'],
      label: 'retry',
      when: (ctx) => ctx.can.retry && !ctx.busy('retry'),
      run: (ctx) => void simple(ctx.selected!.id, { type: 'retry' }),
    },
    {
      action: 'workspace-clean-up',
      keys: ['x'],
      label: 'clean up',
      when: (ctx) => ctx.can.cleanUp && !ctx.busy('clean_up'),
      run: (ctx) => void cleanUp([ctx.selected!.id], false, keepsBranch),
    },
    {
      action: 'workspace-clean-up-anyway',
      keys: ['X'],
      label: 'clean up anyway',
      when: (ctx) => ctx.can.cleanUp && !ctx.busy('clean_up'),
      confirm: (ctx) => {
        const ws = ctx.selected!;
        const lost = ctx.refusal?.reasons.map(describeReason);
        return {
          title: `Clean up W${ws.id} anyway?`,
          description: lost
            ? `Removes it with what it holds: ${lost.join('; ')}.`
            : 'Removes its worktree and window even with uncommitted changes, commits no other branch has, or programs running.',
          actionLabel: 'Clean up anyway',
          subject: `W${ws.id}`,
        };
      },
      // The branch as the checkbox shows it now.
      run: (ctx) => void cleanUp([ctx.selected!.id], true, keepsBranch),
    },
    {
      action: 'workspace-keep',
      keys: ['K'],
      label: 'keep it',
      when: (ctx) => !!ctx.refusal,
      run: (ctx) => setRefusal(ctx.selected!.id, null),
    },
    {
      action: 'workspace-keep-branch',
      keys: ['B'],
      label: () => (keepsBranch ? 'delete the branch' : 'keep the branch'),
      when: (ctx) => ctx.can.keepBranch,
      run: (ctx) => {
        setKeepBranch({ id: ctx.selected!.id, keep: !keepsBranch });
        // What a refusal listed depended on the branch going.
        setRefusal(ctx.selected!.id, null);
      },
    },
    {
      action: 'workspaces-clean-up-stale',
      keys: ['S'],
      label: 'clean up stale',
      when: (ctx) => ctx.showList && ctx.stale.length > 0 && !ctx.cleaningUpStale,
      confirm: (ctx) => ({
        title: `Clean up ${ctx.stale.length} stale ${ctx.stale.length === 1 ? 'workspace' : 'workspaces'}?`,
        description:
          'Removes their worktrees and windows, and the branches oodi created for them. Branches they checked out stay.',
        actionLabel: 'Clean up',
        // Its workspaces: another joining or leaving closes it.
        subject: `stale:${ctx.stale.map((ws) => ws.id).join(',')}`,
      }),
      run: (ctx) => void cleanUpStale(ctx.stale.map((ws) => ws.id)),
    },
    {
      action: 'workspace-delete',
      keys: ['d'],
      label: 'delete',
      when: (ctx) => ctx.can.delete && !ctx.busy('delete'),
      confirm: (ctx) => ({
        title: `Delete W${ctx.selected!.id}?`,
        description: 'Removes the cleaned-up workspace from the list.',
        actionLabel: 'Delete',
        subject: `W${ctx.selected!.id}`,
      }),
      run: (ctx) => void simple(ctx.selected!.id, { type: 'delete' }),
    },
  ];
  const keys = usePageKeys(table, ctx, {
    register: true,
    // What had focus went away: the list, else the detail.
    fallback: () => {
      const to = sectionNamed('list') ?? sectionNamed('detail');
      if (to) focusSection(to);
      else host?.focusView();
    },
  });

  // When the selected workspace goes away, selection and focus go to its neighbor, else the list.
  const seen = useRef<{ id: number; ids: number[] } | null>(null);
  useEffect(() => {
    const last = seen.current;
    seen.current = selected ? { id: selected.id, ids: ordered.map((ws) => ws.id) } : null;
    if (!last || workspaces.some((ws) => ws.id === last.id)) return;
    if (inReference) {
      onSelect(null, true);
      return;
    }
    const at = last.ids.indexOf(last.id);
    const listed = (id: number) => ordered.find((ws) => ws.id === id);
    const neighbor =
      last.ids
        .slice(at + 1)
        .map(listed)
        .find(Boolean) ?? last.ids.slice(0, at).reverse().map(listed).find(Boolean);
    onSelect(neighbor?.id ?? null, true);
    // Once it shows; focus left on the view or dropped out of it comes here.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const root = rootRef.current;
        const active = document.activeElement;
        if (!root || (active && root.contains(active) && active !== root)) return;
        if (active && active !== document.body && !active.matches('[data-pages-view]')) return;
        const to = sectionNamed('list') ?? sectionNamed('detail');
        if (to) focusSection(to);
      }),
    );
  }, [selected, ordered, inReference, workspaces, onSelect]);

  const blockedPanes = windows
    .find((w) => w.id === selected?.window_id)
    ?.panes.filter((p) => p.agent_status.state === 'blocked')
    .map((p) => p.id)
    .join();
  // Regrouping rows, dismissing refusals and resolving requests can remove the focused control.
  useEffect(() => {
    if (section === null) return;
    const id = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const to = sectionNamed(section) ?? sectionNamed('list');
      if (to) focusSection(to);
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordered, section, refusals, selected?.agent?.pane_id, blockedPanes]);

  const empty = (
    <VStack hAlign="center" vAlign="center" className="h-full">
      <EmptyState
        icon={<Icon icon={FolderGit2} size="lg" color="secondary" />}
        title="No workspaces yet"
        description="A workspace is an isolated worktree and window that oodi tracks, for work outside a task: try a change, review a branch, or let an agent explore."
        actions={
          <Button
            label="New workspace"
            icon={<Plus />}
            data-page-action="workspace-new"
            onClick={() => onNew({ kind: 'workspace' })}
          />
        }
      />
    </VStack>
  );

  const noMatch = workspacesLoaded && !nothing && shown.length === 0 && (
    <FilterMiss
      title="No workspaces match the filter."
      onClear={() => {
        setFilter('');
        filterRef.current?.querySelector('input')?.focus();
      }}
    />
  );
  const list = (
    <>
      <div ref={filterRef} data-page-filter>
        <TextInput
          type="search"
          label="Filter workspaces"
          isLabelHidden
          placeholder="Filter by title, W number, repository, or branch"
          size="sm"
          startIcon="search"
          hasClear
          value={filter}
          onChange={setFilter}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
            e.stopPropagation();
            e.preventDefault();
            // Cleared, Escape goes on to the list.
            if (filter) setFilter('');
            else {
              const list = sectionNamed('list');
              if (list) focusSection(list);
            }
          }}
        />
      </div>
      {(narrow || selected) && noMatch}
      {groups.map(([group, members]) => (
        <div key={group} data-workspace-group={group}>
          <List
            density="compact"
            header={
              <HStack gap={2} vAlign="center">
                <Text type="label">{WORKSPACE_GROUP_LABELS[group]}</Text>
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  {members.length}
                </Text>
                {group === 'stale' && (
                  <HStack gap={1} vAlign="center" className="ms-auto">
                    {!staleForced && (
                      <Button
                        label={staleShown ? 'Hide' : 'Show'}
                        size="sm"
                        variant="ghost"
                        aria-label={staleShown ? 'Hide stale workspaces' : 'Show stale workspaces'}
                        data-page-action="workspaces-toggle-stale"
                        onClick={toggleStale}
                      />
                    )}
                    <Button
                      label="Clean up stale"
                      size="sm"
                      variant="ghost"
                      tooltip={`Cleans up workspaces merged and unchanged for ${staleDays} ${staleDays === 1 ? 'day' : 'days'}. Any with changes, unpushed commits, or running programs are left for you to decide.`}
                      isLoading={cleaningUpStale}
                      data-page-action="workspaces-clean-up-stale"
                      onClick={() => keys.run('workspaces-clean-up-stale')}
                    />
                  </HStack>
                )}
              </HStack>
            }
          >
            {(group !== 'stale' || staleShown) &&
              members.map((ws) => (
                <WorkspaceRow
                  key={ws.id}
                  ws={ws}
                  now={now}
                  stale={group === 'stale'}
                  activity={activity(ws)}
                  isSelected={ws === selected}
                  onSelect={() => onSelect(ws.id)}
                />
              ))}
          </List>
        </div>
      ))}
    </>
  );

  return (
    <HStack
      ref={rootRef}
      gap={0}
      className="h-full min-h-0"
      vAlign="stretch"
      data-workspace-view
      onFocus={(e) => updateFocus(e.target)}
      onBlur={onBlur}
    >
      {keys.confirm}
      <NewTaskDialog
        isOpen={promoting !== null}
        promote={workspaces.find((ws) => ws.id === promoting) ?? null}
        onClose={() => setPromoting(null)}
        onPromoted={(task) => navigate(taskPath(task))}
        request={request}
      />
      {showList && (
        <VStack
          className={
            narrow ? 'min-w-0 flex-1 overflow-auto p-4' : 'w-80 shrink-0 overflow-auto border-e border-border p-4'
          }
          gap={3}
          tabIndex={-1}
          data-page-section="list"
        >
          {list}
        </VStack>
      )}
      {showDetail && (
        <div
          className="@container-size/detail relative flex min-h-0 min-w-0 flex-1 flex-col"
          tabIndex={-1}
          data-page-section="detail"
          data-page-section-tabs
        >
          {selected ? (
            <WorkspaceDetail
              key={selected.id}
              ws={selected}
              activity={activity(selected, true)}
              now={now}
              stale={isStale(selected, staleDays, now)}
              can={ctx.can}
              busy={ctx.busy}
              refusal={ctx.refusal}
              keepBranch={keepsBranch}
              agentPane={agentPane}
              agentRole={agent ? paneOwner(agent, selected, epics, tasks).role : 'Agent'}
              promptOpen={ctx.prompt.open}
              onPromptToggle={setPromptToggle}
              onClaim={setAgentClaim}
              run={keys.run}
              onGoToPane={onGoToPane}
              send={send}
              back={
                narrow && (
                  <Button
                    label="All workspaces"
                    icon={<ArrowLeft />}
                    variant="ghost"
                    size="sm"
                    className="justify-self-start"
                    data-page-action="workspaces-back"
                    onClick={() => onSelect(null)}
                  />
                )
              }
            />
          ) : (
            <VStack className="min-h-0 flex-1 overflow-auto p-4" gap={4}>
              {nothing ? empty : noMatch}
            </VStack>
          )}
        </div>
      )}
    </HStack>
  );
}

/** What it belongs to: a task, or an epic as its planner's. */
function OwnerBadge({ ws }: { ws: Workspace }) {
  const task = ownerTask(ws);
  const epic = ownerEpic(ws);
  if (task != null) return <TaskBadge task={task} />;
  if (epic != null) return <EpicBadge epic={epic} planner />;
  return null;
}

function WorkspaceRow({
  ws,
  now,
  stale,
  activity,
  isSelected,
  onSelect,
}: {
  ws: Workspace;
  now: number;
  stale: boolean;
  activity: React.ReactNode;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const ref = workspaceRef(ws);
  return (
    <ListItem
      data-workspace-row={ws.id}
      data-page-action="workspace-open"
      data-page-section-focus={isSelected || undefined}
      isSelected={isSelected}
      align="start"
      label={
        <Text maxLines={1}>
          <Text type="inherit" color="secondary" hasTabularNumbers>
            W{ws.id}
          </Text>{' '}
          {ws.title}
        </Text>
      }
      description={
        <VStack gap={0.5}>
          {stale && <Badge label="Stale" variant="neutral" />}
          {activity}
          <Text type="supporting" maxLines={1} className="btm-mono">
            {ws.repo_name ?? ws.repo}
            {ref && (
              <Text type="inherit" color="secondary">
                {' '}
                {ref}
              </Text>
            )}
          </Text>
        </VStack>
      }
      endContent={
        <VStack gap={1} hAlign="end">
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {formatSince(ws.created_at, now)}
          </Text>
          <OwnerBadge ws={ws} />
        </VStack>
      }
      onClick={onSelect}
    />
  );
}

interface DetailProps {
  agentRole: string;
  activity: React.ReactNode;
  ws: Workspace;
  now: number;
  stale: boolean;
  can: Allowed;
  busy: WorkspacesCtx['busy'];
  refusal: Refusal | undefined;
  keepBranch: boolean;
  agentPane: string | null;
  promptOpen: boolean;
  onPromptToggle: (toggle: { id: number; shown: boolean }) => void;
  onClaim: (claim: { fit: () => void } | null) => void;
  /** Runs a page key table action, as its key does. */
  run: (action: string) => void;
  onGoToPane: (paneId: string) => void;
  send: (msg: ClientMessage) => void;
  back: React.ReactNode;
}

function WorkspaceDetail({
  agentRole,
  activity,
  ws,
  now,
  stale,
  can,
  busy,
  refusal,
  keepBranch,
  agentPane,
  promptOpen,
  onPromptToggle,
  onClaim,
  run,
  onGoToPane,
  send,
  back,
}: DetailProps) {
  const remember = useRemember();
  const cleanUpBy = busy('clean_up');
  const cleanedUp = ws.phase === 'cleaned_up';
  const standalone = ws.owner == null;
  const task = ownerTask(ws);
  const epicId = ownerEpic(ws);
  const epic = useStore((s) => (epicId == null ? undefined : s.epics.find((e) => e.id === epicId)));
  const failed = ws.phase === 'error' ? ws.error : ws.agent?.error;
  const ref = workspaceRef(ws);
  const branchNote = ws.detached
    ? null
    : ws.own_branch
      ? 'created for it, deleted on cleanup'
      : 'an existing branch, kept on cleanup';
  const mono = (value: string | null) => <span className="btm-mono">{value}</span>;
  const facts: [string, React.ReactNode][] = [
    ['Repository', mono(ws.repo_root ?? ws.repo)],
    [
      'Branch',
      !ws.detached && ref && (
        <>
          {mono(ref)}
          {ws.base && <> from {mono(ws.base)}</>}
          {branchNote && ` (${branchNote})`}
        </>
      ),
    ],
    [
      'Checked out',
      ws.detached && (
        <>
          {mono(ws.base)} at {mono(ws.base_commit?.slice(0, 12) ?? '…')}, no branch
        </>
      ),
    ],
    ['Worktree', !cleanedUp && ws.worktree && mono(ws.worktree)],
    ['Agent', workspaceAgentLabel(ws)],
    [
      'Git',
      ws.git &&
        !cleanedUp &&
        [
          `${ws.git.changed} changed`,
          `${ws.git.ahead} ahead`,
          `${ws.git.unpushed} unpushed`,
          ws.git.merged ? 'merged' : 'not merged',
        ].join(' · '),
    ],
    ['Quiet since', standalone && ws.quiet_since != null && !cleanedUp && `${formatSince(ws.quiet_since, now)} ago`],
    [
      'Task',
      task != null && (
        <Link href={taskPath(task)} as={RouterLink} onClick={remember}>
          {taskRef(task)}
        </Link>
      ),
    ],
    [
      'Epic',
      epicId != null && (
        <>
          <Link href={epicPath(epicId)} as={RouterLink} onClick={remember}>
            E{epicId}
            {epic && ` ${epic.title}`}
          </Link>
          , as its planner
        </>
      ),
    ],
  ];

  return (
    <AgentSplit
      data-workspace-detail={ws.id}
      agent={
        agentPane && (
          <TaskAgent
            key={agentPane}
            role={agentRole}
            agent={workspaceAgentLabel(ws)}
            paneId={agentPane}
            send={send}
            onGoToPane={onGoToPane}
            openAction="workspace-agent"
            chatAction="workspace-agent-chat"
            fitAction="workspace-agent-fit"
            run={run}
            onClaim={onClaim}
          />
        )
      }
    >
      {back}
      <VStack gap={1}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Text type="large" hasTabularNumbers className="min-w-0 [overflow-wrap:anywhere]">
            W{ws.id} {ws.title}
          </Text>
          {stale && <Badge label="Stale" variant="neutral" />}
        </HStack>
        {activity}
        <Text type="supporting" color="secondary" data-workspace-detail-status>
          Created {formatSince(ws.created_at, now)} ago
          {ws.cleaned_up_at != null && ` · cleaned up ${formatSince(ws.cleaned_up_at, now)} ago`}
        </Text>
      </VStack>
      {ws.agent?.prompt && (
        <CollapsibleText
          text={ws.agent.prompt}
          open={promptOpen}
          onOpenChange={() => run('workspace-prompt')}
          onToggleShown={(shown) => onPromptToggle({ id: ws.id, shown })}
          action="workspace-prompt"
          data-workspace-prompt
        />
      )}
      {failed && (
        <Banner
          status="error"
          title={ws.phase === 'error' ? 'Setup failed' : 'The agent didn’t start'}
          description={failed}
        />
      )}
      {ws.missing && !cleanedUp && (
        <Banner
          status="warning"
          title="The worktree is gone"
          description="Its directory was removed outside oodi. Clean up to forget it."
        />
      )}
      {refusal && (
        <VStack gap={2} data-workspace-refusal>
          <Banner
            status="warning"
            title="Cleanup refused"
            description={
              <VStack gap={2}>
                <Text>Cleaning up would lose or stop:</Text>
                {refusal.reasons.map((reason, index) => (
                  <VStack key={index} gap={0.5}>
                    <Text data-workspace-reason={reason.kind}>{describeReason(reason)}</Text>
                    {reason.kind === 'changes' && reason.files.length > 0 && (
                      <Text type="supporting" color="secondary" className="btm-mono break-all">
                        {reason.files.join(', ')}
                        {reason.count > reason.files.length && ', …'}
                      </Text>
                    )}
                  </VStack>
                ))}
              </VStack>
            }
          />
          <HStack gap={2}>
            <Button
              label="Keep it"
              size="sm"
              variant="secondary"
              data-page-action="workspace-keep"
              onClick={() => run('workspace-keep')}
            />
            <Button
              label="Clean up anyway"
              size="sm"
              variant="destructive"
              isLoading={cleanUpBy === 'workspace-clean-up-anyway'}
              isDisabled={!!cleanUpBy && cleanUpBy !== 'workspace-clean-up-anyway'}
              data-page-action="workspace-clean-up-anyway"
              onClick={() => run('workspace-clean-up-anyway')}
            />
          </HStack>
        </VStack>
      )}
      {stale && (
        <Text type="supporting" color="secondary">
          Its branch is merged and nothing changed since, so it can probably go.
        </Text>
      )}
      <HStack gap={2} wrap="wrap" vAlign="center">
        {can.open && (
          <Button
            label="Open"
            size="sm"
            variant="primary"
            isLoading={!!busy('open')}
            data-page-action="workspace-go"
            onClick={() => run('workspace-go')}
          />
        )}
        {can.promote && (
          <Button
            label="Make a task"
            size="sm"
            variant="secondary"
            tooltip={
              ws.detached
                ? 'A task needs a branch: switch the worktree to one first.'
                : 'Hands the workspace to a new task, which carries on from its branch and ends in a pull request. Its agent takes the first step if it can.'
            }
            data-page-action="workspace-promote"
            onClick={() => run('workspace-promote')}
          />
        )}
        {can.retry && (
          <Button
            label="Retry"
            size="sm"
            variant="secondary"
            isLoading={!!busy('retry')}
            data-page-action="workspace-retry"
            onClick={() => run('workspace-retry')}
          />
        )}
        {can.cleanUp && (
          <>
            <Button
              label="Clean up"
              size="sm"
              variant="secondary"
              tooltip="Refused while it has uncommitted changes, commits no other branch has, or programs running."
              isLoading={cleanUpBy === 'workspace-clean-up'}
              isDisabled={!!cleanUpBy && cleanUpBy !== 'workspace-clean-up'}
              data-page-action="workspace-clean-up"
              onClick={() => run('workspace-clean-up')}
            />
            {can.keepBranch && (
              <CheckboxInput
                label="Keep the branch"
                size="sm"
                value={keepBranch}
                data-page-action="workspace-keep-branch"
                onChange={() => run('workspace-keep-branch')}
              />
            )}
          </>
        )}
        {can.delete && (
          <Button
            label="Delete"
            size="sm"
            variant="ghost"
            isLoading={!!busy('delete')}
            data-page-action="workspace-delete"
            onClick={() => run('workspace-delete')}
          />
        )}
      </HStack>
      <VStack gap={1} className="order-2">
        {facts.map(
          ([label, value]) =>
            value && (
              <HStack key={label} data-workspace-fact={label} gap={2} vAlign="start">
                <Text type="supporting" color="secondary" className="w-28 shrink-0">
                  {label}
                </Text>
                <Text className="min-w-0 [overflow-wrap:anywhere]">{value}</Text>
              </HStack>
            ),
        )}
      </VStack>
    </AgentSplit>
  );
}
