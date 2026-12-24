import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PaneTerminal as Terminal } from '../lib/paneTerminal';
import { Dialog } from '@astryxdesign/core/Dialog';
import { TerminalPane, terminalTransparency } from './TerminalPane';
import { NativeEditor } from './NativeEditor';
import { ChatSurface } from './ChatSurface';
import { workspaceFolder } from '../lib/vscodeFolder';
import { FileBrowserOverlay } from './FileBrowserOverlay';
import { PopupDialog } from './PopupDialog';
import { PaneMinimap } from './PaneMinimap';
import { dialogSize } from '../lib/dialogSize';
import { ProcessOverlay } from './ProcessOverlay';
import { ClientConfig, LayoutRect } from '../state/types';
import {
  computeRectsAndDividers,
  dividerStyle,
  PANE_GAP,
  paneIdsInOrder,
  paneRectStyle,
  ZOOMED_Z,
  type Bounds,
} from '../state/layout';
import { animateGhost, usePaneMotion } from '../lib/paneMotion';
import { ClientMessage } from '../protocol/messages';
import { forgeKey, recentWindowsCover, useStore } from '../state/store';
import { STARTUP_THEME } from '../state/startupTheme';
import { recordWindowMruVisit } from '../state/windowMru';
import { sessionMenuOpen } from '../lib/location';
import { useWindowAttended } from '../lib/windowAttention';
import { NARROW_QUERY, PHONE_QUERY } from '../lib/touch';
import { DIVIDER_TOUCH_TARGET } from '../hooks/useSidebarResize';
import { useDividerDrag } from '../hooks/useDividerDrag';
import { useLayoutMotion } from '../hooks/useLayoutMotion';
import { filledBy, useOnePane } from '../hooks/useOnePane';
import { useMediaQuery } from '@astryxdesign/core/hooks';

interface Props {
  sessionId: string;
  /**
   * Whether this session is the one currently shown. SessionPane renders a
   * TerminalPane for *every* pane across *all* windows of its session (the
   * keep-alive pool) and shows them only while this is the active session *and*
   * the pane is in its active window; everything else stays mounted-but-hidden
   * so switches don't tear down and rebuild emulators.
   *
   * SessionPool mounts one SessionPane per pooled session (keyed by sessionId)
   * and keeps it mounted across session switches, so the keep-alive pool now
   * spans the last-N sessions, not just one. Reading the session's own state
   * from the store (rather than via props) lets a pooled-but-inactive session
   * keep re-rendering as the server pushes window/pane changes.
   */
  isActiveSession: boolean;
  /** Draft config applied locally to this active session while settings are open. */
  previewConfig: ClientConfig | null;
  send: (msg: ClientMessage) => void;
  request: (msg: ClientMessage) => Promise<string | null>;
}

export function SessionPane({ sessionId, isActiveSession, previewConfig, send, request }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const overlay = useStore((s) => s.overlay);
  // The recent windows view owns the keyboard from opening until the panes show again.
  const recentWindowsCovered = useStore(recentWindowsCover);
  const goToOpen = useStore((s) => s.goToOpen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const paneNumbersVisible = useStore((s) => s.paneNumbersVisible);
  const fileBrowserOpen = useStore((s) => s.fileBrowserOpen);
  const nvimPaneId = useStore((s) => (s.nvimOpen ? s.nvimPaneId : null));
  const vscodePaneId = useStore((s) => (s.vscodeOpen ? s.vscodePaneId : null));
  const browserPaneId = useStore((s) => (s.browserOpen ? s.browserPaneId : null));
  const chatHidden = useStore((s) => s.chatHidden);
  const pageEditorPaneId = useStore((s) => s.pageEditorPaneId);
  const fileBrowserPaneId = useStore((s) => s.fileBrowserPaneId);
  const fileBrowserCwd = useStore((s) => s.fileBrowserCwd);
  const fileBrowserMode = useStore((s) => s.fileBrowserInitialMode);
  const storeConfig = useStore((s) => s.config);
  const config = previewConfig ?? storeConfig;

  // Read this session's own state from the store. Subscribing to allSessions
  // (rather than receiving windows via props) means a pooled-but-inactive
  // session keeps re-rendering as the server pushes window/pane changes, so its
  // pool stays current and a switch-back shows up-to-date layout immediately.
  const session = useStore((s) => s.allSessions.find((sess) => sess.id === sessionId));
  const windows = session?.windows ?? [];
  const activeWindow = session ? windows[session.active_window] : undefined;
  const activePaneId = activeWindow?.panes[activeWindow.active_pane]?.id ?? null;
  const narrow = useMediaQuery(NARROW_QUERY);
  // Phones get PhoneDock in place of the key bar and status bar.
  const phone = useMediaQuery(PHONE_QUERY);
  // Narrow screens and phones show only the active pane, as if zoomed (locally), with a minimap to switch.
  const onePane = useOnePane();
  const zoomedPaneId = filledBy(activeWindow, onePane);
  const focusedPane = activeWindow?.panes.find((pane) => pane.id === (zoomedPaneId ?? activePaneId));
  // A popup over the active pane, else the newest over another pane of the window.
  const popups = useStore((s) => s.popups);
  const shownPopup = isActiveSession
    ? (popups.find((popup) => popup.pane_id === activePaneId) ??
      [...popups].reverse().find((popup) => activeWindow?.panes.some((pane) => pane.id === popup.pane_id)))
    : undefined;
  const popupOpen = shownPopup !== undefined;
  const chatOverFocused = !!focusedPane?.chat && !chatHidden.has(focusedPane.id);
  const focusedAgentState = focusedPane?.agent_status.state ?? null;
  // Chats keep permission requests marked. A turn alert can outlive its waiting state.
  const acknowledge = chatOverFocused
    ? focusedPane?.unread?.neutral
    : focusedPane?.unread != null || focusedAgentState === 'done';
  const attended = useWindowAttended();

  // Lazy-but-sticky pool membership. We don't mount *every* window's panes the
  // instant a session is entered — that would just move the mount-cost burst to
  // session entry. Instead a window joins the pool the first time it becomes
  // active and then stays (its panes keep streaming, paused, off-screen).
  // So the first switch to a never-seen window costs the same as today; every
  // switch back is instant. Keyed by window id (stable across reorders).
  const [mountedWindowIds, setMountedWindowIds] = useState<Set<string>>(
    () => new Set(activeWindow ? [activeWindow.id] : []),
  );
  useEffect(() => {
    if (!activeWindow || mountedWindowIds.has(activeWindow.id)) return;
    setMountedWindowIds((prev) => new Set(prev).add(activeWindow.id));
  }, [activeWindow?.id]);

  // Record window-level MRU as the active window changes, but only for the shown
  // session — a pooled background session keeps re-rendering on server pushes and
  // must not reorder the grid. This is the one place "the active window of the
  // active session" is observed, so it's the natural recording point.
  useEffect(() => {
    if (isActiveSession && activeWindow) recordWindowMruVisit(activeWindow.id);
  }, [isActiveSession, activeWindow?.id]);

  // Shared map of every mounted pane's Terminal. Each TerminalPane registers
  // itself here on mount and removes itself on unmount.
  const registryRef = useRef<Map<string, Terminal>>(new Map());

  // Authoritatively focus the active pane after the active pane / layout
  // changes, after all child TerminalPane effects (splits, pane navigation,
  // window switches). A pane that is still opening focuses itself once its
  // replay is shown (TerminalPane's focus effect).
  // While a pane is zoomed it is the one shown and must hold focus, even though
  // the covered panes stay mounted — focus it instead of the active pane.
  // Gated on isActiveSession: with the pool now spanning several sessions, N
  // SessionPanes coexist and only the visible one may grab keyboard focus —
  // otherwise a background session's panes would steal it on every server push.
  // Switching sessions flips isActiveSession→true here, re-running this effect
  // so the newly-shown session re-asserts focus.
  // A config update also rebuilds every Terminal (see TerminalPane's termOptions
  // effect), so re-run for it even when activePaneId is unchanged.
  // While a modal or the recent windows view is open it owns the keyboard, so don't focus
  // a pane or mark it seen; the recent windows view hides the panes until the picked
  // window shows. Go to's dialog restores focus to <body> as it closes
  // (TerminalPane blurred before it opened), so focus after it.
  const dialogOpen = recentWindowsCovered || goToOpen;
  const prevDialogOpen = useRef(dialogOpen);
  useEffect(() => {
    const dialogClosed = prevDialogOpen.current && !dialogOpen;
    prevDialogOpen.current = dialogOpen;
    const focusId = zoomedPaneId ?? activePaneId;
    // Don't steal focus into the terminal while the file browser occupies that pane.
    const browserOwnsActivePane = fileBrowserOpen && fileBrowserPaneId === focusId;
    // Editors and browsers cover the pane.
    const nvimOwnsActivePane =
      nvimPaneId === focusId || vscodePaneId === focusId || browserPaneId === focusId || !!focusedPane?.editor.shown;
    if (
      settingsOpen ||
      overlay ||
      recentWindowsCovered ||
      goToOpen ||
      browserOwnsActivePane ||
      nvimOwnsActivePane ||
      popupOpen ||
      !focusId ||
      !isActiveSession
    ) {
      return;
    }
    // A hidden or unfocused tab must not mark the pane as seen.
    if (attended && acknowledge) {
      send({ type: 'acknowledge_pane', pane_id: focusId });
    }
    // A visible chat acknowledges the pane but keeps keyboard focus.
    if (chatOverFocused || sessionMenuOpen()) return;
    registryRef.current.get(focusId)?.focus();
    if (dialogClosed) {
      const id = window.setTimeout(() => registryRef.current.get(focusId)?.focus(), 0);
      return () => window.clearTimeout(id);
    }
  }, [
    activePaneId,
    zoomedPaneId,
    overlay,
    recentWindowsCovered,
    goToOpen,
    fileBrowserOpen,
    fileBrowserPaneId,
    nvimPaneId,
    vscodePaneId,
    browserPaneId,
    focusedPane?.editor.shown,
    chatOverFocused,
    isActiveSession,
    settingsOpen,
    previewConfig,
    focusedAgentState,
    acknowledge,
    attended,
    send,
    config,
    popupOpen,
  ]);

  // Lay out only the active window. Panes of other windows are kept mounted but
  // hidden, so they need no rect of their own.
  const shownWindowId = isActiveSession && activeWindow ? activeWindow.id : null;
  const { overrides, onDividerPointerDown } = useDividerDrag({
    sessionId,
    windowId: shownWindowId,
    layout: activeWindow?.layout,
    zoomed: !!zoomedPaneId,
    containerRef,
    request,
  });
  const layoutRects = activeWindow
    ? computeRectsAndDividers(activeWindow.layout, { top: 0, left: 0, width: 100, height: 100 }, overrides)
    : { rects: [], dividers: [] };
  const { dividers } = layoutRects;
  const { rects, rectByPane, ghosts, removeGhost, settling } = useLayoutMotion({
    windowId: shownWindowId,
    layout: activeWindow?.layout,
    filled: zoomedPaneId,
    onePane,
    rects: layoutRects.rects,
    containerRef,
  });
  const HIDDEN: LayoutRect = { paneId: '', top: 0, left: 0, width: 100, height: 100 };

  // display-panes (prefix + q): map each pane id to its layout-order index, the
  // number shown over it and the digit that selects it (see useKeybindings).
  const paneNumberById = new Map(
    activeWindow ? paneIdsInOrder(activeWindow.layout).map((id, i) => [id, i] as const) : [],
  );
  const showPaneNumbers = isActiveSession && paneNumbersVisible;
  // A zoomed pane (or the one narrow screens show) fills the window.
  const numberRects = zoomedPaneId ? rects.filter((rect) => rect.paneId === zoomedPaneId) : rects;
  // A zoom's motion shows the other panes under the opaque moving box until it
  // settles. A transparent one would show them through, so they hide meanwhile.
  const opaque = !terminalTransparency(config);
  const unzooming = rects.some((rect) => rect.zoomed && rect.paneId !== zoomedPaneId);
  const othersShown = opaque ? !zoomedPaneId || settling : !zoomedPaneId && !unzooming;

  // Phones show it in PhoneDock, below the panes.
  const minimap =
    isActiveSession && onePane && !phone && activeWindow && activeWindow.panes.length > 1
      ? {
          rects: layoutRects.rects,
          panes: activeWindow.panes,
          activePaneId: zoomedPaneId ?? activePaneId,
          numbers: paneNumberById,
          theme: config?.theme ?? STARTUP_THEME,
          onSelect: (paneId: string) => send({ type: 'select_pane', session_id: sessionId, pane_id: paneId }),
        }
      : null;
  // A chat shown over the pane docks it beside its composer, which it would cover.
  const minimapInChat =
    chatOverFocused &&
    !!focusedPane &&
    focusedPane.id !== nvimPaneId &&
    focusedPane.id !== vscodePaneId &&
    focusedPane.id !== browserPaneId;

  // Place the Neovim and VS Code surfaces over their panes while this session is shown.
  const pinnedRect = (paneId: string | null): LayoutRect | null =>
    paneId === null || (!othersShown && paneId !== zoomedPaneId) ? null : (rectByPane.get(paneId) ?? null);
  // Keyed on the whole rect: a `from` must also go once consumed, or showing
  // the surface again would replay its motion.
  const nvimRect = pinnedRect(nvimPaneId);
  useLayoutEffect(() => {
    if (isActiveSession) useStore.getState().setNvimRect(nvimRect);
  }, [isActiveSession, JSON.stringify(nvimRect)]);
  const vscodeRect = pinnedRect(vscodePaneId);
  useLayoutEffect(() => {
    if (isActiveSession) useStore.getState().setVscodeRect(vscodeRect);
  }, [isActiveSession, JSON.stringify(vscodeRect)]);
  const browserRect = pinnedRect(browserPaneId);
  useLayoutEffect(() => {
    if (isActiveSession) useStore.getState().setBrowserRect(browserRect);
  }, [isActiveSession, JSON.stringify(browserRect)]);
  // Surfaces over panes are revealed by a clip, which can't draw the moving box.
  const zoomFrames = isActiveSession ? [nvimRect, vscodeRect, browserRect].filter((rect) => rect?.zoomed) : [];

  // The keep-alive pool: one TerminalPane per pane across *every* window of the
  // session, keyed by paneId so the instance survives window switches (same key
  // → React reuses it, no unmount/remount). Only the active window's panes are
  // visible; the rest are display:none + paused by TerminalPane. Switching
  // windows is then just pause/resume + reposition — no emulator teardown,
  // no pane-socket reconnect, no scrollback replay.

  // Zoom is rendered by overlaying the zoomed pane at full size on top of the
  // others rather than swapping the tree to a single pane. Keeping every pane
  // mounted makes zoom toggle instant: no Terminal teardown, no pane-socket
  // reconnect, no scrollback replay. The zoomed pane's container grows to fill
  // the grid, so its ResizeObserver resizes the PTY exactly as a
  // mounted-from-scratch zoomed pane would. Its box grows from its layout rect
  // over the other panes, hidden once it settles. Dividers are dropped while
  // zoomed and unzooming: they'd sit under the overlay and resizing a hidden
  // split makes no sense.

  return (
    <div
      ref={containerRef}
      style={{
        // Every pooled SessionPane overlays the same region (absolute inset:0);
        // only the active session's is shown. display:none on the whole root
        // hides an inactive session's panes and dividers at once, while its
        // TerminalPanes stay mounted + paused (see the per-pane visible flag).
        display: isActiveSession ? undefined : 'none',
        position: 'absolute',
        inset: 0,
        columnGap: PANE_GAP,
      }}
    >
      {windows
        .filter((win) => mountedWindowIds.has(win.id) || win.id === activeWindow?.id)
        .flatMap((win) =>
          win.panes.map((pane) => {
            const rect = rectByPane.get(pane.id);
            // Visible only when this is the shown session AND the pane is in its
            // active window. A background session keeps all panes hidden +
            // paused (sockets still streaming), so switch-back is instant.
            const inActiveWindow = rect !== undefined;
            // Filling the window, or shrinking back from it.
            const isZoomed = isActiveSession && !!rect?.zoomed;
            // When a pane is zoomed, hide all other active-window panes so their
            // borders don't show behind the zoomed overlay.
            const visible = isActiveSession && inActiveWindow && (othersShown || pane.id === zoomedPaneId);
            const paneRect = rect ?? { ...HIDDEN, paneId: pane.id };
            const isActive = visible && pane.id === (zoomedPaneId ?? activePaneId);
            // This tab's Neovim, VS Code, or browser over the pane hides its editor here.
            const coveredLocally = pane.id === nvimPaneId || pane.id === vscodePaneId || pane.id === browserPaneId;
            // A chat covers its pane unless this tab shows its terminal.
            const chatShown = !!pane.chat && !chatHidden.has(pane.id) && !coveredLocally;
            const paneIndex = paneNumberById.get(pane.id) ?? 0;
            const renderChat = (titleBar: React.ReactNode) =>
              pane.chat && (
                <ChatSurface
                  key={`chat-${pane.id}`}
                  paneId={pane.id}
                  chat={pane.chat}
                  paneIndex={paneIndex}
                  titleBar={titleBar}
                  root={workspaceFolder(pane)}
                  rect={paneRect}
                  paneVisible={visible}
                  visible={visible && chatShown}
                  // A popup has the keyboard; its closing refocuses the input.
                  focused={isActive && !popupOpen}
                  inactive={!isActive}
                  zoomed={isZoomed}
                  config={config}
                  send={send}
                  onActivate={() => send({ type: 'select_pane', session_id: sessionId, pane_id: pane.id })}
                  minimap={
                    minimap && minimapInChat && pane.id === focusedPane?.id ? (
                      <PaneMinimap {...minimap} placement="composer" />
                    ) : undefined
                  }
                />
              );
            // An epic's page showing it holds the tab's one editor of the pane.
            const editor = (pane.editor.shown || pane.editor.files.length > 0) && pane.id !== pageEditorPaneId && (
              <NativeEditor
                key={`editor-${pane.id}`}
                paneId={pane.id}
                state={pane.editor}
                rect={paneRect}
                visible={visible && pane.editor.shown && !coveredLocally && !chatShown}
                focused={isActive}
                zoomed={isZoomed}
                config={config}
                send={send}
                onActivate={() => send({ type: 'select_pane', session_id: sessionId, pane_id: pane.id })}
              />
            );
            return [
              <TerminalPane
                key={pane.id}
                sessionId={sessionId}
                paneId={pane.id}
                rect={paneRect}
                isActive={isActive}
                title={pane.title}
                cwd={pane.cwd}
                agentStatus={pane.agent_status}
                forgeKey={pane.git?.branch ? forgeKey(pane.git.repo_id, pane.git.branch) : undefined}
                owner={pane.owner}
                onShowChat={
                  pane.chat && chatHidden.has(pane.id) ? () => useStore.getState().toggleChat(pane.id, true) : undefined
                }
                paneIndex={paneIndex}
                renderChat={pane.chat ? renderChat : undefined}
                visible={visible}
                isZoomed={isZoomed}
                onePane={onePane}
                previewConfig={previewConfig}
                registry={registryRef.current}
                send={send}
              />,
              editor,
            ];
          }),
        )}
      {zoomFrames.map((rect) => (
        <ZoomFrame
          key={`zoom-${rect!.paneId}`}
          rect={rect!}
          line={config?.theme?.magenta ?? STARTUP_THEME.magenta}
          background={opaque ? (config?.theme?.background ?? STARTUP_THEME.background) : undefined}
        />
      ))}
      {ghosts.map((ghost) => (
        <PaneGhost
          key={ghost.key}
          from={ghost.from}
          to={ghost.to}
          color={config?.theme?.selectionBackground ?? STARTUP_THEME.selectionBackground}
          onDone={() => removeGhost(ghost)}
        />
      ))}
      {!rects.some((rect) => rect.zoomed) &&
        dividers.map((divider) => (
          <div
            key={divider.id}
            onPointerDown={(e) => onDividerPointerDown(divider, e)}
            className={DIVIDER_TOUCH_TARGET}
            // Final positions, ahead of the boxes still moving there.
            data-settling={settling || undefined}
            // Above the surfaces over panes, whose edges its hit area overlaps.
            style={
              divider.orientation === 'vertical'
                ? {
                    position: 'absolute',
                    ...dividerStyle(divider),
                    transform: 'translateX(-50%)',
                    width: '8px',
                    cursor: 'col-resize',
                    pointerEvents: settling ? 'none' : undefined,
                    zIndex: 32,
                  }
                : {
                    position: 'absolute',
                    ...dividerStyle(divider),
                    transform: 'translateY(-50%)',
                    height: '8px',
                    cursor: 'row-resize',
                    pointerEvents: settling ? 'none' : undefined,
                    zIndex: 32,
                  }
            }
          />
        ))}
      {fileBrowserOpen && isActiveSession && fileBrowserPaneId && (
        <Dialog
          key="file-browser"
          isOpen
          onOpenChange={(open) => {
            if (!open) useStore.getState().setFileBrowserOpen(false);
          }}
          aria-label={fileBrowserMode === 'process' ? 'Processes' : fileBrowserMode === 'files' ? 'Files' : 'Git'}
          padding={0}
          {...dialogSize('XL', { fullscreen: narrow })}
        >
          {fileBrowserMode === 'process' ? (
            <ProcessOverlay
              sessionId={sessionId}
              paneId={fileBrowserPaneId}
              send={send}
              onClose={() => useStore.getState().setFileBrowserOpen(false)}
            />
          ) : (
            <FileBrowserOverlay
              cwd={fileBrowserCwd}
              sessionId={sessionId}
              paneId={fileBrowserPaneId}
              send={send}
              onClose={() => useStore.getState().setFileBrowserOpen(false)}
            />
          )}
        </Dialog>
      )}
      {minimap && !minimapInChat && <PaneMinimap {...minimap} />}
      {shownPopup && <PopupDialog key={shownPopup.id} popup={shownPopup} sessionId={sessionId} send={send} />}
      {showPaneNumbers &&
        numberRects.map((rect) => {
          const n = paneNumberById.get(rect.paneId);
          if (n === undefined) return null;
          const active = rect.paneId === (zoomedPaneId ?? activePaneId);
          return (
            <div
              key={`num-${rect.paneId}`}
              style={{
                position: 'absolute',
                ...paneRectStyle(rect),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
                // Above the Neovim surface.
                zIndex: 35,
              }}
            >
              <span
                data-display-pane={rect.paneId}
                aria-current={active}
                style={{
                  color: active ? 'var(--color-background-body)' : 'var(--color-text-primary)',
                  background: active ? 'var(--color-text-accent)' : 'var(--color-background-body)',
                  border: active ? '4px double currentColor' : '2px solid currentColor',
                  borderRadius: 'var(--radius-element)',
                  padding: '0.1em 0.4em',
                  fontFamily: 'var(--oodi-font)',
                  fontWeight: 'bold',
                  // Scale the digit with the pane, clamped so tiny panes stay legible.
                  fontSize: 'clamp(1.5rem, 8vmin, 6rem)',
                  lineHeight: 1,
                }}
              >
                {n}
              </span>
            </div>
          );
        })}
    </div>
  );
}

/**
 * A zoomed surface's moving box: its background under the surface, which
 * shows at its final rect, and its zoom line above it.
 */
function ZoomFrame({ rect, line, background }: { rect: LayoutRect; line: string; background: string | undefined }) {
  const backRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  // No contents to hold: the boxes themselves move.
  const none = useRef<HTMLElement>(null);
  usePaneMotion(backRef, rect, none);
  usePaneMotion(lineRef, rect, none);
  const style = { position: 'absolute', ...paneRectStyle(rect), pointerEvents: 'none' } as const;
  return (
    <>
      {background && <div ref={backRef} aria-hidden style={{ ...style, background, zIndex: ZOOMED_Z }} />}
      <div
        ref={lineRef}
        aria-hidden
        data-zoom-frame
        style={{ ...style, borderTop: `2px solid ${line}`, zIndex: ZOOMED_Z + 2 }}
      />
    </>
  );
}

/** A closed pane's empty box, shrinking to the edge it grew from. */
function PaneGhost({ from, to, color, onDone }: { from: Bounds; to: Bounds; color: string; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useLayoutEffect(() => animateGhost(ref.current!, from, to, () => done.current()), [from, to]);
  return (
    <div
      ref={ref}
      aria-hidden
      data-pane-ghost
      style={{
        position: 'absolute',
        ...paneRectStyle(to),
        border: `1px solid ${color}`,
        pointerEvents: 'none',
      }}
    />
  );
}
