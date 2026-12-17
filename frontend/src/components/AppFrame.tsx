import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AppShell } from '@astryxdesign/core/AppShell';
import { SideNav, SideNavItem, SideNavSection, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { IconButton } from '@astryxdesign/core/IconButton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Badge } from '@astryxdesign/core/Badge';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import {
  Bot,
  Command,
  Grid2X2,
  Plus,
  Search,
  Settings2,
  Keyboard,
  Info,
  SquareTerminal,
  Zap,
  ZapOff,
} from 'lucide-react';
import { useStore } from '../state/store';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { NARROW_QUERY, PHONE_QUERY } from '../lib/touch';
import { sortSessions, SESSION_MRU_EVENT } from '../state/sessionMru';
import type { SessionState } from '../state/types';
import { sortWindows, WINDOW_MRU_EVENT } from '../state/windowMru';
import { getAnimations, getSessionSort, getWindowSort } from '../state/configDefaults';
import { SessionNavItem } from './SessionNavItem';
import { RouterLink } from './RouterLink';
import { BadgedIcon } from './BadgedIcon';
import { TaskDots, useTaskDots } from './TaskDots';
import { useNeedsYou } from '../hooks/useNeedsYou';
import { useSyncTeamMe, useTeamMe } from '../hooks/useTeamMe';
import { isAgentsPath, lastAgentsPath, panesPath, parseAgentsPath } from '../lib/views';
import { AccountMenu } from './AccountMenu';
import { AgentsNav } from './AgentsNav';
import { SysStatBar } from './SysStatBar';
import { TailscaleButton } from './TailscaleButton';
import { ReconnectingIndicator } from './ConnectionBanner';
import { chromePalette } from '../lib/chrome-colors';
import { APPEARANCES } from '../lib/appearance';
import type { ClientMessage } from '../protocol/messages';

/** Least room the view's nav body keeps below the pinned Views section, else it scrolls with it. */
const MIN_SESSION_LIST_HEIGHT = 120;
/**
 * Windows too short for the global status to stay pinned above the footer icons, which
 * would leave the nav body no room: there it scrolls with the body. The rail stacks the
 * stats, so it needs more height.
 */
const SHORT_RAIL_QUERY = '(max-height: 699px)';
const SHORT_NAV_QUERY = '(max-height: 479px)';
/** Extra room needed to pin again, so the section doesn't flip at the threshold. */
const PIN_HYSTERESIS = 24;

let mruVersion = 0;
for (const event of [SESSION_MRU_EVENT, WINDOW_MRU_EVENT]) window.addEventListener(event, () => mruVersion++);

/** Closes what covers the panes; a closing recent windows view zooms into `windowId`, else the shown window. */
const closeSurfaces = (windowId?: string) => {
  const state = useStore.getState();
  state.setOverlay(null);
  state.setSettingsOpen(false);
  state.setSwitcherOpen(false);
  state.setRecentWindowsOpen(false, windowId);
  state.setFileBrowserOpen(false);
  state.setMobileNavOpen(false);
};

// State broadcasts replace every window object, including those in closed flyouts.
const WindowNavItem = memo(function WindowNavItem({
  sessionId,
  windowId,
  index,
  label,
  path,
  isSelected,
  send,
}: {
  sessionId: string;
  windowId: string;
  index: number;
  label: string;
  path: string;
  isSelected: boolean;
  send: (message: ClientMessage) => void;
}) {
  return (
    <SideNavItem
      label={label}
      isSelected={isSelected}
      onClick={() => {
        closeSurfaces(windowId);
        send({ type: 'switch_window', session_id: sessionId, index });
        useStore.getState().navigateFn?.(path);
      }}
    />
  );
});

export function AppFrame({ children, send }: { children: ReactNode; send: (message: ClientMessage) => void }) {
  const sessions = useStore((state) => state.allSessions);
  const config = useStore((state) => state.config);
  const setOverlay = useStore((state) => state.setOverlay);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const setSwitcherOpen = useStore((state) => state.setSwitcherOpen);
  const mobileNavOpen = useStore((state) => state.mobileNavOpen);
  const recentWindowsOpen = useStore((state) => state.recentWindowsOpen);
  const phone = useMediaQuery(PHONE_QUERY);
  const shortRail = useMediaQuery(SHORT_RAIL_QUERY);
  const shortNav = useMediaQuery(SHORT_NAV_QUERY);
  // AppShell's drawer breakpoint below.
  const drawer = useMediaQuery(NARROW_QUERY) || phone;
  const setMobileNavOpen = useStore((state) => state.setMobileNavOpen);
  const location = useLocation();
  const navigate = useNavigate();
  useSyncExternalStore(
    (callback) => {
      window.addEventListener(SESSION_MRU_EVENT, callback);
      window.addEventListener(WINDOW_MRU_EVENT, callback);
      return () => {
        window.removeEventListener(SESSION_MRU_EVENT, callback);
        window.removeEventListener(WINDOW_MRU_EVENT, callback);
      };
    },
    () => mruVersion,
  );
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('oodi-nav-collapsed') !== 'false';
    } catch {
      return true;
    }
  });
  const currentName = location.pathname.match(/^\/s\/([^/]+)/)?.[1];
  const active = sessions.find((session) => session.name === (currentName ? decodeURIComponent(currentName) : null));
  const sorted = sortSessions(sessions, getSessionSort(config));
  const userSessions = sorted.filter((session) => !session.owner);
  const systemSessions = sorted.filter((session) => session.owner);
  const sessionItem = (session: SessionState) => (
    <SessionNavItem
      key={session.id}
      session={session}
      collapsed={collapsed}
      isSelected={session.id === active?.id}
      onClick={() => {
        closeSurfaces(session.windows[session.active_window]?.id);
        navigate(`/s/${encodeURIComponent(session.name)}`);
      }}
    >
      {sortWindows(session.windows, getWindowSort(config)).map(({ win, index }, displayIndex) => (
        <WindowNavItem
          key={win.id}
          windowId={win.id}
          sessionId={session.id}
          index={index}
          label={`${displayIndex} · ${win.name}`}
          path={`/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(win.name)}`}
          isSelected={session.id === active?.id && index === session.active_window}
          send={send}
        />
      ))}
    </SessionNavItem>
  );
  const appearanceIndex = Math.max(
    0,
    APPEARANCES.findIndex(({ value }) => value === (config?.appearance ?? 'auto')),
  );
  const appearance = APPEARANCES[appearanceIndex];
  const nextAppearance = APPEARANCES[(appearanceIndex + 1) % APPEARANCES.length];
  const animations = getAnimations(config);
  const update = useStore((state) => state.updateStatus);
  const updateLabel = update?.state === 'available' ? `oodi ${update.latest} is available` : null;
  const newSession = () => {
    closeSurfaces();
    setOverlay({ mode: 'prompt', title: 'New session', value: '', action: 'new-session' });
  };
  const agentsRoute = parseAgentsPath(location.pathname);
  const agentsTab = agentsRoute?.tab;
  const [pinTop, setPinTop] = useState(true);
  const [topEl, setTopEl] = useState<HTMLDivElement | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  // The drawer is expanded whatever the saved setting.
  const statusScrolls = collapsed && !drawer ? shortRail : shortNav;
  // Keep tracking across Views remounts, even when background task dots change the pin.
  const followPage = useRef(true);
  useEffect(() => {
    followPage.current = true;
  }, [agentsTab, collapsed, drawer, statusScrolls, scroller]);
  // The marker is display: contents; its parent is SideNav's scroller.
  const bodyRef = useCallback((el: HTMLDivElement | null) => setScroller(el?.parentElement ?? null), []);
  useEffect(() => {
    if (!scroller || !topEl) return;
    const link = agentsTab && scroller.querySelector(`[data-agents-page="${agentsTab}"]`);
    // Reflow can clamp scrollTop before ResizeObserver runs. Only compare observed
    // sizes. Content below the link can change scrollHeight without a callback.
    const layout = () => `${scroller.clientHeight}:${topEl.offsetHeight}`;
    let lastLayout = layout();
    let lastTop = scroller.scrollTop;
    const onScroll = () => {
      if (!link || scroller.scrollTop === lastTop) return;
      lastTop = scroller.scrollTop;
      if (lastLayout !== layout()) {
        lastLayout = layout();
        return;
      }
      const view = scroller.getBoundingClientRect();
      const row = link.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0;
      const above = Math.min(padding, lastTop);
      const below = Math.min(padding, scroller.scrollHeight - scroller.clientHeight - lastTop);
      followPage.current = row.top >= view.top + above - 0.5 && row.bottom <= view.bottom - below + 0.5;
    };
    const measure = () => {
      // The list's room with them pinned: unpinned, it shares the scroller.
      const room = pinTop ? scroller.clientHeight : scroller.clientHeight - topEl.offsetHeight;
      const pin = room >= MIN_SESSION_LIST_HEIGHT + (pinTop ? 0 : PIN_HYSTERESIS);
      setPinTop(pin);
      // Wait for Views to settle. The scroller's scroll padding clears both fades.
      if (pin === pinTop && link && followPage.current) link.scrollIntoView({ block: 'nearest' });
      lastTop = scroller.scrollTop;
      lastLayout = layout();
    };
    const onResize = () => {
      followPage.current = true;
      measure();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(topEl);
    if (link) {
      scroller.addEventListener('scroll', onScroll);
      window.addEventListener('resize', onResize);
    }
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    };
  }, [scroller, topEl, pinTop, agentsTab, collapsed, drawer, statusScrolls]);
  const agentsShown = isAgentsPath(location.pathname);
  const needsYou = useNeedsYou();
  useSyncTeamMe();
  const me = useTeamMe();
  const account = me?.id ? <AccountMenu me={me} closeSurfaces={() => closeSurfaces()} /> : undefined;
  // Pinned with Views, and scrolling with it where that leaves the list no room.
  // The drawer's header row is there anyway, for its close button.
  const accountPinned = drawer || pinTop;
  const top = (
    <div ref={setTopEl}>
      {account && !accountPinned && <div className="flex justify-center pb-2">{account}</div>}
      <SideNavSection title="Views">
        <SideNavItem
          label="Panes"
          icon={SquareTerminal}
          href={panesPath(sessions)}
          as={RouterLink}
          isSelected={!agentsShown}
          onClick={() => closeSurfaces()}
        />
        <AgentsNavItem needsYou={needsYou} isSelected={agentsShown} onClick={() => closeSurfaces()} />
        <SideNavItem
          label="Commands"
          icon={Command}
          onClick={() => {
            closeSurfaces();
            setOverlay({ mode: 'command', title: 'Commands', commands: config?.commands ?? [] });
          }}
        />
      </SideNavSection>
    </div>
  );
  return (
    <AppShell
      height="fill"
      // Fill's 100dvh ignores the iOS keyboard; useVisualViewport tracks it.
      style={{
        height: 'var(--btm-viewport-height, 100dvh)',
        // The footer pads the bottom inset itself, so its background reaches the edge.
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
      }}
      contentPadding={0}
      // No top bar: the status bar's session button or the phone dock's Menu opens the drawer.
      // Phones always use the drawer, as landscape is wider than its breakpoint.
      mobileNav={{
        hasToggle: false,
        isOpen: mobileNavOpen,
        onOpenChange: setMobileNavOpen,
        breakpoint: phone ? '2xl' : 'md',
      }}
      variant="section"
      // Never scroll the main region: TabList's indicator bleed pokes 1px past
      // the status bar, which shows a scrollbar where scrollbars are classic.
      className="isolate bg-transparent [&_#astryx-app-shell-main]:overflow-clip"
      sideNav={
        <SideNav
          aria-label="Navigation"
          className={`btm-side-nav btm-toolbar-glass${collapsed ? ' btm-side-nav-collapsed' : ''}`}
          collapsible={{
            isCollapsed: collapsed,
            onCollapsedChange: (value) => {
              setCollapsed(value);
              try {
                localStorage.setItem('oodi-nav-collapsed', String(value));
              } catch {}
            },
          }}
          header={accountPinned ? account : undefined}
          // Pinned above the scrolling nav body while that leaves it room.
          topContent={pinTop ? top : undefined}
          footer={statusScrolls ? undefined : <FrameStatus />}
          footerIcons={
            <>
              <IconButton
                label={`Appearance: ${appearance.label}`}
                tooltip={`Appearance: ${appearance.label}`}
                variant="ghost"
                icon={<appearance.icon />}
                onClick={() => send({ type: 'update_config', update: { appearance: nextAppearance.value } })}
              />
              <IconButton
                label={animations ? 'Pause animations' : 'Resume animations'}
                tooltip={animations ? 'Pause animations (saves battery)' : 'Resume animations'}
                variant="ghost"
                icon={animations ? <Zap /> : <ZapOff />}
                onClick={() => send({ type: 'update_config', update: { animations: !animations } })}
              />
              <TailscaleButton />
              <IconButton
                label="Settings"
                tooltip="Settings"
                variant="ghost"
                icon={<Settings2 />}
                onClick={() => {
                  closeSurfaces();
                  setSettingsOpen(true);
                }}
              />
              <IconButton
                label="Key bindings"
                tooltip="Key bindings"
                variant="ghost"
                icon={<Keyboard />}
                onClick={() => {
                  closeSurfaces();
                  setOverlay({ mode: 'keys', title: 'Key bindings', view: agentsShown ? 'agents' : 'panes' });
                }}
              />
              <span className="relative inline-flex">
                <IconButton
                  label={updateLabel ? `About oodi (${updateLabel})` : 'About oodi'}
                  tooltip={updateLabel ? `About oodi: ${updateLabel}` : 'About oodi'}
                  variant="ghost"
                  icon={<Info />}
                  onClick={() => {
                    closeSurfaces();
                    setOverlay({ mode: 'info', title: 'About oodi' });
                  }}
                />
                {updateLabel && (
                  <StatusDot
                    variant="accent"
                    label={updateLabel}
                    // The button's name already says it.
                    aria-hidden
                    data-update-dot
                    className="pointer-events-none absolute end-0.5 top-0.5"
                  />
                )}
              </span>
            </>
          }
        >
          {!pinTop && top}
          <div ref={bodyRef} className="btm-nav-body contents">
            {agentsShown ? (
              <AgentsNav route={agentsRoute} closeSurfaces={() => closeSurfaces()} />
            ) : (
              <>
                <SideNavSection
                  title="Sessions"
                  // The collapsed rail clips endContent; it gets a nav item below instead.
                  endContent={
                    collapsed ? undefined : (
                      <IconButton
                        label="New session"
                        tooltip="New session"
                        variant="ghost"
                        size="sm"
                        icon={<Plus />}
                        onClick={newSession}
                      />
                    )
                  }
                >
                  <SideNavItem
                    label="Switch session"
                    icon={Search}
                    onClick={() => {
                      closeSurfaces();
                      setSwitcherOpen(true);
                    }}
                  />
                  {/* A toggle, not a page: isSelected would mark it the current page. */}
                  <SideNavItem
                    label="Recent windows"
                    icon={<Icon icon={Grid2X2} size="sm" color={recentWindowsOpen ? 'inherit' : 'secondary'} />}
                    aria-pressed={recentWindowsOpen}
                    data-nav-toggle
                    onClick={() => {
                      // Closing it too, like the other items, as the drawer goes.
                      closeSurfaces();
                      if (!recentWindowsOpen) useStore.getState().setRecentWindowsOpen(true);
                    }}
                  />
                  {/* Session and window names are identifiers. */}
                  <div className="btm-mono contents">{userSessions.map(sessionItem)}</div>
                  {collapsed && <SideNavItem label="New session" icon={Plus} onClick={newSession} />}
                </SideNavSection>
                {systemSessions.length > 0 && (
                  <SideNavSection title="System">
                    <div className="btm-mono contents">{systemSessions.map(sessionItem)}</div>
                  </SideNavSection>
                )}
              </>
            )}
          </div>
          {statusScrolls && <FrameStatus className="mt-auto" />}
        </SideNav>
      }
    >
      {children}
    </AppShell>
  );
}

/** The Agents view's nav item, with a count of what needs you. */
function AgentsNavItem({
  needsYou,
  isSelected,
  onClick,
}: {
  needsYou: number;
  isSelected: boolean;
  onClick: () => void;
}) {
  // The rail, not the saved setting: the mobile drawer is expanded either way.
  const { isCollapsed: rail } = useSideNavCollapse();
  const { dots, summary } = useTaskDots();
  const needsYouLabel = needsYou ? `${needsYou} need${needsYou === 1 ? 's' : ''} you` : '';
  const counts = [summary, needsYouLabel].filter(Boolean);
  return (
    <SideNavItem
      // The rail's tooltip shows the label, so it carries the counts.
      label={rail && counts.length ? `Agents · ${counts.join(' · ')}` : 'Agents'}
      aria-label={counts.length ? `Agents, ${counts.join('; ')}` : undefined}
      // Rows of dots grow the item rather than overflow it. On the rail, the icon
      // keeps its place, so the badge above it stays clear of Panes.
      className={dots.length ? `h-auto min-h-(--size-element-md) ${rail ? 'pt-2 pb-1' : 'py-1'}` : undefined}
      icon={
        <VStack hAlign="center" gap={0.5} className="shrink-0">
          {/* The rail clips endContent, so the count rides on the icon. */}
          <BadgedIcon
            icon={<Icon icon={Bot} size="sm" color="secondary" />}
            count={rail ? needsYou : 0}
            data-needs-you
          />
          {rail && <TaskDots dots={dots} />}
        </VStack>
      }
      endContent={
        !rail && (dots.length > 0 || needsYou > 0) ? (
          <HStack gap={2} vAlign="center">
            <TaskDots dots={dots} />
            {needsYou > 0 && <Badge variant="warning" label={needsYou} data-needs-you />}
          </HStack>
        ) : undefined
      }
      href={lastAgentsPath()}
      as={RouterLink}
      isSelected={isSelected}
      onClick={onClick}
    />
  );
}

/** Global status above the footer icons: a reconnect in progress and the server's stats. */
function FrameStatus({ className }: { className?: string }) {
  const { isCollapsed: rail } = useSideNavCollapse();
  const config = useStore((state) => state.config);
  return (
    <VStack gap={2} hAlign={rail ? 'center' : 'stretch'} paddingBlock={1} className={className} data-frame-status>
      <ReconnectingIndicator compact={rail} />
      <SysStatBar c={chromePalette(config?.theme ?? null)} collapsed={rail} animations={getAnimations(config)} />
    </VStack>
  );
}
