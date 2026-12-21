import { SideNavItem, SideNavSection, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { Icon } from '@astryxdesign/core/Icon';
import { Badge } from '@astryxdesign/core/Badge';
import { Text } from '@astryxdesign/core/Text';
import { StatusDot } from '@astryxdesign/core/StatusDot';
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
import { shapeDot } from '../lib/stateShapes';
import { recentRows, useRecentItems } from '../lib/recentAgents';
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

/** How many recent tasks and epics the nav lists. */
const RECENT_SHOWN = 5;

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
 * The side nav's list: Go to, each page with its count, Commands, and the tasks
 * and epics this browser opened last. The selected page follows the route; a
 * window selects none.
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
      {!rail && <RecentSection closeSurfaces={closeSurfaces} />}
    </>
  );
}

/** The tasks and epics this browser opened last, without those that are gone. */
function RecentSection({ closeSurfaces }: { closeSurfaces: () => void }) {
  const recent = useRecentItems();
  const tasks = useStore((s) => s.tasks);
  const epics = useStore((s) => s.epics);
  const rows = recentRows(recent, tasks, epics).slice(0, RECENT_SHOWN);
  if (rows.length === 0) return null;
  return (
    <SideNavSection title="Recent">
      {rows.map((row) => (
        <SideNavItem
          key={row.key}
          label={row.title}
          aria-label={`${row.ref} ${row.title}, ${row.state}`}
          data-recent-item={row.key}
          icon={
            <HStack gap={1.5} vAlign="center" className="shrink-0">
              {/* The row's name ends with its state. */}
              <StatusDot {...shapeDot(row.shape)} label={row.state} aria-hidden />
              <Text type="supporting" color="secondary" hasTabularNumbers className="btm-mono">
                {row.ref}
              </Text>
            </HStack>
          }
          href={row.href}
          as={RouterLink}
          onClick={closeSurfaces}
        />
      ))}
    </SideNavSection>
  );
}
