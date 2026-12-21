import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SideNavItem, SideNavSection, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { Icon } from '@astryxdesign/core/Icon';
import { Badge } from '@astryxdesign/core/Badge';
import { Text } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import {
  ChartColumn,
  CircleAlert,
  Command,
  FolderGit2,
  Layers,
  ListTodo,
  MonitorPlay,
  Search,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { useStore } from '../state/store';
import { needsYouCount } from '../lib/tasks';
import { unfinished } from '../lib/epics';
import { currentPlaces, navPlaces, recentPlaces, recentRows, useRecentItems, type RecentRow } from '../lib/recent';
import { ladderOf, samePlace } from '../lib/ladder';
import { openPlace } from '../lib/openPlace';
import { AGENTS_PAGE_TITLES, agentsPagePath, type AgentsRoute, type AgentsTab } from '../lib/views';
import { RouterLink } from './RouterLink';
import { BadgedIcon } from './BadgedIcon';
import { TaskDots, useTaskDots } from './TaskDots';

const PAGE_ICONS: Record<AgentsTab, LucideIcon> = {
  'needs-you': CircleAlert,
  epics: Layers,
  tasks: ListTodo,
  workspaces: FolderGit2,
  sessions: Terminal,
  live: MonitorPlay,
  usage: ChartColumn,
};

/** Each page's count: what it lists that is still open; Usage has none. Needs you counts tasks, as it lists. */
function usePageCounts(): Partial<Record<AgentsTab, number>> {
  const needsYou = useStore((s) => needsYouCount(s.tasks));
  const epics = useStore((s) => s.epics.filter((epic) => epic.state !== 'closed').length);
  const tasks = useStore((s) => s.tasks.filter(unfinished).length);
  const workspaces = useStore((s) => s.workspaces.filter((ws) => ws.phase === 'active').length);
  const sessions = useStore((s) => s.allSessions.length);
  const live = useStore((s) => {
    let count = 0;
    for (const session of s.allSessions)
      for (const win of session.windows) for (const pane of win.panes) if (s.agentPanes.has(pane.id)) count++;
    return count;
  });
  return { 'needs-you': needsYou, epics, tasks, workspaces, sessions, live };
}

/**
 * The side nav's list: Go to, each page with its count, Commands, and the places
 * this browser visited last. The selected page follows the route; a
 * window selects no page.
 */
export function AgentsNav({
  route,
  closeSurfaces,
  onGoTo,
  onCommands,
}: {
  route: AgentsRoute | null;
  closeSurfaces: () => void;
  onGoTo: () => void;
  onCommands: () => void;
}) {
  // The rail, not the saved setting: the mobile drawer is expanded either way.
  const { isCollapsed: rail } = useSideNavCollapse();
  const counts = usePageCounts();
  const { dots, summary } = useTaskDots();
  const tab = route?.tab;
  return (
    <>
      <SideNavSection title="Go to" isHeaderHidden>
        <SideNavItem label="Go to" icon={Search} onClick={onGoTo} />
        {(Object.keys(AGENTS_PAGE_TITLES) as AgentsTab[]).map((page) => {
          const title = AGENTS_PAGE_TITLES[page];
          const count = counts[page];
          const warning = page === 'needs-you';
          // Tasks carries a dot per started task, and their summary.
          const taskDots = page === 'tasks' && dots.length > 0;
          // The rail clips endContent, so Needs you's count rides on the icon.
          const icon = (
            <BadgedIcon
              icon={<Icon icon={PAGE_ICONS[page]} size="sm" color={warning && count ? 'warning' : 'secondary'} />}
              count={rail && warning ? (count ?? 0) : 0}
              data-page-count={page}
            />
          );
          const details = [count, taskDots ? summary : ''].filter((detail) => detail !== undefined && detail !== '');
          return (
            <SideNavItem
              key={page}
              // The rail's tooltip shows the label, so it carries the count.
              label={rail && details.length ? [title, ...details].join(' · ') : title}
              aria-label={details.length ? `${title}, ${details.join('; ')}` : undefined}
              data-agents-page={page}
              // Rows of dots grow the item rather than overflow it. On the rail, the icon
              // keeps its place, so the dots stay clear of the item above.
              className={taskDots ? `h-auto min-h-(--size-element-md) ${rail ? 'pt-2 pb-1' : 'py-1'}` : undefined}
              icon={
                rail && taskDots ? (
                  <VStack hAlign="center" gap={0.5} className="shrink-0">
                    {icon}
                    <TaskDots dots={dots} />
                  </VStack>
                ) : (
                  icon
                )
              }
              endContent={
                rail || count === undefined ? undefined : warning ? (
                  count > 0 ? (
                    <Badge variant="warning" label={count} data-page-count={page} />
                  ) : undefined
                ) : (
                  <HStack gap={2} vAlign="center">
                    {taskDots && <TaskDots dots={dots} />}
                    <Text type="supporting" color="secondary" hasTabularNumbers data-page-count={page}>
                      {count}
                    </Text>
                  </HStack>
                )
              }
              href={agentsPagePath(page)}
              as={RouterLink}
              isSelected={tab === page}
              onClick={closeSurfaces}
            />
          );
        })}
        <SideNavItem label="Commands" icon={Command} onClick={onCommands} />
      </SideNavSection>
      <RecentSection rail={rail} closeSurfaces={closeSurfaces} />
    </>
  );
}

/** The label column's width in `ch`, the font being mono; longer labels are cut, their rows' names whole. */
const LABEL_MIN = 4;
const LABEL_MAX = 9;
/** Characters a rail tag fits. */
const RAIL_TAG = 5;

/**
 * A label cut to `max` characters, keeping a pane's number (`:task-….1`) so a window's panes
 * stay apart; on the rail a pane too long for a tag is its number alone (`.1`), as the location
 * bar shows it.
 */
function shortLabel(row: RecentRow, max: number, rail: boolean) {
  const label = row.label ?? '';
  if (label.length <= max) return label;
  if (row.place.kind !== 'pane') return `${label.slice(0, max - 1)}…`;
  const number = label.slice(label.lastIndexOf('.'));
  return rail ? number : `${label.slice(0, Math.max(1, max - number.length - 1))}…${number}`;
}

/** A row's label, whole on hover where it's cut (the rail's tooltip names the row already). */
function RecentTag({ label, shown, rail }: { label: string; shown: string; rail: boolean }) {
  const tag = <span data-recent-tag>{shown}</span>;
  return shown === label || rail ? (
    tag
  ) : (
    <Tooltip content={label} placement="end" hasHoverIndication={false}>
      {tag}
    </Tooltip>
  );
}

/**
 * The places this browser visited last, at every level, without those that are gone: the current
 * one included and selected. Rows are a mono kind label and title, without a state dot (their
 * names end with the state); on the rail, the labels alone, as small tags under the page icons,
 * named on hover.
 */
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
  if (rows.length === 0) return null;
  const column = Math.min(LABEL_MAX, Math.max(LABEL_MIN, ...rows.map((row) => row.label?.length ?? 0)));
  return (
    <SideNavSection title="Recent">
      {rows.map((row) => (
        <SideNavItem
          key={row.key}
          // The rail's tooltip names it.
          label={rail ? [row.label, row.title].filter(Boolean).join(' ') : row.title}
          aria-label={row.name}
          data-recent-item={row.key}
          className={row.mono && !rail ? 'btm-mono' : undefined}
          icon={
            // Mono, so on the nav one column as wide as the longest label lines titles up.
            <Text
              type="supporting"
              size={rail ? 'xsm' : undefined}
              color={rail ? 'inherit' : 'secondary'}
              maxLines={1}
              hasTruncateTooltip={false}
              className="btm-mono max-w-full shrink-0"
              style={rail ? undefined : { width: `${column}ch` }}
              data-recent-column
            >
              {row.label ? (
                <RecentTag label={row.label} shown={shortLabel(row, rail ? RAIL_TAG : column, rail)} rail={rail} />
              ) : (
                <Icon icon={Terminal} size="sm" color={rail ? 'inherit' : 'secondary'} />
              )}
            </Text>
          }
          href={row.route}
          as={RouterLink}
          isSelected={!!selected && samePlace(selected, row.place)}
          onClick={(e) => {
            closeSurfaces();
            const send = useStore.getState().controlSendFn;
            if (!send || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            // A window's URL doesn't switch a shown session's window, nor select a pane.
            e.preventDefault();
            openPlace(ladder, row, send, navigate);
          }}
        />
      ))}
    </SideNavSection>
  );
}
