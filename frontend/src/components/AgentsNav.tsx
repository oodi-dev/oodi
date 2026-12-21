import { SideNavItem, SideNavSection, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Icon } from '@astryxdesign/core/Icon';
import { Badge } from '@astryxdesign/core/Badge';
import { Text } from '@astryxdesign/core/Text';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { HStack } from '@astryxdesign/core/Layout';
import {
  ChartColumn,
  CircleAlert,
  FolderGit2,
  Layers,
  ListTodo,
  MonitorPlay,
  Plus,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { useStore } from '../state/store';
import { needsYouCount } from '../lib/tasks';
import { unfinished } from '../lib/epics';
import { shapeDot } from '../lib/stateShapes';
import { recentRows, useRecentItems } from '../lib/recentAgents';
import { AGENTS_PAGE_TITLES, agentsPagePath, type AgentsRoute, type AgentsTab } from '../lib/views';
import { NEW_LABELS, newRequestFor } from '../lib/newItem';
import { RouterLink } from './RouterLink';
import { BadgedIcon } from './BadgedIcon';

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

/**
 * Each page's count: what it lists that is still open; Usage has none. Needs you counts
 * only tasks, as it lists; the Agents item's badge also counts blocked agents.
 */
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
 * The Agents view's nav body: its pages, each with a count, and the tasks and
 * epics this browser opened last. The selected page follows the route.
 */
export function AgentsNav({ route, closeSurfaces }: { route: AgentsRoute | null; closeSurfaces: () => void }) {
  // The rail, not the saved setting: the mobile drawer is expanded either way.
  const { isCollapsed: rail } = useSideNavCollapse();
  const counts = usePageCounts();
  const tab = route?.tab;
  // The New dialog, on what this page creates.
  const epics = useStore((s) => s.epics);
  const next = newRequestFor(route, epics);
  const create = () => {
    closeSurfaces();
    // The Agents view opens it (AgentsView).
    useStore.getState().setNewRequested(next);
  };
  const label = NEW_LABELS[next.kind];
  return (
    <>
      <SideNavSection
        title="Agents"
        // The collapsed rail clips endContent; it gets a nav item below instead.
        endContent={
          rail ? undefined : (
            <IconButton label={label} tooltip={label} variant="ghost" size="sm" icon={<Plus />} onClick={create} />
          )
        }
      >
        {(Object.keys(AGENTS_PAGE_TITLES) as AgentsTab[]).map((page) => {
          const title = AGENTS_PAGE_TITLES[page];
          const count = counts[page];
          const warning = page === 'needs-you';
          return (
            <SideNavItem
              key={page}
              // The rail's tooltip shows the label, so it carries the count.
              label={rail && count ? `${title} · ${count}` : title}
              aria-label={count !== undefined ? `${title}, ${count}` : undefined}
              data-agents-page={page}
              icon={
                // The rail clips endContent, so Needs you's count rides on the icon.
                <BadgedIcon
                  icon={<Icon icon={PAGE_ICONS[page]} size="sm" color={warning && count ? 'warning' : 'secondary'} />}
                  count={rail && warning ? (count ?? 0) : 0}
                  data-page-count={page}
                />
              }
              endContent={
                rail || count === undefined ? undefined : warning ? (
                  count > 0 ? (
                    <Badge variant="warning" label={count} data-page-count={page} />
                  ) : undefined
                ) : (
                  <Text type="supporting" color="secondary" hasTabularNumbers data-page-count={page}>
                    {count}
                  </Text>
                )
              }
              href={agentsPagePath(page)}
              as={RouterLink}
              isSelected={tab === page}
              onClick={closeSurfaces}
            />
          );
        })}
        {rail && <SideNavItem label={label} icon={Plus} onClick={create} />}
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
