import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { AppShell } from '@astryxdesign/core/AppShell';
import { SideNav, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { IconButton } from '@astryxdesign/core/IconButton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Settings2, Keyboard, Info, Zap, ZapOff } from 'lucide-react';
import { useStore } from '../state/store';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { NARROW_QUERY, PHONE_QUERY } from '../lib/touch';
import { getAnimations } from '../state/configDefaults';
import { useSyncTeamMe, useTeamMe } from '../hooks/useTeamMe';
import { isPagePath, parsePagePath } from '../lib/views';
import { AccountMenu } from './AccountMenu';
import { AppNav } from './AppNav';
import { SysStatBar } from './SysStatBar';
import { TailscaleButton } from './TailscaleButton';
import { ReconnectingIndicator } from './ConnectionBanner';
import { chromePalette } from '../lib/chrome-colors';
import { APPEARANCES } from '../lib/appearance';
import type { ClientMessage } from '../protocol/messages';

/** Least room the nav list keeps below the pinned account menu, else it scrolls with it. */
const MIN_NAV_LIST_HEIGHT = 120;
/**
 * Windows too short for the global status to stay pinned above the footer icons, which
 * would leave the nav body no room: there it scrolls with the body. The rail stacks the
 * stats, so it needs more height.
 */
const SHORT_RAIL_QUERY = '(max-height: 699px)';
const COMPACT_NAV_QUERY = '(max-height: 759px)';
const SHORT_NAV_QUERY = '(max-height: 479px)';
/** Extra room needed to pin again, so the section doesn't flip at the threshold. */
const PIN_HYSTERESIS = 24;

/** Closes what covers the panes. */
const closeSurfaces = () => {
  const state = useStore.getState();
  state.setOverlay(null);
  state.setSettingsOpen(false);
  state.setGoToOpen(false);
  state.setRecentWindowsOpen(false);
  state.setFileBrowserOpen(false);
  state.setMobileNavOpen(false);
};

export function AppFrame({ children, send }: { children: ReactNode; send: (message: ClientMessage) => void }) {
  const config = useStore((state) => state.config);
  const setOverlay = useStore((state) => state.setOverlay);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const setGoToOpen = useStore((state) => state.setGoToOpen);
  const mobileNavOpen = useStore((state) => state.mobileNavOpen);
  const phone = useMediaQuery(PHONE_QUERY);
  const shortRail = useMediaQuery(SHORT_RAIL_QUERY);
  const compactNav = useMediaQuery(COMPACT_NAV_QUERY);
  const shortNav = useMediaQuery(SHORT_NAV_QUERY);
  // AppShell's drawer breakpoint below.
  const drawer = useMediaQuery(NARROW_QUERY) || phone;
  const setMobileNavOpen = useStore((state) => state.setMobileNavOpen);
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('oodi-nav-collapsed') !== 'false';
    } catch {
      return true;
    }
  });
  const appearanceIndex = Math.max(
    0,
    APPEARANCES.findIndex(({ value }) => value === (config?.appearance ?? 'auto')),
  );
  const appearance = APPEARANCES[appearanceIndex];
  const nextAppearance = APPEARANCES[(appearanceIndex + 1) % APPEARANCES.length];
  const animations = getAnimations(config);
  const updateDisplay = useStore((state) => state.updateDisplay);
  const scope = config?.team_url ? ' · This browser' : '';
  const displayHint = scope || ' · Until restart or config reload';
  const update = useStore((state) => state.updateStatus);
  const updateLabel = update?.state === 'available' ? `oodi ${update.latest} is available` : null;
  const shownPage = parsePagePath(location.pathname);
  const pageName = shownPage?.page;
  const [pinTop, setPinTop] = useState(true);
  const [topEl, setTopEl] = useState<HTMLElement | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  // The drawer is expanded whatever the saved setting.
  const rail = collapsed && !drawer;
  const statusScrolls = rail ? shortRail : shortNav;
  const compact = !rail && compactNav && !shortNav;
  // Opening under a stationary pointer fires mouseenter on the footer.
  const [drawerInteracted, setDrawerInteracted] = useState(false);
  useEffect(() => {
    if (!mobileNavOpen) setDrawerInteracted(false);
  }, [mobileNavOpen]);
  const tooltips = !drawer || drawerInteracted;
  const enableTooltips = tooltips ? undefined : () => setDrawerInteracted(true);
  const tooltip = (label: string) => (tooltips ? label : undefined);
  const appearanceLabel = `Appearance: ${appearance.label}`;
  // Keep tracking across the account's moves, even when background task dots change the pin.
  const followPage = useRef(true);
  useEffect(() => {
    followPage.current = true;
  }, [pageName, collapsed, drawer, statusScrolls, scroller]);
  // The marker is display: contents; its parent is SideNav's scroller.
  const bodyRef = useCallback((el: HTMLDivElement | null) => setScroller(el?.parentElement ?? null), []);
  useEffect(() => {
    if (!scroller) return;
    const pageLink = pageName ? scroller.querySelector(`[data-nav-page="${pageName}"]`) : null;
    // A focused Recent link can move to another column on rotation.
    const target = () => scroller.querySelector('[data-recent-item]:focus') ?? pageLink;
    // Reflow can clamp scrollTop before ResizeObserver runs. Only compare observed
    // sizes. Content below the link can change scrollHeight without a callback.
    const topHeight = () => topEl?.offsetHeight ?? 0;
    // The list above Recent: Tasks' dots grow it, moving the link.
    const list = scroller.querySelector<HTMLElement>('.btm-nav-body > :first-child');
    const layout = () => `${scroller.clientHeight}:${topHeight()}:${list?.offsetHeight ?? 0}`;
    let lastLayout = layout();
    let lastTop = scroller.scrollTop;
    const onScroll = () => {
      if (scroller.scrollTop === lastTop) return;
      const link = target();
      if (!link) return;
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
      // The list's room with the account pinned: unpinned, it shares the scroller.
      const room = scroller.clientHeight - topHeight();
      const pin = room >= MIN_NAV_LIST_HEIGHT + (pinTop ? 0 : PIN_HYSTERESIS);
      setPinTop(pin);
      // Wait for the account to settle. The scroller's scroll padding clears both fades.
      if (pin === pinTop && followPage.current) target()?.scrollIntoView({ block: 'nearest' });
      lastTop = scroller.scrollTop;
      lastLayout = layout();
    };
    const onResize = () => {
      followPage.current = true;
      measure();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    if (topEl) observer.observe(topEl);
    if (list) observer.observe(list);
    scroller.addEventListener('scroll', onScroll);
    window.addEventListener('resize', onResize);
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    };
  }, [scroller, topEl, pinTop, pageName, collapsed, drawer, statusScrolls]);
  const pagesShown = isPagePath(location.pathname);
  useSyncTeamMe();
  const me = useTeamMe();
  const account = me?.id ? <AccountMenu me={me} closeSurfaces={closeSurfaces} /> : undefined;
  // Pinned above the list, and scrolling with it where that leaves the list no room.
  // The drawer's header row is there anyway, for its close button.
  const accountPinned = drawer || pinTop;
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
          onPointerDownCapture={enableTooltips}
          onPointerMoveCapture={enableTooltips}
          onKeyDownCapture={enableTooltips}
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
          data-compact-account={compact && account && !drawer ? 'true' : undefined}
          header={accountPinned ? account : undefined}
          footer={statusScrolls ? undefined : <FrameStatus tooltips={tooltips} compact={compact} />}
          footerIcons={
            <>
              <IconButton
                label={appearanceLabel + scope}
                tooltip={tooltip(appearanceLabel + displayHint)}
                variant="ghost"
                icon={<appearance.icon />}
                onClick={() => updateDisplay({ appearance: nextAppearance.value }, send)}
              />
              <IconButton
                label={(animations ? 'Pause animations' : 'Resume animations') + scope}
                tooltip={tooltip((animations ? 'Pause animations (saves battery)' : 'Resume animations') + displayHint)}
                variant="ghost"
                icon={animations ? <Zap /> : <ZapOff />}
                onClick={() => updateDisplay({ animations: !animations }, send)}
              />
              <TailscaleButton tooltips={tooltips} />
              <IconButton
                label="Settings"
                tooltip={tooltip(config?.has_overrides ? 'Settings · Temporary server changes' : 'Settings')}
                variant="ghost"
                icon={<Settings2 />}
                onClick={() => {
                  closeSurfaces();
                  setSettingsOpen(true);
                }}
              />
              <IconButton
                label="Key bindings"
                tooltip={tooltip('Key bindings')}
                variant="ghost"
                icon={<Keyboard />}
                onClick={() => {
                  closeSurfaces();
                  setOverlay({ mode: 'keys', title: 'Key bindings', view: pagesShown ? 'pages' : 'windows' });
                }}
              />
              <span className="relative inline-flex">
                <IconButton
                  label={updateLabel ? `About oodi (${updateLabel})` : 'About oodi'}
                  tooltip={tooltip(updateLabel ? `About oodi: ${updateLabel}` : 'About oodi')}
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
          {account && !accountPinned && (
            <HStack ref={setTopEl} hAlign="center" paddingBlockEnd={2}>
              {account}
            </HStack>
          )}
          <div ref={bodyRef} className="btm-nav-body contents">
            <AppNav
              route={shownPage}
              compact={compact && !drawer}
              closeSurfaces={closeSurfaces}
              onGoTo={() => {
                closeSurfaces();
                setGoToOpen(true);
              }}
              onCommands={() => {
                closeSurfaces();
                setOverlay({ mode: 'command', title: 'Commands', commands: config?.commands ?? [] });
              }}
            />
          </div>
          {statusScrolls && <FrameStatus tooltips={tooltips} className="mt-auto" />}
        </SideNav>
      }
    >
      {children}
    </AppShell>
  );
}

/** Global status above the footer icons: a reconnect in progress and the server's stats. */
function FrameStatus({ className, compact, tooltips }: { className?: string; compact?: boolean; tooltips: boolean }) {
  const { isCollapsed: rail } = useSideNavCollapse();
  const config = useStore((state) => state.config);
  return (
    <VStack gap={2} hAlign={rail ? 'center' : 'stretch'} paddingBlock={1} className={className} data-frame-status>
      <ReconnectingIndicator compact={rail} />
      <SysStatBar tooltips={tooltips} c={chromePalette(config?.theme ?? null)} collapsed={rail} compact={compact} />
    </VStack>
  );
}
