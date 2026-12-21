import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Grid } from '@astryxdesign/core/Grid';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Text } from '@astryxdesign/core/Text';
import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useStore } from '../state/store';
import { openedSession } from '../lib/recent';
import type { ClientMessage } from '../protocol/messages';
import type { SessionState } from '../state/types';
import { getAnimations, getSessionSort, getWindowSort } from '../state/configDefaults';
import { getSessionLastUsed, SESSION_MRU_EVENT } from '../state/sessionMru';
import { sortWindows, WINDOW_MRU_EVENT } from '../state/windowMru';
import { chromePalette } from '../lib/chrome-colors';
import {
  cardBelow,
  formatAgo,
  groupSessions,
  SESSION_GROUP_LABELS,
  thumbnailWindows,
  windowCount,
  workspaceWindows,
  type CardAt,
} from '../lib/sessionsPage';
import type { PageKeyTable } from '../lib/agentKeys';
import { usePageKeys, usePageKeysHost } from '../hooks/usePageKeys';
import { useNow } from './tasks/TasksView';
import { WindowThumbnail } from './WindowThumbnail';

interface Props {
  send: (msg: ClientMessage) => void;
  /** The session the route names (`/sessions/<name>`), selected as it changes. */
  selectedName: string | null;
}

/** Thumbnails per card; the row lists every window. */
const MAX_THUMBNAILS = 4;

/** The selected window: a session's, by ID. */
interface Selection {
  sessionId: string;
  windowId: string;
}

interface SessionsCtx {
  /** The selected session and window, by ID: a card's menu names its own session. */
  sessionId: string | null;
  windowId: string | null;
  /** Sessions as they are now, which actions read theirs from; the last one can't be killed. */
  sessions: SessionState[];
}

/** The context's session, as it is now. */
const sessionOf = (ctx: SessionsCtx) => ctx.sessions.find((s) => s.id === ctx.sessionId);

/** "window", "3 windows". */
const count = (n: number, noun: string) => (n === 1 ? noun : `${n} ${noun}s`);

/** Opens the prompt that creates a session, as `new-session` does. */
export function newSession() {
  useStore.getState().setOverlay({ mode: 'prompt', value: '', action: 'new-session' });
}

/**
 * The Sessions page: a card per session with its windows and their live
 * thumbnails, grouped by what owns it. Keys move between windows and cards.
 */
export function SessionsView({ send, selectedName }: Props) {
  const navigate = useNavigate();
  const allSessions = useStore((s) => s.allSessions);
  const workspaces = useStore((s) => s.workspaces);
  const config = useStore((s) => s.config);
  const host = usePageKeysHost();
  const rootRef = useRef<HTMLDivElement>(null);
  const now = useNow(30_000) * 1000;

  // The MRU sorts read storage: follow its changes.
  const [mruTick, setMruTick] = useState(0);
  useEffect(() => {
    const bump = () => setMruTick((n) => n + 1);
    window.addEventListener(SESSION_MRU_EVENT, bump);
    window.addEventListener(WINDOW_MRU_EVENT, bump);
    return () => {
      window.removeEventListener(SESSION_MRU_EVENT, bump);
      window.removeEventListener(WINDOW_MRU_EVENT, bump);
    };
  }, []);
  const sessionSort = getSessionSort(config);
  const windowSort = getWindowSort(config);
  const workspaceOf = useMemo(() => workspaceWindows(workspaces), [workspaces]);
  const groups = useMemo(
    () => groupSessions(allSessions, workspaceOf, sessionSort),
    // mruTick: the stored order changed.
    [allSessions, workspaceOf, sessionSort, mruTick],
  );
  const lastUsed = useMemo(
    () => getSessionLastUsed(),
    // mruTick: the stored order changed.
    [mruTick, now],
  );
  const orderedWindows = (session: SessionState) => sortWindows(session.windows, windowSort);

  // Painted first, then the mirrors connect.
  const [mirrorsReady, setMirrorsReady] = useState(false);
  useEffect(() => {
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => setMirrorsReady(true));
    });
    return () => cancelAnimationFrame(id);
  }, []);

  // The selection, while its session lasts; else the first card's active window. It starts on the session
  // the route names, else the window shown last, as the Live page does.
  const [initial] = useState(() => {
    const sessions = useStore.getState().allSessions;
    const named = selectedName ? sessions.find((s) => s.name === selectedName) : undefined;
    const session = named ?? sessions.find((s) => s.name === sessionStorage.getItem('oodi-last-session'));
    const win = session?.windows[session.active_window];
    return { selection: session && win ? { sessionId: session.id, windowId: win.id } : null, named: !!named };
  });
  const [selection, setSelection] = useState<Selection | null>(initial.selection);
  const cards = groups.flatMap(([, members]) => members);
  const activeWindowId = (session: SessionState) => session.windows[session.active_window]?.id ?? null;
  const selectedSession = cards.find((s) => s.id === selection?.sessionId) ?? cards[0];
  const selectedWindowId =
    selectedSession && selectedSession.windows.some((w) => w.id === selection?.windowId)
      ? selection!.windowId
      : selectedSession
        ? activeWindowId(selectedSession)
        : null;

  const windowButton = (windowId: string | null) =>
    windowId ? rootRef.current?.querySelector<HTMLElement>(`[data-session-window="${CSS.escape(windowId)}"]`) : null;
  /** Selects a window and focuses its button. */
  const selectWindow = (session: SessionState, windowId: string | null) => {
    if (!windowId) return;
    setSelection({ sessionId: session.id, windowId });
    const button = windowButton(windowId);
    button?.focus();
    button?.closest('[data-session-card]')?.scrollIntoView({ block: 'nearest' });
  };
  // A route naming another session (the ladder's "up" from it) selects it, once it's listed.
  const routed = useRef(initial.named ? selectedName : null);
  useEffect(() => {
    if (!selectedName || routed.current === selectedName) return;
    const session = cards.find((s) => s.name === selectedName);
    if (!session) return;
    routed.current = selectedName;
    selectWindow(session, activeWindowId(session));
  });
  // The view taking focus back (after a dialog, or a page picked in the nav) gives it to the selection.
  const selectedRef = useRef(selectedWindowId);
  selectedRef.current = selectedWindowId;
  useEffect(() => {
    const view = rootRef.current?.closest<HTMLElement>('[data-agents-view]');
    if (!view) return;
    const focusSelected = () => {
      const id = selectedRef.current;
      if (id) rootRef.current?.querySelector<HTMLElement>(`[data-session-window="${CSS.escape(id)}"]`)?.focus();
    };
    const restore = (e: FocusEvent) => {
      if (e.target === view) focusSelected();
    };
    view.addEventListener('focusin', restore);
    if (document.activeElement === view) focusSelected();
    return () => view.removeEventListener('focusin', restore);
  }, []);
  // A focused card that goes (killed) drops focus to <body>: on to the selection, which moved on.
  useEffect(() => {
    if (document.activeElement === document.body) windowButton(selectedWindowId)?.focus({ preventScroll: true });
  });

  const openWindow = (session: SessionState, windowId: string | null, paneId?: string) => {
    const index = session.windows.findIndex((w) => w.id === windowId);
    const win = session.windows[index];
    if (!win) return;
    send({ type: 'switch_window', session_id: session.id, index });
    if (paneId) send({ type: 'select_pane', session_id: session.id, pane_id: paneId });
    navigate(`/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(win.name)}`);
  };

  const cardAt = (session: SessionState): CardAt | null => {
    for (let group = 0; group < groups.length; group++) {
      const index = groups[group][1].indexOf(session);
      if (index >= 0) return { group, index };
    }
    return null;
  };
  /** Columns of the cards' grids, as laid out now. */
  const columns = () => {
    const grid = rootRef.current?.querySelector('[data-session-grid]');
    if (!grid) return 1;
    return Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
  };
  // Left and right go through the windows, on into the next or previous card.
  const stepWindow = (by: 1 | -1) => (ctx: SessionsCtx) => {
    const session = sessionOf(ctx)!;
    const ordered = orderedWindows(session).map(({ win }) => win.id);
    const at = ordered.indexOf(ctx.windowId ?? '');
    const next = ordered[at + by];
    if (next) return selectWindow(session, next);
    const card = cards[cards.indexOf(session) + by];
    if (!card) return selectWindow(session, ctx.windowId);
    const theirs = orderedWindows(card).map(({ win }) => win.id);
    selectWindow(card, by > 0 ? theirs[0] : theirs[theirs.length - 1]);
  };
  const stepCard = (down: boolean) => (ctx: SessionsCtx) => {
    const session = sessionOf(ctx)!;
    const at = cardAt(session);
    const to =
      at &&
      cardBelow(
        groups.map(([, members]) => members.length),
        columns(),
        at,
        down,
      );
    const card = to ? groups[to.group][1][to.index] : session;
    selectWindow(card, card === session ? ctx.windowId : activeWindowId(card));
  };

  // The selection's session from the listed cards, to compare by identity.
  const ctx: SessionsCtx = { sessionId: selectedSession?.id ?? null, windowId: selectedWindowId, sessions: cards };
  const some = (ctx: SessionsCtx) => !!sessionOf(ctx);
  const table: PageKeyTable<SessionsCtx> = [
    // One section: Tab goes on to the next page, as past other pages' last section.
    { action: 'next-section', keys: ['tab'], label: 'next page', run: () => host?.cyclePage(1) },
    {
      action: 'previous-section',
      keys: ['shift+tab'],
      label: 'previous page',
      hidden: true,
      run: () => host?.cyclePage(-1),
    },
    { action: 'session-previous', keys: ['up', 'k'], label: 'cards', hidden: true, when: some, run: stepCard(false) },
    {
      action: 'session-next',
      keys: ['down', 'j'],
      hintKeys: ['up', 'down'],
      label: 'cards',
      when: some,
      run: stepCard(true),
    },
    {
      action: 'session-window-left',
      keys: ['left', 'h'],
      label: 'windows',
      hidden: true,
      when: some,
      run: stepWindow(-1),
    },
    {
      action: 'session-window-right',
      keys: ['right', 'l'],
      hintKeys: ['left', 'right'],
      label: 'windows',
      when: some,
      run: stepWindow(1),
    },
    {
      action: 'session-open',
      keys: ['enter'],
      label: 'open',
      when: some,
      run: (ctx, e) => {
        // Another control (the menu) presses itself.
        const target = e?.target as Element | undefined;
        if (target?.closest('button, a[href]') && !target.closest('[data-session-window]')) return false;
        openWindow(sessionOf(ctx)!, ctx.windowId);
      },
    },
    { action: 'session-new', keys: ['n'], label: 'new session', run: newSession },
    {
      action: 'session-rename',
      keys: ['m'],
      label: 'rename',
      // oodi names an epic's session.
      when: (ctx) => !!sessionOf(ctx) && !sessionOf(ctx)!.owner,
      run: (ctx) =>
        useStore.getState().setOverlay({
          mode: 'prompt',
          value: sessionOf(ctx)!.name,
          action: 'rename-session',
          targetSessionId: ctx.sessionId!,
        }),
    },
    {
      action: 'session-kill',
      keys: ['x'],
      label: 'kill',
      // Read as it is now: the confirmation follows its windows, and closes once it's gone.
      when: (ctx) => !!sessionOf(ctx) && ctx.sessions.length > 1,
      confirm: (ctx) => {
        const session = sessionOf(ctx)!;
        const panes = session.windows.flatMap((win) => win.panes).length;
        return {
          title: `Kill session "${session.name}"?`,
          description: `Its ${count(session.windows.length, 'window')} and ${count(panes, 'pane')} close, and anything running in them stops.`,
          actionLabel: 'Kill session',
          subject: session.id,
        };
      },
      run: (ctx) => send({ type: 'kill_session', id: ctx.sessionId! }),
    },
  ];
  // After a confirmation, the view, which hands focus to the selection: the card whose menu or key asked.
  const keys = usePageKeys(table, ctx, { register: true, refocus: 'view' });
  /** Selects a card for its menu: its selected window, else its active one. */
  const selectCard = (session: SessionState) => {
    if (selection?.sessionId !== session.id) {
      const windowId = activeWindowId(session);
      if (windowId) setSelection({ sessionId: session.id, windowId });
    }
  };
  /** A closed menu gives its trigger's focus to the selection, unless a dialog it opened took it. */
  const menuClosed = () =>
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active === document.body || active?.closest('[data-session-actions]'))
        windowButton(selectedRef.current)?.focus({ preventScroll: true });
    });

  return (
    <VStack
      ref={rootRef}
      height="100%"
      minHeight={0}
      isScrollable
      padding={4}
      gap={5}
      data-agent-section="sessions"
      onFocus={(e) => {
        const target = e.target as Element;
        // MirrorPane's Terminal.open() focuses its textarea: give focus back.
        if (target.closest('[data-session-thumbnail]')) {
          const back = e.relatedTarget as HTMLElement | null;
          if (back && rootRef.current?.contains(back)) back.focus({ preventScroll: true });
          else windowButton(selectedWindowId)?.focus({ preventScroll: true });
          return;
        }
        const button = target.closest<HTMLElement>('[data-session-window]');
        const card = target.closest<HTMLElement>('[data-session-card]');
        const id = card?.getAttribute('data-session-card');
        const session = cards.find((s) => s.id === id);
        if (!session) return;
        const windowId = button?.getAttribute('data-session-window') ?? activeWindowId(session);
        if (windowId && (selection?.sessionId !== session.id || selection.windowId !== windowId))
          setSelection({ sessionId: session.id, windowId });
      }}
    >
      {keys.confirm}
      {groups.map(([group, members]) => (
        <VStack key={group} gap={2} data-session-group={group}>
          <HStack gap={2} vAlign="center">
            <Text type="label">{SESSION_GROUP_LABELS[group]}</Text>
            <Text type="supporting" color="secondary" hasTabularNumbers>
              {members.length}
            </Text>
          </HStack>
          <Grid columns={{ minWidth: 300 }} gap={3} data-session-grid>
            {members.map((session) => {
              const ordered = orderedWindows(session).map(({ win, index }) => ({ ...win, index }));
              const active = activeWindowId(session);
              const numbers = ordered.flatMap((win) => {
                const ws = workspaceOf.get(win.id);
                return ws === undefined ? [] : [`W${ws}`];
              });
              const used = lastUsed[session.id];
              const meta = [
                windowCount(session.windows.length),
                numbers.length ? numbers.join(' ') : null,
                used ? formatAgo(used, now) : null,
              ].filter(Boolean);
              // What the menu offers: oodi names an epic's session, and the last session stays.
              const actions = [
                !session.owner && {
                  id: 'session-rename',
                  label: 'Rename',
                  icon: <Pencil />,
                  endContent: <Kbd keys="m" />,
                  onClick: () => keys.run('session-rename', { sessionId: session.id }),
                },
                allSessions.length > 1 && {
                  id: 'session-kill',
                  label: 'Kill',
                  icon: <Trash2 />,
                  variant: 'destructive' as const,
                  endContent: <Kbd keys="x" />,
                  onClick: () => keys.run('session-kill', { sessionId: session.id }),
                },
              ].filter((item) => !!item);
              return (
                <div
                  key={session.id}
                  data-session-card={session.id}
                  data-agent-action="session-open"
                  className="min-w-0"
                >
                  <ClickableCard
                    label={`Open ${session.name}`}
                    padding={3}
                    onClick={() => {
                      // The card opens the session; its windows' buttons, a window.
                      openedSession(session.id, active);
                      openWindow(session, active);
                    }}
                  >
                    <VStack gap={2}>
                      <HStack gap={2} vAlign="center" className="min-w-0">
                        <Text weight="medium" maxLines={1} className="btm-mono min-w-0">
                          {session.name}
                        </Text>
                        <Text
                          type="supporting"
                          color="secondary"
                          hasTabularNumbers
                          maxLines={1}
                          className="ms-auto min-w-0 shrink"
                          data-session-meta
                        >
                          {meta.join(' · ')}
                        </Text>
                        {actions.length > 0 && (
                          <DropdownMenu
                            alignment="end"
                            hasChevron={false}
                            onOpenChange={(open) => (open ? selectCard(session) : menuClosed())}
                            renderTrigger={(trigger) => (
                              <IconButton
                                {...trigger}
                                label="Session actions"
                                tooltip="Session actions"
                                icon={<Ellipsis />}
                                variant="ghost"
                                size="sm"
                                className="shrink-0"
                                data-session-actions
                                // Its items are the card's actions, each with its key.
                                data-agent-actions
                              />
                            )}
                            items={actions}
                          />
                        )}
                      </HStack>
                      <HStack gap={1} wrap="wrap" className="min-w-0" data-session-windows>
                        {ordered.map((win) => (
                          <Button
                            key={win.id}
                            label={`${win.index} ${win.name}`}
                            aria-label={`${session.name} › ${win.name}`}
                            variant={win.id === active ? 'secondary' : 'ghost'}
                            size="sm"
                            className="btm-mono min-w-0"
                            data-session-window={win.id}
                            data-active-window={win.id === active || undefined}
                            onClick={() => openWindow(session, win.id)}
                          />
                        ))}
                      </HStack>
                      <Thumbnails
                        windows={thumbnailWindows(ordered, active, MAX_THUMBNAILS)}
                        ready={mirrorsReady}
                        onOpen={(windowId, paneId) => openWindow(session, windowId, paneId)}
                      />
                    </VStack>
                  </ClickableCard>
                </div>
              );
            })}
          </Grid>
        </VStack>
      ))}
    </VStack>
  );
}

/**
 * A card's live thumbnails, read-only mirrors of its windows' panes. They
 * connect once the card first scrolls into view, and close with the page.
 */
function Thumbnails({
  windows,
  ready,
  onOpen,
}: {
  windows: SessionState['windows'];
  ready: boolean;
  onOpen: (windowId: string, paneId: string) => void;
}) {
  const config = useStore((s) => s.config);
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [seen]);
  const c = chromePalette(config?.theme ?? null);
  const animations = getAnimations(config);
  const shown = ready && seen;
  return (
    <HStack ref={ref} gap={1.5} className="h-20 min-w-0" aria-hidden>
      {windows.map((win) => (
        <div
          key={win.id}
          data-session-thumbnail={win.id}
          className="relative h-full min-w-0 flex-1 overflow-hidden rounded-[var(--radius-inner)]"
          style={{ background: c.bodyBg }}
          // The pane clicked opens (onSelectPane), not the card's active window.
          onClick={(e) => e.stopPropagation()}
        >
          <WindowThumbnail
            window={win}
            visible={shown}
            c={c}
            activePaneId={win.panes[win.active_pane]?.id ?? null}
            activeIndicator="dim"
            animations={animations}
            onSelectPane={(paneId) => onOpen(win.id, paneId)}
          />
        </div>
      ))}
    </HStack>
  );
}
