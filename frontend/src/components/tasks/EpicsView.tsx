import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { shapeDot } from '../../lib/stateShapes';
import { List, ListItem } from '@astryxdesign/core/List';
import { FilterMiss } from './FilterMiss';
import { LoadingText } from '../LoadingText';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { Badge } from '@astryxdesign/core/Badge';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { ArrowLeft, Layers, Plus } from 'lucide-react';
import { NARROW_QUERY } from '../../lib/touch';
import type { EpicView, Resolution, TaskView as Task } from '../../generated/protocol';
import type { ClientMessage, ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { draftView, taskGroup, type TaskGroup } from '../../lib/tasks';
import { taskPath } from '../../lib/views';
import {
  EPIC_SHAPE,
  EPIC_STATUS_LABELS,
  epicProgress,
  epicStatus,
  formatTokens,
  matchesEpicFilter,
  progressText,
  sortEpics,
} from '../../lib/epics';
import { EpicPage, EpicTokens, PlannerStatus, useEpicPage, type EpicPageState, type EpicTab } from './EpicPage';
import { useEpicActions, usePlannerState, type EpicActions } from './epicActions';
import { usePageFocus, usePageKeys, usePageKeysHost } from '../../hooks/usePageKeys';
import {
  controlStep,
  DIALOGS,
  focusedRow,
  focusSection,
  referenceKeys,
  sectionOf,
  sectionStep,
  stepRow,
  type PageKey,
  type PageKeyTable,
} from '../../lib/pageKeys';
import type { NewRequest } from '../../lib/newItem';
import { needsYouByEpic } from '../../lib/needsYou';
import { useNow } from './TasksView';
import { NeedsYouBadge } from './References';
import { CHIP, EpicTaskRow } from './TaskChips';
import { taskChips } from '../../lib/taskChips';

interface Props {
  send: (msg: ClientMessage) => void;
  request: ControlRequest;
  /** Shows the pane in its window. */
  onGoToPane: (paneId: string) => void;
  /** The epic the URL selects. */
  selectedId: number | null;
  /** Selects an epic, or none; `replace` replaces the history entry. */
  onSelect: (id: number | null, replace?: boolean) => void;
  /** Opens the New dialog. */
  onNew: (request: NewRequest) => void;
}

// Whether the Closed section is collapsed, per browser tab.
const CLOSED_COLLAPSED_KEY = 'oodi-epics-closed-collapsed';

function loadClosedCollapsed(): boolean {
  try {
    return sessionStorage.getItem(CLOSED_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveClosedCollapsed(collapsed: boolean) {
  try {
    if (collapsed) sessionStorage.setItem(CLOSED_COLLAPSED_KEY, '1');
    else sessionStorage.removeItem(CLOSED_COLLAPSED_KEY);
  } catch {
    // Storage may be unavailable; collapsing still works for this page.
  }
}

/** The Epics page: each with its progress, planner, and docs' tokens, beside the selected one's page. */
export function EpicsView({ send, request, onGoToPane, selectedId, onSelect, onNew }: Props) {
  const navigate = useNavigate();
  const epics = useStore((s) => s.epics);
  const epicsLoaded = useStore((s) => s.epicsLoaded);
  const stored = useStore((s) => s.tasks);
  const profiles = useStore((s) => s.taskProfiles);
  const defaultPermissions = useStore((s) => s.config?.task_permissions ?? 'auto');
  // Drafts with their profiles' settings, as the Tasks tab shows them.
  const tasks = useMemo(
    () => stored.map((task) => draftView(task, profiles, defaultPermissions)),
    [stored, profiles, defaultPermissions],
  );
  const allSessions = useStore((s) => s.allSessions);
  const workspaces = useStore((s) => s.workspaces);
  const waiting = useMemo(
    () => needsYouByEpic(tasks, allSessions, workspaces, epics),
    [tasks, allSessions, workspaces, epics],
  );
  const now = useNow(15_000);
  const host = usePageKeysHost();
  const [filter, setFilter] = useState(() => host?.restored()?.filter ?? '');
  const [closedCollapsed, setClosedCollapsed] = useState(loadClosedCollapsed);
  const filtering = filter.trim() !== '';
  const matching = useMemo(() => sortEpics(epics).filter((epic) => matchesEpicFilter(epic, filter)), [epics, filter]);
  const openEpics = matching.filter((epic) => epic.state !== 'closed');
  const closedEpics = matching.filter((epic) => epic.state === 'closed');
  const selectedClosed = closedEpics.some((epic) => epic.id === selectedId);
  // A filter or a selected closed epic holds the Closed section open.
  const closedForced = filtering || selectedClosed;
  const closedShown = !closedCollapsed || closedForced;
  const ordered = closedShown ? [...openEpics, ...closedEpics] : openEpics;
  const toggleClosed = (open: boolean) => {
    setClosedCollapsed(!open);
    saveClosedCollapsed(!open);
  };
  const narrow = useMediaQuery(NARROW_QUERY);
  const selectedEpic = epics.find((epic) => epic.id === selectedId);
  // A route naming no epic (deleted, or a stale link) says so rather than showing another.
  const missing = selectedId !== null && !selectedEpic && epicsLoaded;
  const selected = selectedEpic ?? (narrow || missing ? undefined : ordered[0]);
  const nothing = epics.length === 0;
  const showList = !nothing && (!narrow || (!selected && !missing));
  const showDetail = !!selected || nothing || missing || !narrow;

  const actions = useEpicActions(selected, tasks, request);
  const epicPage = useEpicPage(selected, actions, request, host?.restored()?.task);
  useEffect(() => host?.keep({ filter, task: epicPage.task?.id }));
  // The planner's terminal's Fit to this screen, while it offers it, and whether its chat is hidden.
  const [plannerClaim, setPlannerClaim] = useState<{ fit: () => void } | null>(null);
  const chatHidden = useStore((s) => s.chatHidden);
  // Its agent, while the page shows it (TaskAgent).
  const plannerPane = actions.planner.state === 'running' && !epicPage.editor.pane ? actions.planner.pane : undefined;
  const plannerChat = !!plannerPane?.chat;
  // The epic and section shown now, for replies that arrive later.
  const shownPage = useRef({ epic: selected?.id, tab: epicPage.tab });
  shownPage.current = { epic: selected?.id, tab: epicPage.tab };
  const rootRef = useRef<HTMLDivElement>(null);
  const { section, inFilter, inEditorBar, inReference, updateFocus, onBlur } = usePageFocus(
    rootRef,
    showList,
    showDetail,
  );
  const filterRef = useRef<HTMLDivElement>(null);
  // Enter activates the focused heading or chip before the selected task.
  const [header, setHeader] = useState<TaskGroup | null>(null);
  const [inChip, setInChip] = useState(false);

  /** Moves the selection, keeping focus on its row; narrow screens hide the list: keys stay on the view. */
  const moveTo = (next: EpicView | undefined) => {
    if (!next) return;
    onSelect(next.id, true);
    if (narrow) return;
    requestAnimationFrame(() => {
      const row = rootRef.current?.querySelector<HTMLElement>(`[data-epic-row="${next.id}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      row?.querySelector<HTMLElement>('button')?.focus();
    });
  };
  const step = (by: 1 | -1) => () => {
    const from = ordered.find((epic) => epic.id === focusedRow('data-epic-row')) ?? selected;
    const index = from ? ordered.indexOf(from) : -1;
    moveTo(index < 0 ? ordered[by > 0 ? 0 : ordered.length - 1] : ordered[index + by]);
  };
  /** The epic page's shown section. */
  const shownSection = () =>
    rootRef.current?.querySelector<HTMLElement>('[role="tabpanel"][data-page-section]') ?? null;
  const sectionNamed = (name: string) =>
    rootRef.current?.querySelector<HTMLElement>(`[data-page-section="${name}"]`) ?? null;
  /** From the filter into what it matches, keeping the query: the selected epic if listed, else the first. */
  const enterResults = () => moveTo(selected && ordered.includes(selected) ? selected : ordered[0]);
  /** Shows one of the epic page's sections and focuses it: its selected task, else the section. */
  const showSection = (name: EpicTab) => {
    flushSync(() => epicPage.setTab(name));
    const section = sectionNamed(name);
    if (!section) return;
    focusSection(section);
  };
  /** Selects a task in the epic page's tasks section, with focus on its row. */
  const selectTask = (task: Task | undefined) => {
    if (!task) return;
    flushSync(() => epicPage.selectTask(task));
    const row = sectionNamed('tasks')?.querySelector<HTMLElement>(`[data-task-row="${task.id}"]`);
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector<HTMLElement>('button')?.focus();
  };
  const stepGroup = (by: 1 | -1) => (ctx: EpicsCtx) => {
    const { groups, task } = ctx.page;
    const current = ctx.header ?? (task && taskGroup(task));
    const at = groups.findIndex(([group]) => group === current);
    // A focused empty panel may have gained only folded groups.
    const next = at < 0 ? groups[0] : (groups[at + (ctx.header ? by : 0)] ?? groups[at]);
    if (next) sectionNamed('tasks')?.querySelector<HTMLElement>(`[data-task-group-toggle="${next[0]}"]`)?.focus();
  };
  const stepTask = (by: 1 | -1) => (ctx: EpicsCtx) => {
    const { order, task, groups } = ctx.page;
    if (ctx.header) {
      const at = groups.findIndex(([group]) => group === ctx.header);
      const before = groups
        .slice(0, at)
        .reduce((n, [group, members]) => n + (ctx.page.folded.has(group) ? 0 : members.length), 0);
      selectTask(order[by > 0 ? before : before - 1] ?? task);
      return;
    }
    selectTask(task ? (order[order.indexOf(task) + by] ?? task) : order[0]);
  };
  /** Whether the selected task's row has chips. */
  const chipsShown = (ctx: EpicsCtx) =>
    ctx.section === 'tasks' &&
    !ctx.header &&
    !!ctx.page.task &&
    taskChips(useStore.getState(), ctx.page.task, false).workspaces.length > 0;
  /** Moves focus along the selected task's row: its own button, then its chips. */
  const stepChip = (by: 1 | -1) => (ctx: EpicsCtx) =>
    stepRow(sectionNamed('tasks')?.querySelector(`[data-task-row="${ctx.page.task!.id}"]`), CHIP, by);
  /** Opens a task on the Tasks page; Back returns to its row. */
  const openTask = (id: number) => {
    host?.remember({ section: 'tasks', row: `[data-task-row="${id}"]`, href: null }, { filter, task: id });
    void navigate(taskPath(id));
  };
  /** Selects a doc in the docs section, with focus on its row. */
  const selectDoc = (path: string | undefined) => {
    if (path === undefined) return;
    flushSync(() => epicPage.docs.select(path));
    focusRow('docs', `[data-epic-doc="${CSS.escape(path)}"]`);
  };
  const stepDoc = (by: 1 | -1) => (ctx: EpicsCtx) => {
    const { list, doc } = ctx.page.docs;
    selectDoc((doc ? (list[list.indexOf(doc) + by] ?? doc) : list[0])?.path);
  };
  const stepCommit = (by: 1 | -1) => (ctx: EpicsCtx) => {
    const { commits, commit } = ctx.page.history;
    const next = commit ? (commits[commits.indexOf(commit) + by] ?? commit) : commits[0];
    if (!next) return;
    flushSync(() => epicPage.history.select(next));
    focusRow('history', `[data-epic-commit="${next.id}"]`);
  };
  const stepConflict = (by: 1 | -1) => (ctx: EpicsCtx) => {
    const { conflicts, conflict } = ctx.page.compaction;
    const next = conflict ? (conflicts[conflicts.indexOf(conflict) + by] ?? conflict) : conflicts[0];
    if (next === undefined) return;
    flushSync(() => epicPage.compaction.selectConflict(next));
    const section = sectionNamed('compaction');
    // Focus left in another conflict's side would take arrows for that one: the section keeps it.
    if (document.activeElement?.closest('[data-compaction-conflict]')) section?.focus();
    section?.querySelector(`[data-compaction-conflict="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  /** Focuses a row's own button in a section. */
  const focusRow = (name: string, selector: string) => {
    const row = sectionNamed(name)?.querySelector<HTMLElement>(selector);
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector<HTMLElement>('button')?.focus();
  };
  const docOf = (ctx: EpicsCtx) =>
    ctx.docTo === undefined ? ctx.page.docs.doc : ctx.page.docs.list.find((d) => d.path === ctx.docTo);
  const commitOf = (ctx: EpicsCtx) =>
    ctx.commitTo === undefined ? ctx.page.history.commit : ctx.page.history.commits.find((c) => c.id === ctx.commitTo);
  /**
   * Once a compaction started from the docs of epic `id`, the page and focus
   * follow it to its section, unless another epic or section shows by then,
   * or focus moved out of the docs.
   */
  const toCompaction = (id: number | undefined) => (started: boolean) => {
    const { epic, tab } = shownPage.current;
    if (!started || epic !== id || tab !== 'docs') return;
    const active = document.activeElement;
    // Nowhere, or still in the confirmation that started it (it gives focus back a frame after closing), counts as the docs.
    const from =
      active && active !== document.body && !active.closest(DIALOGS)
        ? sectionOf(active)?.getAttribute('data-page-section')
        : 'docs';
    if (from === 'docs' || from === 'detail') showSection('compaction');
  };
  /** The compaction section shows a compaction in review. */
  const reviewing = (ctx: EpicsCtx) => ctx.section === 'compaction' && ctx.page.compaction.review;

  const tab = (back: boolean) => (ctx: EpicsCtx, e: KeyboardEvent<HTMLElement> | null) => {
    const root = rootRef.current;
    const from = (e?.target as Element | undefined) ?? document.activeElement;
    if (!root || !from) return false;
    // From the filter, Tab goes on to its results.
    if (!back && ctx.inFilter && ordered.length) return enterResults();
    const to = sectionStep(root, from, back);
    // The epic page's sections: past a section's ends (docs, history, and compaction keep Tab between
    // their controls till then), the next or previous one in key order, whichever shows.
    const tabs = ctx.sections ? ctx.page.tabs : [];
    const at = tabs.indexOf(sectionOf(from)?.getAttribute('data-page-section') as EpicTab);
    if (at >= 0 && to !== null) {
      const next = tabs[at + (back ? -1 : 1)];
      if (next) showSection(next);
      else if (back) {
        const detail = sectionNamed('detail');
        if (detail) focusSection(detail);
      } else host?.cyclePage(1);
      return;
    }
    // From the epic's controls (its tab strip last), into the shown section.
    if (to !== null && to !== 'page' && tabs.includes(to.getAttribute('data-page-section') as EpicTab)) {
      showSection(ctx.page.tab);
      return;
    }
    if (to === null) {
      // A tapped hint's Tab moves no focus by itself; nor does the view let one leave a tab panel for its controls.
      if (e?.nativeEvent.isTrusted !== false && !from.matches('[role="tabpanel"]')) return false;
      const control = controlStep(root, from, back);
      if (!control) return false;
      control.focus();
      return;
    }
    if (to === 'page') host?.cyclePage(back ? -1 : 1);
    else focusSection(to);
  };

  const inDetail = section !== null && section !== 'list';
  const ctx: EpicsCtx = {
    selected,
    actions,
    page: epicPage,
    sections: !!selected && showDetail && !epicPage.editor.pane,
    plannerShown: plannerPane?.id ?? null,
    plannerChatHidden: !!plannerPane && plannerChat && chatHidden.has(plannerPane.id),
    plannerFit: plannerPane && !(plannerChat && !chatHidden.has(plannerPane.id)) ? plannerClaim : null,
    section,
    inDetail,
    header,
    inChip,
    inReference,
    inFilter,
    inEditorBar: inEditorBar && !!epicPage.editor.pane,
    filtering,
    narrow,
    missing,
    showList,
    showDetail,
  };
  const startPlanner = (ctx: EpicsCtx) => {
    if (ctx.actions.canStartPlanner) void ctx.actions.startPlanner();
    else sectionNamed('detail')?.querySelector<HTMLElement>('[data-epic-planner] input')?.focus();
  };
  const table: PageKeyTable<EpicsCtx> = [
    {
      action: 'next-section',
      keys: ['tab'],
      label: (ctx) =>
        ctx.inFilter && ordered.length
          ? 'results'
          : ctx.section === 'detail'
            ? 'next control'
            : ctx.showDetail && ctx.section !== ctx.page.tabs[ctx.page.tabs.length - 1]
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
      action: 'epic-filter-results',
      keys: ['down', 'enter'],
      hintKeys: ['down'],
      label: 'results',
      inFilter: true,
      when: (ctx) => ctx.inFilter && ordered.length > 0,
      run: enterResults,
    },
    {
      action: 'leave-field',
      keys: ['esc'],
      label: 'leave the field',
      hidden: true,
      inFields: true,
      // A field in the detail (the planner's repository) gives the keyboard back to its section.
      when: (ctx) => ctx.inDetail,
      run: (_ctx, e) => {
        const target = e?.target as Element | undefined;
        const section = target && sectionOf(target);
        if (!section || !target?.matches('input, textarea')) return false;
        focusSection(section);
      },
    },
    // The docs editor view's buttons, while one has focus (the editor itself keeps its keys).
    {
      action: 'epic-editor-window',
      keys: ['g'],
      label: 'docs window',
      when: (ctx) => ctx.inEditorBar,
      run: (ctx) => onGoToPane(ctx.page.editor.pane!.id),
    },
    {
      action: 'epic-editor-close',
      keys: ['esc'],
      label: 'close editor',
      when: (ctx) => ctx.inEditorBar,
      run: (ctx) => send({ type: 'editor_view', pane_id: ctx.page.editor.pane!.id, op: { kind: 'hide' } }),
    },
    // The epic page's sections, by number.
    ...(['tasks', 'docs', 'history', 'compaction'] as const).map((name, i): PageKey<EpicsCtx> => ({
      action: `epic-section-${name}`,
      keys: [`${i + 1}`],
      hintKeys: ['1', `${epicPage.tabs.length}`],
      label: 'sections',
      // One hint for them all.
      hidden: i > 0,
      when: (ctx) => ctx.sections && ctx.page.tabs.includes(name),
      run: () => showSection(name),
    })),
    // The tasks section's keys win over the page's while it has focus.
    {
      action: 'tasks-fold',
      keys: ['space', 'enter'],
      label: (ctx) => (ctx.header && ctx.page.folded.has(ctx.header) ? 'unfold group' : 'fold group'),
      when: (ctx) => ctx.section === 'tasks' && !!ctx.header,
      run: (ctx, e) => {
        if (e?.nativeEvent.isTrusted) return false;
        ctx.page.toggleFold(ctx.header!);
      },
    },
    ...([-1, 1] as const).map((by): PageKey<EpicsCtx> => ({
      action: by < 0 ? 'epic-group-previous' : 'epic-group-next',
      keys: [by < 0 ? 'shift+up' : 'shift+down'],
      hintKeys: ['shift+up', 'shift+down'],
      label: 'group headings',
      hidden: by < 0,
      when: (ctx) => ctx.section === 'tasks' && ctx.page.groups.length > (ctx.header ? 1 : 0),
      run: stepGroup(by),
    })),
    {
      action: 'epic-task-previous',
      keys: ['up', 'k'],
      label: 'select task',
      hidden: true,
      when: (ctx) => ctx.section === 'tasks' && ctx.page.order.length > 0,
      run: stepTask(-1),
    },
    {
      action: 'epic-task-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: 'select task',
      when: (ctx) => ctx.section === 'tasks' && ctx.page.order.length > 0,
      run: stepTask(1),
    },
    {
      action: 'epic-chip-previous',
      keys: ['left'],
      label: 'window and panes',
      hidden: true,
      when: chipsShown,
      run: stepChip(-1),
    },
    {
      action: 'epic-chip-next',
      keys: ['right'],
      hintKeys: ['left', 'right'],
      label: 'window and panes',
      when: chipsShown,
      run: stepChip(1),
    },
    {
      // A workspace chip opens its window; a pane chip selects the pane.
      action: 'epic-task-chip',
      keys: ['enter'],
      label: 'go there',
      when: (ctx) => ctx.section === 'tasks' && ctx.inChip,
      run: () => document.activeElement?.closest<HTMLElement>(CHIP)?.click(),
    },
    {
      action: 'epic-task-open',
      keys: ['enter'],
      label: 'open task',
      when: (ctx) => ctx.section === 'tasks' && !ctx.header && !!ctx.page.task && !ctx.inChip,
      run: (ctx, e) => {
        // Other controls press themselves.
        const target = e?.target as Element | undefined;
        if (target?.closest('button, a[href]') && !target.closest('[data-task-row]')) return false;
        openTask(ctx.page.task!.id);
      },
    },
    {
      action: 'epic-new-task',
      keys: ['n'],
      label: 'new task',
      when: (ctx) => ctx.section === 'tasks' && !!ctx.selected && !ctx.actions.closed,
      run: (ctx) => onNew({ kind: 'task', epic: ctx.selected!.id }),
    },
    // The docs section's.
    {
      action: 'epic-doc-previous',
      keys: ['up', 'k'],
      label: 'select doc',
      hidden: true,
      when: (ctx) => ctx.section === 'docs' && ctx.page.docs.list.length > 0,
      run: stepDoc(-1),
    },
    {
      action: 'epic-doc-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: 'select doc',
      when: (ctx) => ctx.section === 'docs' && ctx.page.docs.list.length > 0,
      run: stepDoc(1),
    },
    {
      action: 'epic-doc-open',
      keys: ['enter'],
      label: 'open in editor',
      when: (ctx) => ctx.section === 'docs' && !!docOf(ctx),
      run: (ctx, e) => {
        if (onOtherControl(e, '[data-epic-doc]')) return false;
        void ctx.page.docs.open(docOf(ctx)!.path);
      },
    },
    {
      action: 'epic-doc-new',
      keys: ['n'],
      label: 'new doc',
      when: (ctx) => ctx.section === 'docs',
      run: (ctx) => ctx.page.docs.setCreating(true),
    },
    {
      action: 'epic-doc-include',
      keys: ['i'],
      label: (ctx) => (docOf(ctx)?.included ? 'by reference' : 'include'),
      when: (ctx) => {
        const doc = docOf(ctx);
        return ctx.section === 'docs' && !!doc && !ctx.page.docs.pending.includes(doc.path);
      },
      run: (ctx) => void ctx.page.docs.toggle(docOf(ctx)!),
    },
    {
      action: 'epic-doc-compact',
      keys: ['z'],
      label: 'compact doc',
      when: (ctx) => ctx.section === 'docs' && !!docOf(ctx) && ctx.page.docs.canCompact,
      run: (ctx) => void ctx.page.docs.compact(docOf(ctx)!.path).then(toCompaction(ctx.selected?.id)),
    },
    {
      action: 'epic-docs-compact-all',
      keys: ['Z'],
      label: 'compact all',
      when: (ctx) => ctx.section === 'docs' && ctx.page.docs.included.length > 0 && ctx.page.docs.canCompact,
      confirm: (ctx) => ctx.page.docs.confirmCompactAll(),
      run: (ctx) => void ctx.page.docs.compact().then(toCompaction(ctx.selected?.id)),
    },
    // The history section's.
    {
      action: 'epic-commit-previous',
      keys: ['up', 'k'],
      label: 'select commit',
      hidden: true,
      when: (ctx) => ctx.section === 'history' && ctx.page.history.commits.length > 0,
      run: stepCommit(-1),
    },
    {
      action: 'epic-commit-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: 'select commit',
      when: (ctx) => ctx.section === 'history' && ctx.page.history.commits.length > 0,
      run: stepCommit(1),
    },
    {
      action: 'epic-commit-diff',
      keys: ['enter'],
      label: (ctx) => (commitOf(ctx)?.id === ctx.page.history.expanded ? 'hide diff' : 'show diff'),
      when: (ctx) => ctx.section === 'history' && !!commitOf(ctx),
      run: (ctx, e) => {
        if (onOtherControl(e, '[data-epic-commit]')) return false;
        ctx.page.history.toggleDiff(commitOf(ctx)!);
      },
    },
    {
      action: 'epic-commit-revert',
      keys: ['R'],
      label: 'revert',
      // The first commit created the folder, so there's nothing to revert to.
      when: (ctx) => ctx.section === 'history' && (commitOf(ctx)?.parents.length ?? 0) > 0,
      confirm: (ctx) => ctx.page.history.confirmRevert(commitOf(ctx)!),
      run: (ctx) => void ctx.page.history.revert(commitOf(ctx)!),
    },
    // The compaction section's, each while its button applies.
    {
      action: 'epic-compaction-accept',
      keys: ['a'],
      label: 'accept',
      when: (ctx) => reviewing(ctx) && !ctx.page.compaction.busy && ctx.page.compaction.refusal === undefined,
      run: (ctx) => void ctx.page.compaction.accept(),
    },
    {
      action: 'epic-conflict-previous',
      keys: ['up', 'k'],
      label: 'select conflict',
      hidden: true,
      when: (ctx) => reviewing(ctx) && ctx.page.compaction.conflicts.length > 0,
      run: stepConflict(-1),
    },
    {
      action: 'epic-conflict-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: 'select conflict',
      when: (ctx) => reviewing(ctx) && ctx.page.compaction.conflicts.length > 0,
      run: stepConflict(1),
    },
    {
      action: 'epic-conflict-current',
      keys: ['left'],
      label: 'keep current',
      hidden: true,
      when: (ctx) => reviewing(ctx) && ctx.page.compaction.conflict !== undefined,
      run: (ctx, e) => {
        if (onSide(e)) return false;
        ctx.page.compaction.choose(ctx.page.compaction.conflict!, 'current');
      },
    },
    {
      action: 'epic-conflict-compacted',
      keys: ['right'],
      hintKeys: ['left', 'right'],
      label: 'keep current / use compacted',
      when: (ctx) => reviewing(ctx) && ctx.page.compaction.conflict !== undefined,
      run: (ctx, e) => {
        if (onSide(e)) return false;
        ctx.page.compaction.choose(ctx.page.compaction.conflict!, 'compacted');
      },
    },
    {
      // A side picked by its segment.
      action: 'epic-conflict-side',
      keys: [],
      label: 'choose side',
      hidden: true,
      when: (ctx) => reviewing(ctx) && !!ctx.sideTo,
      run: (ctx) => ctx.page.compaction.choose(ctx.sideTo!.doc, ctx.sideTo!.side),
    },
    {
      action: 'epic-compaction-discard',
      keys: ['d'],
      label: 'discard',
      when: (ctx) =>
        ctx.section === 'compaction' &&
        !!ctx.selected?.compaction &&
        !ctx.page.compaction.closing &&
        !ctx.page.compaction.busy,
      confirm: (ctx) => ctx.page.compaction.confirmDiscard(),
      run: (ctx) => ctx.page.compaction.discard(),
    },
    {
      action: 'epic-compaction-pane',
      keys: ['o'],
      label: 'open window',
      when: (ctx) => ctx.section === 'compaction' && !!ctx.selected?.compaction?.pane,
      run: (ctx) => onGoToPane(ctx.selected!.compaction!.pane!),
    },
    {
      action: 'epic-previous',
      keys: ['up', 'k'],
      label: 'select epic',
      hidden: true,
      when: (ctx) => ordered.length > 0 && !PAGE_SECTIONS.has(ctx.section),
      run: step(-1),
    },
    {
      action: 'epic-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: 'select epic',
      // The epic page's sections move their own items.
      when: (ctx) => ordered.length > 0 && !PAGE_SECTIONS.has(ctx.section),
      run: step(1),
    },
    ...referenceKeys<EpicsCtx>((ctx) => {
      const id = ctx.section === 'list' ? (focusedRow('data-epic-row') ?? ctx.selected?.id) : undefined;
      return id === undefined ? null : (sectionNamed('list')?.querySelector(`[data-epic-row="${id}"]`) ?? null);
    }),
    {
      action: 'epic-open',
      keys: ['enter'],
      label: 'open',
      // In the detail, a focused control activates itself.
      when: (ctx) => !!ctx.selected && !ctx.inDetail && !ctx.inReference,
      run: (ctx, e) => {
        const target = e?.target as Element | undefined;
        if (target?.closest('button, a[href]') && !target.closest('[data-epic-row]')) return false;
        onSelect(focusedRow('data-epic-row') ?? ctx.selected!.id);
        requestAnimationFrame(() => {
          const detail = sectionNamed('detail');
          if (detail) focusSection(detail);
        });
      },
    },
    {
      action: 'epic-new',
      keys: ['n'],
      label: 'new epic',
      // In the tasks section, n makes a task in the epic; in docs, a doc.
      when: (ctx) => !(ctx.section === 'tasks' && !!ctx.selected && !ctx.actions.closed) && ctx.section !== 'docs',
      run: () => onNew({ kind: 'epic' }),
    },
    {
      action: 'epic-filter',
      keys: ['/'],
      label: 'filter',
      when: (ctx) => ctx.showList,
      run: () => filterRef.current?.querySelector('input')?.focus(),
    },
    {
      action: 'epics-back',
      keys: ['esc'],
      label: (ctx) => (ctx.narrow || ctx.missing ? 'all epics' : 'back to list'),
      // Beside the list, from the epic to its row.
      // The docs editor's toolbar closes the editor instead.
      when: (ctx) =>
        !ctx.inEditorBar && ((ctx.narrow && !!ctx.selected) || ctx.missing || (ctx.inDetail && ctx.showList)),
      run: (ctx) => {
        if (ctx.narrow || ctx.missing) {
          onSelect(null);
          host?.focusView();
          return;
        }
        const list = sectionNamed('list');
        if (list) focusSection(list);
      },
    },
    {
      action: 'epic-filter-clear',
      keys: ['esc'],
      label: 'clear filter',
      when: (ctx) => ctx.showList && ctx.filtering && !ctx.inDetail && !ctx.missing,
      run: () => setFilter(''),
    },
    {
      action: 'epics-toggle-closed',
      keys: ['v'],
      label: () => (closedShown ? 'hide closed' : 'show closed'),
      when: (ctx) => ctx.showList && closedEpics.length > 0 && !closedForced,
      run: () => toggleClosed(!closedShown),
    },
    {
      action: 'epic-start-all',
      keys: ['s'],
      label: 'start all',
      when: (ctx) => ctx.actions.canStartAll,
      run: (ctx) => void ctx.actions.act({ type: 'start_all' }, "Can't start every draft"),
    },
    {
      action: 'epic-cancel-all',
      keys: ['c'],
      label: 'cancel all',
      when: (ctx) => ctx.actions.canCancelAll,
      confirm: (ctx) => ctx.actions.confirmCancelAll(),
      run: (ctx) => void ctx.actions.act({ type: 'cancel_all' }, "Can't cancel the epic's tasks"),
    },
    {
      action: 'epic-close',
      keys: ['x'],
      label: 'close',
      when: (ctx) => ctx.actions.canClose,
      confirm: (ctx) => ctx.actions.confirmClose(),
      run: (ctx, _e, cancel_tasks) => void ctx.actions.act({ type: 'close', cancel_tasks }, "Can't close the epic"),
    },
    {
      action: 'epic-reopen',
      keys: ['x'],
      label: 'reopen',
      when: (ctx) => ctx.actions.canReopen,
      run: (ctx) => void ctx.actions.act({ type: 'reopen' }, "Can't reopen the epic"),
    },
    {
      action: 'epic-delete',
      keys: ['d'],
      label: 'delete',
      // In the compaction section, d discards it.
      when: (ctx) => ctx.actions.canDelete && ctx.section !== 'compaction',
      confirm: (ctx) => ctx.actions.confirmDelete(),
      run: (ctx) => void ctx.actions.act({ type: 'delete' }, "Can't delete the epic"),
    },
    {
      action: 'epic-start-planner',
      keys: ['p'],
      label: (ctx) =>
        ctx.actions.needsRepo && !ctx.actions.repo.trim()
          ? "planner's repository"
          : ctx.actions.planner.state === 'none'
            ? 'start planner'
            : 'start new planner',
      // A planner needing a repository first gets one typed. A failed setup is retried with r.
      when: (ctx) =>
        ctx.showDetail &&
        ctx.actions.plannerStartable &&
        ctx.actions.planner.state !== 'failed' &&
        !ctx.actions.deleting &&
        !ctx.actions.isBusy('start_planner'),
      run: startPlanner,
    },
    {
      action: 'epic-planner-retry',
      keys: ['r'],
      label: 'retry planner setup',
      when: (ctx) =>
        ctx.showDetail &&
        ctx.actions.plannerStartable &&
        ctx.actions.planner.state === 'failed' &&
        !ctx.actions.deleting &&
        !ctx.actions.isBusy('start_planner'),
      run: startPlanner,
    },
    {
      action: 'epic-planner-pane',
      keys: ['g'],
      label: (ctx) => (ctx.actions.planner.pane ? "planner's pane" : "planner's window"),
      // Its agent's pane, else its workspace's window.
      // The docs editor's toolbar goes to the docs window instead.
      when: (ctx) => !ctx.inEditorBar && !!(ctx.actions.planner.pane ?? ctx.actions.planner.shell),
      run: (ctx) => onGoToPane((ctx.actions.planner.pane ?? ctx.actions.planner.shell)!.id),
    },
    {
      action: 'epic-planner-open',
      keys: ['o'],
      label: 'open planner window',
      // Its agent's Open window; in compaction, o opens the compaction's agent.
      when: (ctx) => !!ctx.plannerShown && ctx.section !== 'compaction',
      run: (ctx) => onGoToPane(ctx.plannerShown!),
    },
    {
      action: 'epic-planner-chat',
      keys: ['h'],
      label: "show planner's chat",
      when: (ctx) => ctx.plannerChatHidden,
      run: (ctx) => useStore.getState().toggleChat(ctx.actions.planner.pane!.id, true),
    },
    {
      action: 'epic-planner-fit',
      keys: ['='],
      label: 'fit planner to this screen',
      when: (ctx) => !!ctx.plannerFit,
      run: (ctx) => ctx.plannerFit!.fit(),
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

  // When the selected epic goes away, selection and focus go to its neighbor, else the list.
  const seen = useRef<{ id: number; ids: number[] } | null>(null);
  useEffect(() => {
    const last = seen.current;
    seen.current = selected ? { id: selected.id, ids: ordered.map((epic) => epic.id) } : null;
    if (!last || !epicsLoaded || epics.some((epic) => epic.id === last.id)) return;
    if (inReference) {
      onSelect(null, true);
      return;
    }
    const at = last.ids.indexOf(last.id);
    const listed = (id: number) => ordered.find((epic) => epic.id === id);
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
  }, [selected, ordered, inReference, epics, epicsLoaded, onSelect]);

  // A focused element in the epic that went away (a task row moving to another group) hands focus to its section.
  const lastFocus = useRef<{ el: Element; section: string } | null>(null);
  useLayoutEffect(() => {
    const was = lastFocus.current;
    if (!was || was.el.isConnected) return;
    lastFocus.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    // Closing or reopening moves the selected row between lists. Deletion has its own fallback.
    if (was.section === 'list' && (!selected || !was.el.closest(`[data-epic-row="${selected.id}"]`))) return;
    // A section that went (a compaction ended, the docs editor hid) hands over to the one shown, else the epic.
    const to =
      sectionNamed(was.section) ?? (PAGE_SECTIONS.has(was.section) ? (shownSection() ?? sectionNamed('detail')) : null);
    if (to) focusSection(to);
  });

  const back = (
    <Button
      label="All epics"
      icon={<ArrowLeft />}
      variant="ghost"
      size="sm"
      className="justify-self-start self-start"
      data-page-action="epics-back"
      onClick={() => onSelect(null)}
    />
  );

  const empty = (
    <VStack hAlign="center" vAlign="center" className="h-full">
      <EmptyState
        icon={<Icon icon={Layers} size="lg" color="secondary" />}
        title="No epics yet"
        description="An epic groups tasks toward one goal. Its docs are quoted in every prompt of its tasks' agents, and a planner agent can split the goal into tasks."
        actions={
          <Button
            label="New epic"
            icon={<Plus />}
            data-page-action="epic-new"
            onClick={() => onNew({ kind: 'epic' })}
          />
        }
      />
    </VStack>
  );

  const row = (epic: EpicView) => (
    <EpicRow
      key={epic.id}
      epic={epic}
      tasks={tasks.filter((t) => t.epic === epic.id)}
      waiting={waiting.get(epic.id) ?? 0}
      isSelected={epic === selected}
      onSelect={() => onSelect(epic.id)}
    />
  );

  const noMatch = !nothing && matching.length === 0 && (
    <FilterMiss
      title="No epics match the filter."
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
          label="Filter epics"
          isLabelHidden
          placeholder="Filter by title or E number"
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
      {(narrow || selected || missing) && noMatch}
      {openEpics.length > 0 && (
        <List density="compact" data-epic-list="open" header={<SectionHeader label="Open" count={openEpics.length} />}>
          {openEpics.map(row)}
        </List>
      )}
      {closedEpics.length > 0 && (
        <Collapsible
          isOpen={closedShown}
          isDisabled={closedForced}
          onOpenChange={toggleClosed}
          chevronPosition="start"
          data-epic-section="closed"
          data-page-action="epics-toggle-closed"
          trigger={<SectionHeader label="Closed" count={closedEpics.length} />}
        >
          <List density="compact" data-epic-list="closed" aria-label="Closed epics">
            {closedEpics.map(row)}
          </List>
        </Collapsible>
      )}
    </>
  );

  return (
    <HStack
      ref={rootRef}
      gap={0}
      className="h-full min-h-0"
      vAlign="stretch"
      data-epic-view
      onFocus={(e) => {
        // A dialog the section opened (New doc, a confirmation) leaves it the section.
        if (e.target.closest(DIALOGS)) return;
        const name = sectionOf(e.target)?.getAttribute('data-page-section') ?? null;
        // The docs editor gives focus back to the docs section once hidden.
        const back = e.target.closest('[data-epic-editor]') ? 'docs' : name;
        lastFocus.current = back ? { el: e.target, section: back } : null;
        // Pin a fallback selection before live changes can put another row at its index.
        if (epicPage.task && e.target.closest('[data-task-row][data-page-section-focus]')) {
          epicPage.selectTask(epicPage.task);
        }
        setHeader(
          (e.target.closest('[data-task-group-toggle]')?.getAttribute('data-task-group-toggle') as TaskGroup | null) ??
            null,
        );
        setInChip(!!e.target.closest(CHIP));
        updateFocus(e.target);
      }}
      onBlur={onBlur}
    >
      {keys.confirm}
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
            <EpicPage
              key={selected.id}
              epic={selected}
              now={now}
              send={send}
              page={epicPage}
              taskRow={(task: Task) => (
                <EpicTaskRow
                  key={task.id}
                  task={task}
                  tasks={tasks}
                  now={now}
                  isSelected={section === 'tasks' && task === epicPage.task}
                  pageEpic={selected.id}
                  // The selected task's panes, and each working one's; not by focus, so a click never moves its chip.
                  withPanes={task === epicPage.task || taskGroup(task) === 'running'}
                  onGoToPane={onGoToPane}
                  onSelect={() => openTask(task.id)}
                  data-page-action="epic-task-open"
                  data-page-section-focus={task === epicPage.task || undefined}
                />
              )}
              onNewTask={() => keys.run('epic-new-task', { section: 'tasks' })}
              actions={actions}
              run={keys.run}
              section={section}
              onGoToPane={onGoToPane}
              onPlannerClaim={setPlannerClaim}
              back={narrow && back}
            />
          ) : missing ? (
            <VStack hAlign="center" vAlign="center" className="h-full" data-epic-missing>
              <EmptyState
                icon={<Icon icon={Layers} size="lg" color="secondary" />}
                title={`No epic E${selectedId}`}
                description="It was deleted, or the link is out of date."
                actions={
                  <Button
                    label="All epics"
                    icon={<ArrowLeft />}
                    variant="secondary"
                    data-page-action="epics-back"
                    onClick={() => onSelect(null)}
                  />
                }
              />
            </VStack>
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

/** A section's header: its label and count. */
function SectionHeader({ label, count }: { label: string; count: number }) {
  return (
    <HStack as="span" gap={2} vAlign="center">
      <Text type="label">{label}</Text>
      <Text type="supporting" color="secondary" hasTabularNumbers data-epic-section-count>
        {count}
      </Text>
    </HStack>
  );
}

/** An epic's row: where it stands, its progress, its planner, and its docs' tokens. */
function EpicRow({
  epic,
  tasks,
  waiting,
  isSelected,
  onSelect,
}: {
  epic: EpicView;
  /** Its tasks. */
  tasks: Task[];
  /** How much of it Needs you lists. */
  waiting: number;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const status = epicStatus(epic, tasks);
  const planner = usePlannerState(epic).state;
  const deleting = useStore((s) => s.epicActionsPending.has(`${epic.id}:delete`));
  return (
    <ListItem
      data-epic-row={epic.id}
      data-page-action="epic-open"
      data-page-section-focus={isSelected || undefined}
      isSelected={isSelected}
      align="start"
      label={
        <Text maxLines={1}>
          <Text type="inherit" color="secondary" hasTabularNumbers>
            E{epic.id}
          </Text>{' '}
          {epic.title}
        </Text>
      }
      description={
        <VStack gap={0.5}>
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            {epic.compaction?.phase === 'review' && (
              <Badge label="Compaction ready to review" variant="warning" data-epic-row-compaction />
            )}
            {deleting ? (
              <span data-epic-row-deleting>
                <LoadingText isStatus={false}>Deleting…</LoadingText>
              </span>
            ) : (
              <HStack gap={1.5} vAlign="center" className="min-w-0" data-epic-row-status={status}>
                <StatusDot {...shapeDot(EPIC_SHAPE[status])} label={EPIC_STATUS_LABELS[status]} aria-hidden />
                <Text type="supporting" maxLines={1} data-epic-row-progress>
                  {EPIC_STATUS_LABELS[status]} · {progressText(epicProgress(tasks))}
                </Text>
              </HStack>
            )}
          </HStack>
          {planner !== 'none' && (
            <HStack gap={1.5} vAlign="center" data-epic-row-planner={planner}>
              <PlannerStatus state={planner} />
            </HStack>
          )}
        </VStack>
      }
      endContent={
        <VStack gap={1} hAlign="end">
          <EpicTokens tokens={epic.tokens} label={formatTokens(epic.tokens).replace(' tokens', '')} />
          {waiting > 0 && <NeedsYouBadge epic={epic.id} count={waiting} />}
        </VStack>
      }
      onClick={onSelect}
    />
  );
}

/** The epic page's sections, whose j/k move their own items. */
const PAGE_SECTIONS: ReadonlySet<string | null> = new Set(['tasks', 'docs', 'history', 'compaction']);

/** Whether a key reached a conflict's side, whose radios take their own arrows (and choose, selecting its conflict). */
const onSide = (e: KeyboardEvent<HTMLElement> | null) =>
  !!(e?.target as Element | undefined)?.closest('[data-compaction-conflict] [role="radiogroup"]');

/** Whether a key reached another control than a row of `row`'s: it presses itself. */
const onOtherControl = (e: KeyboardEvent<HTMLElement> | null, row: string) => {
  const target = e?.target as Element | undefined;
  return !!target?.closest('button, a[href]') && !target.closest(row);
};

export interface EpicsCtx {
  selected: EpicView | undefined;
  actions: EpicActions;
  /** The epic page's sections. */
  page: EpicPageState;
  /** Whether the epic page shows its sections (not the docs editor). */
  sections: boolean;
  /** The planner's agent pane, while the page shows its agent. */
  plannerShown: string | null;
  /** The planner runs as a chat the page hides behind its terminal. */
  plannerChatHidden: boolean;
  /** The planner's terminal offers Fit to this screen. */
  plannerFit: { fit: () => void } | null;
  /** The section with focus: `list`, `detail`, or one of the epic page's. */
  section: string | null;
  /** Focus is in the detail or one of its sections. */
  inDetail: boolean;
  header: TaskGroup | null;
  /** A task row's chip has focus. */
  inChip: boolean;
  /** A link in an epic's row has focus. */
  inReference: boolean;
  /** The doc, commit, or conflict side a button acts on, else the selected one. */
  docTo?: string;
  commitTo?: string;
  sideTo?: { doc: string; side: Resolution };
  /** The filter field has focus. */
  inFilter: boolean;
  /** The docs editor's toolbar has focus. */
  inEditorBar: boolean;
  filtering: boolean;
  narrow: boolean;
  /** The route names an epic that isn't there. */
  missing: boolean;
  showList: boolean;
  showDetail: boolean;
}
