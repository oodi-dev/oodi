import { Layout, LayoutContent, LayoutFooter, LayoutHeader, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { AppFrame } from './components/AppFrame';
import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { useStore } from './state/store';
import { useControlSocket } from './hooks/useControlSocket';
import { recordSessionMruVisit, recordSessionUse } from './state/sessionMru';
import { SessionView } from './components/SessionView';
import { SessionPool } from './components/SessionPool';
import { NvimSurface } from './components/NvimSurface';
import { VscodeSurface } from './components/VscodeSurface';
import { BrowserSurface } from './components/BrowserSurface';
import { StatusBar } from './components/StatusBar';
import { LocationBar } from './components/LocationBar';
import { ConfigErrorBanner } from './components/ConfigErrorBanner';
import { AutomationPausedBanner } from './components/AutomationPausedBanner';
import { StateErrorBanner } from './components/StateErrorBanner';
import { Overlay } from './components/Overlay';
import { WindowView } from './components/WindowView';
import { PagesView } from './components/PagesView';
import { useKeybindings } from './hooks/useKeybindings';
import {
  followRenames,
  PAGES,
  isPagePath,
  lastPagePath,
  lastSession,
  parsePagePath,
  rememberPageRoute,
  sessionPath,
} from './lib/views';
import { useRecordVisits } from './hooks/useRecordVisits';
import { GoTo } from './components/GoTo';
import { ConnectionBanner } from './components/ConnectionBanner';
import { ShaderWallpaper, WallpaperImage } from './components/ShaderWallpaper';
import { ConfigPage } from './components/ConfigPage';
import { NotificationToasts } from './components/NotificationToasts';
import { KeyOverlay } from './components/KeyOverlay';
import { STARTUP_THEME, STARTUP_DISPLAY } from './state/startupTheme';
import {
  getAnimations,
  getDesktopBackgroundOpacity,
  getTerminalFontFamily,
  getTerminalFontWeight,
  getWallpaperBlur,
  getWallpaperFollowsKeyboard,
  getWallpaperFollowsMouse,
  getWallpaperOpacity,
  getWallpaperSaturate,
  getWallpaperShaders,
  getWallpaperFps,
  getWallpaperResolution,
  getWallpaperSpeed,
} from './state/configDefaults';
import { ClientMessage } from './protocol/messages';
import { useFontLoader } from './hooks/useFontLoader';
import { useModalBackdrop } from './hooks/useModalBackdrop';
import { setPageBackground } from './lib/desktopTransparency';
import { terminalColorMode } from './lib/astryx-theme';
import { hasShaderWallpaper } from './lib/wallpaperCatalog';
import { desktopVersionMismatch, setDesktopColorScheme } from './lib/desktopApp';
import { dismissNotification } from './lib/notifications';
import { filledBy, useOnePane } from './hooks/useOnePane';
import { useDesktopVersion } from './hooks/useDesktopVersion';
import { useVisualViewport } from './hooks/useVisualViewport';
import { MobileKeyBar } from './components/MobileKeyBar';
import { PhoneDock } from './components/PhoneDock';
import { NARROW_QUERY, PHONE_QUERY, TOUCH_QUERY } from './lib/touch';
import { useMediaQuery } from '@astryxdesign/core/hooks';

function AppInner({
  send,
  request,
}: {
  send: (msg: ClientMessage) => void;
  request: (msg: ClientMessage) => Promise<string | null>;
}) {
  const touch = useMediaQuery(TOUCH_QUERY);
  // Phones use PhoneDock instead of the key bar and status bar.
  const phone = useMediaQuery(PHONE_QUERY);
  // Wider screens have the location bar on top instead of the status bar.
  const desktop = !useMediaQuery(NARROW_QUERY) && !phone;
  const allSessions = useStore((s) => s.allSessions);
  const config = useStore((s) => s.config);
  const configPreview = useStore((s) => s.configPreview);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const nvimOpen = useStore((s) => s.nvimOpen);
  const nvimPaneId = useStore((s) => s.nvimPaneId);
  const nvimRect = useStore((s) => s.nvimRect);
  // Keep the editor attachment outside the session pool.
  const [nvimMounted, setNvimMounted] = useState(nvimOpen);
  useEffect(() => {
    if (nvimOpen) setNvimMounted(true);
  }, [nvimOpen]);
  const vscodeOpen = useStore((s) => s.vscodeOpen);
  const vscodePaneId = useStore((s) => s.vscodePaneId);
  const vscodeRect = useStore((s) => s.vscodeRect);
  const vscodeEpoch = useStore((s) => s.vscodeEpoch);
  const [vscodeMounted, setVscodeMounted] = useState(vscodeOpen);
  useEffect(() => {
    if (vscodeOpen) setVscodeMounted(true);
  }, [vscodeOpen]);
  const browserOpen = useStore((s) => s.browserOpen);
  const browserPaneId = useStore((s) => s.browserPaneId);
  const browserRect = useStore((s) => s.browserRect);
  const [browserMounted, setBrowserMounted] = useState(browserOpen);
  useEffect(() => {
    if (browserOpen) setBrowserMounted(true);
  }, [browserOpen]);
  const goToOpen = useStore((s) => s.goToOpen);
  const overlay = useStore((s) => s.overlay);
  const navigate = useNavigate();
  const location = useLocation();
  const helpOverlayActive = overlay?.mode === 'keys';
  const modalOverlayActive = goToOpen || helpOverlayActive;

  // Expose the router's navigate to code outside <BrowserRouter> (the control
  // socket's OS-notification onclick) so clicking a notification jumps to the pane.
  const setNavigateFn = useStore((s) => s.setNavigateFn);
  const setControlSendFn = useStore((s) => s.setControlSendFn);
  useEffect(() => {
    setNavigateFn((path) => navigate(path));
    setControlSendFn(send);
    return () => {
      setNavigateFn(null);
      setControlSendFn(null);
    };
  }, [navigate, send, setNavigateFn, setControlSendFn]);

  // / has no view of its own: open `start-view`, by default this tab's last session, else the most recently used one.
  const startView = config?.start_view ?? 'window';
  useEffect(() => {
    if (location.pathname !== '/' || allSessions.length === 0) return;
    if (startView === 'page') navigate(lastPagePath(), { replace: true });
    else navigate(sessionPath(lastSession(allSessions)!), { replace: true });
  }, [allSessions, location.pathname, navigate, startView]);

  // Unknown page paths open the page shown last.
  const shownPage = parsePagePath(location.pathname);
  const pagePathUnknown = isPagePath(location.pathname) && !shownPage;
  useEffect(() => {
    if (pagePathUnknown) navigate(lastPagePath(), { replace: true });
  }, [pagePathUnknown, navigate]);
  useEffect(() => {
    const route = parsePagePath(location.pathname);
    if (!route) return;
    rememberPageRoute(location.pathname, route);
  }, [location.pathname]);
  useRecordVisits(location.pathname);
  // Mounted on first show and kept, hidden, like the session pool.
  const [pagesMounted, setPagesMounted] = useState(shownPage !== null);
  if (shownPage && !pagesMounted) setPagesMounted(true);
  // The recent windows view is a mode of the window view.
  const pagesShown = shownPage !== null;
  const recentWindowsOpen = useStore((s) => s.recentWindowsOpen);
  useEffect(() => {
    if (pagesShown && recentWindowsOpen) useStore.getState().setRecentWindowsOpen(false);
  }, [pagesShown, recentWindowsOpen]);

  const currentSessionNameMatch = location.pathname.match(/^\/s\/([^/]+)/);
  const currentSessionName = currentSessionNameMatch ? decodeURIComponent(currentSessionNameMatch[1]) : null;
  const lastSessionName = currentSessionName ?? sessionStorage.getItem('oodi-last-session');
  const currentSessionId = allSessions.find((s) => s.name === lastSessionName)?.id ?? null;
  // Pages act on the last session's panes, as / does.
  const keySessionId = currentSessionId ?? lastSession(allSessions)?.id ?? '';
  const switchToSession = useCallback(
    (name: string) => {
      const target = allSessions.find((s) => s.name === name);
      if (target) navigate(sessionPath(target));
    },
    [allSessions, navigate],
  );
  useKeybindings(keySessionId, send, switchToSession);

  // The session shown right now is derived from the URL. Settings is an
  // in-place overlay, so opening it never changes the session route.
  const activeSessionId = currentSessionName
    ? (allSessions.find((s) => s.name === currentSessionName)?.id ?? null)
    : null;
  const activeSession = activeSessionId ? allSessions.find((session) => session.id === activeSessionId) : null;
  const activeWindow = activeSession?.windows[activeSession.active_window];

  // Neovim shows over its pane while that pane's window is shown.
  const nvimPane = allSessions.flatMap((s) => s.windows.flatMap((w) => w.panes)).find((p) => p.id === nvimPaneId);
  const nvimInActiveWindow = !!activeWindow?.panes.some((p) => p.id === nvimPaneId);
  const nvimShownRect = nvimInActiveWindow && nvimRect?.paneId === nvimPaneId ? nvimRect : null;
  const zoomedPaneId = filledBy(activeWindow, useOnePane());
  const focusPaneId = zoomedPaneId ?? activeWindow?.panes[activeWindow.active_pane]?.id ?? null;
  // Close the surface when its pane is killed.
  const nvimPaneGone = nvimOpen && !nvimPane;
  useEffect(() => {
    if (nvimPaneGone) useStore.getState().setNvimOpen(false);
  }, [nvimPaneGone]);
  const vscodePane = allSessions.flatMap((s) => s.windows.flatMap((w) => w.panes)).find((p) => p.id === vscodePaneId);
  const vscodeInActiveWindow = !!activeWindow?.panes.some((p) => p.id === vscodePaneId);
  const vscodeShownRect = vscodeInActiveWindow && vscodeRect?.paneId === vscodePaneId ? vscodeRect : null;
  const vscodePaneGone = vscodeOpen && !vscodePane;
  useEffect(() => {
    if (vscodePaneGone) useStore.getState().setVscodeOpen(false);
  }, [vscodePaneGone]);
  const browserPane = allSessions.flatMap((s) => s.windows.flatMap((w) => w.panes)).find((p) => p.id === browserPaneId);
  const browserInActiveWindow = !!activeWindow?.panes.some((p) => p.id === browserPaneId);
  const browserShownRect = browserInActiveWindow && browserRect?.paneId === browserPaneId ? browserRect : null;
  const browserPaneGone = browserOpen && !browserPane;
  useEffect(() => {
    if (browserPaneGone) useStore.getState().setBrowserOpen(false);
  }, [browserPaneGone]);

  // Remember current session per tab (stored as name), and keep the
  // previously-active session name so `prefix + L` (last-session) can toggle
  // back to it — mirroring tmux's `switch-client -l`.
  // Their IDs too (`-id`), so a rename elsewhere, such as on the Sessions page, keeps them.
  useEffect(() => {
    if (currentSessionName) {
      const prevCurrent = sessionStorage.getItem('oodi-last-session');
      const prevId = sessionStorage.getItem('oodi-last-session-id');
      const id = useStore.getState().allSessions.find((s) => s.name === currentSessionName)?.id ?? null;
      // A renamed session is the same one: no previous session.
      if (prevCurrent && prevCurrent !== currentSessionName && !(id && prevId === id)) {
        sessionStorage.setItem('oodi-prev-session', prevCurrent);
        if (prevId) sessionStorage.setItem('oodi-prev-session-id', prevId);
        else sessionStorage.removeItem('oodi-prev-session-id');
      }
      sessionStorage.setItem('oodi-last-session', currentSessionName);
      if (id) sessionStorage.setItem('oodi-last-session-id', id);
      else sessionStorage.removeItem('oodi-last-session-id');
    }
  }, [currentSessionName]);
  // Sessions it knew only by name (before they were listed) get their IDs; `followRenames` keeps the names.
  useEffect(() => followRenames(allSessions), [allSessions, currentSessionName]);

  // Record MRU visit whenever the active session changes.
  useEffect(() => {
    if (!activeSessionId) return;
    recordSessionMruVisit(activeSessionId);
    // Leaving it is its last use.
    return () => recordSessionUse(activeSessionId);
  }, [activeSessionId]);

  // Only windows have a footer (status bar, key bar, or dock); pages have none.
  const footerSessionId = shownPage ? null : activeSessionId;

  const effectiveConfig = settingsOpen ? (configPreview ?? config) : config;
  useModalBackdrop(effectiveConfig);
  const wallpaper = effectiveConfig?.wallpaper_url ?? null;
  const wallpaperShaders = getWallpaperShaders(effectiveConfig);
  const wallpaperOpacity = getWallpaperOpacity(effectiveConfig);
  const wallpaperBlur = getWallpaperBlur(effectiveConfig);
  const wallpaperSaturate = getWallpaperSaturate(effectiveConfig);
  const wallpaperSpeed = getWallpaperSpeed(effectiveConfig);
  const wallpaperFps = getWallpaperFps(effectiveConfig);
  const wallpaperResolution = getWallpaperResolution(effectiveConfig);
  const wallpaperFollowsMouse = getWallpaperFollowsMouse(effectiveConfig);
  const wallpaperFollowsKeyboard = getWallpaperFollowsKeyboard(effectiveConfig);

  // Layout: a flex column owning the viewport. The pane region (flex:1) holds the
  // persistent SessionPool underneath, the pages or an in-place settings
  // overlay on top, and the other modal surfaces. The location bar sits above on desktop; in a window on
  // narrow screens, StatusBar sits below. Flexbox gives the region exactly "viewport minus bars" — the same shape
  // SessionView used to own, hoisted up one level so it survives navigation and
  // the keep-alive pool persists across session switches.
  return (
    <AppFrame send={send}>
      {hasShaderWallpaper(wallpaperShaders) ? (
        <ShaderWallpaper
          image={wallpaper}
          layers={wallpaperShaders}
          opacity={wallpaperOpacity}
          blur={wallpaperBlur}
          saturate={wallpaperSaturate}
          speed={wallpaperSpeed}
          fps={wallpaperFps}
          resolution={wallpaperResolution}
          animated={getAnimations(effectiveConfig) && wallpaperSpeed > 0}
          // Modal animations and first-time session mounts both compete with
          // the wallpaper for GPU time. Keep it stopped until that foreground
          // work has completed and the newly-visible terminals have painted.
          paused={modalOverlayActive}
          followsMouseCursor={wallpaperFollowsMouse}
          followsKeyboardInput={wallpaperFollowsKeyboard}
        />
      ) : wallpaper ? (
        <WallpaperImage url={wallpaper} opacity={wallpaperOpacity} blur={wallpaperBlur} saturate={wallpaperSaturate} />
      ) : null}
      <Layout
        header={
          desktop || config?.config_error || config?.state_errors.length || config?.automation_pause ? (
            <>
              {desktop && (
                // Where you are, on top of every page and window; it replaces the status bar here.
                <LayoutHeader padding={0} hasDivider className="btm-toolbar-glass">
                  <LocationBar route={shownPage} sessionId={activeSessionId} paneId={focusPaneId} send={send} />
                </LayoutHeader>
              )}
              {config?.config_error && <ConfigErrorBanner />}
              {!!config?.state_errors.length && <StateErrorBanner errors={config.state_errors} />}
              {config?.automation_pause && (
                <AutomationPausedBanner pause={config.automation_pause} team={config.team_url !== null} />
              )}
            </>
          ) : undefined
        }
        content={
          <LayoutContent data-toast-area isScrollable={false} padding={0} className="relative min-h-0 overflow-hidden">
            {/* The window view, with its recent windows view (prefix + w). */}
            <WindowView shown={!shownPage} shownWindowId={activeWindow?.id ?? null} send={send}>
              <SessionPool send={send} request={request} />
              {(nvimOpen || nvimMounted) && (
                <NvimSurface
                  config={effectiveConfig}
                  open={nvimOpen}
                  paneId={nvimPaneId}
                  rect={nvimOpen ? nvimShownRect : null}
                  focused={nvimOpen && nvimShownRect !== null && focusPaneId === nvimPaneId}
                  zoomed={!!nvimShownRect?.zoomed}
                  onActivate={() => {
                    if (activeSessionId && nvimPaneId)
                      send({ type: 'select_pane', session_id: activeSessionId, pane_id: nvimPaneId });
                  }}
                  activeSessionId={activeSessionId}
                  cwd={nvimPane?.cwd ?? null}
                />
              )}
              {(vscodeOpen || vscodeMounted) && (
                <VscodeSurface
                  key={vscodeEpoch}
                  config={effectiveConfig}
                  open={vscodeOpen}
                  paneId={vscodePaneId}
                  rect={vscodeOpen ? vscodeShownRect : null}
                  focused={vscodeOpen && vscodeShownRect !== null && focusPaneId === vscodePaneId}
                  zoomed={!!vscodeShownRect?.zoomed}
                  onActivate={() => {
                    if (activeSessionId && vscodePaneId)
                      send({ type: 'select_pane', session_id: activeSessionId, pane_id: vscodePaneId });
                  }}
                />
              )}
              {(browserOpen || browserMounted) && (
                <BrowserSurface
                  config={effectiveConfig}
                  open={browserOpen}
                  rect={browserOpen ? browserShownRect : null}
                  focused={browserOpen && browserShownRect !== null && focusPaneId === browserPaneId}
                  zoomed={!!browserShownRect?.zoomed}
                  onActivate={() => {
                    if (activeSessionId && browserPaneId)
                      send({ type: 'select_pane', session_id: activeSessionId, pane_id: browserPaneId });
                  }}
                />
              )}
            </WindowView>
            {pagesMounted && <PagesView route={shownPage} send={send} request={request} />}
            <Routes>
              <Route path="/" element={null} />
              <Route path="/s/:sessionName" element={<SessionView send={send} />} />
              <Route path="/s/:sessionName/w/:windowName" element={<SessionView send={send} />} />
              {/* The pages render above, outside the routes, so they stay mounted. */}
              {PAGES.map((tab) => (
                <Route key={tab} path={`/${tab}/*`} element={null} />
              ))}
              {/* Anything else, such as a retired /agents link, starts over at /. */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            {settingsOpen && config && <ConfigPage config={config} send={send} request={request} />}
            {/* Single Overlay. While / redirects, activeSessionId is null, so
            anchor to the last-visited session. */}
            {!settingsOpen && <Overlay sessionId={activeSessionId ?? keySessionId} send={send} config={config} />}
            {/* Go to (prefix + s), also above the pane region. */}
            {!settingsOpen && <GoTo send={send} />}
          </LayoutContent>
        }
        footer={
          footerSessionId && (!desktop || touch) ? (
            <LayoutFooter
              padding={0}
              // Phones' dock is cards over the wallpaper, not a bar.
              hasDivider={!phone}
              className={phone ? undefined : 'btm-toolbar-glass'}
              // Clear the home indicator and rounded screen corners; none above the keyboard.
              style={{ paddingBottom: 'var(--btm-safe-bottom, env(safe-area-inset-bottom, 0px))' }}
            >
              {phone ? (
                <PhoneDock sessionId={footerSessionId} send={send} />
              ) : (
                <>
                  {touch && <MobileKeyBar sessionId={footerSessionId} send={send} />}
                  {!desktop && <StatusBar sessionId={footerSessionId} send={send} />}
                </>
              )}
            </LayoutFooter>
          ) : undefined
        }
      />
    </AppFrame>
  );
}

const VERSION_MISMATCH_TOAST = 'version-mismatch';

export function App() {
  const { send, request, retry } = useControlSocket();
  const allSessions = useStore((s) => s.allSessions);
  const config = useStore((s) => s.config);
  const configPreview = useStore((s) => s.configPreview);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const effectiveConfig = settingsOpen ? (configPreview ?? config) : config;
  useFontLoader();
  useVisualViewport();
  const desktopVersion = useDesktopVersion();
  const serverVersion = config?.version;
  useEffect(() => {
    if (!desktopVersionMismatch(desktopVersion, serverVersion)) {
      dismissNotification(VERSION_MISMATCH_TOAST);
      return;
    }
    useStore.getState().showToast(`Version mismatch: app ${desktopVersion}, server ${serverVersion}`, 'attention', {
      persistent: true,
      id: VERSION_MISMATCH_TOAST,
    });
  }, [desktopVersion, serverVersion]);

  useEffect(() => {
    const family = effectiveConfig ? getTerminalFontFamily(effectiveConfig) : STARTUP_DISPLAY.fontFamily;
    const weight = String(effectiveConfig ? getTerminalFontWeight(effectiveConfig) : STARTUP_DISPLAY.fontWeight);
    document.documentElement.style.setProperty('--oodi-font', `"${family}", monospace`);
    document.documentElement.style.setProperty('--oodi-font-weight', weight);
  }, [effectiveConfig?.terminal?.fontFamily, effectiveConfig?.terminal?.fontWeight]);

  // The shown mode, which a preview or a light palette in the dark slot can change.
  const shownMode = effectiveConfig ? terminalColorMode(effectiveConfig.theme) : undefined;
  useEffect(() => {
    if (shownMode) setDesktopColorScheme(shownMode);
  }, [shownMode]);

  useEffect(() => {
    setPageBackground(
      effectiveConfig ? effectiveConfig.theme.background : STARTUP_THEME.background,
      getDesktopBackgroundOpacity(effectiveConfig),
    );
  }, [effectiveConfig?.theme, effectiveConfig?.desktop_background_opacity]);

  const blocked = useStore((s) => s.controlOutage?.blocking);
  if (allSessions.length === 0 || !config) {
    if (blocked) return <ConnectionBanner retry={retry} />;
    return (
      <VStack hAlign="center" vAlign="center" className="h-full bg-body">
        <Spinner size="xl" label="Connecting to oodi" />
      </VStack>
    );
  }

  return (
    // Navigation renders synchronously, so an action leaving the pages finds its panes shown.
    <BrowserRouter useTransitions={false}>
      <ConnectionBanner retry={retry} />
      <NotificationToasts />
      <KeyOverlay />
      <AppInner send={send} request={request} />
    </BrowserRouter>
  );
}
