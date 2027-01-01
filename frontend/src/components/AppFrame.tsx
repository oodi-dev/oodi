import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Cast, Ellipsis, Settings2, Keyboard, Info, Zap, ZapOff } from 'lucide-react';
import { useStore } from '../state/store';
import { NARROW_QUERY, PHONE_QUERY } from '../lib/touch';
import { getAnimations } from '../state/configDefaults';
import { useSyncTeamMe, useTeamMe } from '../hooks/useTeamMe';
import { isComposing } from '../ui/keys';
import { layerTakesEscape } from '../ui/layers';
import { isPagePath, parsePagePath, showLastWindow } from '../lib/views';
import { AccountMenu } from './AccountMenu';
import { AppNav } from './AppNav';
import { TailscaleButton } from './TailscaleButton';
import { ReconnectingIndicator } from './ConnectionBanner';
import { APPEARANCES } from '../lib/appearance';
import type { ClientMessage } from '../protocol/messages';
import { AppShell } from '../ui/AppShell';
import { IconButton } from '../ui/Button';
import { cn } from '../ui/cn';
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu';
import { Tooltip } from '../ui/Tooltip';
import { NavDivider, SideNav, useRail } from '../ui/SideNav';
import { StateDot } from '../ui/StateDot';
import { useMediaQuery } from '../ui/useMediaQuery';

/** Least room the nav list keeps below the pinned account menu, else it scrolls with it. */
const MIN_NAV_LIST_HEIGHT = 120;
/** Where the sidebar's page links are small, to keep room for Recent. */
const COMPACT_NAV_QUERY = '(max-height: 759px)';
const SHORT_DRAWER_QUERY = '(max-height: 479px)';
/** Extra room needed to pin again, so the section doesn't flip at the threshold. */
const PIN_HYSTERESIS = 24;

/** Closes what covers the panes. */
const closeSurfaces = () => {
  const state = useStore.getState();
  state.setOverlay(null);
  state.setSettingsOpen(false);
  state.setGoToOpen(false);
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
  const compactNav = useMediaQuery(COMPACT_NAV_QUERY);
  const shortDrawer = useMediaQuery(SHORT_DRAWER_QUERY);
  const drawer = useMediaQuery(NARROW_QUERY);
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
  const keyOverlay = useStore((state) => state.keyOverlay);
  const setKeyOverlay = useStore((state) => state.setKeyOverlay);
  const keyOverlayLabel = keyOverlay ? 'Hide pressed keys' : 'Show pressed keys';
  const scope = config?.team_url ? ' · This browser' : '';
  const displayHint = scope || ' · Until restart or config reload';
  const update = useStore((state) => state.updateStatus);
  const updateLabel = update?.state === 'available' ? `oodi ${update.latest} is available` : null;
  const shownPage = parsePagePath(location.pathname);
  const pageName = shownPage?.page ?? 'sessions';
  const [pinTop, setPinTop] = useState(true);
  const [topEl, setTopEl] = useState<HTMLElement | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  // The drawer is expanded whatever the saved setting.
  const rail = collapsed && !drawer;
  const compact = !rail && !drawer && compactNav;
  // Opening under a stationary pointer fires mouseenter on the footer.
  const [drawerInteracted, setDrawerInteracted] = useState(false);
  useEffect(() => {
    if (!mobileNavOpen) setDrawerInteracted(false);
  }, [mobileNavOpen]);
  useEffect(() => {
    // Else it is open again once the window is narrow.
    if (!drawer) setMobileNavOpen(false);
  }, [drawer, setMobileNavOpen]);
  const tooltips = !drawer || drawerInteracted;
  const enableTooltips = tooltips ? undefined : () => setDrawerInteracted(true);
  const tooltip = (label: string) => tooltips && label;
  const appearanceLabel = `Appearance: ${appearance.label}`;
  // Keep tracking across the account's moves, even when the navigation changes height.
  const followPage = useRef(true);
  useEffect(() => {
    followPage.current = true;
  }, [pageName, collapsed, drawer, scroller]);
  // The marker is display: contents; its parent is SideNav's scroller.
  const bodyRef = useCallback((el: HTMLDivElement | null) => setScroller(el?.parentElement ?? null), []);
  useEffect(() => {
    if (!scroller) return;
    const pageLink = scroller.querySelector(`[data-nav-page="${pageName}"]`);
    // A focused Recent link can move to another column on rotation.
    const target = () => scroller.querySelector('[data-recent-item]:focus') ?? pageLink;
    // Reflow can clamp scrollTop before ResizeObserver runs. Only compare observed
    // sizes. Content below the link can change scrollHeight without a callback.
    const topHeight = () => topEl?.offsetHeight ?? 0;
    // The list above Recent: it can grow, moving the link.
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
  }, [scroller, topEl, pinTop, pageName, collapsed, drawer]);
  const pagesShown = isPagePath(location.pathname);
  const moreButton = useRef<HTMLButtonElement>(null);
  const overlay = useStore((state) => state.overlay);
  const moreDialog = useRef<typeof overlay>(null);
  const openMoreDialog = (mode: 'keys' | 'info') => {
    closeSurfaces();
    moreDialog.current =
      mode === 'keys'
        ? { mode, title: 'Key bindings', view: pagesShown ? 'pages' : 'windows' }
        : { mode, title: 'About oodi' };
    setOverlay(moreDialog.current);
  };
  // Pages and terminals reclaim focus when an overlay closes.
  useEffect(() => {
    if (!moreDialog.current || overlay === moreDialog.current) return;
    moreDialog.current = null;
    if (!overlay) moreButton.current?.focus({ preventScroll: true });
  }, [overlay]);
  useSyncTeamMe();
  const me = useTeamMe();
  const account = me?.id ? <AccountMenu me={me} closeSurfaces={closeSurfaces} /> : undefined;
  // Pinned above the list, and scrolling with it where that leaves the list no room.
  // The drawer's header row is there anyway, for its close button.
  const accountPinned = drawer || pinTop;
  return (
    <AppShell
      nav={
        !phone && (
          <SideNav
            collapsed={collapsed}
            onCollapsedChange={(value) => {
              setCollapsed(value);
              try {
                localStorage.setItem('oodi-nav-collapsed', String(value));
              } catch {}
            }}
            // The status bar's session button or a page's Menu opens it.
            drawer={drawer ? { open: mobileNavOpen, onClose: () => setMobileNavOpen(false) } : null}
            onPointerDownCapture={enableTooltips}
            onPointerMoveCapture={enableTooltips}
            onKeyDownCapture={enableTooltips}
            onKeyDown={(e) => {
              if (drawer || pageName !== 'recent-windows' || e.key !== 'Escape') return;
              if (e.defaultPrevented || isComposing(e.nativeEvent) || layerTakesEscape(e.nativeEvent)) return;
              if (!e.currentTarget.contains(e.target as Node)) return;
              e.preventDefault();
              const { navigateFn, allSessions } = useStore.getState();
              showLastWindow(navigateFn, allSessions);
            }}
            header={accountPinned ? account : undefined}
            footer={<FrameStatus drawer={drawer} />}
            actions={
              <>
                <IconButton
                  size="sm"
                  label={appearanceLabel + scope}
                  tooltip={tooltip(appearanceLabel + displayHint)}
                  icon={<appearance.icon />}
                  onClick={() => updateDisplay({ appearance: nextAppearance.value }, send)}
                />
                <TailscaleButton tooltips={tooltips} />
                <IconButton
                  size="sm"
                  label="Settings"
                  tooltip={tooltip(config?.has_overrides ? 'Settings · Temporary server changes' : 'Settings')}
                  icon={<Settings2 />}
                  onClick={() => {
                    closeSurfaces();
                    setSettingsOpen(true);
                  }}
                />
                <Menu
                  label="More"
                  side={rail ? 'right' : 'top'}
                  align="end"
                  trigger={
                    <IconButton
                      size="sm"
                      ref={moreButton}
                      label={updateLabel ? `More (${updateLabel})` : 'More'}
                      tooltip={tooltip(updateLabel ? `More: ${updateLabel}` : 'More')}
                      icon={
                        <>
                          <Ellipsis />
                          {updateLabel && (
                            <span data-update-dot className="pointer-events-none absolute end-0.5 top-0.5 flex">
                              <StateDot shape="info" />
                            </span>
                          )}
                        </>
                      }
                    />
                  }
                >
                  <MenuItem icon={<Keyboard />} onClick={() => openMoreDialog('keys')}>
                    Key bindings
                  </MenuItem>
                  <MenuItem icon={<Cast />} onClick={() => setKeyOverlay(!keyOverlay)}>
                    {keyOverlayLabel}
                  </MenuItem>
                  <Tooltip
                    content={tooltip(
                      (animations ? 'Pause animations (saves battery)' : 'Resume animations') + displayHint,
                    )}
                    side="right"
                  >
                    <MenuItem
                      icon={animations ? <Zap /> : <ZapOff />}
                      onClick={() => updateDisplay({ animations: !animations }, send)}
                    >
                      {animations ? 'Pause animations' : 'Resume animations'}
                    </MenuItem>
                  </Tooltip>
                  <MenuSeparator />
                  <MenuItem
                    icon={<Info />}
                    description={updateLabel}
                    meta={
                      updateLabel && (
                        <span data-update-dot>
                          <StateDot shape="info" />
                        </span>
                      )
                    }
                    onClick={() => openMoreDialog('info')}
                  >
                    About oodi
                  </MenuItem>
                </Menu>
              </>
            }
          >
            {account && !accountPinned && (
              <div ref={setTopEl} className="flex shrink-0 justify-center pb-2">
                {account}
              </div>
            )}
            <div ref={bodyRef} className="btm-nav-body contents">
              <AppNav
                route={shownPage}
                compact={drawer ? shortDrawer : compact}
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
          </SideNav>
        )
      }
    >
      {children}
    </AppShell>
  );
}

/** Global status above the footer icons: a reconnect in progress. */
function FrameStatus({ drawer }: { drawer: boolean }) {
  const rail = useRail();
  return (
    <div
      className={cn(
        // Without one, not even the divider shows.
        'flex shrink-0 flex-col gap-2 pb-1 not-has-[>:not(.btm-nav-divider)]:hidden',
        (rail || drawer) && 'pt-1',
        rail && 'items-center',
      )}
      data-frame-status
    >
      <NavDivider />
      <ReconnectingIndicator compact={rail} />
    </div>
  );
}
