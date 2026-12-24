import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { ListItem } from '@astryxdesign/core/List';
import { FilterMiss } from './FilterMiss';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Text, useTruncation } from '@astryxdesign/core/Text';
import { Banner } from '@astryxdesign/core/Banner';
import { InfoTip } from '@astryxdesign/core/InfoTip';
import { Link } from '@astryxdesign/core/Link';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Stepper, Step as StepperStep } from '@astryxdesign/core/Stepper';
import { Badge } from '@astryxdesign/core/Badge';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { shapeDot } from '../../lib/stateShapes';
import { Selector } from '@astryxdesign/core/Selector';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ArrowLeft, ChevronDown, ChevronUp, CircleAlert, ListTodo, Plus, X } from 'lucide-react';
import clsx from 'clsx';
import { NARROW_QUERY } from '../../lib/touch';
import { getAnimations } from '../../state/configDefaults';
import type {
  ChecksRound,
  CleanupReason,
  RunningProgram,
  FailedCheck,
  AcceptMode,
  MergeMode,
  Report,
  Step,
  TaskView as Task,
  TaskAction,
  Workspace,
} from '../../generated/protocol';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { FIT } from '../../lib/location';
import { formatSince } from '../../lib/agentGroups';
import {
  taskRef,
  FINISHED_BATCH,
  PERMISSIONS_TIP,
  STAGE_COLORS,
  STAGE_LABELS,
  agentLabel,
  canChangeStages,
  capFinished,
  checksSummary,
  dependencyLinks,
  dependents,
  draftView,
  formatDuration,
  formatStepUsage,
  formatTimeSpent,
  groupTasks,
  matchesTaskFilter,
  taskWorkspace,
  mergeSummary,
  ACCEPT_TIP,
  MERGE_TIP,
  waitsForChecks,
  paneRole,
  pendingTaskAgents,
  permissionsLabel,
  rowStage,
  reportText,
  rowTiming,
  stepAgent,
  stepLabel,
  stepStage,
  stepTime,
  stagesStarted,
  taskIsActive,
  taskRows,
  taskRefs,
  taskGroup,
  taskStatus,
  taskTime,
  waitingSummary,
  deadDependencies,
  waitingCount,
  type RowProgress,
  type RowTiming,
  type TaskGroup,
  type TaskRow,
  type TaskStage,
} from '../../lib/tasks';
import { NewTaskDialog } from './NewTaskDialog';
import type { NewRequest } from '../../lib/newItem';
import { acceptReport, cleanUpTask, describeReason } from '../../lib/workspaces';

import { AgentMarkdown } from '../AgentMarkdown';
import { ConfirmDialog } from '../ConfirmDialog';
import { AddReviewDialog } from './AddReviewDialog';
import { DependencyList, DependencyPicker } from './DependencyPicker';
import { STAGE_ICONS } from './stageIcons';
import { TaskTimeline, TaskTimelineRow, useTimeMode, type TimelineKeys, type TimelineNav } from './TaskTimeline';
import { usePageKeys, usePageKeysHost, useReferenceFocus } from '../../hooks/usePageKeys';
import {
  controlStep,
  focusedRow,
  focusSection,
  REFERENCE,
  referenceKeys,
  sectionStep,
  type PageKeyTable,
} from '../../lib/pageKeys';
import {
  additionalRequests,
  attentionDescription,
  confirmAccept,
  confirmCancel,
  confirmCleanUp,
  confirmCleanUpAgain,
  confirmDelete,
  confirmMerge,
  confirmRestart,
  requestKey,
  showsAttention,
  stepAbilities,
  taskAbilities,
  type StepAbilities,
  type TaskAbilities,
} from './taskActions';
import { taskSegments, type Segment, type TimeMode } from '../../lib/taskTimeline';
import { FORGES, changeRef } from '../ForgeBadge';
import { TaskAgent } from './TaskAgent';
import { AgentSplit } from './AgentSplit';
import { EpicBadge, useRemember } from './References';
import { blockedAgentRows, needsYouItems } from '../../lib/needsYou';
import { BlockedAgents } from './BlockedAgents';
import { TaskGroups, useFoldedGroups } from './TaskGroups';
import { RouterLink } from '../RouterLink';
import { epicPath, taskPath, workspacePath } from '../../lib/views';
import { EpicTokens } from './EpicPage';
import { formatTokens } from '../../lib/epics';

const PAGE_FILTERS = '[data-pages-view] [data-page-filter]';
const LAYOUT_SWITCH = '[data-page-action="tasks-layout"]';

function replacementControl(from: Element) {
  const option = from.getAttribute('data-value');
  const selector = option
    ? `${LAYOUT_SWITCH} [data-value="${CSS.escape(option)}"]`
    : `${PAGE_FILTERS} ${from instanceof HTMLInputElement ? 'input' : 'button'}`;
  return [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.checkVisibility());
}

interface Props {
  send: (msg: ClientMessage) => void;
  request: (msg: ClientMessage) => Promise<string | null>;
  /** Shows the pane in its window. */
  onGoToPane: (paneId: string) => void;
  /** The task the URL selects. */
  selectedId: number | null;
  /** Selects a task, or none; `replace` replaces the history entry. */
  onSelect: (id: number | null, replace?: boolean) => void;
  /** The list or the timeline, from `useTasksLayout`. */
  layout: TasksLayout;
  /** Switches the layout; the timeline clears the selection. */
  onLayoutChange: (layout: TasksLayout) => void;
  /** Opens the New dialog. */
  onNew: (request: NewRequest) => void;
  /** Shared across List and Timeline. */
  filter: string;
  onFilterChange: (filter: string) => void;
  /** The folds of a list a link opened, in place of the remembered ones. */
  linkFolds?: ReadonlySet<TaskGroup> | null;
  onLinkFoldsChange: (folds: ReadonlySet<TaskGroup>) => void;
  /** Include tasks needing attention and blocked agents outside tasks. */
  needsYou?: boolean;
}

export type TasksLayout = 'list' | 'timeline';
const LAYOUT_KEY = 'oodi.tasks.layout';

/** The list or the timeline, remembered per browser tab. */
/** A Draft or Blocked badge, with the dashed ring both share; the label says which. */
function PendingBadge({ label }: { label: string }) {
  return (
    <Badge
      label={label}
      variant="neutral"
      icon={<StatusDot {...shapeDot('pending')} label={label} aria-hidden />}
      data-task-state-badge={label}
    />
  );
}

export function useTasksLayout() {
  const [layout, setLayout] = useState<TasksLayout>(() => {
    try {
      return sessionStorage.getItem(LAYOUT_KEY) === 'timeline' ? 'timeline' : 'list';
    } catch {
      return 'list';
    }
  });
  const set = (next: TasksLayout) => {
    setLayout(next);
    try {
      sessionStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // Storage may be unavailable; the layout still applies here.
    }
  };
  return [layout, set] as const;
}

/** Switches between the list and the timeline. */
export function TasksLayoutSwitch({
  layout,
  onChange,
}: {
  layout: TasksLayout;
  onChange: (layout: TasksLayout) => void;
}) {
  return (
    <span className="contents" data-page-action="tasks-layout">
      <SegmentedControl
        label="Tasks layout"
        value={layout}
        onChange={(value) => onChange(value as TasksLayout)}
        size="sm"
      >
        <SegmentedControlItem value="list" label="List" />
        <SegmentedControlItem value="timeline" label="Timeline" />
      </SegmentedControl>
    </span>
  );
}

/** Set on what moves while agents work, unless animations are off. */
/** The workspace the task owns, as last pushed. */
function useTaskWorkspace(task: Task) {
  return useStore((s) => taskWorkspace(task, s.workspaces));
}

function useAnimate(task: Task) {
  const animations = useStore((s) => getAnimations(s.config));
  return (animations && taskIsActive(task)) || undefined;
}

/** The time in Unix seconds, updated every `intervalMs` unless null. */
export function useNow(intervalMs: number | null) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (intervalMs == null) return;
    // From now, as the time may be from long before the interval started.
    setNow(Date.now() / 1000);
    const timer = window.setInterval(() => setNow(Date.now() / 1000), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Focuses the first section of the shown page (the list or timeline), else the pages. */
function focusPageSection(from: Element) {
  const view = from.closest<HTMLElement>('[data-pages-view]');
  const panel = [...(view?.querySelectorAll<HTMLElement>('[data-tab-panel]') ?? [])].find((el) => el.checkVisibility());
  const section = [...(panel?.querySelectorAll<HTMLElement>('[data-page-section]') ?? [])].find((el) =>
    el.checkVisibility(),
  );
  if (section) focusSection(section);
  else view?.focus();
}

/** The Tasks page's text filter; Escape clears it, then goes to the list. */
function TasksFilter({
  needsYou,
  filter,
  onChange,
  onDismiss,
}: {
  filter: string;
  onChange: (filter: string) => void;
  needsYou?: boolean;
  onDismiss?: () => void;
}) {
  return (
    <div
      data-page-filter
      onClick={(e) => {
        // Astryx refocuses the input after its clear button runs.
        if ((e.target as Element).closest('button')) onDismiss?.();
      }}
    >
      <TextInput
        type="search"
        label={needsYou ? 'Filter tasks and agents' : 'Filter tasks'}
        isLabelHidden
        placeholder={
          needsYou ? 'Filter tasks and agents' : 'Filter by title, T number, E number, repository, or branch'
        }
        size="sm"
        startIcon="search"
        hasClear
        value={filter}
        onChange={onChange}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
          e.stopPropagation();
          e.preventDefault();
          if (filter) onChange('');
          if (onDismiss) onDismiss();
          else if (!filter) focusPageSection(e.currentTarget);
        }}
      />
    </div>
  );
}

/** What the Tasks page's keys act on. */
interface TasksCtx {
  selected: Task | undefined;
  tasks: Task[];
  workspaces: Workspace[];
  /** Ids of closed epics. */
  closedEpics: ReadonlySet<number>;
  isBusy: (id: number, type: TaskAction['type']) => boolean;
  /** The section with focus. */
  section: string | null;
  /** The detail's agent (terminal or chat) has focus: its keys and their hints stay out, keeping the footer's size. */
  inAgent: boolean;
  /** A link in a row has focus. */
  inReference: boolean;
  /** The filter field has focus. */
  inFilter: boolean;
  filtering: boolean;
  narrow: boolean;
  timeline: boolean;
  showList: boolean;
  showTimeline: boolean;
  showDetail: boolean;
  /** The task whose list or timeline row has focus. */
  rowAt: number | null;
  /** The group whose header has focus. */
  headerAt: TaskGroup | null;
  /** Set by the Show more button. */
  showMore?: boolean;
  /** The shown task detail's own keys, while it shows a task. */
  detail: DetailKeys | null;
  /** Set by a review stage's Remove button. */
  stageTo?: number;
  /** Set by a step report's Show more button: the step's index. */
  reportTo?: number;
  changesTo?: number;
}

/** What the task detail's own keys act on. */
interface DetailKeys {
  task: Task;
  step: StepAbilities;
  /** The agent's chat, shown or hidden, if it has one. */
  chat: 'shown' | 'hidden' | null;
  /** Fit to this screen, while offered. */
  fit: { fit: () => void } | null;
  /** Whether the description's Show more shows, and whether it shows all. */
  description: { shown: boolean; open: boolean };
  /** Whether it shows a timeline. */
  timeline: boolean;
  /** The steps whose report has a Show more, and those showing all. */
  reports: { toggles: number[]; open: number[] };
}

/** Whether the detail has focus and its task allows `ability` and isn't already doing `type`. */
const inDetail = (ok: (detail: DetailKeys, ctx: TasksCtx) => boolean, type?: TaskAction['type']) => (ctx: TasksCtx) =>
  ctx.section === 'detail' &&
  !ctx.inAgent &&
  !!ctx.detail &&
  ok(ctx.detail, ctx) &&
  !(type && ctx.isBusy(ctx.detail.task.id, type));

/** The selected task's abilities, or none. */
function canOf(ctx: TasksCtx): TaskAbilities | null {
  const task = ctx.selected;
  if (!task || ctx.section === 'agents') return null;
  const epicClosed = task.epic != null && ctx.closedEpics.has(task.epic);
  return taskAbilities(task, taskWorkspace(task, ctx.workspaces), epicClosed);
}

/** Whether the selected task allows `ability` and isn't already doing `type`. */
const can = (ability: keyof TaskAbilities, type: TaskAction['type']) => (ctx: TasksCtx) => {
  const abilities = canOf(ctx);
  return (
    !!abilities?.[ability] && !(ability === 'start' && abilities.startBlocked) && !ctx.isBusy(ctx.selected!.id, type)
  );
};

/** The Tasks page: what each is doing, what it waits on, and its steps. */
export function TasksView({
  send,
  request,
  onGoToPane,
  selectedId,
  onSelect: setSelectedId,
  layout,
  onLayoutChange,
  onNew,
  filter,
  onFilterChange: setFilter,
  linkFolds,
  onLinkFoldsChange,
  needsYou = false,
}: Props) {
  const host = usePageKeysHost();
  const stored = useStore((s) => s.tasks);
  const profiles = useStore((s) => s.taskProfiles);
  // Drafts with their profiles' settings, as they would start.
  const defaultPermissions = useStore((s) => s.config?.task_permissions ?? 'auto');
  const tasks = useMemo(
    () => stored.map((task) => draftView(task, profiles, defaultPermissions)),
    [stored, profiles, defaultPermissions],
  );
  const allSessions = useStore((s) => s.allSessions);
  const workspaces = useStore((s) => s.workspaces);
  const epics = useStore((s) => s.epics);
  const closedEpics = useMemo(
    () => new Set(epics.filter((epic) => epic.state === 'closed').map((epic) => epic.id)),
    [epics],
  );
  const now = useNow(15_000);
  const timelineKeys = useRef<TimelineKeys>(null);
  const [timelineNav, setTimelineNav] = useState<TimelineNav | null>(null);
  const [timeMode, setTimeMode] = useTimeMode('all', 'active');
  const timeline = layout === 'timeline';
  const [storedFolds, setStoredFolds] = useFoldedGroups('oodi.tasks.folded');
  const folded = linkFolds ?? storedFolds;
  const setFolded = linkFolds ? onLinkFoldsChange : setStoredFolds;
  const memberNames = useStore((s) => s.memberNames);
  const inbox = useMemo(() => (needsYou ? needsYouItems(tasks, allSessions) : null), [needsYou, tasks, allSessions]);
  const listed = inbox?.tasks ?? tasks;
  const agents = useMemo(
    () => blockedAgentRows(inbox?.agents ?? [], workspaces, epics, memberNames, filter),
    [inbox, workspaces, epics, memberNames, filter],
  );
  const shown = useMemo(
    () => listed.filter((task) => matchesTaskFilter(task, taskWorkspace(task, workspaces), filter)),
    [listed, workspaces, filter],
  );
  const filtering = filter.trim() !== '';
  const allGroups = useMemo(() => groupTasks(shown), [shown]);
  // The finished group grows without bound: the list renders it a batch at a time.
  const [finishedLimit, setFinishedLimit] = useState(() => host?.restored()?.finished ?? FINISHED_BATCH);
  const capped = useMemo(
    () => capFinished(allGroups, finishedLimit, selectedId),
    [allGroups, finishedLimit, selectedId],
  );
  const { groups, hidden: hiddenFinished } = capped;
  // A selected task past the limit stays shown once the selection moves on.
  // Not from the timeline, whose selection the list doesn't show.
  useEffect(() => {
    if (!timeline && capped.limit > finishedLimit) setFinishedLimit(capped.limit);
  }, [capped.limit, finishedLimit, timeline]);
  const showMoreFinished = useCallback(() => setFinishedLimit((limit) => limit + FINISHED_BATCH), []);
  // Each listed task's group.
  const groupOf = useMemo(
    () => new Map(groups.flatMap(([group, members]) => members.map((task) => [task.id, group] as const))),
    [groups],
  );
  // In the order shown: by group in the list; newest first in the timeline.
  const ordered: Task[] = timeline
    ? [...shown].sort((a, b) => b.created_at - a.created_at || b.id - a.id)
    : groups.flatMap(([, members]) => members);
  // What the list shows, without folded groups.
  const visible = timeline ? ordered : ordered.filter((task) => !folded.has(groupOf.get(task.id)!));
  // The draft being amended, while it's still one.
  const [editingId, setEditingId] = useState<number | null>(null);
  const editing = tasks.find((task) => task.id === editingId && task.phase === 'draft') ?? null;
  useEffect(() => {
    if (editingId !== null && !editing) setEditingId(null);
  }, [editingId, editing]);
  // The task a review stage is being added to.
  const [addingTo, setAddingTo] = useState<number | null>(null);
  // The detail's agent: Fit to this screen while offered, and what focuses its terminal or chat.
  const [agentClaim, setAgentClaim] = useState<{ fit: () => void } | null>(null);
  const agentInput = useRef<(() => void) | null>(null);
  // The task whose description shows whole, until another shows, and whether its toggle shows.
  const [descriptionOpen, setDescriptionOpen] = useState<number | null>(null);
  // The detail's step reports: those showing all, and those with a Show more, by step index.
  // Reports are named by `reportId`, so a report that went, or one replacing it, starts collapsed.
  const [reportsOpen, setReportsOpen] = useState<{ task: number; ids: string[] } | null>(null);
  const [reportToggles, setReportToggles] = useState<{ task: number; ids: string[] } | null>(null);
  const [descriptionToggle, setDescriptionToggle] = useState(false);
  const chatHidden = useStore((s) => s.chatHidden);
  // The detail's timeline row's scale.
  const [rowTimeMode, setRowTimeMode] = useTimeMode('task', 'wall');
  // Narrow screens show the list or one task, full width.
  const narrow = useMediaQuery(NARROW_QUERY);
  const toolbarInPage = useStore((s) => s.locationFit >= FIT.toolbar);
  // The timeline shows a task only once one is chosen; the list on wide screens, the first shown.
  const fallback = narrow || timeline ? undefined : visible[0];
  const selected = tasks.find((task) => task.id === selectedId) ?? fallback;
  const navigate = useNavigate();
  const tasksLoaded = useStore((s) => s.tasksLoaded);
  const hasItems = listed.length > 0 || !!inbox?.agents.length;
  const nothing = tasksLoaded && !hasItems;
  // The section with focus, and whether the filter has it.
  const [section, setSection] = useState<string | null>(null);
  const [inFilter, setInFilter] = useState(false);
  // On phones keep an empty query editable until blur.
  const keepToolbar = !narrow || filtering || (section === 'list' && inFilter);
  const showList = !timeline && (hasItems || keepToolbar) && (!narrow || !selected);
  // The timeline keeps its toolbar with no tasks: narrow screens switch the layout back there.
  const showTimeline = timeline && !selected;
  const noResults = tasksLoaded && hasItems && !shown.length && !agents.length;
  const missInDetail = showList && !narrow && !selected && listed.length > 0 && noResults;
  // Reserve the detail column while loading. Agents alone use the full width.
  const showDetail = timeline
    ? !!selected
    : !showList || missInDetail || (!narrow && (!tasksLoaded || !!selected || (!needsYou && shown.length > 0)));
  const nav = showTimeline && shown.length > 0 ? timelineNav : null;
  // Narrow screens show the list without a selection: a cursor marks the row keys act on.
  const [cursorId, setCursorId] = useState<number | null>(() => host?.restored()?.cursor ?? null);
  useEffect(() => host?.keep({ cursor: cursorId, finished: finishedLimit }));
  const cursor = narrow && showList && !selected ? visible.find((task) => task.id === cursorId) : undefined;
  // What the page's keys act on.
  const current = selected ?? cursor;
  // The selected task's group, while folded: its header stands for it.
  const selectedGroup = current ? groupOf.get(current.id) : undefined;
  const foldedSelection = selectedGroup && folded.has(selectedGroup) ? selectedGroup : null;

  const rootRef = useRef<HTMLDivElement>(null);
  const trackReference = useReferenceFocus(rootRef);
  const [inAgent, setInAgent] = useState(false);
  const [inReference, setInReference] = useState(false);
  // The task whose list or timeline row has focus, and the group whose header has it.
  const [rowAt, setRowAt] = useState<number | null>(null);
  const [headerAt, setHeaderAt] = useState<TaskGroup | null>(null);
  // The task whose row has focus: a row moving to another group (a draft that starts) remounts, dropping it.
  const rowFocus = useRef<number | null>(null);
  const blockedFocus = useRef<string | null>(null);
  const toolbarFocus = useRef<Element | null>(null);
  // Whether the task's agent (terminal or chat) last had focus, even if it went with the agent's pane.
  const agentFocus = useRef(false);
  useEffect(() => {
    const update = (el: Element | null) => {
      const root = rootRef.current;
      const inside = !!el && !!root?.contains(el);
      trackReference(inside ? el : null);
      toolbarFocus.current = el?.closest(`${PAGE_FILTERS}, ${LAYOUT_SWITCH}`) ? el : null;
      // A dialog over the page (a confirmation, Add review) keeps the section, so its confirmation stays open.
      if (el?.closest('dialog, [role="dialog"], [role="alertdialog"]')) return;
      setSection(inside ? (el.closest('[data-page-section]')?.getAttribute('data-page-section') ?? null) : null);
      setInAgent(inside && !!el.closest('[data-task-agent]'));
      setInReference(inside && !!el.closest(REFERENCE));
      setInFilter(!!el?.closest(PAGE_FILTERS));
      blockedFocus.current = inside
        ? (el.closest<HTMLElement>('[data-blocked-agent]')?.dataset.blockedAgent ?? null)
        : null;
      const row = inside ? el.closest('[data-task-row]') : null;
      rowFocus.current = row ? Number(row.getAttribute('data-task-row')) : null;
      const timelineRow = inside ? el.closest('[data-timeline-row]') : null;
      setRowAt(rowFocus.current ?? (timelineRow ? Number(timelineRow.getAttribute('data-timeline-row')) : null));
      const header = inside ? el.closest('[data-task-group-toggle]') : null;
      setHeaderAt((header?.getAttribute('data-task-group-toggle') as TaskGroup | undefined) ?? null);
      if (el && el !== document.body) agentFocus.current = !!el.closest('[data-task-agent]');
    };
    const focusIn = (e: FocusEvent) => update(e.target as Element);
    const focusOut = (e: FocusEvent) => {
      if (e.relatedTarget) return;
      setSection(null);
      setInFilter(false);
      setInAgent(false);
      setInReference(false);
      setRowAt(null);
      setHeaderAt(null);
      // Left for nothing, rather than removed.
      const from = e.target as Element;
      requestAnimationFrame(() => {
        if (from.isConnected && document.activeElement === document.body) {
          rowFocus.current = null;
          blockedFocus.current = null;
          toolbarFocus.current = null;
        }
      });
    };
    document.addEventListener('focusin', focusIn);
    document.addEventListener('focusout', focusOut);
    update(document.activeElement);
    return () => {
      document.removeEventListener('focusin', focusIn);
      document.removeEventListener('focusout', focusOut);
    };
  }, [trackReference]);

  const sectionNamed = (name: string) =>
    rootRef.current?.querySelector<HTMLElement>(`[data-page-section="${name}"]`) ?? null;
  // Resizing can replace the toolbar before the location bar's portal mounts.
  useLayoutEffect(() => {
    if (document.activeElement !== document.body) return;
    const from = toolbarFocus.current;
    if (from && !from.isConnected) {
      const restore = () => {
        const to = replacementControl(from);
        if (!to) return false;
        to.focus();
        if (from instanceof HTMLInputElement && to instanceof HTMLInputElement)
          to.setSelectionRange(from.selectionStart, from.selectionEnd, from.selectionDirection ?? undefined);
        return true;
      };
      // Editing a linked filter can restore Timeline during the keystroke.
      if (from instanceof HTMLInputElement && restore()) return;
      const frame = requestAnimationFrame(() => {
        if (document.activeElement !== document.body || toolbarFocus.current !== from) return;
        toolbarFocus.current = null;
        if (!restore()) host?.focusView();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (inFilter || (section && !sectionNamed(section))) host?.focusView();
  });

  // A request resolved or its pane closed. Keep the keyboard on a remaining row or the page.
  useLayoutEffect(() => {
    const id = blockedFocus.current;
    if (!id || document.activeElement !== document.body) return;
    const group = sectionNamed('agents');
    if (group && agents.some(({ pane }) => pane.id === id)) return;
    blockedFocus.current = null;
    if (group) focusSection(group);
    else host?.focusView();
  });

  // Focus dropped from a row that moved comes back to it.
  useEffect(() => {
    const id = rowFocus.current;
    const active = document.activeElement;
    if (id === null || (active && active !== document.body)) return;
    rootRef.current?.querySelector<HTMLElement>(`[data-task-row="${id}"] button`)?.focus({ preventScroll: true });
  });

  /** Focuses the list or timeline, else the detail, else the view. */
  const focusMain = () => {
    const to = sectionNamed('list') ?? sectionNamed('timeline') ?? sectionNamed('detail');
    if (to) focusSection(to);
    else host?.focusView();
  };
  /** Focuses a task's row, else the detail showing it, else the list. */
  const focusTask = (id: number) => {
    const root = rootRef.current;
    const row = root?.querySelector<HTMLElement>(`[data-task-row="${id}"] button`);
    const detail = sectionNamed('detail');
    if (row) {
      row.focus();
      row.scrollIntoView({ block: 'nearest' });
    } else if (detail) focusSection(detail);
    else focusMain();
  };
  /** Selects a task (on narrow screens, moves the list's cursor) and keeps focus on its row or folded group's header. */
  const moveTo = (next: Task | undefined) => {
    if (!next) return;
    if (narrow && !timeline && showList) setCursorId(next.id);
    else setSelectedId(next.id, true);
    requestAnimationFrame(() => {
      const root = rootRef.current;
      const row = root?.querySelector<HTMLElement>(`[data-task-row="${next.id}"]`);
      const header = root?.querySelector<HTMLElement>(`[data-task-group-toggle="${groupOf.get(next.id)}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      // Focus follows into the list, and Tab goes on from there. The detail's controls are replaced: keep keys
      // on the view.
      const target = row?.querySelector<HTMLElement>('button') ?? (folded.has(groupOf.get(next.id)!) ? header : null);
      if (target) target.focus();
      else if (!root?.contains(document.activeElement)) host?.focusView();
    });
  };
  /** Opens a task's detail; `focus` moves keys on to it. */
  const openTask = (id: number, focus: boolean) => {
    setSelectedId(id);
    if (!focus) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const detail = sectionNamed('detail');
        if (detail) focusSection(detail);
      }),
    );
  };
  // Timeline and standalone rows take focus without selecting a task.
  const rowButtons = () => [
    ...(rootRef.current?.querySelectorAll<HTMLElement>('[data-timeline-row-button], [data-blocked-agent] button') ??
      []),
  ];
  // The finished group's last row shown, while more are hidden.
  const finishedShown = groups.find(([group]) => group === 'finished')?.[1] ?? [];
  const canShowMore = !timeline && showList && hiddenFinished > 0 && !folded.has('finished');
  const atShowMore = (task: Task | undefined) =>
    canShowMore && !!task && task === finishedShown[finishedShown.length - 1];
  const step = (by: 1 | -1) => () => {
    const rows = rowButtons();
    const active = document.activeElement;
    const timelineRow = active?.closest('[data-timeline-row]')?.querySelector('[data-timeline-row-button]');
    const at = rows.indexOf((timelineRow ?? active) as HTMLElement);
    if (showTimeline || at >= 0) {
      if (!showTimeline && at === 0 && by < 0) return moveTo(visible[visible.length - 1]);
      const next = at < 0 ? rows[by > 0 ? 0 : rows.length - 1] : rows[at + by];
      next?.focus();
      next?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const from = ordered.find((task) => task.id === focusedRow('data-task-row')) ?? current;
    const index = from ? ordered.indexOf(from) : -1;
    let next: Task | undefined;
    if (index < 0) next = visible[by > 0 ? 0 : visible.length - 1];
    else
      for (let i = index + by; i >= 0 && i < ordered.length && !next; i += by)
        if (timeline || !folded.has(groupOf.get(ordered[i].id)!)) next = ordered[i];
    if (rows.length && index < 0 && by < 0) rows[rows.length - 1]?.focus();
    else if (!next && by > 0) rows[0]?.focus();
    else moveTo(next);
  };
  const hasResults = () => (showList || showTimeline) && (visible.length > 0 || agents.length > 0);
  /** From the filter into what it matches, keeping the query: the selected task if shown, else the first. */
  const enterResults = () => {
    if (showTimeline || !visible.length) rowButtons()[0]?.focus();
    // Entering the previewed row need not replace the list's history entry.
    else if (current && visible.includes(current)) focusTask(current.id);
    else moveTo(visible[0]);
  };
  const tab = (back: boolean) => (_ctx: TasksCtx, e: KeyboardEvent<HTMLElement> | null) => {
    const root = rootRef.current;
    const from = (e?.target as Element | undefined) ?? document.activeElement;
    if (!root || !from) return false;
    // From the filter, Tab goes on to its results.
    if (from.closest('[data-page-filter]')) {
      if (back || !hasResults()) return false;
      return enterResults();
    }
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
  const toggleFold = (group: TaskGroup) => {
    const next = new Set(folded);
    if (next.has(group)) next.delete(group);
    else next.add(group);
    setFolded(next);
    // Focus on a row it folds goes to its header.
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      rootRef.current?.querySelector<HTMLElement>(`[data-task-group-toggle="${group}"]`)?.focus();
    });
  };
  const foldAll = (fold: boolean) => {
    setFolded(new Set(fold ? groups.map(([group]) => group) : []));
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const list = sectionNamed('list');
      if (list) focusSection(list);
    });
  };

  const currentSelection = useRef(current);
  useLayoutEffect(() => {
    currentSelection.current = current;
  }, [current]);
  const pending = current ? pendingTaskAgents(current, allSessions) : [];
  const requests = requestKey(pending);
  const [loss, setLoss] = useState<ReportLoss | null>(null);
  const confirmLoss = loss && loss.requests === requests && stillReady(current, loss) ? loss : null;
  useEffect(() => {
    if (loss && !confirmLoss) setLoss(null);
  }, [loss, confirmLoss]);
  // A cleanup refused as other programs run than the ones confirmed.
  const [morePrograms, setMorePrograms] = useState<{ id: number; programs: RunningProgram[] } | null>(null);
  const confirmMore =
    morePrograms &&
    current?.id === morePrograms.id &&
    taskAbilities(current, taskWorkspace(current, workspaces), false).cleanUp
      ? morePrograms
      : null;
  useEffect(() => {
    if (morePrograms && !confirmMore) setMorePrograms(null);
  }, [morePrograms, confirmMore]);
  // Actions awaiting their result, so a second click doesn't send another.
  const sent = useRef(new Map<string, TaskAction>());
  const [busy, setBusy] = useState<ReadonlyMap<string, TaskAction>>(sent.current);
  const act = async (id: number, action: TaskAction) => {
    const key = `${id}:${action.type}`;
    if (sent.current.has(key)) return;
    sent.current.set(key, action);
    setBusy(new Map(sent.current));
    try {
      if (action.type === 'clean_up') {
        const result = await cleanUpTask(id, action.programs ?? []);
        if (result.ok) return;
        const changed = result.reasons.find((reason) => reason.kind === 'programs');
        if (changed && rootRef.current?.checkVisibility() && currentSelection.current?.id === id) {
          setMorePrograms({ id, programs: changed.programs });
          return;
        }
        useStore.getState().showToast(`Task ${taskRef(id)}: ${result.error}`, 'error');
        return;
      }
      if (action.type !== 'accept') {
        await request({ type: 'task_action', id, action });
        return;
      }
      // Both Accept and Discard and accept need the report and requests the user saw.
      if (!current || current.id !== id) return;
      const target = { id, steps: current.steps.length, source: reportText(current), requests };
      if (!liveReportMatches(target)) return;
      const result = await acceptReport(id, action.force);
      if (result.ok) return;
      if (!action.force && result.reasons.length) {
        const refusal = { ...target, reasons: result.reasons };
        if (
          rootRef.current?.checkVisibility() &&
          stillReady(currentSelection.current, refusal) &&
          liveReportMatches(target)
        ) {
          setLoss(refusal);
          return;
        }
      }
      useStore.getState().showToast(`Task ${taskRef(id)}: ${result.error}`, 'error');
    } finally {
      sent.current.delete(key);
      setBusy(new Map(sent.current));
    }
  };
  const isBusy = (id: number, type: TaskAction['type']) => busy.has(`${id}:${type}`);
  /** The review stage being removed, unless it's gone and only the reply is missing. */
  const removingStage = (task: Task) => {
    const action = busy.get(`${task.id}:remove_stage`);
    return action?.type === 'remove_stage' && action.expected_stages?.length === task.stages.length
      ? action.index
      : null;
  };
  /** Runs an action on the selected task. */
  const actOn = (action: TaskAction) => (ctx: TasksCtx) => void act(ctx.selected!.id, action);

  const paneExists = (paneId: string | null) =>
    !!paneId && allSessions.some((s) => s.windows.some((w) => w.panes.some((p) => p.id === paneId)));
  const detailTask = showDetail ? selected : undefined;
  const detailStep =
    detailTask && stepAbilities(detailTask, taskWorkspace(detailTask, workspaces), paneExists, pending);
  const agentPane = detailStep?.agentPane ?? null;
  const agentChat =
    agentPane && allSessions.some((s) => s.windows.some((w) => w.panes.some((p) => p.id === agentPane && p.chat)))
      ? chatHidden.has(agentPane)
        ? 'hidden'
        : 'shown'
      : null;
  const detail: DetailKeys | null =
    detailTask && detailStep
      ? {
          task: detailTask,
          step: detailStep,
          chat: agentChat,
          fit: agentPane && agentChat !== 'shown' ? agentClaim : null,
          description: {
            shown: !!detailTask.body && descriptionToggle,
            open: descriptionOpen === detailTask.id,
          },
          timeline: taskSegments(detailTask, now).length > 0,
          reports: {
            toggles: reportSteps(detailTask, reportToggles),
            open: reportSteps(detailTask, reportsOpen),
          },
        }
      : null;
  useEffect(() => {
    if (descriptionOpen !== null && descriptionOpen !== detailTask?.id) setDescriptionOpen(null);
  }, [descriptionOpen, detailTask?.id]);
  // Reports that went (a restarted step's) leave both sets, so one replacing them starts afresh.
  const shownReports = detailTask ? reportIds(detailTask).join('\n') : '';
  useEffect(() => {
    const ids = shownReports.split('\n');
    const prune = (was: { task: number; ids: string[] } | null) => {
      if (!was || was.task !== detailTask?.id) return null;
      const kept = was.ids.filter((id) => ids.includes(id));
      return kept.length === was.ids.length ? was : { task: was.task, ids: kept };
    };
    setReportsOpen(prune);
    setReportToggles(prune);
  }, [shownReports, detailTask?.id]);
  /** Records whether a report of the shown task has a Show more. */
  const onReportToggleShown = useCallback((task: number, id: string, shown: boolean) => {
    setReportToggles((was) => {
      const ids = was?.task === task ? was.ids : [];
      if (ids.includes(id) === shown) return was;
      return { task, ids: shown ? [...ids, id] : ids.filter((i) => i !== id) };
    });
  }, []);
  /** Gives the keyboard back to the detail, from its agent. */
  const focusDetail = () => {
    const section = sectionNamed('detail');
    if (section) focusSection(section);
    else host?.focusView();
  };
  /** Runs a step action on the detail's task. */
  const actOnDetail = (action: TaskAction) => (ctx: TasksCtx) => void act(ctx.detail!.task.id, action);

  const ctx: TasksCtx = {
    selected: current,
    tasks,
    workspaces,
    closedEpics,
    isBusy,
    section,
    inFilter,
    inAgent,
    inReference,
    filtering: filtering && (!narrow || showList || showTimeline),
    narrow,
    timeline,
    showList,
    showTimeline,
    showDetail,
    rowAt,
    headerAt,
    detail,
  };
  const viewChanges = (detail: DetailKeys, index = -1) => {
    const workspace = detail.step.changes!;
    const step = detail.task.steps[index];
    const paneId = paneExists(workspace.shell_pane)
      ? workspace.shell_pane
      : allSessions.flatMap((s) => s.windows).find((w) => w.id === workspace.window_id)?.panes[0]?.id;
    if (!paneId) {
      useStore.getState().showToast('Cannot show changes because the task window is closed.', 'error');
      return;
    }
    onGoToPane(paneId);
    useStore.getState().setFileBrowserOpen(
      true,
      workspace.worktree,
      paneId,
      step?.changes_from && step.head
        ? {
            label: `Step ${index + 1} · ${stepLabel(step)}`,
            from: step.changes_from,
            base: step.changes_base,
            to: step.head,
          }
        : 'branch',
    );
  };
  const focusFilter = () => {
    const input = [...document.querySelectorAll<HTMLElement>(`${PAGE_FILTERS} input`)].find((el) =>
      el.checkVisibility(),
    );
    if (!input) return false;
    input.focus();
  };
  const entries: PageKeyTable<TasksCtx> = [
    {
      action: 'next-section',
      keys: ['tab'],
      label: (ctx) =>
        ctx.inFilter && hasResults()
          ? 'results'
          : ctx.inFilter || ctx.section === 'detail' || ctx.section === 'timeline'
            ? 'next control'
            : ctx.showDetail || (ctx.section === 'list' && agents.length > 0)
              ? 'next section'
              : 'next page',
      when: (ctx) => ctx.section !== null || (ctx.inFilter && hasResults()),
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
      action: 'task-filter-results',
      keys: ['down', 'enter'],
      hintKeys: ['down'],
      label: 'results',
      inFilter: true,
      when: (ctx) => ctx.inFilter && hasResults(),
      run: enterResults,
    },
    {
      action: 'leave-field',
      keys: ['esc'],
      label: 'leave the field',
      hidden: true,
      inFields: true,
      // A field in the detail gives the keyboard back to its section.
      when: (ctx) => ctx.section === 'detail',
      run: (_ctx, e) => {
        const target = e?.target as Element | undefined;
        const detail = sectionNamed('detail');
        if (!detail || !target?.matches('input, textarea')) return false;
        focusSection(detail);
      },
    },
    {
      action: 'tasks-show-more',
      keys: ['down', 'j'],
      label: 'show more',
      hidden: true,
      // Down from the last finished task shown renders the next batch, as the button does.
      when: (ctx) => canShowMore && (!!ctx.showMore || atShowMore(ctx.selected)),
      run: (ctx) => {
        const from = ctx.showMore ? undefined : ctx.selected;
        showMoreFinished();
        if (!from) return;
        const finished = allGroups.find(([group]) => group === 'finished')?.[1] ?? [];
        moveTo(finished[finished.indexOf(from) + 1]);
      },
    },
    {
      action: 'task-previous',
      keys: ['up', 'k'],
      label: 'select task',
      hidden: true,
      when: () => ordered.length > 0 || hasResults(),
      run: step(-1),
    },
    {
      action: 'task-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: agents.length && (showTimeline || showList) ? 'select' : 'select task',
      when: () => ordered.length > 0 || hasResults(),
      run: step(1),
    },
    {
      action: 'agent-open',
      keys: ['enter'],
      label: 'open pane',
      when: (ctx) => ctx.section === 'agents',
      run: () => {
        if (blockedFocus.current) onGoToPane(blockedFocus.current);
      },
    },
    ...referenceKeys<TasksCtx>((ctx) => {
      const id = ctx.section === 'list' && !ctx.headerAt ? (ctx.rowAt ?? current?.id) : undefined;
      return id === undefined ? null : (sectionNamed('list')?.querySelector(`[data-task-row="${id}"]`) ?? null);
    }),
    {
      action: 'task-open',
      keys: ['enter'],
      label: 'open',
      // A focused row opens its own task; in the detail, a focused control activates itself.
      when: (ctx) =>
        !ctx.inReference &&
        (ctx.rowAt !== null ||
          (ctx.showList &&
            !!ctx.selected &&
            (ctx.section === 'list' || ctx.section === null) &&
            ctx.headerAt === null)),
      run: (ctx, e) => {
        const target = (e?.target as Element | undefined) ?? document.activeElement;
        const row = target?.closest('[data-task-row], [data-timeline-row]');
        if (row) {
          const id = Number(row.getAttribute('data-task-row') ?? row.getAttribute('data-timeline-row'));
          return openTask(id, true);
        }
        if (target?.closest('button, a[href]') || !ctx.selected || !visible.includes(ctx.selected)) return false;
        openTask(ctx.selected.id, true);
      },
    },
    {
      action: 'task-filter-clear',
      keys: ['esc'],
      label: (ctx) => (ctx.inFilter && !ctx.filtering ? 'leave filter' : 'clear filter'),
      // The filter's own field takes esc itself (TasksFilter), as a tapped hint sends it there.
      inFilter: true,
      when: (ctx) => ctx.filtering || ctx.inFilter,
      run: (ctx) => {
        if (!ctx.filtering) return false;
        setFilter('');
      },
    },
    {
      action: 'tasks-back',
      keys: ['esc'],
      label: (ctx) => (ctx.timeline ? 'timeline' : ctx.narrow ? (needsYou ? 'needs you' : 'all tasks') : 'list'),
      // The filter clears first. Beside the list, from the detail, back to its row.
      when: (ctx) =>
        !!selected &&
        !ctx.filtering &&
        (ctx.narrow || ctx.timeline || (ctx.showList && ctx.section === 'detail' && !ctx.inAgent)),
      run: (ctx) => {
        const id = selected!.id;
        // Beside the list: its row, else its folded group's header, else the list.
        if (!ctx.narrow && !ctx.timeline) {
          const root = rootRef.current;
          const row = root?.querySelector<HTMLElement>(`[data-task-row="${id}"] button`);
          const header = root?.querySelector<HTMLElement>(`[data-task-group-toggle="${groupOf.get(id)}"]`);
          const target = row ?? header;
          if (target) {
            target.focus();
            target.scrollIntoView({ block: 'nearest' });
          } else focusMain();
          return;
        }
        setSelectedId(null);
        if (narrow && !timeline) setCursorId(id);
        // Back on its row.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const row = rootRef.current?.querySelector<HTMLElement>(
              `[data-task-row="${id}"] button, [data-timeline-row="${id}"] [data-timeline-row-button]`,
            );
            if (row) {
              row.focus();
              row.scrollIntoView({ block: 'nearest' });
            } else focusMain();
          }),
        );
      },
    },
    { action: 'task-new', keys: ['n'], label: 'new task', run: () => onNew({ kind: 'task' }) },
    {
      action: 'task-filter',
      keys: ['/'],
      label: 'filter',
      // Narrow screens filter above the list or timeline.
      when: (ctx) => !ctx.narrow || ctx.showList || ctx.showTimeline,
      run: focusFilter,
    },
    {
      action: 'tasks-layout',
      keys: ['t'],
      label: (ctx) => (ctx.timeline ? 'list' : 'timeline'),
      run: (ctx) => {
        onLayoutChange(ctx.timeline ? 'list' : 'timeline');
        // The list or timeline it showed goes; focus what replaces it.
        requestAnimationFrame(() => requestAnimationFrame(focusMain));
      },
    },
    {
      action: 'tasks-fold',
      keys: ['space'],
      // A focused header's group, else the selected task's.
      label: (ctx) =>
        folded.has(ctx.headerAt ?? groupOf.get(ctx.selected?.id ?? -1)!) ? 'unfold group' : 'fold group',
      when: (ctx) =>
        ctx.showList &&
        ctx.section !== 'detail' &&
        ctx.section !== 'agents' &&
        (ctx.headerAt !== null || !!(ctx.selected && groupOf.has(ctx.selected.id))),
      run: (ctx, e) => {
        const header = (e?.target as Element | undefined)?.closest('[data-task-group-toggle]');
        // A focused header folds its own group as the key clicks it; a tapped hint's key clicks nothing.
        if (header && e?.nativeEvent.isTrusted !== false) return false;
        toggleFold(
          (header?.getAttribute('data-task-group-toggle') as TaskGroup | null) ?? groupOf.get(ctx.selected!.id)!,
        );
      },
    },
    {
      action: 'tasks-fold-all',
      keys: ['F'],
      label: 'fold all',
      when: (ctx) => ctx.showList && groups.some(([group]) => !folded.has(group)),
      run: () => foldAll(true),
    },
    {
      action: 'tasks-unfold-all',
      keys: ['U'],
      label: 'unfold all',
      when: (ctx) => ctx.showList && groups.some(([group]) => folded.has(group)),
      run: () => foldAll(false),
    },
    {
      action: 'timeline-previous-day',
      keys: ['left'],
      label: 'previous day',
      hidden: true,
      when: () => !!nav?.previous,
      run: (_ctx, e) => {
        // A focused radio group moves between its options.
        if ((e?.target as Element | undefined)?.closest('[role="radiogroup"], [role="radio"]')) return false;
        timelineKeys.current?.page(-1);
      },
    },
    {
      action: 'timeline-next-day',
      keys: ['right'],
      hintKeys: ['left', 'right'],
      label: 'day',
      when: () => !!nav && (nav.previous || nav.next),
      run: (_ctx, e) => {
        if ((e?.target as Element | undefined)?.closest('[role="radiogroup"], [role="radio"]')) return false;
        if (!nav?.next) return;
        timelineKeys.current?.page(1);
      },
    },
    {
      action: 'timeline-latest',
      keys: ['.'],
      label: 'latest',
      when: () => !!nav && !nav.latest,
      run: () => timelineKeys.current?.latest(),
    },
    {
      action: 'timeline-scale',
      keys: ['+', '-'],
      label: 'time scale',
      when: (ctx) => ctx.showTimeline && shown.length > 0,
      // + spreads time out to the wall clock; - collapses idle spans.
      run: (_ctx, e) => {
        setTimeMode(e?.key === '-' ? 'active' : 'wall');
        // A focused scale moves its focus to the checked option, which alone takes Tab.
        requestAnimationFrame(() => {
          const scale = rootRef.current?.querySelector('[data-page-action="timeline-scale"]');
          if (!scale?.contains(document.activeElement)) return;
          scale.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
        });
      },
    },
    { action: 'task-start', keys: ['s'], label: 'start', when: can('start', 'start'), run: actOn({ type: 'start' }) },
    {
      action: 'task-edit',
      keys: ['e'],
      label: 'edit draft',
      when: can('edit', 'start'),
      run: (ctx) => setEditingId(ctx.selected!.id),
    },
    {
      action: 'task-duplicate',
      keys: ['y'],
      label: 'duplicate',
      when: can('duplicate', 'duplicate'),
      run: actOn({ type: 'duplicate' }),
    },
    {
      action: 'task-back-to-draft',
      keys: ['b'],
      label: 'back to draft',
      when: can('backToDraft', 'back_to_draft'),
      run: actOn({ type: 'back_to_draft' }),
    },
    {
      action: 'task-cancel',
      keys: ['c'],
      label: 'cancel',
      when: can('cancel', 'cancel'),
      confirm: (ctx) => confirmCancel(ctx.selected!, ctx.tasks, taskWorkspace(ctx.selected!, ctx.workspaces)),
      run: (ctx, _e, keep_workspace) => {
        const option = !!confirmCancel(ctx.selected!, ctx.tasks, taskWorkspace(ctx.selected!, ctx.workspaces)).option;
        void act(ctx.selected!.id, option ? { type: 'cancel', keep_workspace } : { type: 'cancel' });
      },
    },
    {
      action: 'task-delete',
      keys: ['d'],
      label: 'delete',
      when: can('delete', 'delete'),
      confirm: (ctx) => confirmDelete(ctx.selected!, ctx.tasks),
      run: actOn({ type: 'delete' }),
    },
    { action: 'task-retry', keys: ['r'], label: 'retry', when: can('retry', 'retry'), run: actOn({ type: 'retry' }) },
    {
      action: 'task-create-from-report',
      keys: ['N'],
      label: 'create task from report',
      when: (ctx) => !!canOf(ctx)?.createFromReport,
      run: (ctx) => {
        const task = ctx.selected!;
        const workspace = taskWorkspace(task, ctx.workspaces);
        onNew({
          kind: 'task',
          epic: epics.find((epic) => epic.id === task.epic && epic.state === 'open')?.id ?? null,
          fromReport: {
            id: task.id,
            repo: workspace?.repo_root ?? task.repo,
            base: workspace?.base ?? task.requested_base,
          },
        });
      },
    },
    {
      action: 'task-accept',
      keys: ['m'],
      label: 'accept',
      when: can('accept', 'accept'),
      confirm: pending.length ? (ctx) => confirmAccept(ctx.selected!, pending) : undefined,
      run: actOn({ type: 'accept', force: false }),
    },
    {
      action: 'task-merge',
      keys: ['m'],
      label: 'merge',
      when: can('merge', 'merge'),
      confirm: (ctx) => confirmMerge(ctx.selected!),
      run: actOn({ type: 'merge' }),
    },
    {
      action: 'task-clean-up',
      keys: ['x'],
      label: 'clean up',
      when: can('cleanUp', 'clean_up'),
      confirm: (ctx) => confirmCleanUp(ctx.selected!, ctx.tasks, taskWorkspace(ctx.selected!, ctx.workspaces)),
      run: (ctx, _e, _option, programs) =>
        void act(ctx.selected!.id, { type: 'clean_up', keep_branch: true, programs: programs ?? [] }),
    },
    {
      action: 'task-dismiss',
      keys: ['z'],
      label: 'dismiss',
      when: can('dismiss', 'dismiss'),
      run: actOn({ type: 'dismiss' }),
    },
    {
      action: 'task-agent-focus',
      keys: ['i'],
      label: (ctx) =>
        ctx.detail?.step.requests.length
          ? 'go to agent'
          : ctx.detail?.chat === 'shown'
            ? 'focus chat'
            : 'focus terminal',
      when: inDetail((detail) => !!detail.step.agentPane),
      run: () => {
        if (!agentInput.current) return false;
        agentInput.current();
      },
    },
    {
      action: 'task-restart-step',
      keys: ['R'],
      label: 'restart step',
      when: inDetail((detail) => detail.step.restart, 'restart_step'),
      confirm: (ctx) => confirmRestart(ctx.detail!.task, ctx.detail!.step.current!),
      run: actOnDetail({ type: 'restart_step' }),
    },
    {
      action: 'task-mark-done',
      keys: ['f'],
      label: 'mark step done',
      when: inDetail((detail) => detail.step.markDone, 'mark_done'),
      run: actOnDetail({ type: 'mark_done', summary: null }),
    },
    {
      action: 'task-remind',
      keys: ['p'],
      label: 'remind to report',
      when: inDetail((detail) => detail.step.remind, 'nudge'),
      run: actOnDetail({ type: 'nudge' }),
    },
    {
      action: 'task-fix-checks',
      keys: ['C'],
      label: 'fix checks',
      when: inDetail((detail) => detail.step.fixChecks, 'fix_checks'),
      run: actOnDetail({ type: 'fix_checks' }),
    },
    {
      action: 'task-resolve-conflicts',
      keys: ['M'],
      label: 'resolve conflicts',
      when: inDetail((detail) => detail.step.resolveConflicts, 'resolve_conflicts'),
      run: actOnDetail({ type: 'resolve_conflicts' }),
    },
    {
      action: 'task-add-review',
      keys: ['a'],
      label: 'add review',
      when: inDetail((detail) => detail.step.addReview),
      run: (ctx) => setAddingTo(ctx.detail!.task.id),
    },
    {
      action: 'task-remove-stage',
      keys: ['D'],
      label: 'remove last review',
      when: inDetail((detail, ctx) => ctx.stageTo != null || detail.step.removableStage != null, 'remove_stage'),
      run: (ctx) => {
        const task = ctx.detail!.task;
        void act(task.id, {
          type: 'remove_stage',
          index: ctx.stageTo ?? ctx.detail!.step.removableStage!,
          expected_stages: task.stages,
        });
      },
    },
    {
      action: 'task-view-changes',
      keys: ['B'],
      label: 'view changes',
      when: inDetail((detail) => !!detail.step.changes),
      run: (ctx) => {
        viewChanges(ctx.detail!);
      },
    },
    {
      action: 'task-step-changes',
      keys: ['S'],
      label: 'view step changes',
      when: inDetail((detail) => !!detail.step.changes && detail.task.steps.some((step) => !!step.changes_from)),
      run: (ctx) => {
        const detail = ctx.detail!;
        const focused = document.activeElement?.closest<HTMLElement>('[data-step-changes]')?.dataset.stepChanges;
        viewChanges(
          detail,
          ctx.changesTo ??
            (focused ? Number(focused) : detail.task.steps.map((step) => !!step.changes_from).lastIndexOf(true)),
        );
      },
    },
    {
      action: 'task-go-to-pane',
      keys: ['g'],
      label: 'go to pane',
      when: inDetail((detail) => !!detail.step.goToPane),
      run: (ctx) => onGoToPane(ctx.detail!.step.goToPane!),
    },
    {
      action: 'task-open-pane',
      keys: ['o'],
      label: 'open window',
      when: inDetail((detail) => !!detail.step.agentPane),
      run: (ctx) => onGoToPane(ctx.detail!.step.agentPane!),
    },
    {
      action: 'task-agent-chat',
      keys: ['h'],
      label: (ctx) => (ctx.detail?.chat === 'shown' ? 'show terminal' : 'show chat'),
      when: inDetail((detail) => detail.chat !== null),
      run: (ctx) => useStore.getState().toggleChat(ctx.detail!.step.agentPane!, ctx.detail!.chat === 'hidden'),
    },
    {
      action: 'task-agent-fit',
      keys: ['='],
      label: 'fit to this screen',
      when: inDetail((detail) => !!detail.fit),
      run: (ctx) => ctx.detail!.fit!.fit(),
    },
    {
      action: 'task-time-scale',
      keys: ['+', '-'],
      label: 'time scale',
      when: inDetail((detail) => detail.timeline),
      // + spreads time out to the wall clock; - collapses idle spans.
      run: (_ctx, e) => {
        setRowTimeMode(e?.key === '-' ? 'active' : 'wall');
        // A focused scale moves its focus to the checked option, which alone takes Tab.
        requestAnimationFrame(() => {
          const scale = rootRef.current?.querySelector('[data-task-detail] [data-page-action="task-time-scale"]');
          if (!scale?.contains(document.activeElement)) return;
          scale.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
        });
      },
    },
    {
      action: 'task-description',
      keys: ['v'],
      label: (ctx) => (ctx.detail?.description.open ? 'show less' : 'show more'),
      when: inDetail((detail) => detail.description.shown),
      run: (ctx) => setDescriptionOpen(ctx.detail!.description.open ? null : ctx.detail!.task.id),
    },
    {
      action: 'task-reports',
      keys: ['V'],
      label: (ctx) => (ctx.detail && allReportsOpen(ctx.detail) ? 'hide reports' : 'show reports'),
      when: inDetail((detail, ctx) => ctx.reportTo != null || detail.reports.toggles.length > 0),
      // All of them, or the one its button names.
      run: (ctx) => {
        const { task, reports } = ctx.detail!;
        const { reportTo } = ctx;
        const steps =
          reportTo != null
            ? reports.open.includes(reportTo)
              ? reports.open.filter((s) => s !== reportTo)
              : [...reports.open, reportTo]
            : allReportsOpen(ctx.detail!)
              ? []
              : [...new Set([...reports.open, ...reports.toggles])];
        const ids = reportIds(task);
        setReportsOpen({ task: task.id, ids: steps.flatMap((step) => ids[step] ?? []) });
      },
    },
  ];
  // Keys other than the filter's own don't run from it, so they show no hints there.
  const table: PageKeyTable<TasksCtx> = entries.map((entry) =>
    entry.inFilter ? entry : { ...entry, when: (ctx) => !ctx.inFilter && (!entry.when || entry.when(ctx)) },
  );
  const keys = usePageKeys(table, ctx, { register: true, fallback: focusMain });

  // When the task keys act on leaves the list (it went away, or no longer needs you), selection and focus go to
  // its neighbor, else the list. A task left Needs you while its agent had the keyboard moves to its Tasks
  // address instead, keeping its detail and agent; so does a link to one that doesn't need you.
  const seen = useRef<{ id: number; ids: number[] } | null>(null);
  // The selection last handled as gone, so it's handled once.
  const gone = useRef<number | null>(null);
  useLayoutEffect(() => {
    const last = seen.current;
    const isListed = (id: number) => listed.some((task) => task.id === id);
    if (last && !isListed(last.id) && (selectedId === null || selectedId === last.id) && tasksLoaded) {
      seen.current = null;
      gone.current = last.id;
      const exists = tasks.some((task) => task.id === last.id);
      const inAgent = agentFocus.current || !!document.activeElement?.closest('[data-task-agent]');
      if (needsYou && exists && inAgent && selectedId === last.id) {
        navigate(taskPath(last.id), { replace: true });
        return;
      }
      // A missing reference hands focus to the filter.
      if (inReference) {
        if (narrow) setCursorId(null);
        setSelectedId(null, true);
        return;
      }
      const at = last.ids.indexOf(last.id);
      const first = (ids: number[]) =>
        ids.map((id) => visible.find((task) => task.id === id)).find((task) => task !== undefined);
      const neighbor = first(last.ids.slice(at + 1)) ?? first(last.ids.slice(0, at).reverse());
      if (selectedId === null && narrow) setCursorId(neighbor?.id ?? null);
      else setSelectedId(neighbor?.id ?? null, true);
      // Once it shows; focus that dropped out of the page, or was left on the view, comes to its row or detail.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const root = rootRef.current;
          const active = document.activeElement;
          if (!root || (active && root.contains(active))) return;
          if (active && active !== document.body && !active.matches('[data-pages-view]')) return;
          if (neighbor) focusTask(neighbor.id);
          else focusMain();
        }),
      );
      return;
    }
    if (selectedId !== null && !isListed(selectedId)) {
      // A link to a task the list doesn't have.
      seen.current = null;
      if (!tasksLoaded || gone.current === selectedId) return;
      gone.current = selectedId;
      if (needsYou && tasks.some((task) => task.id === selectedId)) navigate(taskPath(selectedId), { replace: true });
      else if (needsYou) setSelectedId(null, true);
      return;
    }
    gone.current = null;
    seen.current = current ? { id: current.id, ids: ordered.map((task) => task.id) } : null;
  });

  const noMatch = noResults && (
    <FilterMiss
      title={needsYou ? 'No tasks or agents match the filter.' : 'No tasks match the filter.'}
      onClear={() => {
        setFilter('');
        focusFilter();
      }}
    />
  );
  const toolbar = (
    <VStack gap={2} className="shrink-0">
      {(narrow || toolbarInPage) && (
        <TasksLayoutSwitch
          layout={layout}
          onChange={(next) => {
            onLayoutChange(next);
            // The compact switch can unmount while its detail stays open.
            host?.focusView();
          }}
        />
      )}
      <TasksFilter
        needsYou={needsYou}
        filter={filter}
        onChange={setFilter}
        onDismiss={nothing && !timeline && narrow ? host?.focusView : undefined}
      />
    </VStack>
  );

  const empty = (
    <VStack hAlign="center" vAlign="center" className="h-full">
      {needsYou ? (
        <EmptyState
          icon={<Icon icon={CircleAlert} size="lg" color="secondary" />}
          title="Nothing needs you"
          description="Tasks waiting for your decision and agents asking for input appear here."
        />
      ) : (
        <EmptyState
          icon={<Icon icon={ListTodo} size="lg" color="secondary" />}
          title="No tasks yet"
          description="Agents work in a dedicated worktree and deliver a pull request or a Markdown report."
          actions={
            <Button
              label="New task"
              icon={<Plus />}
              data-page-action="task-new"
              onClick={() => onNew({ kind: 'task' })}
            />
          }
        />
      )}
    </VStack>
  );

  const taskRow = (task: Task) => (
    <TaskListRow
      key={task.id}
      task={task}
      tasks={tasks}
      now={now}
      isSelected={task === current}
      data-page-action="task-open"
      onSelect={() => setSelectedId(task.id)}
    />
  );

  const blocked = agents.length > 0 && (
    <div
      data-page-section="agents"
      className={timeline ? clsx('min-h-0 overflow-auto', shown.length && 'max-h-[40%] shrink-0') : undefined}
    >
      <BlockedAgents rows={agents} onOpen={onGoToPane} />
    </div>
  );

  const list = (
    <VStack gap={3}>
      {toolbar}
      <TaskGroups
        groups={groups}
        row={taskRow}
        hiddenFinished={hiddenFinished}
        folded={folded}
        onFold={toggleFold}
        focusGroup={foldedSelection}
      />
      {blocked}
      {hiddenFinished > 0 && !folded.has('finished') && (
        <ShowMoreFinished
          hidden={hiddenFinished}
          onShow={showMoreFinished}
          onClick={() => keys.run('tasks-show-more', { showMore: true })}
        />
      )}
    </VStack>
  );

  return (
    <HStack ref={rootRef} gap={0} className="h-full min-h-0" vAlign="stretch" data-task-view>
      {keys.confirm}
      <NewTaskDialog
        isOpen={!!editing}
        draft={editing}
        onClose={() => setEditingId(null)}
        onDelete={() => {
          if (editing) keys.run('task-delete', { selected: editing });
        }}
        request={request}
      />
      <ConfirmDialog
        spec={
          confirmLoss
            ? {
                title: `Accept report ${taskRef(confirmLoss.id)} and discard work?`,
                description:
                  'Accepting removes the worktree and branch, discards this work and stops programs running there.',
                actionLabel: 'Discard and accept',
              }
            : null
        }
        onClose={() => setLoss(null)}
        onConfirm={() => {
          if (confirmLoss) void act(confirmLoss.id, { type: 'accept', force: true });
          setLoss(null);
        }}
      >
        {confirmLoss?.reasons.map((reason, index) => (
          <LossReason key={index} reason={reason} />
        ))}
      </ConfirmDialog>
      <ConfirmDialog
        spec={
          confirmMore && current
            ? confirmCleanUpAgain(
                confirmCleanUp(current, tasks, taskWorkspace(current, workspaces)),
                confirmMore.programs,
              )
            : null
        }
        onClose={() => setMorePrograms(null)}
        onConfirm={(_option, programs) => {
          if (confirmMore) {
            void act(confirmMore.id, { type: 'clean_up', keep_branch: true, programs: programs ?? [] });
          }
          setMorePrograms(null);
        }}
      />
      <AddReviewDialog
        task={tasks.find((task) => task.id === addingTo && canChangeStages(task)) ?? null}
        onClose={() => setAddingTo(null)}
        add={(stage) =>
          addingTo === null
            ? Promise.resolve(null)
            : request({ type: 'task_action', id: addingTo, action: { type: 'add_stages', stages: [stage] } })
        }
      />
      {showList && (
        <VStack
          className={
            narrow || !showDetail
              ? 'min-w-0 flex-1 overflow-auto p-4'
              : 'w-80 shrink-0 overflow-auto border-e border-border p-4'
          }
          gap={3}
          tabIndex={-1}
          data-task-list
          onMouseDown={(e) => {
            // Blurring an emptied filter would remove the pressed control before its click.
            if (
              nothing &&
              narrow &&
              !filtering &&
              inFilter &&
              (e.target as Element).closest('button, [role="radio"]')
            ) {
              e.preventDefault();
            }
          }}
          data-page-section="list"
        >
          {list}
          {!missInDetail && noMatch}
          {nothing && empty}
        </VStack>
      )}
      {showTimeline && (
        <VStack
          className="min-w-0 flex-1 p-4"
          gap={3}
          tabIndex={-1}
          data-page-section="timeline"
          data-page-section-tabs
        >
          {toolbar}
          {noMatch}
          {shown.length > 0 && (
            <TaskTimeline
              tasks={shown}
              now={now}
              onSelect={(id) => {
                setSelectedId(id);
                // The timeline gives way to the task: keys go on to its detail.
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => {
                    const detail = sectionNamed('detail');
                    const active = document.activeElement;
                    if (detail && (!active || active === document.body)) focusSection(detail);
                  }),
                );
              }}
              keys={timelineKeys}
              onNav={setTimelineNav}
              mode={timeMode}
              onModeChange={setTimeMode}
            />
          )}
          {blocked}
          {nothing && empty}
        </VStack>
      )}
      {showDetail && (
        // The container the detail's split measures: the list or timeline may take part of the width. A size
        // container, as the stacked agent takes its height; flex-1 and the row's stretch give it both sizes.
        <div
          className="@container-size/detail relative flex min-h-0 min-w-0 flex-1 flex-col"
          tabIndex={-1}
          data-page-section="detail"
          data-page-section-tabs
        >
          {timeline && !narrow && <div className="px-4 pt-4">{toolbar}</div>}
          {selected ? (
            <TaskDetail
              key={selected.id}
              task={selected}
              tasks={tasks}
              now={now}
              act={(action) => act(selected.id, action)}
              isBusy={(type) => isBusy(selected.id, type)}
              removingStage={removingStage(selected)}
              // Its buttons act as its keys do from the detail, wherever focus is.
              // WebKit doesn't focus a clicked button, so focus may still be in the agent.
              run={(action, overrides) => keys.run(action, { section: 'detail', inAgent: false, ...overrides })}
              step={detail?.step ?? stepAbilities(selected, taskWorkspace(selected, workspaces), paneExists, pending)}
              onClaim={setAgentClaim}
              agentInput={agentInput}
              onAgentEscape={focusDetail}
              descriptionOpen={descriptionOpen === selected.id}
              reportsOpen={reportSteps(selected, reportsOpen)}
              onReportToggleShown={onReportToggleShown}
              onDescriptionToggleShown={setDescriptionToggle}
              timeMode={rowTimeMode}
              onTimeModeChange={setRowTimeMode}
              onGoToPane={onGoToPane}
              send={send}
              back={
                (narrow || timeline) && (
                  <Button
                    label={timeline ? 'Timeline' : needsYou ? 'Needs you' : 'All tasks'}
                    icon={<ArrowLeft />}
                    variant="ghost"
                    size="sm"
                    className="justify-self-start"
                    data-page-action="tasks-back"
                    onClick={() => setSelectedId(null)}
                  />
                )
              }
            />
          ) : (
            <VStack className="min-h-0 flex-1 overflow-auto p-4" gap={4}>
              {missInDetail && noMatch}
              {nothing && empty}
            </VStack>
          )}
        </div>
      )}
    </HStack>
  );
}

/** Renders more finished tasks when clicked, or once it nears the bottom of the list's scroll container. */
function ShowMoreFinished({ hidden, onShow, onClick }: { hidden: number; onShow: () => void; onClick: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // A new observer after each batch reports at once, so batches follow while it stays near.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onShow();
      },
      { root: el.closest('[data-task-list]'), rootMargin: '0px 0px 400px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hidden, onShow]);
  return (
    <div ref={ref} data-task-show-more>
      <Button
        label={`Show more (${hidden} hidden)`}
        variant="ghost"
        size="sm"
        data-page-action="tasks-show-more"
        onClick={onClick}
      />
    </div>
  );
}

/** The stage of what the task is doing, while it's doing something. */
function currentStage(task: Task): TaskStage | null {
  if (task.phase === 'running') {
    const step = task.steps[task.steps.length - 1];
    return step ? stepStage(step.kind, task.outcome.type === 'report') : null;
  }
  if (task.phase === 'ready' && task.outcome.type === 'report') return 'report';
  return task.phase === 'ready' || task.phase === 'merged' ? 'merge' : null;
}

/** A task's row, as the Tasks tab lists it; the epic page lists its tasks with it too. */
export function TaskListRow({
  task,
  tasks,
  now,
  isSelected,
  onSelect,
  pageEpic,
  chips,
  windowNames,
  ...data
}: {
  task: Task;
  tasks: Task[];
  now: number;
  isSelected: boolean;
  onSelect: () => void;
  /** The epic whose page lists the row, which needs no badge for it. */
  pageEpic?: number;
  /** What runs under it (the epic page's chips), beside the name; on a line of its own below 768px or in a narrow row. */
  chips?: ReactNode;
  /** The windows its chips name. */
  windowNames?: (string | undefined)[];
  /** Attributes for the row, such as its key table action. */
  [key: `data-${string}`]: string | boolean | undefined;
}) {
  const animate = useAnimate(task);
  const workspace = useTaskWorkspace(task);
  const repo = workspace?.repo_name ?? task.repo_name ?? task.repo;
  const inChip = !!workspace?.branch && windowNames?.includes(`${repo}:${workspace.branch}`);
  const stage = currentStage(task);
  const waiting = waitingSummary(task, tasks);
  const blocks = dependents(task, tasks);
  const asking = useStore((s) => pendingTaskAgents(task, s.allSessions)[0]);
  // The group's heading already says it.
  const group = taskGroup(task);
  return (
    <ListItem
      data-task-row={task.id}
      data-page-section-focus={isSelected || undefined}
      {...data}
      isSelected={isSelected}
      align="start"
      label={
        <Text maxLines={1}>
          <Text type="inherit" color="secondary" hasTabularNumbers>
            {taskRef(task.id)}
          </Text>{' '}
          {task.title}
        </Text>
      }
      description={
        <VStack gap={0.5}>
          <HStack gap={1.5} vAlign="center">
            {task.outcome.type === 'report' && <Badge label="Report" variant="neutral" />}
            {task.phase === 'draft' && group !== 'draft' && <PendingBadge label="Draft" />}
            {task.phase === 'blocked' && group !== 'blocked' && <PendingBadge label="Blocked" />}
            {stage && !task.attention && (
              <Icon
                icon={STAGE_ICONS[stage]}
                size="xsm"
                color={STAGE_COLORS[stage]}
                label={STAGE_LABELS[stage]}
                className="shrink-0"
              />
            )}
            <Text type="supporting" maxLines={2} className={clsx(animate && 'btm-task-shimmer')}>
              {waiting ?? taskStatus(task)}
            </Text>
          </HStack>
          {asking && (
            <HStack gap={1.5} vAlign="center">
              <Badge label="Pending request" variant="warning" />
              <Text type="supporting" maxLines={1}>
                {asking.agent_status.message}
              </Text>
            </HStack>
          )}
          {blocks.length > 0 && (
            <Text type="supporting" color="secondary" maxLines={1} data-task-blocks>
              Blocks {taskRefs(blocks.map((t) => t.id))}
            </Text>
          )}
          {!inChip && (
            <Text type="supporting" maxLines={1} className="btm-mono">
              {repo}
              {workspace?.branch && (
                <Text type="inherit" color="secondary">
                  {' '}
                  {workspace.branch}
                </Text>
              )}
            </Text>
          )}
        </VStack>
      }
      // A container: below 768px, or in a row narrower than 42rem, the end content's boxes dissolve
      // into the row. The age stays beside the name and the chips take a line of their own.
      className={chips ? '@container flex-wrap gap-y-1 max-md:*:last:contents! @max-2xl:*:last:contents!' : undefined}
      endContent={
        <HStack
          gap={3}
          vAlign="start"
          hAlign="end"
          className={clsx('min-w-0', chips && 'max-md:contents! @max-2xl:contents!')}
        >
          {chips && (
            <div className="min-w-0 max-md:order-last max-md:basis-full @max-2xl:order-last @max-2xl:basis-full">
              {chips}
            </div>
          )}
          <VStack gap={1} hAlign="end">
            <Text type="supporting" color="secondary" hasTabularNumbers data-task-age>
              {formatSince(task.attention?.since ?? task.created_at, now)}
            </Text>
            {task.epic != null && task.epic !== pageEpic && <EpicBadge epic={task.epic} />}
          </VStack>
        </HStack>
      }
      onClick={onSelect}
    />
  );
}

interface DetailProps {
  task: Task;
  tasks: Task[];
  now: number;
  act: (action: TaskAction) => Promise<void>;
  isBusy: (type: TaskAction['type']) => boolean;
  /** The review stage whose removal is under way. */
  removingStage: number | null;
  /** Runs a page key's action (`TasksView`'s table), confirming as its key does. */
  run: (action: string, overrides?: { stageTo?: number; reportTo?: number; changesTo?: number }) => void;
  /** Its step actions, as the task's state allows. */
  step: StepAbilities;
  /** Tells the page whether its agent offers Fit to this screen. */
  onClaim: (claim: { fit: () => void } | null) => void;
  /** Set to what focuses its agent's terminal or chat. */
  agentInput: React.MutableRefObject<(() => void) | null>;
  /** A double Esc in its agent. */
  onAgentEscape: () => void;
  /** Whether its description shows whole, and whether its toggle shows. */
  descriptionOpen: boolean;
  onDescriptionToggleShown: (shown: boolean) => void;
  /** Its step reports showing all, by step index, and what reports whether each has a Show more. */
  reportsOpen: number[];
  onReportToggleShown: (task: number, id: string, shown: boolean) => void;
  /** Its timeline's scale. */
  timeMode: TimeMode;
  onTimeModeChange: (mode: TimeMode) => void;
  onGoToPane: (paneId: string) => void;
  send: (msg: ClientMessage) => void;
  /** Leads back to the list or timeline, where they don't show beside it. */
  back: ReactNode;
}

function TaskDetail({
  task,
  tasks,
  now,
  act,
  isBusy,
  removingStage,
  run,
  step,
  onClaim,
  agentInput,
  onAgentEscape,
  descriptionOpen,
  onDescriptionToggleShown,
  reportsOpen,
  onReportToggleShown,
  timeMode,
  onTimeModeChange,
  onGoToPane,
  send,
  back,
}: DetailProps) {
  const animate = useAnimate(task);
  const animations = useStore((s) => getAnimations(s.config));
  const isDraft = task.phase === 'draft';
  const workspace = useTaskWorkspace(task);
  const { agentPane, requests } = step;
  const [pending] = requests;
  const attention = task.attention;
  const stopped = attention?.reason === 'question' || attention?.reason === 'agent_error';
  const helpAgent = agentPane && (pending || stopped || attention?.reason === 'blocked');
  const epicClosed = useStore(
    (s) => task.epic != null && s.epics.some((e) => e.id === task.epic && e.state === 'closed'),
  );
  const can = taskAbilities(task, workspace, epicClosed);

  // Every button runs the page's key table, so a click confirms as its key does.
  const actions = (
    <HStack gap={2} wrap="wrap">
      {can.start && (
        <Button
          label="Start"
          size="sm"
          variant="primary"
          tooltip={epicClosed ? `E${task.epic} is closed: reopen it first` : undefined}
          isLoading={isBusy('start')}
          isDisabled={can.startBlocked}
          data-page-action="task-start"
          onClick={() => run('task-start')}
        />
      )}
      {can.edit && (
        <Button
          label="Edit draft"
          size="sm"
          variant="secondary"
          data-page-action="task-edit"
          onClick={() => run('task-edit')}
        />
      )}
      {helpAgent && (
        <Button
          label="Go to agent"
          size="sm"
          variant="primary"
          data-page-action="task-agent-focus"
          onClick={() => run('task-agent-focus')}
        />
      )}
      {step.goToPane && (
        <Button
          label="Go to pane"
          variant={attention ? 'primary' : 'secondary'}
          size="sm"
          data-page-action="task-go-to-pane"
          onClick={() => run('task-go-to-pane')}
        />
      )}
      {step.remind && (
        <Button
          label="Remind to report"
          size="sm"
          variant="secondary"
          isLoading={isBusy('nudge')}
          data-page-action="task-remind"
          onClick={() => run('task-remind')}
        />
      )}
      {can.dismiss && (
        <Button
          label="Dismiss"
          size="sm"
          variant="ghost"
          tooltip="Hides this notice until the agent works again."
          isLoading={isBusy('dismiss')}
          data-page-action="task-dismiss"
          onClick={() => run('task-dismiss')}
        />
      )}
      {step.changes && (
        <Button
          label="View changes"
          variant="secondary"
          size="sm"
          data-page-action="task-view-changes"
          onClick={() => run('task-view-changes')}
        />
      )}
      {step.markDone && (
        <Button
          label="Mark step done"
          size="sm"
          variant="secondary"
          isLoading={isBusy('mark_done')}
          data-page-action="task-mark-done"
          onClick={() => run('task-mark-done')}
        />
      )}
      {step.restart && (
        <Button
          label="Restart step"
          size="sm"
          variant="secondary"
          isLoading={isBusy('restart_step')}
          data-page-action="task-restart-step"
          onClick={() => run('task-restart-step')}
        />
      )}
      {can.retry && (
        <Button
          label="Retry"
          size="sm"
          variant="secondary"
          isLoading={isBusy('retry')}
          data-page-action="task-retry"
          onClick={() => run('task-retry')}
        />
      )}
      {step.fixChecks && (
        <Button
          label="Fix checks"
          size="sm"
          variant={attention && !helpAgent ? 'primary' : 'secondary'}
          isLoading={isBusy('fix_checks')}
          data-page-action="task-fix-checks"
          onClick={() => run('task-fix-checks')}
        />
      )}
      {step.resolveConflicts && (
        <Button
          label="Resolve conflicts"
          size="sm"
          variant={attention && !helpAgent ? 'primary' : 'secondary'}
          isLoading={isBusy('resolve_conflicts')}
          data-page-action="task-resolve-conflicts"
          onClick={() => run('task-resolve-conflicts')}
        />
      )}
      {can.accept && (
        <Button
          label="Accept"
          size="sm"
          variant={pending ? 'secondary' : 'primary'}
          isLoading={isBusy('accept')}
          data-page-action="task-accept"
          onClick={() => run('task-accept')}
        />
      )}
      {can.createFromReport && (
        <Button
          label="Create task from report"
          size="sm"
          variant="secondary"
          data-page-action="task-create-from-report"
          onClick={() => run('task-create-from-report')}
        />
      )}
      {can.merge && (
        <Button
          label="Merge"
          size="sm"
          variant="secondary"
          isLoading={isBusy('merge')}
          data-page-action="task-merge"
          onClick={() => run('task-merge')}
        />
      )}
      {step.addReview && (
        <Button
          label="Add review"
          icon={<Plus />}
          size="sm"
          variant="secondary"
          data-page-action="task-add-review"
          onClick={() => run('task-add-review')}
        />
      )}
      {can.backToDraft && (
        <Button
          label="Back to draft"
          size="sm"
          variant="secondary"
          isLoading={isBusy('back_to_draft')}
          data-page-action="task-back-to-draft"
          onClick={() => run('task-back-to-draft')}
        />
      )}
      {can.duplicate && (
        <Button
          label="Duplicate"
          size="sm"
          variant="secondary"
          tooltip="Saves a new draft with this task's title, description, and settings as it ran."
          isLoading={isBusy('duplicate')}
          data-page-action="task-duplicate"
          onClick={() => run('task-duplicate')}
        />
      )}
      {can.delete && (
        <Button
          label="Delete"
          size="sm"
          variant="ghost"
          isLoading={isBusy('delete')}
          data-page-action="task-delete"
          onClick={() => run('task-delete')}
        />
      )}
    </HStack>
  );

  return (
    <AgentSplit
      data-task-detail={task.id}
      scrollsToAgent
      details={{ 'data-task-details': true }}
      agent={
        // Keyed, so another step's pane gets its own.
        agentPane && (
          <TaskAgent
            key={agentPane}
            {...paneRole(task, workspace, agentPane)}
            paneId={agentPane}
            send={send}
            onGoToPane={onGoToPane}
            openAction="task-open-pane"
            chatAction="task-agent-chat"
            fitAction="task-agent-fit"
            run={run}
            onClaim={onClaim}
            focusRef={agentInput}
            onDoubleEscape={onAgentEscape}
          />
        )
      }
    >
      {back}
      <VStack gap={1}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Text type="large" hasTabularNumbers className="min-w-0 [overflow-wrap:anywhere]">
            {taskRef(task.id)} {task.title}
          </Text>
          {task.outcome.type === 'report' && <Badge label="Report" variant="neutral" />}
          {isDraft && <PendingBadge label="Draft" />}
          {task.phase === 'blocked' && <PendingBadge label="Blocked" />}
        </HStack>
        <Text type="supporting" color="secondary">
          <Text type="inherit" className={clsx(animate && 'btm-task-shimmer')}>
            {taskStatus(task)}
          </Text>{' '}
          · created {formatSince(task.created_at, now)} ago
        </Text>
      </VStack>
      {task.body && (
        // TaskDetail is keyed by task, so another task starts collapsed.
        <CollapsibleText
          text={task.body}
          lines={3}
          open={descriptionOpen}
          onOpenChange={() => run('task-description')}
          onToggleShown={onDescriptionToggleShown}
          action="task-description"
          data-task-description
        />
      )}
      {pending && (
        <Banner
          status="warning"
          className="[overflow-wrap:anywhere]"
          title={`${paneRole(task, workspace, pending.id).role} needs your input${additionalRequests(requests)}`}
          description={pending.agent_status.message ?? undefined}
        />
      )}
      {attention && showsAttention(attention, pending) && (
        <Banner
          status={
            ['error', 'agent_error', 'checks_failed', 'conflicts'].includes(attention.reason) ? 'error' : 'warning'
          }
          title={attentionTitle(task)}
          description={attentionDescription(attention)}
          className="[overflow-wrap:anywhere]"
        />
      )}
      {actions}
      {(can.cancel || can.cleanUp) && (
        <HStack gap={2} wrap="wrap" className="border-t border-border pt-2" data-task-destructive>
          {can.cancel && (
            <Button
              label="Cancel task"
              size="sm"
              variant="ghost"
              isLoading={isBusy('cancel')}
              data-page-action="task-cancel"
              onClick={() => run('task-cancel')}
            />
          )}
          {can.cleanUp && (
            <Button
              label="Clean up"
              size="sm"
              variant="ghost"
              isLoading={isBusy('clean_up')}
              data-page-action="task-clean-up"
              onClick={() => run('task-clean-up')}
            />
          )}
        </HStack>
      )}
      <TaskReport source={reportText(task)} />
      {/* After the agent while stacked. */}
      <div className="order-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        <TaskFacts task={task} now={now} act={act} isBusy={isBusy} />
        <TaskDependencies task={task} tasks={tasks} act={act} isBusy={isBusy} />
        <TaskTimelineRow
          task={task}
          now={now}
          onSegment={(segment) => revealRow(task, segment, animations)}
          mode={timeMode}
          onModeChange={onTimeModeChange}
          action="task-time-scale"
        />
        <TaskSteps
          task={task}
          reports={{
            changes: step.changes ? (index) => run('task-step-changes', { changesTo: index }) : undefined,
            open: reportsOpen,
            toggle: (step) => run('task-reports', { reportTo: step }),
            onToggleShown: (step, shown) => {
              const id = reportIds(task)[step];
              if (id) onReportToggleShown(task.id, id, shown);
            },
          }}
          onRemoveStage={canChangeStages(task) ? (index) => run('task-remove-stage', { stageTo: index }) : undefined}
          removing={isBusy('remove_stage') ? { stage: removingStage } : null}
        />
      </div>
    </AgentSplit>
  );
}

interface ReportTarget {
  requests: string;
  id: number;
  steps: number;
  source: string | null;
}

interface ReportLoss extends ReportTarget {
  reasons: CleanupReason[];
}

function liveReportMatches(target: ReportTarget) {
  const { tasks, allSessions } = useStore.getState();
  const task = tasks.find((t) => t.id === target.id);
  return task && stillReady(task, target) && requestKey(pendingTaskAgents(task, allSessions)) === target.requests;
}

function stillReady(task: Task | undefined, loss: ReportTarget) {
  return (
    task?.id === loss.id &&
    task.phase === 'ready' &&
    task.readiness === 'report' &&
    task.steps.length === loss.steps &&
    reportText(task) === loss.source
  );
}

function LossReason({ reason }: { reason: CleanupReason }) {
  const items = reason.kind === 'changes' ? reason.files : reason.kind === 'commits' ? reason.examples : [];
  const more = 'count' in reason ? reason.count - items.length : 0;
  return (
    <div className="[overflow-wrap:anywhere]" data-report-loss={reason.kind}>
      <Text type="label">{describeReason(reason)}</Text>
      {items.length > 0 && (
        <ul className="list-disc pl-5">
          {items.map((item, i) => (
            <li className="btm-mono" key={i}>
              {item}
            </li>
          ))}
          {more > 0 && <li>and {more} more</li>}
        </ul>
      )}
    </div>
  );
}

const TaskReport = memo(function TaskReport({ source }: { source: string | null }) {
  if (!source) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(source);
      useStore.getState().showToast('Report copied', 'success');
    } catch {
      useStore.getState().showToast('Could not copy the report', 'error');
    }
  };
  return (
    <section data-task-markdown className="min-w-0 [overflow-wrap:anywhere]">
      <HStack vAlign="center" gap={2} wrap="wrap">
        <Text type="label">Report</Text>
        <Button label="Copy Markdown" size="sm" variant="secondary" onClick={copy} />
      </HStack>
      <div className="mt-2 min-w-0 overflow-x-auto">
        <AgentMarkdown text={source} />
      </div>
    </section>
  );
});

/** Scrolls the Steps row a timeline segment stands for into view: its step, round of checks, or the merge. */
function revealRow(task: Task, segment: Segment, animations: boolean) {
  let selector: string | null = null;
  if (segment.stepIndex != null) selector = `[data-task-step-index="${segment.stepIndex}"]`;
  else if (segment.round) selector = `[data-task-round="${task.check_rounds.indexOf(segment.round)}"]`;
  else if (segment.role === 'merge') selector = '[data-task-step="merge"]';
  const row = selector && document.querySelector<HTMLElement>(`[data-task-detail="${task.id}"] ${selector}`);
  if (!row) return;
  row.scrollIntoView({ block: 'center', behavior: animations ? 'smooth' : 'auto' });
  if (!row.hasAttribute('tabindex')) row.tabIndex = -1;
  row.focus({ preventScroll: true });
}

/** "T3, T5", each a link to its task. */
function TaskRefLinks({ ids }: { ids: number[] }) {
  return ids.map((id, i) => (
    <Fragment key={id}>
      {i > 0 && ', '}
      <Link href={taskPath(id)} as={RouterLink}>
        {taskRef(id)}
      </Link>
    </Fragment>
  ));
}

/** What the task waits for, editable while blocked, and the tasks waiting for it. */
function TaskDependencies({
  task,
  tasks,
  act,
  isBusy,
}: { task: Task; tasks: Task[] } & Pick<DetailProps, 'act' | 'isBusy'>) {
  const links = dependencyLinks(task, tasks);
  const blocks = dependents(task, tasks);
  const dead = deadDependencies(task, tasks);
  const waiting = waitingCount(task, tasks);
  if (!links.length && !blocks.length && task.phase !== 'blocked') return null;
  return (
    <VStack gap={2} data-task-deps={task.id}>
      <Text type="label">
        Dependencies
        {waiting > 0 && (
          <Text type="inherit" color="secondary" hasTabularNumbers data-task-waiting-count>
            {' '}
            · waiting for {waiting}
          </Text>
        )}
      </Text>
      {dead && <Banner status="warning" title={dead} data-task-waiting />}
      {task.phase === 'blocked' ? (
        <DependencyPicker
          value={task.dependencies}
          onChange={(dependencies) => {
            if (!isBusy('set_dependencies')) void act({ type: 'set_dependencies', dependencies });
          }}
          tasks={tasks}
          self={task.id}
        />
      ) : (
        <DependencyList links={links} />
      )}
      {blocks.length > 0 && (
        <Text type="supporting" color="secondary" data-task-blocks>
          Blocks <TaskRefLinks ids={blocks.map((t) => t.id)} />
        </Text>
      )}
    </VStack>
  );
}

function attentionTitle(task: Task): string {
  const step = task.phase === 'running' ? task.steps[task.steps.length - 1] : undefined;
  const where = step ? ` (${stepLabel(step, task.outcome.type === 'report')})` : '';
  switch (task.attention?.reason) {
    case 'question':
      return `The agent stopped without reporting${where}`;
    case 'agent_error':
      return `The agent stopped on an error${where}`;
    case 'blocked':
      return `The agent is waiting for a decision${where}`;
    case 'agent_exited':
      return `The agent stopped${where}`;
    case 'pane_closed':
      return `The step's pane was closed${where}`;
    case 'checks_failed':
      return 'Checks failed on the pull request';
    case 'conflicts':
      return 'The pull request conflicts with its base';
    case 'forge_unreachable':
      return task.pr
        ? `Can’t reach the ${FORGES[task.pr.forge].change} on ${FORGES[task.pr.forge].name}; oodi keeps trying`
        : 'Can’t reach the pull request; oodi keeps trying';
    case 'pr_closed':
      return 'The pull request was closed';
    case 'missing':
      return 'The task’s repository or worktree is gone';
    case 'error':
      if (task.phase === 'ready' && task.outcome.type === 'report' && task.outcome.accept === 'auto')
        return 'oodi didn’t accept the report';
      return 'Something went wrong';
    default:
      return 'Something went wrong';
  }
}

const MERGE_LABELS: Record<MergeMode, string> = {
  auto: 'Automatic, once checks pass',
  auto_unchecked: 'Automatic, without waiting for checks',
  manual: 'By you',
};

const ACCEPT_LABELS: Record<AcceptMode, string> = {
  auto: 'Automatic, once the work is done',
  manual: 'By you',
};

const USAGE_TIP =
  'Tokens in and out, cost when the agent reports it, and tool calls, from the agents’ telemetry, summed over the task’s steps, restarted attempts included. Active time leaves out the time the task waited for you. “—” means no telemetry: Antigravity reports none.';

function TaskFacts({ task, now, act, isBusy }: { task: Task; now: number } & Pick<DetailProps, 'act' | 'isBusy'>) {
  const time = taskTime(task, now);
  const workspace = useTaskWorkspace(task);
  const epic = useStore((s) => (task.epic == null ? undefined : s.epics.find((e) => e.id === task.epic)));
  // What its prompt quoted from its epic: a running task's current (last) step's, once launched, else its last
  // launched step's.
  const running = task.phase === 'running';
  const current = running ? task.steps[task.steps.length - 1] : [...task.steps].reverse().find((step) => step.launched);
  const quoted = current?.launched ? current.quoted : undefined;
  const cleanedUp = workspace?.phase === 'cleaned_up';
  const mergeMode = task.outcome.type === 'pull_request' ? task.outcome.merge : null;
  const acceptMode = task.outcome.type === 'report' ? task.outcome.accept : null;
  const switchable = !['draft', 'blocked', 'merged', 'done', 'canceled'].includes(task.phase) && !cleanedUp;
  const profile = task.request && 'profile' in task.request ? task.request.profile.trim() : null;
  const branch = workspace?.branch;
  const base = workspace?.base ?? task.requested_base;
  const remember = useRemember();
  const facts: [string, React.ReactNode][] = [
    ['Profile', profile],
    [
      'Epic',
      task.epic != null && (
        <HStack key="epic" gap={2} vAlign="center" wrap="wrap" data-task-epic="">
          <Link href={epicPath(task.epic)} as={RouterLink} onClick={remember} data-task-epic-link>
            E{task.epic}
            {epic && ` ${epic.title}`}
          </Link>
          {epic && <EpicTokens tokens={epic.tokens} label={`${formatTokens(epic.tokens)} of context`} />}
        </HStack>
      ),
    ],
    [
      running ? 'Step context' : 'Last step context',
      quoted?.tokens != null && (
        <HStack key="quoted" gap={2} vAlign="center" data-task-step-tokens={quoted.tokens}>
          <EpicTokens
            tokens={quoted.tokens}
            label={`${formatTokens(quoted.tokens)} at ${running ? 'the step' : 'the last step'}'s launch`}
          />
          <Text type="supporting" color="secondary" className="btm-mono">
            E{quoted.epic} at {quoted.commit.slice(0, 7)}
          </Text>
        </HStack>
      ),
    ],
    ['Repository', workspace?.repo_root ?? task.repo],
    [
      'Base branch',
      (task.phase === 'draft' || task.phase === 'blocked') && (task.requested_base ?? 'The remote’s default'),
    ],
    ['Branch', branch && `${branch}${base ? ` from ${base}` : ''}`],
    ['Worktree', !cleanedUp && workspace?.worktree],
    [
      'Workspace',
      workspace ? (
        <Link key="workspace" href={workspacePath(workspace.id)} as={RouterLink} data-task-workspace-link>
          W{workspace.id}
        </Link>
      ) : (
        task.released_workspace != null && (
          <HStack key="workspace" gap={2} vAlign="center">
            <Link href={workspacePath(task.released_workspace)} as={RouterLink} data-task-workspace-link>
              W{task.released_workspace}
            </Link>
            <Text type="supporting" color="secondary">
              kept as a standalone workspace
            </Text>
          </HStack>
        )
      ),
    ],
    [
      task.pr?.forge === 'gitlab' ? 'Merge request' : 'Pull request',
      task.pr && (
        <HStack gap={2} vAlign="center">
          <Link href={task.pr.url} isExternalLink>
            {changeRef(task.pr.forge, task.pr.number)}
          </Link>
          <Text type="supporting" color="secondary">
            {task.pr.status}
            {task.pr.checks && ` · checks ${task.pr.checks}`}
            {task.pr.conflicts && ' · conflicts with its base'}
          </Text>
        </HStack>
      ),
    ],
    ['Failed checks', !!task.pr?.failed.length && <FailedChecks checks={task.pr.failed} />],
    [
      'Usage',
      task.phase !== 'draft' && (
        <HStack key="usage" gap={1} vAlign="center" data-task-total-usage="">
          <Text hasTabularNumbers>
            {formatStepUsage(task.usage)}
            {time && ` · ${formatTimeSpent(time)}`}
          </Text>
          <InfoTip label="About usage" content={USAGE_TIP} />
        </HStack>
      ),
    ],
    [
      'Merging',
      !mergeMode ? null : switchable ? (
        <HStack key="merge" gap={1} vAlign="center">
          <Selector
            label="Merging"
            isLabelHidden
            size="sm"
            variant="ghost"
            options={(['auto', 'auto_unchecked', 'manual'] as const).map((value) => ({
              value,
              label: MERGE_LABELS[value],
            }))}
            value={mergeMode}
            // Loading alone would still open it.
            isDisabled={isBusy('set_merge')}
            isLoading={isBusy('set_merge')}
            onChange={(merge) => {
              if (merge && merge !== mergeMode) void act({ type: 'set_merge', merge: merge as MergeMode });
            }}
          />
          <InfoTip label="About merging" content={MERGE_TIP} />
        </HStack>
      ) : (
        <Text key="merge">{MERGE_LABELS[mergeMode]}</Text>
      ),
    ],
    [
      'Acceptance',
      !acceptMode ? null : switchable ? (
        <HStack key="accept" gap={1} vAlign="center">
          <Selector
            label="Acceptance"
            isLabelHidden
            size="sm"
            variant="ghost"
            options={(['auto', 'manual'] as const).map((value) => ({ value, label: ACCEPT_LABELS[value] }))}
            value={acceptMode}
            isDisabled={isBusy('set_accept')}
            isLoading={isBusy('set_accept')}
            onChange={(accept) => {
              if (accept && accept !== acceptMode) void act({ type: 'set_accept', accept: accept as AcceptMode });
            }}
          />
          <InfoTip label="About acceptance" content={ACCEPT_TIP} />
        </HStack>
      ) : (
        <Text key="accept">{ACCEPT_LABELS[acceptMode]}</Text>
      ),
    ],
    [
      'Approval mode',
      <HStack key="permissions" gap={1} vAlign="center">
        <Text>
          {permissionsLabel(task.permissions)}
          {task.permissions === 'bypass' && ' · no sandbox'}
        </Text>
        <InfoTip label="About approval modes" content={PERMISSIONS_TIP} />
      </HStack>,
    ],
  ];
  return (
    <VStack gap={1}>
      {facts.map(
        ([label, value]) =>
          value && (
            <HStack key={label} gap={2} vAlign="start">
              <Text type="supporting" color="secondary" className="w-28 shrink-0">
                {label}
              </Text>
              {typeof value === 'string' ? <Text className="btm-mono min-w-0 break-all">{value}</Text> : value}
            </HStack>
          ),
      )}
    </VStack>
  );
}

function FailedChecks({ checks }: { checks: FailedCheck[] }) {
  return (
    <VStack gap={0.5} className="min-w-0">
      {checks.map((check, index) =>
        check.url ? (
          <Link key={`${check.name}-${check.url}-${index}`} href={check.url} isExternalLink>
            {check.name}
          </Link>
        ) : (
          <Text key={`${check.name}-${index}`}>{check.name}</Text>
        ),
      )}
    </VStack>
  );
}

const ROUND_STATUS: Partial<Record<ChecksRound['state'], 'success' | 'error' | 'warning'>> = {
  passed: 'success',
  failed: 'error',
  stopped: 'warning',
};

/** A row's label, description, status, and details. */
function rowView(task: Task, row: TaskRow, progress: RowProgress, reports?: StepReports) {
  const attention = progress === 'active' && task.attention ? ('warning' as const) : undefined;
  switch (row.type) {
    case 'step': {
      const { step } = row;
      const real = 'agent' in step ? step : undefined;
      const index = real ? task.steps.indexOf(real) : -1;
      const agent = stepAgent(task, step);
      let state: string | null = null;
      if (!real) state = 'planned';
      else if (task.phase === 'canceled' && real.ended_at === null) state = 'canceled';
      else if (!real.launched) state = real.ended_at == null ? 'starting' : 'not started';
      const label = stepLabel(step, task.outcome.type === 'report');
      return {
        label,
        description: [agent && agentLabel(agent, real?.models, real?.launched), state].filter(Boolean).join(' · '),
        status: attention ?? (progress === 'done' ? ('success' as const) : undefined),
        details: real && (real.launched || real.attempts.length > 0 || real.report || real.changes_from) && (
          <VStack gap={0.5}>
            <StepStats task={task} step={real} />
            {real.changes_from && real.head && reports?.changes && (
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  label="View changes"
                  aria-label={`View changes for step ${index + 1}, ${label}`}
                  data-page-action="task-step-changes"
                  data-step-changes={index}
                  onClick={() => reports.changes?.(index)}
                />
              </div>
            )}
            {real.report && (
              // Keyed by its id, so a new report reports its Show more again.
              <div data-task-report key={reportIds(task)[index]}>
                <StepReport report={real.report} step={label} index={index} reports={reports} />
              </div>
            )}
          </VStack>
        ),
      };
    }
    case 'checks': {
      const { round } = row;
      const waits = waitsForChecks(task);
      return {
        label: 'Checks',
        description:
          progress === 'planned'
            ? `On the pull request · ${waits ? 'planned' : 'not waited for'}`
            : checksSummary(round, waits),
        status: (round && (waits || round.state !== 'stopped') && ROUND_STATUS[round.state]) || attention,
        details: !!round?.failed.length && <FailedChecks checks={round.failed} />,
      };
    }
    case 'merge':
      return {
        label: 'Merge',
        description: mergeSummary(task),
        status: attention ?? (progress === 'done' ? ('success' as const) : undefined),
        details: undefined,
      };
  }
}

/** A step's time, active and waiting, and what its agents used. */
function StepStats({ task, step }: { task: Task; step: Step }) {
  const running = step.ended_at == null && task.finished_at == null;
  const now = useNow(running ? 15_000 : null);
  const time = stepTime(task, step, now);
  if (!time) return null;
  const count = step.attempts.length + (step.launched ? 1 : 0);
  const attempts = count > 1 ? ` · ${count} attempts` : '';
  return (
    <Text type="supporting" color="secondary" hasTabularNumbers data-task-usage="">
      {formatTimeSpent(time)}
      {attempts} · {formatStepUsage(step.usage)}
    </Text>
  );
}

/** The detail's step reports: which show all, and the page keys' handlers. */
interface StepReports {
  changes?: (index: number) => void;
  open: number[];
  toggle: (step: number) => void;
  onToggleShown: (step: number, shown: boolean) => void;
}

/** Names each step's report, by its index and summary; null for steps without one. */
const reportIds = (task: Task) => task.steps.map((step, i) => (step.report ? `${i}:${step.report.summary}` : null));

/** The steps of `task` whose report `set` names. */
const reportSteps = (task: Task, set: { task: number; ids: string[] } | null) => {
  if (set?.task !== task.id) return [];
  return reportIds(task).flatMap((id, i) => (id && set.ids.includes(id) ? [i] : []));
};

/** Whether every report with a Show more shows all. */
const allReportsOpen = (detail: DetailKeys) =>
  detail.reports.toggles.length > 0 && detail.reports.toggles.every((s) => detail.reports.open.includes(s));

/** A step's report, its summary's first line until expanded. */
function StepReport({
  report,
  step,
  index,
  reports,
}: {
  report: Report;
  step: string;
  /** The step's index, for the page's keys. */
  index: number;
  reports?: StepReports;
}) {
  return (
    <CollapsibleText
      text={report.summary}
      type="supporting"
      name={step}
      {...(reports && {
        open: reports.open.includes(index),
        onOpenChange: () => reports.toggle(index),
        onToggleShown: (shown: boolean) => reports.onToggleShown(index, shown),
        action: 'task-reports',
      })}
      details={
        report.findings && (
          <Text type="supporting" color="secondary" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {report.findings}
          </Text>
        )
      }
    />
  );
}

/** Text showing its first `lines` lines until expanded, then `details` below it. */
export function CollapsibleText({
  text,
  type,
  lines = 1,
  name,
  details,
  open: given,
  onOpenChange,
  onToggleShown,
  action,
  ...dataProps
}: {
  text: string;
  type?: 'supporting';
  /** Lines shown before Show more. One shows the first line of the text alone. */
  lines?: 1 | 3;
  /** What the toggle's label names, e.g. "Show more for Review 1". */
  name?: string;
  details?: React.ReactNode;
  /** Controlled: whether it shows all, and the toggle's handler. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Tells whether the toggle shows, so a page's key applies only then. */
  onToggleShown?: (shown: boolean) => void;
  /** The toggle's page key table action (`data-page-action`). */
  action?: string;
  [data: `data-${string}`]: unknown;
}) {
  const [own, setOwn] = useState(false);
  const open = given ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const { ref, isTruncated } = useTruncation({ maxLines: lines, isExpanded: open });
  const id = useId();
  const label = open ? 'Show less' : 'Show more';
  const toggleShown = open || isTruncated || !!details || (lines === 1 && text.includes('\n'));
  const onToggleShownRef = useRef(onToggleShown);
  onToggleShownRef.current = onToggleShown;
  useEffect(() => {
    onToggleShownRef.current?.(toggleShown);
  }, [toggleShown]);
  return (
    <VStack gap={1} hAlign="start">
      <VStack gap={1} id={id} className="w-full">
        <Text
          {...dataProps}
          ref={ref}
          type={type}
          className={
            open || lines > 1
              ? clsx('whitespace-pre-wrap [overflow-wrap:anywhere]', !open && 'line-clamp-3')
              : 'block truncate'
          }
        >
          {open || lines > 1 ? text : text.split('\n', 1)[0]}
        </Text>
        {open && details}
      </VStack>
      {toggleShown && (
        <Button
          data-page-action={action}
          label={label}
          variant="ghost"
          size="sm"
          icon={<Icon icon={open ? ChevronUp : ChevronDown} size="xsm" />}
          aria-expanded={open}
          aria-controls={id}
          aria-label={name ? `${label} for ${name}` : undefined}
          onClick={() => setOpen(!open)}
        />
      )}
    </VStack>
  );
}

/** How long a row took, counting up while it runs. */
function RowTime({ timing }: { timing: RowTiming }) {
  const now = useNow('startedAt' in timing ? 1_000 : null);
  const took = formatDuration('startedAt' in timing ? now - timing.startedAt : timing.seconds);
  return (
    <Text type="supporting" color="secondary" hasTabularNumbers className="ms-auto whitespace-nowrap" data-task-time="">
      {took}
    </Text>
  );
}

function TaskSteps({
  task,
  reports,
  onRemoveStage,
  removing,
}: {
  task: Task;
  reports?: StepReports;
  /** Removes a review stage that hasn't started. */
  onRemoveStage?: (index: number) => void;
  /** While one is being removed, which one, if it still shows. */
  removing: { stage: number | null } | null;
}) {
  // Steps taken, with their checks, then those still planned, in runs by stage.
  const rows = taskRows(task);
  const started = stagesStarted(task);
  /** The review stage a planned row removes, if it can be removed. */
  const removable = (row: TaskRow) =>
    onRemoveStage &&
    row.type === 'step' &&
    !('agent' in row.step) &&
    (row.step.kind === 'review' || row.step.kind === 'self_review') &&
    row.step.stage != null &&
    row.step.stage >= started
      ? row.step.stage
      : null;
  const groups: { stage: TaskStage; rows: typeof rows }[] = [];
  for (const entry of rows) {
    const stage = rowStage(entry.row, task.outcome.type === 'report');
    const last = groups[groups.length - 1];
    if (last?.stage === stage) last.rows.push(entry);
    else groups.push({ stage, rows: [entry] });
  }
  return (
    <VStack gap={1}>
      <HStack gap={1} vAlign="center">
        <Text type="label">Steps</Text>
        <InfoTip
          label="About steps"
          content={
            task.outcome.type === 'report'
              ? 'Research produces a Markdown report. Reviewers can revise it or send findings back to the researcher. Expand a step to read its version.'
              : `Steps are grouped by stage, each in its color, and those still to come are dimmed. A fix runs only when its review finds something for the implementer, and a plan revision only when the plan review finds something for the planner. ${
                  waitsForChecks(task)
                    ? "Once the steps are done, the pull request's checks run, then it is merged. When checks fail, the implementer fixes them, up to [tasks] fix-checks times, and they run again."
                    : "Once the steps are done, the pull request is merged. Its checks run, but the task doesn't wait for them or fix them."
                } When the pull request conflicts with its base, the implementer merges the base in.`
          }
        />
      </HStack>
      <VStack gap={2}>
        {groups.map(({ stage, rows }, group) => {
          // The active row; with none, all done or not reached.
          const active = rows.findIndex((r) => r.progress === 'active');
          const local = active >= 0 ? active : rows.every((r) => r.progress === 'done') ? rows.length : -1;
          const underway = active >= 0;
          return (
            <VStack key={`${stage}-${group}`} gap={1} data-task-stage={stage} className="btm-task-stage">
              <HStack gap={1.5} vAlign="center">
                <Icon icon={STAGE_ICONS[stage]} size="xsm" color={STAGE_COLORS[stage]} />
                <Text type="supporting" color={underway ? 'primary' : 'secondary'}>
                  {STAGE_LABELS[stage]}
                </Text>
              </HStack>
              <Stepper
                activeStep={local}
                orientation="vertical"
                density="compact"
                label={`Task ${taskRef(task.id)} ${STAGE_LABELS[stage].toLowerCase()} steps`}
              >
                {rows.map(({ row, progress }, index) => {
                  const view = rowView(task, row, progress, reports);
                  const timing = rowTiming(task, row);
                  const stage = removable(row);
                  return (
                    <StepperStep
                      key={rowKey(row, index)}
                      step={index}
                      label={view.label}
                      description={view.description}
                      status={view.status}
                      data-task-step={row.type === 'step' ? row.step.kind : row.type}
                      data-task-step-index={
                        row.type === 'step' && 'agent' in row.step ? task.steps.indexOf(row.step) : undefined
                      }
                      data-task-round={
                        row.type === 'checks' && row.round ? task.check_rounds.indexOf(row.round) : undefined
                      }
                      endContent={
                        stage != null ? (
                          <IconButton
                            label={`Remove ${view.label.toLowerCase()}`}
                            tooltip={`Remove ${view.label.toLowerCase()}${stage === task.stages.length - 1 ? ' (D)' : ''}`}
                            data-page-action="task-remove-stage"
                            icon={<X />}
                            variant="ghost"
                            size="sm"
                            isLoading={removing?.stage === stage}
                            isDisabled={!!removing && removing.stage !== stage}
                            onClick={() => onRemoveStage?.(stage)}
                          />
                        ) : (
                          timing && <RowTime timing={timing} />
                        )
                      }
                    >
                      {view.details}
                    </StepperStep>
                  );
                })}
              </Stepper>
            </VStack>
          );
        })}
      </VStack>
    </VStack>
  );
}

function rowKey(row: TaskRow, index: number): string {
  switch (row.type) {
    case 'step':
      return `${row.step.kind}-${row.step.stage}-${index}`;
    case 'checks':
      return `checks-${row.round?.after ?? 'next'}-${index}`;
    case 'merge':
      return 'merge';
  }
}
