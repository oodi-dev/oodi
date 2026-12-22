import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import clsx from 'clsx';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { paneIdsInOrder } from '../../state/layout';
import { STARTUP_THEME } from '../../state/startupTheme';
import { LoadingText } from '../LoadingText';
import type { LayoutRect, PaneState, SessionState } from '../../state/types';
import { usePaneTerminal } from '../../hooks/usePaneTerminal';
import { CONNECTION_STATE_LABEL } from '../../lib/connectionState';
import { workspaceFolder } from '../../lib/vscodeFolder';
import { terminalTransparency, useTerminalOptions } from '../TerminalPane';
import { ChatSurface } from '../ChatSurface';
import { DOUBLE_ESC_MS } from '../NvimSurface';

/** Session › window › pane, the pane numbered as its badge is. */
function panePlace(sessions: SessionState[], paneId: string) {
  for (const session of sessions)
    for (const window of session.windows) {
      const pane = window.panes.find((p) => p.id === paneId);
      if (pane) return { session, window, pane, number: paneIdsInOrder(window.layout).indexOf(paneId) };
    }
  return null;
}

// The whole box, for surfaces positioned in a pane area.
const FULL: LayoutRect = { paneId: '', top: 0, left: 0, width: 100, height: 100 };

interface Props {
  /** What the agent does, such as "Implementer". */
  role: string;
  /** Its CLI and model, if known. */
  agent: string | null;
  paneId: string;
  send: (msg: ClientMessage) => void;
  /** Shows the pane in its window. */
  onGoToPane: (paneId: string) => void;
  /** The page key table's action for Open window (`data-page-action`). */
  openAction?: string;
  /** The page key table's actions for Show the chat and Fit to this screen, which its buttons `run`. */
  chatAction?: string;
  fitAction?: string;
  run?: (action: string) => void;
  /** Tells the page whether Fit to this screen is offered, and how to fit. */
  onClaim?: (claim: { fit: () => void } | null) => void;
  /** Set to what focuses the agent's terminal or chat, while it shows. */
  focusRef?: MutableRefObject<(() => void) | null>;
  /** A quick second Esc in the agent calls it; the first still reaches the agent. */
  onDoubleEscape?: () => void;
}

/**
 * A task's or workspace's agent, or an epic's planner, to answer or steer it here: its pane's terminal, an
 * ordinary viewer of the pane, or its chat. Keys go to it while it has focus;
 * the pages leave keys from `[data-task-agent]` alone.
 */
export function TaskAgent({
  role,
  agent,
  paneId,
  send,
  onGoToPane,
  openAction,
  chatAction,
  fitAction,
  run,
  onClaim,
  focusRef,
  onDoubleEscape,
}: Props) {
  const sessions = useStore((s) => s.allSessions);
  const place = panePlace(sessions, paneId);
  const chatHidden = useStore((s) => s.chatHidden.has(paneId));
  const chat = place?.pane.chat ?? null;
  const showChat = !!chat && !chatHidden;
  const background = useStore((s) => s.config?.theme?.background) ?? STARTUP_THEME.background;
  const [claim, setClaim] = useState<{ fit: () => void } | null>(null);
  const onClaimRef = useRef(onClaim);
  onClaimRef.current = onClaim;
  useEffect(() => {
    onClaimRef.current?.(claim);
    return () => onClaimRef.current?.(null);
  }, [claim]);
  const boxRef = useRef<HTMLDivElement>(null);
  useFocusInView(boxRef);
  const focusTerminal = useRef<(() => void) | null>(null);
  const [focusFrom, setFocusFrom] = useState<Element | null>(null);
  const revealChat = !!chat && place?.pane.agent_status.state === 'blocked';
  useEffect(() => {
    if (!focusRef) return;
    focusRef.current = () => {
      if (!showChat && !revealChat) return focusTerminal.current?.();
      setFocusFrom(document.activeElement);
      if (!showChat) useStore.getState().toggleChat(paneId, true);
    };
    return () => {
      focusRef.current = null;
    };
  }, [focusRef, showChat, revealChat, paneId]);
  const lastEsc = useRef(-Infinity);
  // Gone with focus (another step's pane, a finished task), it hands the keys to the view, not <body>.
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    return () => {
      if (!panel?.contains(document.activeElement)) return;
      const view = panel.closest<HTMLElement>('[data-pages-view]');
      // Unless something else took them meanwhile, such as a pane as the view closes.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body || !document.activeElement) view?.focus();
      });
    };
  }, []);

  return (
    <VStack
      ref={panelRef}
      gap={2}
      data-task-agent-panel={paneId}
      className="@min-[50rem]/detail:min-h-0 @min-[50rem]/detail:flex-1 @min-[50rem]/detail:gap-0"
    >
      <HStack gap={2} vAlign="center" wrap="wrap" className="@min-[50rem]/detail:px-4 @min-[50rem]/detail:py-2">
        <VStack gap={0.5} className="min-w-0 flex-1">
          <HStack gap={2} vAlign="center" className="min-w-0">
            <Text type="label" data-task-agent-role>
              {role}
            </Text>
            {agent && (
              <Text type="supporting" color="secondary" maxLines={1}>
                {agent}
              </Text>
            )}
          </HStack>
          {place && (
            <Text type="supporting" color="secondary" maxLines={1} className="btm-mono" data-task-agent-place>
              {place.session.name} › {place.window.name} › pane {place.number}
            </Text>
          )}
        </VStack>
        <HStack gap={2} vAlign="center">
          {chat && chatHidden && (
            <Button
              label="Show the chat"
              size="sm"
              variant="ghost"
              data-page-action={chatAction}
              onClick={() => (run && chatAction ? run(chatAction) : useStore.getState().toggleChat(paneId, true))}
            />
          )}
          {claim && !showChat && (
            <Button
              label="Fit to this screen"
              size="sm"
              variant="secondary"
              tooltip="Another viewer set this pane's size"
              data-page-action={fitAction}
              onClick={() => (run && fitAction ? run(fitAction) : claim.fit())}
            />
          )}
          <Button
            label="Open window"
            size="sm"
            variant="secondary"
            data-page-action={openAction}
            onClick={() => onGoToPane(paneId)}
          />
        </HStack>
      </HStack>
      <div
        ref={boxRef}
        data-task-agent={paneId}
        // Its own stacking context: the chat sets a z-index for the pane area.
        // Stacked, the detail area's height (`cqh`, a size container around the detail page) less the role row and a
        // sliver of what follows, so it fills the area once scrolled to and shrinks with the iOS keyboard; at
        // least room for a chat's header, a few messages, and its composer (useFocusInView keeps it in view).
        // Beside the details (see AgentSplit), the rest of the view's height.
        className={clsx(
          'relative isolate min-h-64 w-full overflow-hidden @min-[50rem]/detail:h-auto @min-[50rem]/detail:min-h-0 @min-[50rem]/detail:flex-1',
          // A temporary row shrinks the scroller, but the terminal still owns its PTY grid.
          showChat ? 'h-[calc(100cqh-4.5rem)]' : 'h-[calc(100cqh+var(--toast-space,0px)-4.5rem)]',
        )}
        style={{ background }}
        onKeyDownCapture={(e) => {
          if (!onDoubleEscape) return;
          if (e.key !== 'Escape' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) {
            lastEsc.current = -Infinity;
            return;
          }
          if (e.repeat) return;
          if (e.timeStamp - lastEsc.current < DOUBLE_ESC_MS) {
            // The second leaves; the first went on to the agent.
            lastEsc.current = -Infinity;
            e.preventDefault();
            e.stopPropagation();
            onDoubleEscape();
            return;
          }
          lastEsc.current = e.timeStamp;
        }}
      >
        {showChat ? (
          <TaskChat
            paneId={paneId}
            chat={chat}
            root={workspaceFolder(place?.pane)}
            send={send}
            // The editor opens over the pane, in its window.
            onOpenFile={() => onGoToPane(paneId)}
            focusFrom={focusFrom}
            onFocusHandled={() => setFocusFrom(null)}
          />
        ) : (
          <TaskTerminal paneId={paneId} onClaim={setClaim} focusRef={focusTerminal} />
        )}
      </div>
    </VStack>
  );
}

/**
 * Until the agent has focus, the wheel over it scrolls the task's details
 * when it is stacked among them; beside them, in no scroller, it scrolls the
 * agent.
 */
function useWheelToDetails(ref: RefObject<HTMLElement | null>, focused: () => boolean) {
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // Ctrl is the browser's zoom (and a trackpad's pinch).
      if (e.ctrlKey || focusedRef.current()) return;
      const details = detailsScroller(el);
      if (!details) return;
      e.preventDefault();
      e.stopPropagation();
      const unit =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? details.clientHeight
            : 1;
      details.scrollBy({ top: e.deltaY * unit, left: e.deltaX * unit });
    };
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', onWheel, { capture: true });
  }, [ref]);
}

/**
 * Stacked, keeps the focused agent's input (a chat's composer, a terminal's
 * bottom, where agents prompt) in the details' view as they resize, as when
 * the iOS keyboard opens.
 */
function useFocusInView(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const box = ref.current;
    const detail = box?.closest<HTMLElement>('[data-agent-split]');
    if (!box || !detail) return;
    let space = getComputedStyle(detail).getPropertyValue('--toast-space');
    const observer = new ResizeObserver(() => {
      const previous = space;
      space = getComputedStyle(detail).getPropertyValue('--toast-space');
      // Split, the agent is in no scroller.
      const details = detailsScroller(box);
      if (!details || !box.contains(document.activeElement)) return;
      const view = details.getBoundingClientRect();
      // Reserving a notification row must not pull a scrolled-away agent back into view.
      if (space !== previous) {
        const agent = box.getBoundingClientRect();
        if (agent.bottom <= view.top || agent.top >= view.bottom) return;
      }
      // A chat's composer, else the box: a terminal's input follows its cursor.
      const focused = document.activeElement;
      const target = focused instanceof HTMLElement && !focused.closest('[data-pane-terminal]') ? focused : box;
      const rect = target.getBoundingClientRect();
      // Its bottom at the view's bottom if cut off there, else, if it fits, its top at the view's top.
      if (rect.bottom > view.bottom) details.scrollTop += rect.bottom - view.bottom;
      else if (rect.top < view.top && rect.height <= view.height) details.scrollTop += rect.top - view.top;
    });
    observer.observe(box);
    observer.observe(detail);
    return () => observer.disconnect();
  }, [ref]);
}

/** The detail page's element that scrolls around `el`, if one does. */
function detailsScroller(el: HTMLElement): HTMLElement | null {
  const detail = el.closest<HTMLElement>('[data-agent-split]');
  for (let node = el.parentElement; node && detail?.contains(node); node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return null;
}

/**
 * The task terminal's font size: a fixed share of panes', so more columns fit
 * beside the details, but never above theirs, which may be under 10px. A fixed
 * factor, as a new size rebuilds the terminal.
 */
const taskFontSize = (size: number) => Math.min(size, Math.max(10, Math.round(size * 0.8)));

/** The pane's terminal, a viewer like a pane's: input, and a claim, size it. */
function TaskTerminal({
  paneId,
  onClaim,
  focusRef,
}: {
  paneId: string;
  /** Offers a claim while another viewer has the size, else null. */
  onClaim: (claim: { fit: () => void } | null) => void;
  focusRef: MutableRefObject<(() => void) | null>;
}) {
  const config = useStore((s) => s.config);
  const paneOptions = useTerminalOptions(config);
  const termOptions = useMemo(
    () => paneOptions && { ...paneOptions, fontSize: taskFontSize(paneOptions.fontSize) },
    [paneOptions],
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef(true);
  const { term, termRef, claimRef, owns, connection, connectionError, initialReplayRendered } = usePaneTerminal({
    containerRef,
    paneId,
    termOptions,
    visibleRef,
    // The iOS keyboard resizes the box in steps; the agent redraws once.
    fitDelay: 150,
  });

  useEffect(() => {
    term?.setTheme(config?.theme ?? STARTUP_THEME);
  }, [config?.theme, term]);
  const transparent = terminalTransparency(config);
  useEffect(() => {
    term?.setTransparent(transparent);
  }, [transparent, term]);

  // An agent's full-screen interface would take the wheel as arrow keys.
  useWheelToDetails(containerRef, () => !!containerRef.current?.contains(document.activeElement));

  // A quick connect shows no label, which would only flash by.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (connection === 'connected') return;
    const timer = window.setTimeout(() => setSlow(true), 1000);
    return () => window.clearTimeout(timer);
  }, [connection]);

  useEffect(() => {
    focusRef.current = () => termRef.current?.focus();
    return () => {
      focusRef.current = null;
    };
  }, [focusRef, termRef]);

  const offer = connection === 'connected' && !owns;
  useEffect(() => {
    // Focus stays on the terminal, not the button that goes.
    const fit = () => {
      claimRef.current?.();
      termRef.current?.focus();
    };
    onClaim(offer ? { fit } : null);
    return () => onClaim(null);
  }, [offer, onClaim, claimRef, termRef]);

  return (
    <>
      {/* A gutter in the terminal's color, as panes have. */}
      <div
        ref={containerRef}
        data-task-terminal={paneId}
        className="absolute inset-3"
        // `visibility` keeps layout, so the grid is sized while the replay stays hidden.
        style={{ visibility: initialReplayRendered ? 'visible' : 'hidden' }}
      />
      {connection !== 'connected' && (slow || connectionError) && (
        <LoadingText
          isLoading={!connectionError}
          // Over the terminal, which shows its last screen while it reconnects.
          style={{ zIndex: 1 }}
          className="absolute inset-0 justify-center"
        >
          {connectionError ?? CONNECTION_STATE_LABEL[connection]}
        </LoadingText>
      )}
    </>
  );
}

/** The pane's chat, focused once clicked, as a pane's is once selected. */
function TaskChat({
  paneId,
  chat,
  root,
  send,
  onOpenFile,
  focusFrom,
  onFocusHandled,
}: {
  paneId: string;
  chat: NonNullable<PaneState['chat']>;
  root: string | null;
  send: (msg: ClientMessage) => void;
  onOpenFile: () => void;
  focusFrom: Element | null;
  onFocusHandled: () => void;
}) {
  const config = useStore((s) => s.config);
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const focus = (focusChat: () => void) => {
    onFocusHandled();
    // Don't take focus back if the user moved on while the chat loaded.
    if (document.activeElement !== focusFrom) return;
    setFocused(true);
    focusChat();
  };
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  useWheelToDetails(ref, () => focusedRef.current || !!ref.current?.contains(document.activeElement));
  return (
    <div
      ref={ref}
      className="absolute inset-0"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      <ChatSurface
        paneId={paneId}
        chat={chat}
        root={root}
        rect={{ ...FULL, paneId }}
        visible
        focused={focused}
        zoomed={false}
        config={config}
        send={send}
        onActivate={() => setFocused(true)}
        onReady={focusFrom ? focus : undefined}
        onOpenFile={onOpenFile}
      />
    </div>
  );
}
