import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PaneTerminal, PaneTerminalOptions } from '../lib/paneTerminal';
import { TerminalViewport } from './TerminalViewport';
import { usePaneTerminal } from '../hooks/usePaneTerminal';
import { chatOver, editorShown, recentWindowsCover, useStore } from '../state/store';
import { AgentStatus, LayoutRect, ClientConfig } from '../state/types';
import { ClientMessage } from '../protocol/messages';
import { STARTUP_THEME } from '../state/startupTheme';
import { activeLineColor } from '../ui/tokens';
import { PANE_HAIRLINE, ZOOMED_Z, paneRectStyle } from '../state/layout';
import { usePaneMotion } from '../lib/paneMotion';
import { PANE_CORNER_INSET, PaneCorner, PaneTitleBar } from './PaneTitleBar';
import { mix, withAlpha } from '../ui/color';
import { findPaneBorderStyle } from '../lib/paneSwitchBorder';
import { PaneBorderDraw } from './PaneBorderDraw';
import { useLatexScan, type PaneLatexMatch } from '../lib/latexScan';
import { LatexOverlay } from './LatexOverlay';
import { PaneWidget } from './PaneWidget';
import { PaneSearch } from './PaneSearch';
import { CONNECTION_STATE_LABEL } from '../lib/connectionState';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { isKeyboardOpen } from '../ui/keyboard';
import { LoadingText } from '../ui/LoadingText';
import { sessionMenuOpen } from '../lib/location';
import { PHONE_QUERY } from '../lib/touch';
import { useMediaQuery } from '../ui/useMediaQuery';
import { useWindowAttended } from '../lib/windowAttention';
import { desktopTransparency } from '../lib/desktopTransparency';
import { hasShaderWallpaper } from '../lib/wallpaperCatalog';
import {
  CONFIG_DEFAULTS,
  getAnimations,
  getPaneSwitchBorderSpeed,
  getPaneSwitchBorderStyle,
  getShowPaneTitles,
  getTerminalFontFamily,
  getTerminalFontSize,
} from '../state/configDefaults';

interface Props {
  sessionId: string;
  paneId: string;
  rect: LayoutRect;
  isActive: boolean;
  /** Pane title (OSC 0/2), shown in the title bar. */
  title?: string | null;
  /** Pane working directory (OSC 7), shown in the title bar. */
  cwd?: string | null;
  /** Server-authoritative semantic status for an agent in this pane. */
  agentStatus?: AgentStatus;
  /** `forgeKey` of the pane's repo and branch, if on one. */
  forgeKey?: string;
  /** The member who owns the pane, by id (team mode). */
  owner?: string;
  /** The pane's chat is hidden in this tab: shows it again. */
  onShowChat?: () => void;
  /** 0-based pane index within its window (layout order), shown as the badge. */
  paneIndex?: number;
  renderChat?: (titleBar: ReactNode) => ReactNode;
  /**
   * Whether this pane is shown right now — i.e. it's in the active window of the
   * active session. Panes of inactive windows (or of pooled-but-inactive
   * sessions) stay mounted (the keep-alive pool) but are hidden with
   * `display:none` and paused so switches don't tear down and rebuild
   * emulators. See SessionPane for the pool rationale.
   */
  visible: boolean;
  /** True when this pane is the sole, fullscreen-zoomed pane of its window. */
  isZoomed?: boolean;
  /** Only the active pane shows on narrow screens and phones. */
  onePane?: boolean;
  /** Draft config applied locally while the settings overlay is open. */
  previewConfig?: ClientConfig | null;
  /**
   * Shared paneId→Terminal map owned by SessionPane. The pane registers its
   * Terminal here so SessionPane can authoritatively focus the active pane after
   * a window switch (see the focus race note in SessionPane).
   */
  registry?: Map<string, PaneTerminal>;
  send: (msg: ClientMessage) => void;
}

const FONT_FALLBACK = 'Symbols Nerd Font Mono, Menlo, Monaco, monospace';

export function buildFontFamily(configured: string): string {
  return `${configured}, ${FONT_FALLBACK}`;
}

export function buildTerminalOptions(config: ClientConfig | null): PaneTerminalOptions | null {
  if (!config) return null;
  const t = config.terminal;
  return {
    fontSize: getTerminalFontSize(config),
    fontFamily: buildFontFamily(getTerminalFontFamily(config)),
    fontWeight: t?.fontWeight ?? CONFIG_DEFAULTS.terminal.fontWeight,
    theme: config?.theme ?? STARTUP_THEME,
    cursorBlink: t?.cursorBlink ?? CONFIG_DEFAULTS.terminal.cursorBlink,
    scrollback: t?.scrollback ?? CONFIG_DEFAULTS.terminal.scrollback,
    disableStdin: t?.disableStdin ?? undefined,
  };
}

export function terminalTransparency(config: ClientConfig | null): boolean {
  if (!config) return false;
  // Let wallpapers and the desktop backdrop show through the terminal.
  const hasWallpaper = config.wallpaper != null || hasShaderWallpaper(config.wallpaper_shaders);
  return config.terminal?.allowTransparency ?? (hasWallpaper || desktopTransparency);
}

// Only construction options belong in the emulator lifetime key.
export function useTerminalOptions(config: ClientConfig | null) {
  const options = buildTerminalOptions(config);
  const key = JSON.stringify(options ? { ...options, theme: undefined } : null);
  return useMemo(
    () => options,
    // The theme is applied in place; only the key rebuilds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
}

export function TerminalPane({
  sessionId,
  paneId,
  rect,
  isActive,
  title,
  cwd,
  agentStatus,
  forgeKey,
  owner,
  onShowChat,
  paneIndex,
  renderChat,
  visible,
  isZoomed = false,
  onePane = false,
  previewConfig = null,
  registry,
  send,
}: Props) {
  const outerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const storeConfig = useStore((s) => s.config);
  const config = previewConfig ?? storeConfig;
  const overlay = useStore((s) => s.overlay);
  const recentWindowsCovered = useStore(recentWindowsCover);
  const goToOpen = useStore((s) => s.goToOpen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  // A popup over this pane's window owns the keyboard.
  const popupShown = useStore((s) => s.popupShown !== null);
  const phone = useMediaQuery(PHONE_QUERY);
  // Whether an editor or browser surface covers this pane. A computer's editor doesn't on a phone.
  const nvimOpen = useStore(
    (s) =>
      (s.nvimOpen && s.nvimPaneId === paneId) ||
      (s.vscodeOpen && s.vscodePaneId === paneId) ||
      (s.browserOpen && s.browserPaneId === paneId) ||
      (!phone && editorShown(s, paneId)),
  );
  const fileBrowserOpen = useStore((s) => s.fileBrowserOpen && s.fileBrowserPaneId === paneId);
  // The chat over this pane focuses its own input.
  const chatCovers = useStore((s) => chatOver(s, paneId));
  // A phone shows one thing at a time, so a dialog covers the terminal too, which then gives up its fit.
  const dialogCovers = phone && (settingsOpen || !!overlay || popupShown);
  const termOptions = useTerminalOptions(config);
  // A pane under the built-in Neovim keeps its geometry but needn't render.
  const rendering = visible && !nvimOpen;
  // Only a page in use takes the size from other viewers.
  const attended = useWindowAttended();
  // Set below; the socket handler calls it after each write to rescan for LaTeX.
  const latexPokeRef = useRef<() => void>(() => {});
  const terminalView = usePaneTerminal({
    containerRef,
    paneId,
    termOptions,
    visibleRef,
    registry,
    onWriteRef: latexPokeRef,
    shown: rendering && !chatCovers && !dialogCovers,
    autoClaim: onePane && rendering && attended,
  });

  const { term, termRef, fitRef, claimRef, clipped, dims, connection, connectionError, initialReplayRendered } =
    terminalView;
  usePaneMotion(outerRef, rect, terminalView.viewportRef);

  // LaTeX detection (lib/latexDetect.ts).
  const { matches: latexMatches, poke: latexPoke } = useLatexScan(term, rendering);
  latexPokeRef.current = latexPoke;
  const latexOpen = useStore((s) => s.latexPanes.has(paneId));
  // A phone's place offers them.
  const latexCount = latexMatches.length;
  useEffect(() => {
    useStore.getState().setLatexCount(paneId, latexCount);
    return () => useStore.getState().setLatexCount(paneId, 0);
  }, [paneId, latexCount]);
  const forge = useStore((s) => (forgeKey ? s.forges.get(forgeKey) : undefined));
  const ownerName = useStore((s) => (owner ? s.memberNames.get(owner) : undefined));
  const searchOpen = useStore((s) => s.searchPaneId === paneId);
  const widget = useStore((s) => s.widgets.find((widget) => widget.pane_id === paneId));
  const widgetId = widget?.id ?? null;
  const toggleLatex = () => useStore.getState().toggleLatex(paneId);
  const highlightLatex = (match: PaneLatexMatch | null) => {
    if (!term) return;
    if (!match) return term.clearDecorations();
    const background = withAlpha(config?.theme?.yellow ?? STARTUP_THEME.yellow, 0.35);
    term.setDecorations(match.cells.map((cell) => ({ ...cell, background })));
  };
  // Highlights hold absolute buffer lines, which go stale on any rescan.
  useEffect(() => {
    term?.clearDecorations();
  }, [term, latexOpen, latexMatches]);

  // Park / wake the terminal as it leaves / enters the active window. Hidden
  // panes stay mounted (their socket keeps streaming into the WASM terminal) but
  // pausing stops painting so they cost ~0 CPU. On the way back in we
  // resume and fit: the container regained its real size, and if the pane was
  // first created while hidden it may still be unconnected — fit() drives the
  // ResizeObserver, which then opens the socket at the correct cols/rows.
  useEffect(() => {
    if (!term) return;
    term.setPaused(!rendering);
    if (rendering) fitRef.current?.();
  }, [rendering, term]);

  const allowTransparency = terminalTransparency(config);
  useEffect(() => {
    term?.setTransparent(allowTransparency);
  }, [allowTransparency, term]);

  // One-shot draw of the focus line on the pane you switch to (`pane-switch-border`,
  // style-selectable, `wipe` by default; null = disabled). Pure CSS, keyed
  // on this nonce so the element remounts and replays on every activation:
  // pane-to-pane nav, and a window/session switch (where the newly active pane
  // goes visible+active in one update). The nonce doubles as a mounted flag — bumped on activation,
  // cleared once the draw+fade has run so an idle pane carries no leftover node.
  const paneSwitchBorderStyleId = getPaneSwitchBorderStyle(config);
  const paneSwitchBorderStyle = paneSwitchBorderStyleId ? findPaneBorderStyle(paneSwitchBorderStyleId) : null;
  const paneSwitchBorderSpeed = getPaneSwitchBorderSpeed(config);
  const [borderTraceNonce, setBorderTraceNonce] = useState(0);
  const prevIsActiveForBorderTrace = useRef(isActive);
  // Layout effect so the line is hidden before the first paint of an activation.
  useLayoutEffect(() => {
    const wasActive = prevIsActiveForBorderTrace.current;
    prevIsActiveForBorderTrace.current = isActive;
    if (wasActive || !isActive || !visible) return;
    if (!paneSwitchBorderStyle || !getAnimations(config)) return;
    setBorderTraceNonce((nonce) => nonce + 1);
    const done = setTimeout(() => setBorderTraceNonce(0), (paneSwitchBorderSpeed + 0.35) * 1000);
    return () => clearTimeout(done);
  }, [isActive, visible, config?.animations, paneSwitchBorderStyleId, paneSwitchBorderSpeed]);

  // Themes apply in place.
  useEffect(() => {
    term?.setTheme(config?.theme ?? STARTUP_THEME);
  }, [config?.theme, term]);
  useEffect(() => {
    term?.setCursorHidden(!isActive);
  }, [isActive, term]);

  // Focus when this pane becomes active (false→true transition, including mount),
  // when its initial replay finishes, or when an overlay closes while this pane
  // is active. Blur when it is inactive, not yet ready for keyboard input, or a
  // modal surface or pane search owns the keyboard.
  // Tracking the previous value prevents the old active pane from re-stealing
  // focus while a select_pane command is still in flight to the server.
  const prevIsActive = useRef(false);
  const prevOverlay = useRef(overlay);
  const prevFileBrowser = useRef(fileBrowserOpen);
  const prevPopupShown = useRef(popupShown);
  const prevNvimOpen = useRef(nvimOpen);
  const prevChatCovers = useRef(chatCovers);
  const prevSearchOpen = useRef(searchOpen);
  const prevWidgetId = useRef(widgetId);
  const prevInitialReplayRendered = useRef(false);
  useEffect(() => {
    const wasActive = prevIsActive.current;
    const hadOverlay = prevOverlay.current;
    const hadFileBrowser = prevFileBrowser.current;
    const hadPopup = prevPopupShown.current;
    const hadNvimOpen = prevNvimOpen.current;
    const hadChat = prevChatCovers.current;
    const widgetChanged = prevWidgetId.current !== widgetId;
    const hadSearchOpen = prevSearchOpen.current;
    const hadRenderedInitialReplay = prevInitialReplayRendered.current;
    prevIsActive.current = isActive;
    prevOverlay.current = overlay;
    prevFileBrowser.current = fileBrowserOpen;
    prevPopupShown.current = popupShown;
    prevNvimOpen.current = nvimOpen;
    prevChatCovers.current = chatCovers;
    prevSearchOpen.current = searchOpen;
    prevWidgetId.current = widgetId;
    prevInitialReplayRendered.current = initialReplayRendered;

    const keyboardOwnedElsewhere =
      settingsOpen ||
      overlay ||
      recentWindowsCovered ||
      goToOpen ||
      fileBrowserOpen ||
      popupShown ||
      nvimOpen ||
      chatCovers ||
      searchOpen;

    if (!isActive || keyboardOwnedElsewhere || !initialReplayRendered) {
      termRef.current?.blur();
      return;
    }

    const becameActive = !wasActive;
    const replayFinished = !hadRenderedInitialReplay;
    const overlayClosed =
      (!overlay && !!hadOverlay) ||
      (!fileBrowserOpen && hadFileBrowser) ||
      (!popupShown && hadPopup) ||
      (!nvimOpen && hadNvimOpen) ||
      (!chatCovers && hadChat) ||
      (!searchOpen && hadSearchOpen);
    // A phone's keyboard opens only for Type or a tap, and stays after a widget.
    if (phone && !widgetId && !(widgetChanged && isKeyboardOpen())) return;
    if ((becameActive || replayFinished || overlayClosed || widgetChanged) && !sessionMenuOpen()) {
      termRef.current?.focus();
    }
  }, [
    isActive,
    settingsOpen,
    overlay,
    recentWindowsCovered,
    goToOpen,
    fileBrowserOpen,
    popupShown,
    nvimOpen,
    chatCovers,
    searchOpen,
    widgetId,
    initialReplayRendered,
  ]);

  // When the user clicks this pane, tell the backend to make it active so the
  // border and server-side state stay in sync with DOM focus.
  const onMouseDown = () => {
    if (!isActive) send({ type: 'select_pane', session_id: sessionId, pane_id: paneId });
  };

  const borderActive = activeLineColor(config?.theme ?? STARTUP_THEME);
  const borderInactive = config?.theme?.selectionBackground ?? STARTUP_THEME.selectionBackground;
  const borderZoomed = config?.theme?.magenta ?? STARTUP_THEME.magenta;
  const borderColor = isZoomed ? borderZoomed : isActive ? borderActive : borderInactive;
  // Near-white leading edge for the `sweep` style.
  const borderEdgeColor = mix(borderColor, '#ffffff', 0.7);
  const animations = getAnimations(config);
  const showTitle = getShowPaneTitles(config) && !phone;
  const termFont = getTerminalFontSize(config);
  const notification = useStore(
    (s) =>
      s.allSessions
        .find((session) => session.id === sessionId)
        ?.windows.flatMap((win) => win.panes)
        .find((pane) => pane.id === paneId)?.unread ?? null,
  );

  // A quick connect (a new pane, a reconnect) shows no label, which would
  // only flash by.
  const [slowConnection, setSlowConnection] = useState(false);
  useEffect(() => {
    setSlowConnection(false);
    if (connection === 'connected') return;
    const timer = window.setTimeout(() => setSlowConnection(true), 1000);
    return () => window.clearTimeout(timer);
  }, [connection]);
  const borderPlaying = borderTraceNonce > 0 && animations && paneSwitchBorderStyle !== null;

  const titleProps = {
    index: paneIndex ?? 0,
    title,
    cwd,
    forge,
    cols: dims?.cols ?? null,
    rows: dims?.rows ?? null,
    isActive,
    notification,
    owner: ownerName,
  };
  const terminal = (
    <div
      ref={outerRef}
      data-pane-id={paneId}
      // Unseen under them, so no key may reach its shell.
      inert={nvimOpen || chatCovers}
      data-pane-inactive={!isActive || undefined}
      onMouseDown={onMouseDown}
      style={{
        // Panes of inactive windows stay mounted but hidden (the keep-alive
        // pool). display:none detaches them from layout so they don't paint or
        // intercept clicks; the pause effect stops their painting.
        display: visible ? 'flex' : 'none',
        // Preserve terminal geometry and sockets beneath the transparent editor.
        opacity: nvimOpen ? 0 : undefined,
        flexDirection: 'column',
        position: 'absolute',
        ...paneRectStyle(rect),
        boxShadow: PANE_HAIRLINE,
        overflow: 'hidden',
        caretColor: 'transparent',
        // A zoomed pane fills the grid and must paint over the panes it covers
        // (which stay mounted).
        zIndex: isZoomed ? ZOOMED_Z : undefined,
        // Opaque over the panes it moves across; transparent terminals hide them instead (`SessionPane`).
        background: isZoomed && !allowTransparency ? (config?.theme ?? STARTUP_THEME).background : undefined,
      }}
    >
      {connection !== 'connected' && (slowConnection || connectionError) && (
        <LoadingText loading={!connectionError} className="absolute inset-0 z-30 justify-center">
          {connectionError ?? CONNECTION_STATE_LABEL[connection]}
        </LoadingText>
      )}
      {showTitle && (
        <PaneTitleBar
          {...titleProps}
          agentStatus={agentStatus}
          latexCount={latexMatches.length}
          latexOpen={latexOpen}
          onToggleLatex={toggleLatex}
          onShowChat={onShowChat}
        />
      )}
      {!showTitle && !phone && (
        <PaneCorner
          index={paneIndex ?? 0}
          status={agentStatus}
          forge={forge}
          isActive={isActive}
          latexCount={latexOpen ? 0 : latexMatches.length}
          onToggleLatex={toggleLatex}
          onShowChat={onShowChat}
          owner={ownerName}
        />
      )}
      {/* Focus line, along the top edge — only rendered on the active/zoomed pane so mounting it
          replays its bloom on every focus change without needing a key trick. */}
      {(isActive || isZoomed) && !phone && (
        <div
          data-pane-line
          className={cn(
            'pointer-events-none absolute inset-x-0 top-0 z-1 h-0.5',
            animations && 'btm-pane-bloom',
            borderPlaying && 'invisible',
          )}
          style={{ background: borderColor }}
        />
      )}
      {/* One-shot pane-switch draw. Keyed on the nonce so React remounts
          it (restarting its CSS animation) on each activation. It draws the
          focus line itself, which stays hidden until the draw unmounts. */}
      {borderPlaying && (isActive || isZoomed) && !phone && (
        <PaneBorderDraw
          key={borderTraceNonce}
          className={paneSwitchBorderStyle.className}
          color={borderColor}
          edge={borderEdgeColor}
          seconds={paneSwitchBorderSpeed}
        />
      )}
      {/* The terminal fills the space below the (optional) title bar. inset-style
          padding around it keeps a small gutter so glyphs don't touch the border. */}
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        <TerminalViewport
          containerRef={containerRef}
          terminal={terminalView}
          className={phone ? 'inset-x-2 inset-y-1' : showTitle ? undefined : PANE_CORNER_INSET}
        />
        {clipped && rendering && initialReplayRendered && !phone && !onePane && (
          // Another viewer sized the PTY larger than this pane, so it's clipped.
          // One-pane mode claims instead (`autoClaim`).
          // Touchscreens show it at the top, clear of the key bar.
          <div className="absolute bottom-3 left-1/2 z-25 -translate-x-1/2 pointer-coarse:top-3 pointer-coarse:bottom-auto">
            <Button
              variant="floating"
              size="sm"
              tooltip="Another viewer set this pane's size"
              // The button goes once the claim lands; the terminal keeps focus.
              onClick={() => {
                termRef.current?.focus();
                claimRef.current?.();
              }}
            >
              Fit to this screen
            </Button>
          </div>
        )}
        {widget && term && initialReplayRendered && (
          // Under a popup it can't be used, so callers fall back unless it's shown later.
          <PaneWidget
            key={widget.id}
            id={widget.id}
            kind={widget.kind}
            term={term}
            shown={rendering && !popupShown}
            send={send}
          />
        )}
        {searchOpen && term && (
          <PaneSearch
            belowCorner={!showTitle && !phone}
            term={term}
            theme={config?.theme ?? null}
            onClose={() => useStore.getState().setSearchPaneId(null)}
          />
        )}
        {latexOpen && (
          <LatexOverlay
            theme={config?.theme ?? null}
            termFont={termFont}
            matches={latexMatches}
            onHover={highlightLatex}
            onClose={toggleLatex}
          />
        )}
      </div>
    </div>
  );
  return (
    <>
      {terminal}
      {renderChat?.(showTitle && <PaneTitleBar {...titleProps} />)}
    </>
  );
}
