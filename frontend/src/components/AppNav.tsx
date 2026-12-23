import { Fragment, useLayoutEffect, useMemo, useRef, type MouseEvent, type Ref } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SideNavItem, SideNavSection, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Icon } from '@astryxdesign/core/Icon';
import { Badge } from '@astryxdesign/core/Badge';
import { Text, useTruncation } from '@astryxdesign/core/Text';
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  type DropdownMenuItemProps,
} from '@astryxdesign/core/DropdownMenu';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import {
  ChartColumn,
  Check,
  CircleAlert,
  Command,
  FolderGit2,
  History,
  Layers,
  ListTodo,
  MonitorPlay,
  Search,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { useStore } from '../state/store';
import { needsYouItems } from '../lib/needsYou';
import { taskCounts } from '../lib/tasks';
import {
  currentPlaces,
  navPlaces,
  recentPlaces,
  recentRows,
  recentWindowName,
  useRecentItems,
  type RecentRow,
} from '../lib/recent';
import { ladderOf, samePlace } from '../lib/ladder';
import { openPlace } from '../lib/openPlace';
import { PAGES, PAGE_TITLES, lastWindowPath, pageNavPath, type PageRoute, type PageName } from '../lib/views';
import { RouterLink } from './RouterLink';
import { BadgedIcon } from './BadgedIcon';

const PAGE_ICONS: Record<PageName, LucideIcon> = {
  'needs-you': CircleAlert,
  epics: Layers,
  tasks: ListTodo,
  workspaces: FolderGit2,
  live: MonitorPlay,
  usage: ChartColumn,
};

/** Each page's count: what it lists that is still open; Usage has none. */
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
  const { isCollapsed: rail } = useSideNavCollapse();
  const size = compact ? 'sm' : 'md';
  const counts = usePageCounts();
  const tasks = useStore((s) => s.tasks);
  const { started, summary } = useMemo(() => taskCounts(tasks), [tasks]);
  const tasksRef = useRef<HTMLElement>(null);
  const tab = route?.page;
  const sessions = useStore((s) => s.allSessions);
  const { pathname } = useLocation();
  return (
    <>
      <VStack gap={1.5} className="shrink-0">
        <SideNavSection title="Dialogs" isHeaderHidden className="py-0!">
          <SideNavItem size={size} label="Go to" icon={Search} onClick={onGoTo} />
          <SideNavItem size={size} label="Commands" icon={Command} onClick={onCommands} />
        </SideNavSection>
        <SideNavSection title="Pages" isHeaderHidden className="py-0!">
          {PAGES.map((page) => {
            const title = PAGE_TITLES[page];
            const warning = page === 'needs-you';
            const isTasks = page === 'tasks';
            const count = isTasks ? started : counts[page];
            // The rail clips endContent, so Needs you's count rides on the icon.
            const icon = (
              <BadgedIcon
                icon={<Icon icon={PAGE_ICONS[page]} size="sm" color={warning && count ? 'warning' : 'secondary'} />}
                count={rail && warning ? (count ?? 0) : 0}
                data-page-count={page}
              />
            );
            const details = isTasks ? summary : count?.toString();
            return (
              <Fragment key={page}>
                <SideNavItem
                  size={size}
                  ref={isTasks ? tasksRef : undefined}
                  // The rail's tooltip shows the label, so it carries the count.
                  label={rail && details ? `${title} · ${details}` : title}
                  aria-label={details ? `${title}, ${details}` : undefined}
                  data-nav-page={page}
                  icon={icon}
                  endContent={
                    rail || count === undefined || (isTasks && count === 0) ? undefined : warning ? (
                      count > 0 ? (
                        <Badge variant="warning" label={count} data-page-count={page} />
                      ) : undefined
                    ) : (
                      <Text type="supporting" color="secondary" hasTabularNumbers data-page-count={page}>
                        {count}
                      </Text>
                    )
                  }
                  href={pageNavPath(page)}
                  as={RouterLink}
                  isSelected={tab === page}
                  onClick={closeSurfaces}
                />
                {/* On the row, since the number hides at zero. The rail has its own tooltip. */}
                {isTasks && !rail && (
                  <Tooltip anchorRef={tasksRef} content={summary} touchTrigger="none" placement="end" />
                )}
              </Fragment>
            );
          })}
        </SideNavSection>
        <SideNavSection title={rail ? 'Sessions and Recent' : 'Sessions'} isHeaderHidden className="py-0!">
          <SideNavItem
            size={size}
            label={rail ? `Sessions · ${sessions.length}` : 'Sessions'}
            aria-label={`Sessions, ${sessions.length}`}
            data-nav-page="sessions"
            icon={Terminal}
            endContent={
              rail ? undefined : (
                <Text type="supporting" color="secondary" hasTabularNumbers data-page-count="sessions">
                  {sessions.length}
                </Text>
              )
            }
            as={RouterLink}
            href={route ? lastWindowPath(sessions) : pathname}
            isSelected={!route}
            onClick={(event: MouseEvent) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
              if (!route) event.preventDefault();
              closeSurfaces();
            }}
          />
          {rail && <RecentSection rail closeSurfaces={closeSurfaces} />}
        </SideNavSection>
      </VStack>
      {!rail && <RecentSection rail={false} closeSurfaces={closeSurfaces} />}
    </>
  );
}

/** Give the pane number its own space outside the truncating window name. */
function WindowLabel({ row, nameRef, inline }: { row: RecentRow; nameRef?: Ref<HTMLSpanElement>; inline?: boolean }) {
  const name = recentWindowName(row);
  const prefix = row.sharedPrefix ?? name;
  const label = (
    <span className={`btm-mono flex min-w-0 text-primary ${inline ? 'max-w-[65%] shrink-0' : ''}`} data-recent-tag>
      <span className="flex min-w-0">
        <span ref={nameRef} className="truncate">
          {prefix}
        </span>
        {row.sharedPrefix && (
          <span className="max-w-[calc(100%-5ch)] shrink-0 truncate" data-recent-distinct>
            {name.slice(prefix.length)}
          </span>
        )}
      </span>
      {row.place.kind === 'pane' && (
        <span className="shrink-0" data-recent-pane>
          {row.title.slice(name.length)}
        </span>
      )}
    </span>
  );
  return inline ? (
    <Tooltip content={row.title} placement="end" hasHoverIndication={false}>
      {label}
    </Tooltip>
  ) : (
    label
  );
}

function WindowMenuItem({ row, ...props }: { row: RecentRow } & Omit<DropdownMenuItemProps, 'label'>) {
  const name = useTruncation({ maxLines: 1 });
  const context = useTruncation({ maxLines: 1 });
  return (
    <Tooltip
      content={`${row.title} — ${row.context}`}
      placement="end"
      isEnabled={name.isTruncated || context.isTruncated}
      touchTrigger="none"
      hasHoverIndication={false}
    >
      <DropdownMenuItem
        {...props}
        label={<WindowLabel row={row} nameRef={name.ref} />}
        description={
          <span ref={context.ref} className="btm-mono block truncate">
            {row.context}
          </span>
        }
      />
    </Tooltip>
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
    const nav = navPlaces(recentPlaces(items, ladder, workspaces), currentPlaces(ladder, pathname, allSessions));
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
  const column = Math.min(9, Math.max(4, ...rows.map((row) => row.label?.length ?? 0)));
  const links = rows.map((row) => {
    const current = !!selected && samePlace(selected, row.place);
    const link = {
      'aria-label': row.name,
      'data-recent-item': row.key,
      href: row.route,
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
      'aria-current': current ? ('page' as const) : undefined,
      endContent: current && <Icon icon={Check} size="sm" />,
    };
    if (rail && row.context) return <WindowMenuItem key={row.key} row={row} {...menuItem} />;
    const tag = row.context ? (
      <WindowLabel row={row} inline />
    ) : (
      <Text
        type="supporting"
        color="secondary"
        maxLines={1}
        className="btm-mono shrink-0"
        style={{ width: `${column}ch` }}
        data-recent-column
      >
        {row.label ?? <Icon icon={Terminal} size="sm" color="secondary" />}
      </Text>
    );
    const session = row.place.kind === 'session' && (
      <Text type="supporting" color="secondary" className="btm-sans shrink-0">
        session
      </Text>
    );
    if (rail) {
      return (
        <DropdownMenuItem
          key={row.key}
          {...menuItem}
          label={
            <HStack gap={2} vAlign="center" className="min-w-0">
              {tag}
              <Text type="inherit" maxLines={1} className={row.mono ? 'btm-mono' : undefined}>
                {row.title}
              </Text>
              {session}
            </HStack>
          }
        />
      );
    }
    return (
      <SideNavItem
        key={row.key}
        {...link}
        as={RouterLink}
        isSelected={current}
        icon={tag}
        label={row.context ?? row.title}
        className={row.context ? 'btm-mono text-secondary' : row.mono ? 'btm-mono' : undefined}
        endContent={session}
      />
    );
  });
  if (!rail) return <SideNavSection title="Recent">{links}</SideNavSection>;
  return (
    <DropdownMenu
      placement="end"
      alignment="center"
      onFocus={(event) => {
        const index = rows.findIndex((row) => row.key === event.target.dataset.recentItem);
        menuFocus.current = index < 0 ? null : { menu: event.currentTarget, item: event.target, index };
      }}
      onOpenChange={(open) => {
        if (!open) menuFocus.current = null;
      }}
      menuWidth={320}
      menuMaxHeight={480}
      className="w-80"
      renderTrigger={(props) => (
        <IconButton
          {...props}
          variant="ghost"
          label="Recent"
          tooltip={props['aria-expanded'] ? undefined : 'Recent'}
          icon={<History />}
          data-nav-recent
        />
      )}
    >
      <DropdownMenuGroup title="Recent">{links}</DropdownMenuGroup>
    </DropdownMenu>
  );
}
