import { AppFrame } from './components/AppFrame';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Navigate,
  Routes,
  Route,
  unstable_HistoryRouter as HistoryRouter,
  useNavigate,
  useLocation,
} from 'react-router-dom';
import { useStore } from './state/store';
import { useControlSocket } from './hooks/useControlSocket';
import { recordSessionMruVisit } from './state/sessionMru';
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
  lastWindowPath,
  parsePagePath,
  rememberPageRoute,
  sessionPath,
} from './lib/views';
import { useRecordVisits } from './hooks/useRecordVisits';
import { GoTo } from './components/GoTo';
import { ConnectionBanner, ReconnectingIndicator } from './components/ConnectionBanner';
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
import { ClientMessage, ControlRequest } from './protocol/messages';
import { useFontLoader } from './hooks/useFontLoader';
import { useModalBackdrop } from './hooks/useModalBackdrop';
import { setPageBackground } from './lib/desktopTransparency';
import { terminalColorMode } from './ui/tokens';
import { hasShaderWallpaper } from './lib/wallpaperCatalog';
import { desktopVersionMismatch, setDesktopColorScheme } from './lib/desktopApp';
import { dismissNotification } from './lib/notifications';
import { filledBy, useOnePane } from './hooks/useOnePane';
import { useDesktopVersion } from './hooks/useDesktopVersion';
import { useVisualViewport } from './hooks/useVisualViewport';
import { passesEntry, useLevels, usePlaceEntry } from './hooks/useLevel';
import { MobileKeyBar } from './components/MobileKeyBar';
import { usePhoneTrail } from './components/phone/PhoneBar';
import { PhoneEpic } from './components/phone/PhoneEpic';
import { PhoneMore } from './components/phone/PhoneMore';
import { usePhoneVisit } from './components/phone/useOverview';
import { PhoneOverview } from './components/phone/PhoneOverview';
import { PhoneTask } from './components/phone/PhoneTask';
import { PhoneWindowPlace, usePhonePane, usePhoneWindowBar } from './components/phone/PhoneWindow';
import { MORE_PATH } from './lib/phonePlaces';
import { levelNow, placeNow, steps, tabHistory } from './lib/steps';
import { NARROW_QUERY, PHONE_QUERY, TOUCH_QUERY } from './lib/touch';
import { Bar } from './ui/Bar';
import { CenteredPage } from './ui/CenteredPage';
import { LoadingText } from './ui/LoadingText';
import { Screen } from './ui/Screen';
import { useMediaQuery } from './ui/useMediaQuery';

function AppInner({ send, request }: { send: (msg: ClientMessage) => void; request: ControlRequest }) {
  const touch = useMediaQuery(TOUCH_QUERY);
  // Phones show one place at a time, in a `Screen`, without the bars and the nav.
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

  // Expose the router's navigate to code outside the router (the control
  // socket's OS-notification onclick) so clicking a notification jumps to the pane.
  const setNavigateFn = useStore((s) => s.setNavigateFn);
  const setControlSendFn = useStore((s) => s.setControlSendFn);
  useEffect(() => {
    setNavigateFn((path, { replace = false } = {}) => {
      const from = placeNow();
      steps.after(() => {
        // It would take the place of another.
        if (replace && placeNow() !== from) return;
        const { pathname, search } = window.location;
        const here = path === pathname + search;
        // Closing the level over it is enough.
        if (!here || !levelNow()) navigate(path, { replace: replace || here });
      });
    });
    setControlSendFn(send);
    return () => {
      setNavigateFn(null);
      setControlSendFn(null);
    };
  }, [navigate, send, setNavigateFn, setControlSendFn]);

  usePhoneTrail(phone);
  const visit = usePhoneVisit(phone);
  useLevels({ find: () => useStore.getState().setGoToOpen(true) });
  const { key: placeKey } = usePlaceEntry();

  // Turning a phone can match a tablet for a moment, which mustn't leave the phone's own places.
  const wasPhone = useRef(phone);
  if (phone) wasPhone.current = true;
  const phoneOnly = location.pathname === '/' || location.pathname === MORE_PATH;
  // Elsewhere / has no view of its own: open `start-view`, by default this tab's last session, else the most recently used one.
  const startView = config?.start_view ?? 'window';
  const hasSessions = allSessions.length > 0;
  useEffect(() => {
    if (phone || !phoneOnly || !hasSessions) return;
    const open = () => {
      const { allSessions } = useStore.getState();
      navigate(startView === 'page' ? lastPagePath() : lastWindowPath(allSessions), { replace: true });
    };
    if (!wasPhone.current) {
      open();
      return;
    }
    const timer = window.setTimeout(open, 1000);
    return () => window.clearTimeout(timer);
  }, [hasSessions, phoneOnly, navigate, startView, phone]);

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
  // Phones have their own pages for one task or epic.
  const phoneTask = phone ? (shownPage?.taskId ?? null) : null;
  const phoneEpic = phone ? (shownPage?.epicId ?? null) : null;
  const widePage = phoneTask === null && phoneEpic === null ? shownPage : null;
  // Mounted on first show and kept, hidden, like the session pool.
  const [pagesMounted, setPagesMounted] = useState(widePage !== null);
  if (widePage && !pagesMounted) setPagesMounted(true);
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
  // Their IDs too (`-id`), so a rename elsewhere keeps them.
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
  }, [activeSessionId]);

  usePhonePane(phone ? activeSession : null, send);
  const phoneBar = usePhoneWindowBar(phone ? activeWindow : undefined, send);

  // Only windows have a footer (status bar or key bar); pages have none.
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
      {desktop && (
        // Where you are, on top of every page and window; it replaces the status bar here.
        <Bar edge="top">
          <LocationBar route={shownPage} sessionId={activeSessionId} send={send} />
        </Bar>
      )}
      {config?.config_error && <ConfigErrorBanner />}
      {!!config?.state_errors.length && <StateErrorBanner errors={config.state_errors} />}
      {config?.automation_pause && (
        <AutomationPausedBanner pause={config.automation_pause} team={config.team_url !== null} />
      )}
      <div data-toast-area className="relative min-h-0 flex-1 overflow-hidden">
        {/* A phone's window has its place and bar around it. Elsewhere, and under a page, this is only a box, so the
            terminals stay mounted as either changes. */}
        <Screen
          place={
            phone && activeSession && activeWindow ? (
              <PhoneWindowPlace session={activeSession} window={activeWindow} send={send} />
            ) : null
          }
          bar={phoneBar}
          status={phone && <ReconnectingIndicator />}
        >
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
        </Screen>
        {phone && visit && location.pathname === '/' && (
          <PhoneOverview key={placeKey} visit={visit} send={send} request={request} />
        )}
        {phone && location.pathname === MORE_PATH && <PhoneMore key={placeKey} />}
        {phoneTask !== null && <PhoneTask key={placeKey} id={phoneTask} request={request} />}
        {phoneEpic !== null && <PhoneEpic key={placeKey} id={phoneEpic} request={request} />}
        {pagesMounted && <PagesView route={widePage} send={send} request={request} />}
        <Routes>
          <Route path="/" element={null} />
          <Route path={MORE_PATH} element={null} />
          <Route path="/sessions" element={<Navigate to={lastWindowPath(allSessions)} replace />} />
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
      </div>
      {footerSessionId && !phone && (!desktop || touch) && (
        <Bar edge="bottom" data-status-bar="">
          {touch && <MobileKeyBar sessionId={footerSessionId} send={send} />}
          {!desktop && <StatusBar sessionId={footerSessionId} send={send} />}
        </Bar>
      )}
    </AppFrame>
  );
}

const VERSION_MISMATCH_TOAST = 'version-mismatch';

export function App() {
  const [history] = useState(() => tabHistory(passesEntry));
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
      <CenteredPage>
        <LoadingText size="lg" className="flex">
          Connecting to oodi
        </LoadingText>
      </CenteredPage>
    );
  }

  return (
    // Navigation renders synchronously, so an action leaving the pages finds its panes shown.
    <HistoryRouter history={history} useTransitions={false}>
      <ConnectionBanner retry={retry} />
      <NotificationToasts />
      <KeyOverlay />
      <AppInner send={send} request={request} />
    </HistoryRouter>
  );
}
