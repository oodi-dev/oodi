import { useLayoutEffect, useMemo, useRef, type CSSProperties, type MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  ChartColumn,
  Check,
  CircleAlert,
  Command,
  FolderGit2,
  Grid2X2,
  History,
  Layers,
  ListTodo,
  MonitorPlay,
  Search,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { useMemoryPressure } from '../hooks/useSysStats';
import { useStore } from '../state/store';
import { needsYouItems } from '../lib/needsYou';
import { taskCounts } from '../lib/tasks';
import { currentPlace, navPlaces, recentPlaces, recentRows, useRecentItems } from '../lib/recent';
import { ladderOf, samePlace } from '../lib/ladder';
import { openPlace } from '../lib/openPlace';
import { viewBinds } from '../lib/viewKeys';
import {
  lastPagePath,
  parsePagePath,
  PAGES,
  PAGE_TITLES,
  lastWindowPath,
  pageNavPath,
  type PageRoute,
  type PageName,
} from '../lib/views';
import { Badge, CornerCount, CornerSign } from '../ui/Badge';
import { IconButton } from '../ui/Button';
import { Menu, MenuGroup, MenuItem } from '../ui/Menu';
import { NavDivider, NavItem, NavSection, useRail } from '../ui/SideNav';
import { Text } from '../ui/Text';
import { Tooltip } from '../ui/Tooltip';
import { RecentWindowLabel } from './RecentWindowLabel';

const PAGE_ICONS: Record<Exclude<PageName, 'recent-windows'>, LucideIcon> = {
  'needs-you': CircleAlert,
  epics: Layers,
  tasks: ListTodo,
  workspaces: FolderGit2,
  live: MonitorPlay,
  usage: ChartColumn,
  resources: Activity,
};

/** Each page's count: what it lists that is still open; Usage, Resources, and Recent windows have none. */
function usePageCounts(): Partial<Record<PageName, number>> {
  const needsYou = useStore((s) => needsYouItems(s.tasks, s.allSessions).count);
  const epics = useStore((s) => s.epics.filter((epic) => epic.state !== 'closed').length);
  const workspaces = useStore((s) => s.workspaces.filter((ws) => ws.phase === 'active').length);
  const live = useStore((s) => {
    let count = 0;
    for (const session of s.allSessions)
      for (const win of session.windows) for (const pane of win.panes) if (s.agentPanes.has(pane.id)) count++;
    return count;
  });
  return { 'needs-you': needsYou, epics, workspaces, live };
}

/** Dialogs, pages, the last window, and recent places. */
export function AppNav({
  route,
  compact,
  closeSurfaces,
  onGoTo,
  onCommands,
}: {
  route: PageRoute | null;
  compact: boolean;
  closeSurfaces: () => void;
  onGoTo: () => void;
  onCommands: () => void;
}) {
  // The rail, not the saved setting: the mobile drawer is expanded either way.
  const rail = useRail();
  const size = compact ? 'sm' : 'md';
  const counts = usePageCounts();
  const pressure = useMemoryPressure();
  const tasks = useStore((s) => s.tasks);
  const { started, summary } = useMemo(() => taskCounts(tasks), [tasks]);
  const tab = route?.page;
  const armed = useStore((s) => s.prefixActive) && !rail;
  const config = useStore((s) => s.config);
  const binds = armed ? viewBinds(config, route ? 'pages' : 'windows') : [];
  const keyFor = (action: string) => binds.find((bind) => bind.action === action)?.key;
  const returnPage = armed && !route ? parsePagePath(lastPagePath())?.page : undefined;
  const toggle = keyFor('toggle-page');
  const sessions = useStore((s) => s.allSessions);
  const { pathname } = useLocation();
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5">
        <NavSection title="Dialogs">
          <NavItem size={size} label="Go to" armedKey={keyFor('go-to')} icon={<Search />} onClick={onGoTo} />
          <NavItem
            size={size}
            label="Commands"
            armedKey={keyFor('command-palette')}
            icon={<Command />}
            onClick={onCommands}
          />
        </NavSection>
        <NavDivider className="my-0.5" />
        <NavSection title="Pages">
          {PAGES.map((page) => {
            if (page === 'recent-windows') return null;
            const Icon = PAGE_ICONS[page];
            const warning = page === 'needs-you';
            const isTasks = page === 'tasks';
            const count = isTasks ? started : counts[page];
            const alert =
              page === 'resources' && pressure ? (pressure === 'critical' ? 'error' : 'warning') : undefined;
            const status = isTasks ? summary : alert && `Memory pressure: ${pressure}`;
            return (
              <NavItem
                size={size}
                key={page}
                label={PAGE_TITLES[page]}
                armedKey={keyFor(`page-${page}`) ?? (returnPage === page ? toggle : undefined)}
                details={isTasks || alert ? status : count?.toString()}
                // On the whole row, since the number hides at zero.
                tooltip={status}
                data-nav-page={page}
                icon={
                  // The rail has no room for a count at the end.
                  <CornerCount count={rail && warning ? (count ?? 0) : 0} data-page-count={page}>
                    <Text variant="inherit" color={alert ?? (warning && count ? 'warning' : 'inherit')}>
                      <Icon />
                      {alert && <CornerSign alert={alert} />}
                    </Text>
                  </CornerCount>
                }
                meta={
                  !count && (warning || isTasks || count === undefined) ? undefined : warning ? (
                    <Badge variant="warning" hanging icon={null} data-page-count={page}>
                      {count}
                    </Badge>
                  ) : (
                    <Text variant="supporting" tabular data-page-count={page}>
                      {count}
                    </Text>
                  )
                }
                to={pageNavPath(page)}
                selected={tab === page}
                onClick={closeSurfaces}
              />
            );
          })}
        </NavSection>
        <NavDivider className="my-0.5" />
        <NavSection title={rail ? 'Sessions and Recent' : 'Sessions'}>
          <NavItem
            size={size}
            label="Sessions"
            armedKey={route ? (keyFor('page-sessions') ?? keyFor('return-to-window') ?? toggle) : undefined}
            details={String(sessions.length)}
            data-nav-page="sessions"
            icon={<Terminal />}
            meta={
              <Text variant="supporting" tabular data-page-count="sessions">
                {sessions.length}
              </Text>
            }
            to={route ? lastWindowPath(sessions) : pathname}
            selected={!route}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
              if (!route) event.preventDefault();
              closeSurfaces();
            }}
          />
          <NavItem
            size={size}
            label={PAGE_TITLES['recent-windows']}
            armedKey={keyFor('recent-windows')}
            data-nav-page="recent-windows"
            icon={<Grid2X2 />}
            to={pageNavPath('recent-windows')}
            selected={tab === 'recent-windows'}
            onClick={closeSurfaces}
          />
          {rail && <RecentSection rail closeSurfaces={closeSurfaces} />}
        </NavSection>
      </div>
      {!rail && <RecentSection rail={false} closeSurfaces={closeSurfaces} />}
    </>
  );
}

/** The inline list and rail menu share the same places, with the current one selected. */
function RecentSection({ rail, closeSurfaces }: { rail: boolean; closeSurfaces: () => void }) {
  const items = useRecentItems();
  const epics = useStore((s) => s.epics);
  const tasks = useStore((s) => s.tasks);
  const workspaces = useStore((s) => s.workspaces);
  const allSessions = useStore((s) => s.allSessions);
  const agentPanes = useStore((s) => s.agentPanes);
  const memberNames = useStore((s) => s.memberNames);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const ladder = ladderOf({ epics, tasks, workspaces, allSessions, agentPanes });
  const { rows, selected } = useMemo(() => {
    const nav = navPlaces(recentPlaces(items, ladder, workspaces), currentPlace(ladder, pathname, allSessions));
    const data = { epics, tasks, workspaces, sessions: allSessions, agentPanes, memberNames };
    return { rows: recentRows(nav.places, ladder, data), selected: nav.selected };
  }, [items, ladder, pathname, epics, tasks, workspaces, allSessions, agentPanes, memberNames]);
  // Removing a focused place can strand the keyboard on the document body.
  const menuFocus = useRef<{ menu: HTMLElement; item: HTMLElement; index: number } | null>(null);
  useLayoutEffect(() => {
    const focus = menuFocus.current;
    if (!focus || document.activeElement !== document.body || !focus.menu.checkVisibility()) return;
    const items = focus.menu.querySelectorAll<HTMLElement>('[data-recent-item]');
    const next = focus.item.isConnected ? focus.item : items[Math.min(focus.index, items.length - 1)];
    next?.focus();
  }, [rows]);
  if (rows.length === 0) return null;
  // Align the short IDs independently of window names.
  const column = { '--column': `${Math.min(9, Math.max(4, ...rows.map((row) => row.label?.length ?? 0)))}ch` };
  const links = rows.map((row) => {
    const current = !!selected && samePlace(selected, row.place);
    const link = {
      'data-recent-item': row.key,
      to: row.route,
      onClick: (e: MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        closeSurfaces();
        e.preventDefault();
        const send = useStore.getState().controlSendFn;
        if (send) openPlace(ladder, row, send, navigate);
        else navigate(row.route);
      },
    };
    const menuItem = {
      ...link,
      'aria-label': row.name,
      'aria-current': current ? ('page' as const) : undefined,
      meta: current && <Check />,
    };
    if (row.session !== null) {
      return (
        <RecentWindowLabel key={row.key} session={row.session} title={row.title} sharedPrefix={row.sharedPrefix}>
          {(label, tooltip) =>
            rail ? (
              <Tooltip content={tooltip} isLabel side="right">
                <MenuItem {...menuItem}>{label}</MenuItem>
              </Tooltip>
            ) : (
              <NavItem {...link} label={row.name} tooltip={tooltip} selected={current}>
                {label}
              </NavItem>
            )
          }
        </RecentWindowLabel>
      );
    }
    const content = (
      <span className="flex min-w-0 flex-1 items-center gap-2" style={column as CSSProperties}>
        <Text variant="supporting" mono lines={1} className="w-(--column) shrink-0" data-recent-column>
          {row.label}
        </Text>
        <Text variant="inherit" mono={row.mono} lines={1} className="flex-1">
          {row.title}
        </Text>
      </span>
    );
    return rail ? (
      <MenuItem key={row.key} {...menuItem}>
        {content}
      </MenuItem>
    ) : (
      <NavItem key={row.key} {...link} label={row.name} selected={current}>
        {content}
      </NavItem>
    );
  });
  if (!rail)
    return (
      <>
        <NavDivider className="mt-2 mb-1" />
        <NavSection title="Recent" shown>
          {links}
        </NavSection>
      </>
    );
  return (
    // Which place has the focus, in case it goes.
    <div
      className="contents"
      onFocus={(event) => {
        const menu = event.target.closest<HTMLElement>('[role="menu"]');
        const index = rows.findIndex((row) => row.key === event.target.dataset.recentItem);
        menuFocus.current = index < 0 || !menu ? null : { menu, item: event.target, index };
      }}
    >
      <Menu
        label="Recent"
        side="right"
        align="center"
        onOpenChange={(open) => {
          if (!open) menuFocus.current = null;
        }}
        className="max-h-[min(--spacing(120),var(--available-height))] w-80"
        trigger={
          <IconButton
            label="Recent"
            icon={<History />}
            tooltipProps={{ side: 'right' }}
            className="pointer-coarse:my-1.5"
            data-nav-recent
          />
        }
      >
        <MenuGroup label="Recent">{links}</MenuGroup>
      </Menu>
    </div>
  );
}
