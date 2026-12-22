import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import {
  Layout,
  LayoutContent,
  LayoutFooter,
  LayoutHeader,
  LayoutPanel,
  HStack,
  VStack,
} from '@astryxdesign/core/Layout';
import { Card } from '@astryxdesign/core/Card';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Heading } from '@astryxdesign/core/Heading';
import { List, ListItem } from '@astryxdesign/core/List';
import { Button } from '@astryxdesign/core/Button';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { SelectableCard } from '@astryxdesign/core/SelectableCard';
import { Text } from '@astryxdesign/core/Text';
import { Kbd } from '@astryxdesign/core/Kbd';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Selector, SelectorOption, type SelectorOptionData } from '@astryxdesign/core/Selector';
import { Bot, Ellipsis, Eye, EyeOff, Menu, MessagesSquare, Plus, RotateCcw, X, type LucideIcon } from 'lucide-react';
import { forgeKey, useStore } from '../state/store';
import { AGENT_CLIS } from '../generated/protocol';
import { ClientMessage, ControlRequest } from '../protocol/messages';
import { paneOwner } from '../lib/needsYou';
import { PANE_HAIRLINE, paneIdsInOrder } from '../state/layout';
import type { AgentStatus, PaneGit } from '../state/types';
import { AgentStatusBadge } from './PaneTitleBar';
import { AGENTS } from './AgentIcon';
import { ForgeBadge } from './ForgeBadge';
import { getAnimations } from '../state/configDefaults';
import { AGENT_SHAPE, AGENT_GROUP_LABELS, formatSince, groupAgents, summarizeAgents } from '../lib/agentGroups';
import { formatCost, formatTokens, recentUsage } from '../lib/agentUsage';
import { MirrorPane } from './MirrorPane';
import { KeyHint } from './KeyHint';
import { usePressHint } from '../hooks/usePressHint';
import { chromePalette } from '../lib/chrome-colors';
import { AgentUsageView } from './AgentUsageView';
import { TasksLayoutSwitch, TasksView, useTasksLayout, type TasksLayout } from './tasks/TasksView';
import { WorkspacesView } from './tasks/WorkspacesView';
import { EpicsView } from './tasks/EpicsView';
import { newSession, SessionsView } from './SessionsView';
import { useSelectedRowInView } from '../hooks/useSelectedRowInView';
import { PageKeysContext, usePageKeys, type PageKeysHost, type ShownPageKeys } from '../hooks/usePageKeys';
import clsx from 'clsx';
import { focusSection, sectionOf, type PageHint, type PageKeyTable } from '../lib/pageKeys';
import { findFocusTarget, PageReturns, type PageReturn, type TaskQuery } from '../lib/pageReturn';
import { layerTakesEscape } from '../lib/layerEscape';
import { AgentBroadcastDialog, type BroadcastTarget } from './AgentBroadcastDialog';
import { NewDialog } from './tasks/NewDialog';
import { NEW_LABELS, type NewKind, type NewRequest } from '../lib/newItem';
import { cycleTabs, enterTabPanel, TABLIST } from '../lib/tabKeys';
import { NARROW_QUERY, PHONE_QUERY } from '../lib/touch';
import { shapeDot } from '../lib/stateShapes';
import { ReconnectingIndicator } from './ConnectionBanner';
import { ChatContext } from './ChatContext';
import { LocationActions } from './LocationBar';
import { FIT } from '../lib/location';
import {
  PAGE_TITLES,
  pageNavPath,
  PAGES,
  pagePath,
  epicPath,
  isTasksPage,
  needsYouPath,
  taskPath,
  workspacePath,
  type PageRoute,
  type PageName,
} from '../lib/views';

interface Props {
  /** What the URL shows; null while a window is shown, which keeps this mounted but hidden. */
  route: PageRoute | null;
  send: (msg: ClientMessage) => void;
  request: ControlRequest;
}

/** Keys a focused tab handles itself; the rest still reach the grid. */
const TAB_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' ']);

type PageState = ReturnType<typeof useStore.getState>;
interface AgentPaneEntry {
  owner: string | null;
  context: string;
  sessionId: string;
  sessionName: string;
  windowName: string;
  windowIndex: number;
  paneId: string;
  paneIndex: number;
  paneTitle: string | null;
  agentStatus: AgentStatus;
  agentId: number | null;
  /** Unix seconds. */
  since: number | null;
  git: PaneGit | null;
  /** The pane runs its agent as a chat. */
  chat: boolean;
  chatId: string | null;
}

function buildEntries(
  allSessions: PageState['allSessions'],
  activePaneIds: Set<string>,
  tasks: PageState['tasks'],
  workspaces: PageState['workspaces'],
  epics: PageState['epics'],
  names: PageState['memberNames'],
): AgentPaneEntry[] {
  const entries: AgentPaneEntry[] = [];
  for (const session of allSessions) {
    session.windows.forEach((win, windowIndex) => {
      const ws = workspaces.find((w) => w.phase !== 'cleaned_up' && w.window_id === win.id);
      win.panes.forEach((pane) => {
        if (!activePaneIds.has(pane.id)) return;
        const { owner, title, role } = paneOwner(pane, ws, epics, tasks);
        const member = pane.owner && names.get(pane.owner);
        const paneIndex = paneIdsInOrder(win.layout).indexOf(pane.id);
        entries.push({
          owner,
          context: [member, role !== 'Agent' && role !== 'Planner' && role, title].filter(Boolean).join(' · '),
          sessionId: session.id,
          sessionName: session.name,
          windowName: win.name,
          windowIndex,
          paneId: pane.id,
          paneIndex,
          paneTitle: pane.title,
          agentStatus: pane.agent_status,
          agentId: pane.agent_id,
          since: pane.agent_since,
          git: pane.git,
          chat: !!pane.chat,
          chatId: pane.chat?.id ?? null,
        });
      });
    });
  }
  return entries;
}

/**
 * Session names are identifiers, so they take the terminal font; their agents' states follow.
 * SelectorOption's inline layout never shrinks the label, so the row is our own: the name
 * ellipsizes first, down to half the row (its width sets that floor), then the summary.
 */
const sessionLabel = (option: SelectorOptionData) => (
  <SelectorOption
    label={
      <span className="flex w-full min-w-0 items-baseline gap-2" title={`${option.label} ${option.description}`}>
        <span className="w-1/2 shrink-[1000000] basis-[max-content]">
          <span className={`block truncate ${option.value === ALL_SESSIONS ? '' : 'btm-mono'}`}>{option.label}</span>
        </span>
        <Text type="supporting" color="secondary" maxLines={1} className="min-w-0">
          {option.description}
        </Text>
      </span>
    }
  />
);

const paneLabel = (entry: AgentPaneEntry) =>
  entry.paneTitle ||
  (entry.agentStatus.agent && (AGENTS.get(entry.agentStatus.agent)?.name ?? entry.agentStatus.agent)) ||
  `pane ${entry.paneIndex}`;

/** What the agent says it is doing or waiting on. */
const paneDetail = (entry: AgentPaneEntry) => entry.agentStatus.message || entry.agentStatus.background;

// Agents whose live pane is shown, per browser. Pane ids are UUIDs, so stale ids never match.
const SHOWN_KEY = 'oodi-shown-agents';

function loadShown(): ReadonlySet<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveShown(ids: ReadonlySet<string>) {
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify([...ids]));
  } catch {
    // Storage may be unavailable; showing still works for this page.
  }
}

// The session whose agents are listed, per browser, by ID so renames keep it; none is all.
const SESSION_KEY = 'oodi-agent-session';
const ALL_SESSIONS = 'all';

function loadSessionFilter(): string | null {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function saveSessionFilter(id: string | null) {
  try {
    if (id) localStorage.setItem(SESSION_KEY, id);
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // Storage may be unavailable; filtering still works for this page.
  }
}

/** Unix seconds, ticking while `active`. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now() / 1000);
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 10_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const SIDEBAR_WIDTH = 320;
const selectedAgentRow = () => '[data-agent-row][data-selected]';
// Per-tile chrome around the terminal (its inset, and the header and detail rows).
const CHROME_W = 16;
const CHROME_H = 76;
// Below this, a tile's state moves to its detail row and its actions to a menu.
const COMPACT_TILE_W = 400;
// Leave room for the full state and the menu before showing the badge or the age.
const BADGE_TILE_W = 144;
const AGE_TILE_W = 208;
// Packing never makes a card narrower than this, so its number, menu and some title fit.
const MIN_TILE_W = 96;
// A row's spare width widens narrower cards up to this, for the title and state.
const READABLE_TILE_W = 240;
const FALLBACK_SIZE = { w: 640, h: 400 };
const MIN_SCALE = 0.1;
// How long a mirror may take to report its size before it gets the fallback.
const SIZE_WAIT_MS = 2000;

interface TileAction {
  action: string;
  label: string;
  key: string;
  icon: LucideIcon;
  run: () => void;
}

interface Size {
  w: number;
  h: number;
}

interface Packed {
  /** Entry indices per visual row. */
  lines: number[][];
  /** Terminal box size per entry index; `null` is not laid out yet. */
  sizes: (Size | null)[];
  /** Card width per entry index, at least its terminal box plus `CHROME_W`. */
  widths: (number | null)[];
  /** Card height per entry index: its row's. */
  heights: (number | null)[];
}

/** A card's packed width: its terminal plus chrome, or the floor if that is wider. */
const tileWidth = (size: Size, width: number) => Math.max(size.w + CHROME_W, Math.min(MIN_TILE_W, width));

/**
 * Splits the sized tiles, in order, into the rows of least total height that fit
 * `width`; ties go to fewer, then fuller first, rows. Unlike greedy wrapping, that
 * height never shrinks as the scale grows, so `pack` can bisect it.
 */
function flow(
  naturals: (Size | null)[],
  scale: number,
  width: number,
  gap: number,
): Pick<Packed, 'lines' | 'sizes'> & { height: number } {
  const sizes = naturals.map((n) => n && { w: n.w * scale, h: n.h * scale });
  const order = sizes.flatMap((size, i) => (size ? [i] : []));
  const n = order.length;
  // best[k] lays out order[k..]: its height, row count, and where its second row starts.
  const best: { height: number; rows: number; next: number }[] = [];
  best[n] = { height: 0, rows: 0, next: n };
  for (let k = n - 1; k >= 0; k--) {
    const rows: { end: number; h: number }[] = [];
    let used = -gap;
    let rowH = 0;
    for (let j = k; j < n; j++) {
      const size = sizes[order[j]]!;
      used += gap + tileWidth(size, width);
      // A tile wider than any row still gets one of its own.
      if (j > k && used > width) break;
      rowH = Math.max(rowH, size.h + CHROME_H);
      rows.push({ end: j + 1, h: rowH });
    }
    let pick: (typeof best)[number] | undefined;
    for (const { end, h } of rows.reverse()) {
      const height = h + (end < n ? gap + best[end].height : 0);
      const count = 1 + best[end].rows;
      if (!pick || height < pick.height - 0.01 || (height <= pick.height + 0.01 && count < pick.rows))
        pick = { height, rows: count, next: end };
    }
    best[k] = pick!;
  }
  const lines: number[][] = [];
  for (let k = 0; k < n; k = best[k].next) lines.push(order.slice(k, best[k].next));
  return { lines, sizes, height: best[0].height };
}

/** Largest shared scale (at most 1:1) at which all tiles fit without scrolling. */
function pack(naturals: (Size | null)[], width: number, height: number, gap: number): Packed {
  const widest = Math.max(1, ...naturals.map((n) => n?.w ?? 0));
  let lo = MIN_SCALE;
  let hi = Math.max(MIN_SCALE, Math.min(1, (width - CHROME_W) / widest));
  const largest = flow(naturals, hi, width, gap);
  if (largest.height <= height) return fill(largest, width, height, gap);
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (flow(naturals, mid, width, gap).height <= height) lo = mid;
    else hi = mid;
  }
  return fill(flow(naturals, lo, width, gap), width, height, gap);
}

/**
 * Stretches the rows over the whole area: each row's spare width goes to its
 * narrowest tiles, up to `READABLE_TILE_W`, then to all alike, and spare height
 * to every row alike. Rows stay as packed; a mirror grows with its tile, up to 1:1.
 */
function fill({ lines, sizes }: Pick<Packed, 'lines' | 'sizes'>, width: number, height: number, gap: number): Packed {
  const widths = sizes.map((size) => size && tileWidth(size, width));
  for (const line of lines) {
    // Reserve wider cards first, then divide what's left evenly among the narrower ones.
    let available = width - gap * (line.length - 1);
    const widestFirst = [...line].sort((a, b) => widths[b]! - widths[a]!);
    for (const [position, i] of widestFirst.entries()) {
      const share = available / (line.length - position);
      widths[i] = Math.max(widths[i]!, Math.min(share, READABLE_TILE_W));
      available -= widths[i];
    }
    if (available > 0) for (const i of line) widths[i]! += available / line.length;
  }
  const rows = lines.map((line) => Math.max(...line.map((i) => sizes[i]!.h)) + CHROME_H);
  const spare = Math.max(0, height - gap * (rows.length - 1) - rows.reduce((sum, h) => sum + h, 0));
  const heights: Packed['heights'] = sizes.map(() => null);
  for (const [row, line] of lines.entries()) for (const i of line) heights[i] = rows[row] + spare / rows.length;
  return { lines, sizes, widths, heights };
}

/** Each tile's own wait for its mirror's size; a stuck mirror can't affect later tiles. */
function SizeDeadline({ paneId, onExpire }: { paneId: string; onExpire: (paneId: string) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => onExpire(paneId), SIZE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [paneId, onExpire]);
  return null;
}

/** Counts changes of the member this page is signed in as, which a reconnect can bring without a reload. */
function useAccountChanges(): number {
  const me = useStore((s) => s.teamMe);
  const id = me && (me.id ?? 'token');
  const [known, setKnown] = useState(id);
  const [changes, setChanges] = useState(0);
  if (id && id !== known) {
    setKnown(id);
    if (known) setChanges((n) => n + 1);
  }
  return changes;
}

/** The pages: Needs you, Epics, Tasks, Workspaces, Sessions, Live agents (with live mirrors of the ones chosen), and Usage. */
export function PagesView(props: Props) {
  return <MemberPages key={useAccountChanges()} {...props} />;
}

function MemberPages({ route, send, request }: Props) {
  const open = route !== null;
  // Hidden, it keeps showing the tab it showed last.
  const [lastRoute, setLastRoute] = useState<PageRoute>(route ?? { page: 'tasks', taskId: null });
  if (
    route &&
    (route.page !== lastRoute.page ||
      route.taskId !== lastRoute.taskId ||
      (route.workspaceId ?? null) !== (lastRoute.workspaceId ?? null) ||
      (route.epicId ?? null) !== (lastRoute.epicId ?? null) ||
      (route.sessionName ?? null) !== (lastRoute.sessionName ?? null))
  )
    setLastRoute(route);
  const { page: view, taskId } = route ?? lastRoute;
  const workspaceId = (route ?? lastRoute).workspaceId ?? null;
  const epicId = (route ?? lastRoute).epicId ?? null;
  const sessionName = (route ?? lastRoute).sessionName ?? null;
  const allSessions = useStore((s) => s.allSessions);
  const agentPanes = useStore((s) => s.agentPanes);
  const telemetry = useStore((s) => s.agentTelemetry);
  const chatContexts = useStore((s) => s.chatContexts);
  const forges = useStore((s) => s.forges);
  const config = useStore((s) => s.config);
  const animations = getAnimations(config);
  const navigate = useNavigate();
  const isNarrow = useMediaQuery(NARROW_QUERY);
  // The nav is a drawer here, and the view has no status bar to open it from.
  const navDrawer = useMediaQuery(PHONE_QUERY) || isNarrow;
  const barCompact = useStore((s) => s.locationFit >= FIT.compact);
  const toolbarInPage = useStore((s) => s.locationFit >= FIT.toolbar);
  const now = useNow(open);
  const tasks = useStore((s) => s.tasks);
  const workspaces = useStore((s) => s.workspaces);
  const epics = useStore((s) => s.epics);
  const names = useStore((s) => s.memberNames);
  const allEntries = useMemo(
    () => buildEntries(allSessions, agentPanes, tasks, workspaces, epics, names),
    [allSessions, agentPanes, tasks, workspaces, epics, names],
  );
  // A stored session that is gone lists all, without forgetting it.
  const [storedSession, setStoredSession] = useState(loadSessionFilter);
  const sessionFilter = allSessions.some((s) => s.id === storedSession) ? storedSession : null;
  const setSessionFilter = (id: string | null) => {
    setStoredSession(id);
    saveSessionFilter(id);
  };
  // All → each session → all.
  const cycleSession = () => {
    const next = allSessions[allSessions.findIndex((s) => s.id === sessionFilter) + 1];
    setSessionFilter(next?.id ?? null);
    // The focused row or button may leave the list, which would drop focus out of the view.
    dialogRef.current?.focus();
  };
  const sessionOptions = useMemo(() => {
    const summary = (entries: AgentPaneEntry[]) => `(${summarizeAgents(entries.map((e) => e.agentStatus.state))})`;
    return [
      { value: ALL_SESSIONS, label: 'All sessions', description: summary(allEntries) },
      ...allSessions.map((session) => ({
        value: session.id,
        label: session.name,
        description: summary(allEntries.filter((entry) => entry.sessionId === session.id)),
      })),
    ];
  }, [allSessions, allEntries]);
  // Everything below lists, numbers, and acts on the filtered agents only.
  const entries = useMemo(
    () => (sessionFilter ? allEntries.filter((entry) => entry.sessionId === sessionFilter) : allEntries),
    [allEntries, sessionFilter],
  );
  const terminalBg = chromePalette(config?.theme ?? null).bodyBg;
  // List, numbers and mirrors share urgency order.
  const groups = useMemo(
    () =>
      groupAgents(
        entries,
        (entry) => entry.agentStatus.state,
        (entry) => entry.since,
      ),
    [entries],
  );
  const ordered = useMemo(() => groups.flatMap(([, members]) => members), [groups]);

  // Live tiles are opt-in; hidden agents stay in the sidebar without a mirror.
  const [shownIds, setShownState] = useState<ReadonlySet<string>>(loadShown);
  // Sets which panes of the listed sessions are shown; filtered-out sessions keep theirs.
  const setShown = (ids: Iterable<string>) => {
    const panesOf = (sessions: typeof allSessions) =>
      new Set(sessions.flatMap((s) => s.windows.flatMap((w) => w.panes.map((p) => p.id))));
    const panes = panesOf(allSessions);
    const listed = sessionFilter ? panesOf(allSessions.filter((s) => s.id === sessionFilter)) : panes;
    const kept = [...shownIds].filter((id) => !listed.has(id));
    const next = new Set([...kept, ...ids].filter((id) => panes.has(id)));
    setShownState(next);
    saveShown(next);
  };
  const shown = useMemo(() => ordered.filter((entry) => shownIds.has(entry.paneId)), [ordered, shownIds]);

  const tileOrder = shown.map((entry) => entry.paneId).join();
  const [mirrorsReady, setMirrorsReady] = useState(false);
  const hasEverBeenReady = useRef(false);
  useEffect(() => {
    if (open && !hasEverBeenReady.current) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setMirrorsReady(true);
          hasEverBeenReady.current = true;
        });
      });
    }
  }, [open]);

  // Tiles are each terminal's natural size times one shared scale, so fonts
  // match across tiles (a mirror can't change the PTY size).
  const [naturals, setNaturals] = useState<Record<string, Size>>({});
  const reportSize = useCallback((paneId: string, w: number, h: number) => {
    setNaturals((prev) => {
      const old = prev[paneId];
      return old && old.w === w && old.h === h ? prev : { ...prev, [paneId]: { w, h } };
    });
  }, []);
  // Tiles first appear together, once sized. An agent that starts later (or is
  // restored) joins once sized, so each change of the tile set is one layout change.
  const [timedOutPanes, setTimedOutPanes] = useState<ReadonlySet<string>>(new Set());
  const sizeTimedOut = useCallback((paneId: string) => setTimedOutPanes((prev) => new Set(prev).add(paneId)), []);
  const allSized = shown.every((entry) => naturals[entry.paneId] || timedOutPanes.has(entry.paneId));
  // Tiles shown together (Show all) join together, once all are sized.
  const [laidOut, setLaidOut] = useState<ReadonlySet<string>>(new Set());
  const placed = useMemo(
    () => new Set(shown.map((entry) => entry.paneId).filter((id) => allSized || laidOut.has(id))),
    [shown, allSized, laidOut],
  );
  useEffect(() => {
    if (allSized)
      setLaidOut((prev) => (prev.size === placed.size && [...placed].every((id) => prev.has(id)) ? prev : placed));
  }, [allSized, placed]);
  const [tilesShown, setTilesShown] = useState(false);
  useEffect(() => {
    if (open) {
      if (allSized) setTilesShown(true);
    } else {
      setTilesShown(false);
      setTimedOutPanes(new Set());
    }
  }, [open, allSized]);
  const [area, setArea] = useState<{ w: number; h: number; gap: number } | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const tileArea = useRef<HTMLElement | null>(null);
  const areaRef = useCallback((el: HTMLElement | null) => {
    tileArea.current = el;
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!el) return;
    const measure = () => {
      // gap-x-3 and p-3, resolved to px.
      const style = getComputedStyle(el);
      const gap = parseFloat(style.columnGap) || 0;
      const inset = 2 * (parseFloat(style.paddingLeft) || 0);
      // 1px slack: client sizes are rounded, and a row a fraction too wide wraps. Tiles grow over it.
      const w = el.clientWidth - inset - 1;
      const h = Math.min(el.clientHeight, Math.floor(el.getBoundingClientRect().height)) - inset;
      if (w > 0 && h > 1) setArea({ w, h, gap });
    };
    measure();
    observerRef.current = new ResizeObserver(measure);
    observerRef.current.observe(el);
  }, []);
  // Indices in `packed` are into `shown`.
  const packed = useMemo(
    () =>
      area && area.w > 0 && area.h > 0
        ? pack(
            shown.map((entry) =>
              placed.has(entry.paneId)
                ? (naturals[entry.paneId] ?? (timedOutPanes.has(entry.paneId) ? FALLBACK_SIZE : null))
                : null,
            ),
            area.w,
            area.h,
            area.gap,
          )
        : null,
    [area, shown, placed, naturals, timedOutPanes],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [broadcasting, setBroadcasting] = useState(false);
  const broadcastTargets = useMemo<BroadcastTarget[]>(
    () =>
      ordered.map((entry) => ({
        paneId: entry.paneId,
        agentId: entry.agentId,
        label: paneLabel(entry),
        place: `${entry.sessionName} › ${entry.windowName}`,
        status: entry.agentStatus,
      })),
    [ordered],
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  // A synthetic Tab moves no focus, so hints must reach the view's handler.
  const focusDialog = useCallback(() => dialogRef.current?.focus(), []);
  // Whether the page's sections take Tab, which then starts from the focused section.
  const pageTakesTab = useRef(false);
  const beforePress = useCallback(() => {
    // Menu regains focus after drawer dismissal, outside the page's key handler.
    const section = document.activeElement?.closest('[data-tab-panel], [data-page-filter]');
    if (!pageTakesTab.current || !section || !dialogRef.current?.contains(section)) focusDialog();
  }, [focusDialog]);
  const pressHint = usePressHint(dialogRef, beforePress);
  // The header shows these on the Tasks and Needs you pages.
  const [storedLayout, setStoredLayout] = useTasksLayout();
  const [taskQuery, setTaskQuery] = useState<TaskQuery>({ text: '', link: null });
  // A link's list (`/needs-you?filter=E3`) shows every match, whatever the timeline's day or the folds hide.
  const linkFolds = (view === 'needs-you' && taskQuery.link?.folds) || null;
  const tasksLayout = linkFolds ? 'list' : storedLayout;
  const { key: locationKey, pathname, search, state } = useLocation();
  const returnKey = typeof state?.pageReturnKey === 'string' ? state.pageReturnKey : locationKey;
  const linkedFilter = open ? new URLSearchParams(search).get('filter') : null;
  const [returns] = useState(() => new PageReturns());
  const traversal = useNavigationType() === 'POP';
  // Saving another link during this visit must not make it a new arrival.
  const entry = useMemo(() => (open ? returns.get(returnKey) : undefined), [open, returns, returnKey]);
  const restored = traversal ? entry : undefined;
  // A traversal can come from another detail in the same mounted list.
  // Initialize that list again only on arrival at a remembered entry.
  const [visit, setVisit] = useState({ entry: restored, generation: 0 });
  if (visit.entry !== restored) {
    setVisit({ entry: restored, generation: visit.generation + (restored ? 1 : 0) });
  }
  const leaving = useRef({ key: returnKey, query: taskQuery, state: {} as PageReturn, entry });
  leaving.current = { ...leaving.current, key: returnKey, query: taskQuery, entry };
  useLayoutEffect(() => {
    if (!open) return;
    const saved = isTasksPage(view) ? restored?.query : undefined;
    setTaskQuery((query) => {
      const { text, link } = query;
      if (linkedFilter === null) return saved ?? (link ? { text: link.own, link: null } : query);
      if (!saved && link && text === linkedFilter) return query;
      // A temporary list owns its folds. The personal query may have changed elsewhere.
      return { text: linkedFilter, link: { folds: saved?.link?.folds ?? new Set(), own: link ? link.own : text } };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, locationKey]);
  /** Once the filter or layout is the user's, the address no longer names it. */
  const setOwnQuery = (text: string, path = pathname) => {
    setTaskQuery({ text, link: null });
    if (linkedFilter !== null) navigate(path, { replace: true });
  };
  const setTaskFilter = (text: string) => {
    if (text !== taskQuery.text) setOwnQuery(text);
  };
  // The shown page's key table (`usePageKeys`), while it has one.
  const [pageKeys, setPageKeys] = useState<ShownPageKeys | null>(null);
  // The New dialog, while it's open; leaving the view closes it.
  const [creating, setCreating] = useState<NewRequest | null>(null);
  // Focus is in a task's terminal or chat, or the page's editor.
  const [inSurface, setInSurface] = useState(false);
  if (creating && !open) setCreating(null);
  const wasOpen = useRef(false);

  // Closing a modal over the view gives the keyboard back to it. Go to
  // restores focus to <body> as it closes, so focus after it.
  const modalOpen = useStore((s) => !!s.overlay || s.goToOpen || s.settingsOpen || s.fileBrowserOpen);
  const prevModalOpen = useRef(modalOpen);
  useEffect(() => {
    const closed = prevModalOpen.current && !modalOpen;
    prevModalOpen.current = modalOpen;
    if (!open || !closed) return;
    const refocus = () => {
      const view = dialogRef.current;
      if (view && !view.contains(document.activeElement)) view.focus();
    };
    refocus();
    const id = window.setTimeout(refocus, 0);
    return () => window.clearTimeout(id);
  }, [open, modalOpen]);

  useEffect(() => {
    if (open && !wasOpen.current) {
      // The keyboard moves here from the pane that had it.
      if (!dialogRef.current?.contains(document.activeElement)) dialogRef.current?.focus();
      const sessionName = sessionStorage.getItem('oodi-last-session');
      const session = sessionName ? allSessions.find((s) => s.name === sessionName) : null;
      const activeWindow = session?.windows[session.active_window];
      const activePaneId = activeWindow?.panes[activeWindow.active_pane]?.id;
      const active = entries.find((entry) => entry.paneId === activePaneId);
      setSelectedId((active ?? ordered[0])?.paneId ?? null);
    }
    wasOpen.current = open;
  }, [open, entries, ordered, allSessions]);

  // A page picked in the nav drawer takes the keyboard once the drawer has
  // closed and given focus back to the Menu button.
  const mobileNavOpen = useStore((s) => s.mobileNavOpen);
  const menuRef = useRef<HTMLButtonElement>(null);
  const drawerFrom = useRef<string | null>(null);
  useEffect(() => {
    if (mobileNavOpen) {
      drawerFrom.current = window.location.pathname;
      return;
    }
    const from = drawerFrom.current;
    drawerFrom.current = null;
    if (!open || from === null || from === window.location.pathname) return;
    let frames = 0;
    let id = 0;
    const stop = () => {
      cancelAnimationFrame(id);
      window.removeEventListener('keydown', stop, true);
    };
    const refocus = () => {
      const active = document.activeElement;
      if (!active || active === document.body || active === menuRef.current) dialogRef.current?.focus();
      id = ++frames < 60 ? requestAnimationFrame(refocus) : 0;
      if (!id) stop();
    };
    window.addEventListener('keydown', stop, true);
    refocus();
    return stop;
  }, [mobileNavOpen, open]);

  // A page picked in the side nav takes the keyboard, as the tabs it replaced did.
  useEffect(() => {
    if (open && document.activeElement?.closest('.btm-side-nav')) dialogRef.current?.focus();
  }, [open, view, taskId, epicId, workspaceId]);

  // Switching pages (a prefix key, say) may unmount the focused control, a filter, dropping focus to <body>.
  // A field, dialog or surface the new page focused keeps it.
  useEffect(() => {
    if (!open) return;
    const refocus = () => {
      const active = document.activeElement;
      if (!active || active === document.body) dialogRef.current?.focus();
    };
    refocus();
    // A lazily rendered page may replace the focused control a frame later.
    const id = requestAnimationFrame(refocus);
    return () => cancelAnimationFrame(id);
  }, [open, view, taskId, epicId, workspaceId]);

  // Restore focus once on each visit, after the query has rendered.
  useEffect(() => {
    if (!restored) return;
    const active = document.activeElement;
    const id = requestAnimationFrame(() => {
      if (document.activeElement !== active) return;
      const target = dialogRef.current && findFocusTarget(dialogRef.current, restored.focus);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(id);
  }, [restored, locationKey]);

  // Swapping inline actions and the compact menu can remove the focused control without a React blur.
  const tileFocus = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const target = tileFocus.current;
    if (!target || target.isConnected) return;
    tileFocus.current = null;
    if (open && view === 'live' && document.activeElement === document.body) focusDialog();
  }, [open, view, packed, focusDialog]);

  // Selection is by pane, over all agents; a gone agent falls back to the most urgent.
  const selectedIdx = Math.max(
    0,
    ordered.findIndex((entry) => entry.paneId === selectedId),
  );
  const selected = ordered[selectedIdx];
  // Pin a replacement too, even if the previous pane returns later.
  useEffect(() => {
    if (open && view === 'live' && selected && selectedId && !allEntries.some((entry) => entry.paneId === selectedId))
      setSelectedId(selected.paneId);
  }, [open, view, selected, selectedId, allEntries]);

  const rowFocus = useRef<{ row: HTMLElement; eye: boolean } | null>(null);
  const list = useSelectedRowInView({ row: selectedAgentRow, header: null });
  useLayoutEffect(() => {
    // Other agents changing state shift the index; only a new row is a new selection.
    if (open && view === 'live') list.select(0);
  });

  // Keep Enter on the selected pane when focus follows the row.
  const selectedPane = selected?.paneId;
  const previousPane = useRef(selectedPane);
  const shownIndex = selected ? shown.indexOf(selected) : -1;
  const tileHeight = packed?.heights[shownIndex];
  useLayoutEffect(() => {
    const viewport = tileArea.current;
    if (
      !viewport ||
      !open ||
      view !== 'live' ||
      shownIndex < 0 ||
      !tileHeight ||
      viewport.scrollHeight <= viewport.clientHeight
    )
      return;
    const card = viewport.querySelector<HTMLElement>('[data-agent-tile]:has(input:checked)');
    if (!card) return;
    const target =
      card.offsetHeight > viewport.clientHeight ? (card.querySelector('[data-agent-title]') ?? card) : card;
    const box = target.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    if (box.top < bounds.top) viewport.scrollTop += box.top - bounds.top;
    else if (box.bottom > bounds.bottom) viewport.scrollTop += box.bottom - bounds.bottom;
  }, [open, view, selectedPane, shownIndex, tileHeight, area]);

  useEffect(() => {
    const changed = previousPane.current !== selectedPane;
    previousPane.current = selectedPane;
    if (!open || view !== 'live') return;
    const previous = rowFocus.current;
    const lost = previous && !previous.row.isConnected && document.activeElement === document.body;
    const focused = document.activeElement?.closest('[data-agent-row]');
    if (!(changed && focused) && !lost) return;
    const root = dialogRef.current;
    const restored = lost && root?.querySelector<HTMLElement>(`[data-agent-row="${previous.row.dataset.agentRow}"]`);
    const row = restored || root?.querySelector<HTMLElement>(selectedAgentRow());
    if (!row) root?.focus();
    else if (focused !== row) {
      const control = restored && previous.eye ? '[data-agent-eye]' : 'button:not([aria-pressed])';
      row.querySelector<HTMLElement>(control)?.focus({ preventScroll: !restored || row.hasAttribute('data-selected') });
    }
  }, [open, view, selectedPane, ordered, isNarrow]);

  const select = (entry: AgentPaneEntry | undefined) => {
    if (!entry) return;
    if (entry.agentStatus.state === 'blocked') return goToPane(entry.paneId);
    send({ type: 'switch_window', session_id: entry.sessionId, index: entry.windowIndex });
    send({ type: 'select_pane', session_id: entry.sessionId, pane_id: entry.paneId });
    const session = allSessions.find((item) => item.id === entry.sessionId);
    navigate(`/s/${encodeURIComponent(session?.name ?? entry.sessionName)}/w/${encodeURIComponent(entry.windowName)}`);
  };

  // Any pane, such as a task's, whether or not an agent runs in it.
  const goToPane = (paneId: string) => {
    for (const session of allSessions) {
      const windowIndex = session.windows.findIndex((w) => w.panes.some((p) => p.id === paneId));
      if (windowIndex < 0) continue;
      const window = session.windows[windowIndex];
      const pane = window.panes.find((p) => p.id === paneId)!;
      const store = useStore.getState();
      if (pane.agent_status.state === 'blocked') {
        store.hideEditorSurfaces(paneId);
        if (pane.chat) store.toggleChat(paneId, true);
        else if (pane.editor.shown) send({ type: 'editor_view', pane_id: paneId, op: { kind: 'hide' } });
      }
      store.setRecentWindowsOpen(false, window.id);
      send({ type: 'switch_window', session_id: session.id, index: windowIndex });
      send({ type: 'select_pane', session_id: session.id, pane_id: paneId });
      navigate(`/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(window.name)}`);
      return;
    }
    useStore.getState().showToast('That pane is gone', 'error');
  };

  const reset = (entry: AgentPaneEntry | undefined) => {
    if (entry) send({ type: 'reset_agent', pane_id: entry.paneId });
  };

  // The running agent an entry names, as it is now.
  const running = (entry: AgentPaneEntry | undefined) =>
    entry && entry.agentId != null
      ? allEntries.find((e) => e.paneId === entry.paneId && e.agentId === entry.agentId)
      : undefined;

  const closeBroadcast = () => {
    setBroadcasting(false);
    requestAnimationFrame(() => dialogRef.current?.focus());
  };

  const toggleShown = (entry: AgentPaneEntry) => {
    const next = new Set(shownIds);
    if (!next.delete(entry.paneId)) next.add(entry.paneId);
    setShown(next);
  };

  // Shows only this agent; again, shows them all.
  const toggleOnly = (entry: AgentPaneEntry) => {
    const alone = shown.length === 1 && shown[0].paneId === entry.paneId;
    setShown(alone ? entries.map((other) => other.paneId) : [entry.paneId]);
  };

  const changeView = (value: PageName) => {
    navigate(pageNavPath(value));
    // A nav item keeping focus would take the view's keys.
    dialogRef.current?.focus();
  };
  // Clearing a vanished detail replaces the URL. Keep its list's lookup key across that replacement.
  const selectionOptions = useCallback((id: number | null, replace: boolean) => {
    const { key, entry } = leaving.current;
    return replace && id === null && entry ? { replace, state: { pageReturnKey: key } } : { replace };
  }, []);
  // Selecting a task is a step in history; moving through the list with keys replaces it.
  // Needs you keeps its own paths, so its nav item stays selected.
  const selectTask = useCallback(
    (id: number | null, replace = false) => {
      if (id === taskId) return;
      const needs = view === 'needs-you';
      const path = id === null ? pagePath(needs ? 'needs-you' : 'tasks') : needs ? needsYouPath(id) : taskPath(id);
      // A linked list keeps its filter through its details.
      navigate(needs && linkedFilter !== null ? path + search : path, selectionOptions(id, replace));
    },
    [taskId, view, linkedFilter, search, navigate, selectionOptions],
  );
  const selectEpic = useCallback(
    (id: number | null, replace = false) => {
      if (id !== epicId) navigate(id === null ? pagePath('epics') : epicPath(id), selectionOptions(id, replace));
    },
    [epicId, navigate, selectionOptions],
  );

  const selectWorkspace = useCallback(
    (id: number | null, replace = false) => {
      if (id !== workspaceId)
        navigate(id === null ? pagePath('workspaces') : workspacePath(id), selectionOptions(id, replace));
    },
    [workspaceId, navigate, selectionOptions],
  );

  const changeTasksLayout = (layout: TasksLayout) => {
    setStoredLayout(layout);
    // The timeline shows all tasks until one is chosen.
    if (linkFolds) setOwnQuery(taskQuery.text, layout === 'timeline' ? pagePath('needs-you') : pathname);
    else if (layout === 'timeline') selectTask(null);
  };
  // What had focus in the view when the New dialog opened, and its section, to give focus back to.
  const createOpener = useRef<{ el: HTMLElement; section: string | null; path: string } | null>(null);
  const create = useCallback(
    (request: NewRequest) => {
      const active = document.activeElement;
      createOpener.current =
        active instanceof HTMLElement &&
        active !== dialogRef.current &&
        // The page's actions in the location bar count as the view's.
        (dialogRef.current?.contains(active) || !!active.closest('[data-location-actions]'))
          ? {
              el: active,
              section: sectionOf(active)?.getAttribute('data-page-section') ?? null,
              path: window.location.pathname,
            }
          : null;
      // Focus the view first, so closing the dialog gives the keyboard back to it.
      focusDialog();
      setCreating(request);
    },
    [focusDialog],
  );
  const closeCreate = useCallback(() => {
    setCreating(null);
    const was = createOpener.current;
    createOpener.current = null;
    if (!was) return;
    // After the dialog gives focus back to the view: to what had it, else its section.
    requestAnimationFrame(() => {
      const root = dialogRef.current;
      if (!root || (document.activeElement !== root && root.contains(document.activeElement))) return;
      // What it created shows instead (a new epic's page): the view keeps the keyboard.
      if (window.location.pathname !== was.path) return;
      if (was.el.isConnected && was.el.checkVisibility()) {
        was.el.focus();
        return;
      }
      const section =
        was.section && root.querySelector<HTMLElement>(`[data-page-section="${CSS.escape(was.section)}"]`);
      if (section) focusSection(section);
    });
  }, []);
  // The new-* actions and the nav's "+", once the view shows.
  const newRequested = useStore((s) => s.newRequested);
  useEffect(() => {
    if (!newRequested || !open) return;
    useStore.getState().setNewRequested(null);
    create(newRequested);
  }, [newRequested, open, create]);
  // A task created where tasks aren't listed shows on the Tasks page.
  const taskCreated = useCallback(() => {
    if (!isTasksPage(view) && view !== 'epics') navigate(pagePath('tasks'));
  }, [view, navigate]);

  const liveCtx: LiveCtx = { open, entries, selected };
  const someSelected = (ctx: LiveCtx) => ctx.entries.length > 0 && !!ctx.selected;
  /** Enter and Space: a focused control activates itself, and Space on a focused row shows or hides it. */
  const press = (space: boolean) => (ctx: LiveCtx, e: React.KeyboardEvent<HTMLElement> | null) => {
    const target = e?.target as Element | undefined;
    // The row's button would go to the pane.
    const row = space && target && !target.closest('[aria-pressed]') && target.closest('[data-agent-row]');
    const rowEntry = row && ordered.find((entry) => entry.paneId === row.getAttribute('data-agent-row'));
    if (rowEntry) return toggleShown(rowEntry);
    if (target?.closest('button, a[href], input')) return false;
    if (space) toggleShown(ctx.selected!);
    else select(ctx.selected);
  };
  const navigateAgent = (next: AgentPaneEntry | undefined) => {
    if (!next || next === selected) list.reveal();
    if (next) setSelectedId(next.paneId);
  };
  const step = (by: number) => () => navigateAgent(ordered[selectedIdx + by]);
  // Left and right move between tiles; from a hidden agent, to the first or last.
  const tile = (right: boolean) => (ctx: LiveCtx) => {
    const pos = shown.indexOf(ctx.selected!);
    const next = pos < 0 ? shown[right ? 0 : shown.length - 1] : shown[pos + (right ? 1 : -1)];
    navigateAgent(next);
  };
  const liveTable: PageKeyTable<LiveCtx> = [
    { action: 'agent-previous', keys: ['up', 'k'], label: 'list', hidden: true, when: someSelected, run: step(-1) },
    {
      action: 'agent-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: 'list',
      when: someSelected,
      run: step(1),
    },
    {
      action: 'agent-tile-left',
      keys: ['left', 'h'],
      label: 'tiles',
      hidden: true,
      when: someSelected,
      run: tile(false),
    },
    {
      action: 'agent-tile-right',
      keys: ['right', 'l'],
      hintKeys: ['left', 'right'],
      label: 'tiles',
      when: someSelected,
      run: tile(true),
    },
    {
      action: 'agent-number',
      keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
      hintKeys: ['1', '9'],
      label: 'select agent',
      when: someSelected,
      run: (_ctx, e) => {
        const entry = ordered[Number(e?.key) - 1];
        if (!entry) return false;
        navigateAgent(entry);
      },
    },
    { action: 'agent-go-to-pane', keys: ['enter'], label: 'go to pane', when: someSelected, run: press(false) },
    {
      // As Enter, from anywhere: g isn't a focused control's key. A focused row goes to its own pane.
      // Its own action: buttons run entries by action, and Enter's leaves focused controls alone.
      action: 'agent-go',
      keys: ['g'],
      label: 'go to pane',
      hidden: true,
      when: someSelected,
      run: (ctx, e) => {
        const row = (e?.target as Element | undefined)?.closest('[data-agent-row]');
        select(ordered.find((entry) => entry.paneId === row?.getAttribute('data-agent-row')) ?? ctx.selected);
      },
    },
    { action: 'agent-show', keys: ['space'], label: 'show/hide', when: someSelected, run: press(true) },
    { action: 'agent-only', keys: ['o'], label: 'only', when: someSelected, run: (ctx) => toggleOnly(ctx.selected!) },
    {
      action: 'agent-chat',
      keys: ['i'],
      label: 'open chat',
      when: (ctx) => someSelected(ctx) && !!ctx.selected!.chat,
      run: (ctx) => {
        const entry = ctx.selected!;
        useStore.getState().hideEditorSurfaces(entry.paneId);
        useStore.getState().toggleChat(entry.paneId, true);
        select(entry);
      },
    },
    {
      action: 'agent-next-session',
      keys: ['s'],
      label: 'next session',
      when: () => allEntries.length > 0,
      run: cycleSession,
    },
    {
      action: 'agent-broadcast',
      keys: ['b'],
      label: 'broadcast prompt',
      when: someSelected,
      run: () => setBroadcasting(true),
    },
    {
      action: 'agent-reset',
      keys: ['r'],
      label: 'reset agent state',
      when: someSelected,
      run: (ctx) => reset(ctx.selected),
    },
    {
      action: 'agent-kill',
      keys: ['x'],
      label: 'kill agent session',
      // While its agent runs.
      when: (ctx) => ctx.open && someSelected(ctx) && !!running(ctx.selected),
      confirm: (ctx) => {
        const target = running(ctx.selected)!;
        return {
          title: 'Kill agent session?',
          description: `Sends Ctrl-C twice to ${target.sessionName} › ${target.windowName} › ${paneLabel(target)}, which exits Claude Code and Codex.`,
          actionLabel: 'Kill session',
          subject: `${target.paneId}:${target.agentId}`,
        };
      },
      // The server sends both Ctrl-Cs, only to this agent instance.
      run: (ctx) => {
        const target = running(ctx.selected)!;
        send({ type: 'kill_agent', pane_id: target.paneId, agent_id: target.agentId! });
      },
    },
  ];

  const pageHost = useMemo<PageKeysHost>(
    () => ({
      register: setPageKeys,
      cyclePage: (by) => {
        const index = PAGES.indexOf(view);
        const next = PAGES[(index + by + PAGES.length) % PAGES.length];
        // The page unmounts, which would drop focus out of the view.
        dialogRef.current?.focus();
        navigate(pageNavPath(next));
      },
      focusView: () => dialogRef.current?.focus(),
      remember: (focus, state) => {
        const { key, query, state: kept } = leaving.current;
        returns.set(key, { query, state: state ?? kept, focus });
      },
      keep: (state) => {
        leaving.current.state = state;
        const { entry, query } = leaving.current;
        if (entry) {
          entry.state = state;
          if (isTasksPage(view)) entry.query = query;
        }
      },
      restored: () => leaving.current.entry?.state,
    }),
    [view, navigate, returns],
  );

  const liveKeys = usePageKeys(liveTable, liveCtx, {
    publish: open && view === 'live',
    host: pageHost,
    refocus: 'view',
  });

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (layerTakesEscape(e)) return;
    // Keys from dialogs over the view are theirs, as are a task's terminal's and chat's, and an epic's editor's.
    const target = e.target as Element;
    // The page's actions sit in the location bar on wider screens, portaled from here.
    const inActions = !!target.closest?.('[data-location-actions]');
    if ((!e.currentTarget.contains(target) && !inActions) || target.closest(SURFACES)) return;
    // The session menu keeps its keys.
    if (target.closest('[role="combobox"], [role="listbox"]')) return;
    // From the view's tab strip, Down still enters the panel; tabs within a page (the epic page's) are the page's.
    const inTabs = !!target.closest(TABLIST) && !target.closest('[data-tab-panel]');
    // A page's table takes keys from the view and its panel, before Tab cycles pages: its sections take Tab.
    // The page's actions sit in the location bar on wider screens.
    const inPage = target === e.currentTarget || inActions || !!target.closest('[data-tab-panel], [data-page-filter]');
    if (view !== 'live' && pageKeys && inPage && !inTabs && pageKeys.keyDown(e)) return;
    if (cycleTabs(e, PAGES, view, changeView)) return;
    if (view !== 'live') {
      enterTabPanel(e);
      return;
    }
    if (TAB_KEYS.has(e.key) && (e.target as Element).closest(TABLIST)) return;
    liveKeys.keyDown(e);
  };

  const allShown = shown.length === entries.length;
  const number = (entry: AgentPaneEntry) => ordered.indexOf(entry);
  const usage = (entry: AgentPaneEntry) => {
    const pane = telemetry[entry.paneId];
    if (!pane) return null;
    const totals = recentUsage(pane, now);
    const tokens = totals.input_tokens + totals.output_tokens;
    const parts = [
      totals.cost_usd != null && formatCost(totals.cost_usd, 2),
      tokens > 0 && `${formatTokens(tokens)} tokens`,
    ];
    return parts.filter(Boolean).join(' · ') || null;
  };
  const chatContext = (entry: AgentPaneEntry) => {
    const pane = chatContexts[entry.paneId];
    return pane && pane.chat_id === entry.chatId ? pane.context : null;
  };
  const forgeStatus = (entry: AgentPaneEntry) =>
    entry.git?.branch ? forges.get(forgeKey(entry.git.repo_id, entry.git.branch)) : undefined;
  const since = (entry: AgentPaneEntry) => (entry.since == null ? null : formatSince(entry.since, now));

  const sidebar = (
    <VStack
      gap={3}
      onFocusCapture={(e) => {
        const row = e.target.closest<HTMLElement>('[data-agent-row]');
        rowFocus.current = row ? { row, eye: !!e.target.closest('[data-agent-eye]') } : null;
      }}
      onBlurCapture={() => {
        rowFocus.current = null;
      }}
    >
      {/* A click outside the trigger's button (the chevron; anywhere in WebKit) leaves focus on the dialog. */}
      <VStack
        onClick={(e) => {
          if (e.currentTarget.contains(e.target as Node))
            e.currentTarget.querySelector<HTMLElement>('[role="combobox"]')?.focus();
        }}
      >
        <Selector
          label="Session"
          isLabelHidden
          size="sm"
          variant="secondary"
          width="100%"
          // Follows the trigger when a notification's row changes. The default overlay measures only on opening.
          placement="below"
          options={sessionOptions}
          renderOption={sessionLabel}
          renderValue={sessionLabel}
          value={sessionFilter ?? ALL_SESSIONS}
          onChange={(value) => {
            setSessionFilter(value === ALL_SESSIONS ? null : value);
            // After the selector returns focus to its trigger, which would take the grid's keys.
            requestAnimationFrame(() => dialogRef.current?.focus());
          }}
        />
      </VStack>
      <HStack gap={2} vAlign="center" hAlign="between">
        <Text type="supporting" hasTabularNumbers>
          {shown.length
            ? `${shown.length} of ${entries.length} shown`
            : `${entries.length} agent${entries.length === 1 ? '' : 's'}`}
        </Text>
        {entries.length > 0 && (
          <Button
            label={allShown ? 'Hide all' : 'Show all'}
            variant="ghost"
            size="sm"
            onClick={() => {
              setShown(allShown ? [] : entries.map((entry) => entry.paneId));
              dialogRef.current?.focus();
            }}
          />
        )}
      </HStack>
      {entries.length === 0 && (
        <Text type="supporting" color="secondary">
          No agents in this session. Press s for the next one.
        </Text>
      )}
      {groups.map(([group, members]) => (
        <List
          key={group}
          density="compact"
          data-agent-group={group}
          header={
            <HStack gap={2} vAlign="center">
              <StatusDot
                {...shapeDot(AGENT_SHAPE[group])}
                label={AGENT_GROUP_LABELS[group]}
                isPulsing={animations && group === 'blocked'}
                data-agent-state={group}
              />
              <Text type="label">{AGENT_GROUP_LABELS[group]}</Text>
              <Text type="supporting" color="secondary" hasTabularNumbers>
                {members.length}
              </Text>
            </HStack>
          }
        >
          {members.map((entry) => {
            const isShown = shownIds.has(entry.paneId);
            const i = number(entry);
            const agent = entry.agentStatus.agent ? AGENTS.get(entry.agentStatus.agent) : undefined;
            const detail = paneDetail(entry);
            const branch = entry.git?.branch;
            const time = since(entry);
            return (
              <ListItem
                key={entry.paneId}
                data-agent-row={entry.paneId}
                data-page-action="agent-go-to-pane"
                data-shown={isShown || undefined}
                isSelected={entry === selected}
                align="start"
                startContent={
                  <Icon
                    icon={agent?.logo ?? Bot}
                    size="sm"
                    color="primary"
                    label={agent?.name ?? entry.agentStatus.agent ?? 'Agent'}
                  />
                }
                label={
                  <Text maxLines={1}>
                    {entry.owner && `${entry.owner} · `}
                    {paneLabel(entry)}
                  </Text>
                }
                description={
                  <VStack gap={0.5}>
                    {entry.context && (
                      <Text type="supporting" maxLines={1}>
                        {entry.context}
                      </Text>
                    )}
                    {detail && (
                      <Text type="supporting" maxLines={2}>
                        {detail}
                      </Text>
                    )}
                    <Text type="supporting" color="secondary" maxLines={1} className="btm-mono">
                      {entry.sessionName} › {entry.windowName}.{entry.paneIndex}
                      {branch && branch !== entry.windowName && ` · ${branch}`}
                    </Text>
                  </VStack>
                }
                endContent={
                  <HStack gap={1} vAlign="center">
                    {time && (
                      <Text
                        type="supporting"
                        color="secondary"
                        hasTabularNumbers
                        aria-label={`${AGENT_GROUP_LABELS[group]} for ${time}`}
                      >
                        {time}
                      </Text>
                    )}
                    {i < 9 && <Kbd keys={String(i + 1)} />}
                    <ToggleButton
                      label={isShown ? 'Hide live pane' : 'Show live pane'}
                      tooltip={isShown ? 'Hide live pane (space)' : 'Show live pane (space)'}
                      icon={<EyeOff />}
                      pressedIcon={<Eye />}
                      isIconOnly
                      size="sm"
                      isPressed={isShown}
                      data-agent-eye
                      data-page-action="agent-show"
                      onPressedChange={(_, e) => {
                        e.stopPropagation();
                        setSelectedId(entry.paneId);
                        toggleShown(entry);
                        // A focused button would take Enter from the grid.
                        dialogRef.current?.focus();
                      }}
                    />
                  </HStack>
                }
                onClick={() => select(entry)}
              />
            );
          })}
        </List>
      ))}
    </VStack>
  );

  const tiles = (
    // Rows are `packed.lines`, ended by breaks rather than wrapped by width.
    <HStack
      ref={areaRef}
      data-agent-tiles
      onFocusCapture={(e) => {
        tileFocus.current = e.currentTarget.contains(e.target) ? e.target : null;
      }}
      onBlurCapture={() => {
        tileFocus.current = null;
      }}
      wrap="wrap"
      vAlign="center"
      isScrollable
      className={clsx(
        // Apart, unlike a window's panes: their agents may share no session or repository.
        'h-full min-h-0 min-w-0 flex-1 gap-x-3 p-3',
        shown.length ? 'content-start' : 'content-center justify-center',
        !tilesShown && !allSized && 'opacity-0',
      )}
    >
      {shown.length === 0 &&
        (entries.length ? (
          <EmptyState
            icon={<Icon icon={Eye} size="lg" color="secondary" />}
            title="No live agents shown"
            description="Use an agent's eye button, or select it and press Space, to watch it here."
          />
        ) : (
          <EmptyState
            icon={<Icon icon={Bot} size="lg" color="secondary" />}
            title="No agents in this session"
            description="Choose another session, or All sessions, in the session menu."
          />
        ))}
      {packed &&
        shown.flatMap((entry, i) => {
          const n = number(entry);
          const size = packed.sizes[i];
          const detail = paneDetail(entry);
          const status = forgeStatus(entry);
          const spent = usage(entry);
          const context = chatContext(entry);
          const time = since(entry);
          const width = packed.widths[i] ?? FALLBACK_SIZE.w;
          const compact = width < COMPACT_TILE_W;
          const brief = width < BADGE_TILE_W;
          const name = paneLabel(entry);
          const shortName = entry.paneTitle || entry.agentStatus.agent ? name : entry.sessionName;
          const actions: TileAction[] = [
            ...(entry.chat
              ? [
                  {
                    action: 'agent-chat',
                    label: 'Open chat',
                    key: 'i',
                    icon: MessagesSquare,
                    run: () => liveKeys.run('agent-chat', { selected: entry }),
                  },
                ]
              : []),
            {
              action: 'agent-reset',
              label: 'Reset agent state',
              key: 'r',
              icon: RotateCcw,
              run: () => {
                reset(entry);
                // A focused button would keep Tab inside the panel.
                dialogRef.current?.focus();
              },
            },
            {
              action: 'agent-show',
              label: 'Hide live pane',
              key: 'space',
              icon: EyeOff,
              run: () => {
                toggleShown(entry);
                dialogRef.current?.focus();
              },
            },
            {
              action: 'agent-kill',
              label: 'Kill agent session',
              key: 'x',
              icon: X,
              run: () => liveKeys.run('agent-kill', { selected: entry }),
            },
          ];
          // The row gap, as a line of its own (gap-x-3's height).
          const rowBreak = packed.lines.some((line, row) => row > 0 && line[0] === i) && (
            <VStack key={`break-${entry.paneId}`} aria-hidden className="h-3 basis-full" />
          );
          return [
            rowBreak,
            // An unsized tile keeps its mirror mounted, which reports the size.
            <VStack
              key={entry.paneId}
              data-agent-tile={entry.paneId}
              width={width}
              height={packed.heights[i] ?? FALLBACK_SIZE.h}
              className={size ? 'relative grow overflow-hidden rounded-lg' : 'pointer-events-none absolute opacity-0'}
              style={{ boxShadow: PANE_HAIRLINE, background: terminalBg }}
            >
              <SelectableCard
                label={[entry.owner, entry.sessionName, entry.windowName, name].filter(Boolean).join(' › ')}
                isSelected={entry === selected}
                onChange={() => select(entry)}
                variant="transparent"
                padding={0}
                height="100%"
                // Its focus outline goes inside, as the tile clips it.
                className="overflow-hidden rounded-[inherit] border-0 -outline-offset-2 shadow-none"
              >
                <VStack gap={0} className="h-full min-h-0">
                  <HStack gap={2} vAlign="center" className="mt-1 h-7 min-w-0 shrink-0 px-2">
                    {n < 9 && <Kbd keys={String(n + 1)} />}
                    <Text maxLines={1} className="min-w-0 flex-1" data-agent-title>
                      {brief ? (
                        (entry.owner ?? shortName)
                      ) : (
                        <>
                          {entry.owner && `${entry.owner} · `}
                          <Text color="secondary" className="btm-mono">
                            {entry.sessionName}
                          </Text>{' '}
                          <Text className="btm-mono">{entry.windowName}</Text> <Text color="secondary">{name}</Text>
                        </>
                      )}
                    </Text>
                    {!compact && (
                      <HStack gap={1} vAlign="center" className="shrink-0">
                        <AgentStatusBadge status={entry.agentStatus} />
                        {time && (
                          <Text type="supporting" color="secondary" hasTabularNumbers>
                            {time}
                          </Text>
                        )}
                        {actions.map((action) => (
                          <IconButton
                            key={action.action}
                            label={action.label}
                            tooltip={`${action.label} (${action.key})`}
                            icon={<action.icon />}
                            variant="ghost"
                            size="sm"
                            data-page-action={action.action}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              action.run();
                            }}
                          />
                        ))}
                      </HStack>
                    )}
                  </HStack>
                  {/* Compact, the state leads the detail row and the actions are a menu, so the title has the width. */}
                  <HStack
                    gap={brief ? 1 : 2}
                    vAlign="center"
                    className="mb-1 h-6 min-w-0 shrink-0 px-2"
                    data-agent-detail
                  >
                    {brief && (
                      <Text
                        type="supporting"
                        maxLines={1}
                        className="min-w-0 flex-1"
                        data-agent-state={entry.agentStatus.state}
                      >
                        {entry.agentStatus.state}
                      </Text>
                    )}
                    {compact && !brief && (
                      <HStack
                        gap={1}
                        vAlign="center"
                        className="min-w-0 shrink overflow-hidden"
                        data-agent-state={entry.agentStatus.state}
                      >
                        <AgentStatusBadge status={entry.agentStatus} className="min-w-0" />
                        {time && width >= AGE_TILE_W && (
                          <Text type="supporting" color="secondary" hasTabularNumbers className="shrink-0">
                            {time}
                          </Text>
                        )}
                      </HStack>
                    )}
                    {!brief && (
                      <Text type="supporting" color="secondary" maxLines={1} className="min-w-0 flex-1">
                        {detail}
                      </Text>
                    )}
                    {!compact &&
                      (status ? (
                        <ForgeBadge status={status} size="sm" />
                      ) : (
                        entry.git?.branch && (
                          <Text type="supporting" color="secondary" maxLines={1} className="btm-mono max-w-1/3 min-w-0">
                            {entry.git.branch}
                          </Text>
                        )
                      ))}
                    {!compact && context && <ChatContext context={context} supporting className="shrink-0" />}
                    {!compact && spent && (
                      <Text
                        type="supporting"
                        color="secondary"
                        hasTabularNumbers
                        className="shrink-0"
                        aria-label={`Reported usage in the last 24 hours: ${spent}`}
                      >
                        {spent}
                      </Text>
                    )}
                    {compact && (
                      <DropdownMenu
                        alignment="end"
                        hasChevron={false}
                        renderTrigger={(trigger) => (
                          <IconButton
                            {...trigger}
                            label="Agent actions"
                            tooltip="Agent actions"
                            icon={<Ellipsis />}
                            variant="ghost"
                            size="sm"
                            className="shrink-0"
                            data-page-actions
                            onClick={(e) => {
                              // The card would select instead.
                              e.preventDefault();
                              e.stopPropagation();
                              trigger.onClick?.(e);
                            }}
                          />
                        )}
                        items={actions.map((action) => ({
                          id: action.action,
                          label: action.label,
                          icon: action.icon,
                          variant: action.action === 'agent-kill' ? 'destructive' : 'default',
                          endContent: <Kbd keys={action.key} />,
                          onClick: () => {
                            action.run();
                            // After the menu returns focus to its trigger.
                            requestAnimationFrame(() => {
                              if (action.action !== 'agent-chat') dialogRef.current?.focus();
                            });
                          },
                        }))}
                      />
                    )}
                  </HStack>
                  <VStack
                    data-agent-mirror
                    className="relative min-h-0 w-full flex-1 overflow-hidden"
                    style={{ background: terminalBg }}
                  >
                    {/* Only while shown: a hidden mirror can't report its size, and closing clears expiries. */}
                    {open && view === 'live' && !naturals[entry.paneId] && (
                      <SizeDeadline paneId={entry.paneId} onExpire={sizeTimedOut} />
                    )}
                    {mirrorsReady && (
                      // Scaled to the tile, but never past the pane's own size.
                      <div
                        className="absolute inset-2"
                        style={{ maxWidth: naturals[entry.paneId]?.w, maxHeight: naturals[entry.paneId]?.h }}
                      >
                        <MirrorPane
                          tileOrder={tileOrder}
                          paneId={entry.paneId}
                          visible={open && view === 'live'}
                          onNaturalSize={(w, h) => reportSize(entry.paneId, w, h)}
                        />
                      </div>
                    )}
                  </VStack>
                </VStack>
              </SelectableCard>
              {/* As a pane's focus line, in place of the card's ring. */}
              {entry === selected && (
                <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-accent" />
              )}
            </VStack>,
          ];
        })}
    </HStack>
  );

  const hasSidebar = view === 'live' && allEntries.length > 0;
  const pageHints = view === 'live' ? liveKeys.hints : (pageKeys?.hints ?? []);
  // Tab goes to the next page unless the page's sections take it.
  pageTakesTab.current = pageHints.some((h) => h.keys.includes('tab'));
  const hints = pageTakesTab.current ? pageHints : [TAB_HINT, ...pageHints];
  // While a surface has focus, the hidden hints stay as they were, so the footer keeps its height and the
  // terminal its size: the page's hints may change as focus moves in (the task detail's go).
  const lastHints = useRef(hints);
  if (!inSurface) lastHints.current = hints;
  const footerHints = inSurface ? lastHints.current : hints;

  const pageActions = (
    <>
      {/* Compact headers leave the layout switch in the page. */}
      {isTasksPage(view) && !isNarrow && !toolbarInPage && (
        <TasksLayoutSwitch
          layout={tasksLayout}
          onChange={(layout) => {
            changeTasksLayout(layout);
            // A focused control in the header would take the view's keys.
            focusDialog();
          }}
        />
      )}
      {isTasksPage(view) && <NewButton kind="task" iconOnly={isNarrow || barCompact} onClick={create} />}
      {view === 'epics' && <NewButton kind="epic" iconOnly={isNarrow || barCompact} onClick={create} />}
      {view === 'workspaces' && <NewButton kind="workspace" iconOnly={isNarrow || barCompact} onClick={create} />}
      {view === 'sessions' && <NewSessionButton iconOnly={isNarrow || barCompact} />}
    </>
  );

  return (
    <Card
      ref={dialogRef}
      tabIndex={-1}
      padding={0}
      // Hidden, it stays mounted, so its live panes and state are kept. Flush like a pane, on the rail's glass.
      className={`btm-toolbar-glass absolute inset-0 overflow-hidden rounded-none border-0 outline-none ${open ? '' : 'hidden'}`}
      role="region"
      aria-label="Pages"
      // Set only while shown.
      data-pages-view={open ? view : undefined}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        // MirrorPane's Terminal.open() focuses its textarea; keep keys on the view.
        if ((e.target as Element).closest('[data-agent-mirror]')) dialogRef.current?.focus();
        setInSurface(!!(e.target as Element).closest(SURFACES));
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setInSurface(false);
      }}
    >
      {liveKeys.confirm}
      {open && !navDrawer && <LocationActions>{pageActions}</LocationActions>}
      <PageKeysContext.Provider value={pageHost}>
        <AgentBroadcastDialog
          isOpen={open && broadcasting}
          targets={broadcastTargets}
          scope={sessionFilter}
          onClose={closeBroadcast}
        />
        <Layout
          header={
            // Wider screens show the title and actions in the location bar.
            navDrawer ? (
              <LayoutHeader padding={3} hasDivider>
                <HStack gap={3} vAlign="center">
                  <IconButton
                    ref={menuRef}
                    label="Menu"
                    tooltip="Menu"
                    icon={<Menu />}
                    variant="ghost"
                    size="sm"
                    onClick={() => useStore.getState().setMobileNavOpen(true)}
                  />
                  <Heading level={4} accessibilityLevel={2} className="shrink-0" data-page-title>
                    {PAGE_TITLES[view]}
                  </Heading>
                  <ReconnectingIndicator />
                  <HStack gap={2} vAlign="center" hAlign="end" className="min-w-0 flex-1">
                    {pageActions}
                  </HStack>
                </HStack>
              </LayoutHeader>
            ) : undefined
          }
          start={
            hasSidebar && !isNarrow ? (
              <LayoutPanel
                ref={list.viewportRef}
                data-agent-list
                width={SIDEBAR_WIDTH}
                padding={0}
                hasDivider
                label="Agent list"
              >
                <div className="p-4">{sidebar}</div>
              </LayoutPanel>
            ) : undefined
          }
          content={
            <LayoutContent padding={view === 'usage' ? 4 : 0}>
              <VStack
                id="page-live"
                data-tab-panel
                role="region"
                aria-label="Live agents"
                gap={0}
                className={view === 'live' ? 'h-full min-h-0' : 'hidden'}
              >
                {allEntries.length === 0 ? (
                  <VStack hAlign="center" vAlign="center" className="h-full">
                    <EmptyState
                      icon={<Icon icon={Bot} size="lg" color="secondary" />}
                      title="No agents detected"
                      description={`Start ${AGENT_CLIS.map(({ label }, i) => (i === AGENT_CLIS.length - 1 ? `or ${label}` : label)).join(', ')} in a pane.`}
                    />
                  </VStack>
                ) : (
                  <>
                    {/* Narrow screens stack the list above the tiles; without tiles, it takes the height. */}
                    {isNarrow && (
                      <VStack
                        ref={list.viewportRef}
                        data-agent-list
                        className={
                          shown.length
                            ? 'max-h-1/3 shrink-0 overflow-auto border-b border-border p-4'
                            : 'min-h-0 flex-1 overflow-auto p-4'
                        }
                      >
                        {sidebar}
                      </VStack>
                    )}
                    {(shown.length > 0 || !isNarrow) && tiles}
                  </>
                )}
              </VStack>
              {view === 'epics' && open && (
                <VStack id="page-epics" data-tab-panel role="region" aria-label="Epics" className="h-full">
                  <EpicsView
                    key={visit.generation}
                    send={send}
                    request={request}
                    onGoToPane={goToPane}
                    selectedId={epicId}
                    onSelect={selectEpic}
                    onNew={create}
                  />
                </VStack>
              )}
              {isTasksPage(view) && open && (
                <VStack id="page-tasks" data-tab-panel role="region" aria-label={PAGE_TITLES[view]} className="h-full">
                  <TasksView
                    key={visit.generation}
                    send={send}
                    request={request}
                    onGoToPane={goToPane}
                    selectedId={taskId}
                    onSelect={selectTask}
                    layout={tasksLayout}
                    onLayoutChange={changeTasksLayout}
                    onNew={create}
                    filter={taskQuery.text}
                    onFilterChange={setTaskFilter}
                    linkFolds={linkFolds}
                    onLinkFoldsChange={(folds) =>
                      setTaskQuery((query) => ({ ...query, link: query.link && { ...query.link, folds } }))
                    }
                    needsYou={view === 'needs-you'}
                  />
                </VStack>
              )}
              {view === 'workspaces' && open && (
                <VStack id="page-workspaces" data-tab-panel role="region" aria-label="Workspaces" className="h-full">
                  <WorkspacesView
                    key={visit.generation}
                    send={send}
                    request={request}
                    onGoToPane={goToPane}
                    selectedId={workspaceId}
                    onSelect={selectWorkspace}
                    onNew={create}
                  />
                </VStack>
              )}
              {view === 'sessions' && open && (
                <VStack id="page-sessions" data-tab-panel role="region" aria-label="Sessions" className="h-full">
                  <SessionsView send={send} selectedName={sessionName} />
                </VStack>
              )}
              {view === 'usage' && open && (
                <VStack id="page-usage" data-tab-panel role="region" aria-label="Usage" className="relative h-full">
                  <AgentUsageView />
                </VStack>
              )}
            </LayoutContent>
          }
          footer={
            <LayoutFooter
              hasDivider
              padding={2}
              // Clear the home indicator; none above the keyboard. Its inner element pads too.
              style={{ paddingBottom: 'var(--btm-safe-bottom, env(safe-area-inset-bottom, 0px))' }}
            >
              {/* Hints wrap in tight rows; with the nav a drawer (phones, narrow screens), one row scrolls, its scrollbar thin for mice. */}
              <HStack
                gap={4}
                wrap={navDrawer ? 'nowrap' : 'wrap'}
                className={clsx(
                  navDrawer ? 'overflow-x-auto overscroll-x-contain [scrollbar-width:thin]' : 'gap-y-1',
                  // A task's terminal or chat, or the page's editor, takes every key but the prefix: no page key
                  // works there. Hidden, not removed, so the footer keeps its height and the terminal its size.
                  inSurface && 'invisible',
                )}
                aria-hidden={inSurface || undefined}
                inert={inSurface || undefined}
                data-page-hints
                data-page-hints-hidden={inSurface || undefined}
              >
                {footerHints.map((h) => (
                  <KeyHint key={h.action} keys={h.keys} label={h.label} onPress={pressHint} />
                ))}
              </HStack>
            </LayoutFooter>
          }
        />
      </PageKeysContext.Provider>
      {/* After the page, whose controls come first in the document. */}
      <NewDialog
        opened={creating}
        onClose={closeCreate}
        request={request}
        onTaskCreated={taskCreated}
        onEpicCreated={(id) => navigate(epicPath(id))}
        onWorkspaceCreated={(id) => navigate(workspacePath(id))}
      />
    </Card>
  );
}

/** A page's primary New button, opening the New dialog on its kind; narrow screens show its icon. */
function NewButton({
  kind,
  iconOnly,
  onClick,
}: {
  kind: NewKind;
  iconOnly: boolean;
  onClick: (request: NewRequest) => void;
}) {
  const label = NEW_LABELS[kind];
  return (
    <Button
      label={label}
      isIconOnly={iconOnly}
      tooltip={iconOnly ? label : undefined}
      icon={<Plus />}
      variant="primary"
      size="sm"
      onClick={() => onClick({ kind })}
    />
  );
}

/** The Sessions page's primary button: the new-session prompt. */
function NewSessionButton({ iconOnly }: { iconOnly: boolean }) {
  const label = 'New session';
  return (
    <Button
      label={label}
      isIconOnly={iconOnly}
      tooltip={iconOnly ? label : undefined}
      icon={<Plus />}
      variant="primary"
      size="sm"
      onClick={newSession}
    />
  );
}

interface LiveCtx {
  open: boolean;
  entries: AgentPaneEntry[];
  selected: AgentPaneEntry | undefined;
}

const hint = (action: string, keys: string[], label: string): PageHint => ({ action, keys, label });

const TAB_HINT = hint('next-page', ['tab'], 'next page');
/** Where keys go to a task's terminal or chat, or the page's editor, rather than the view. */
const SURFACES = '[data-task-agent], [data-page-editor]';
