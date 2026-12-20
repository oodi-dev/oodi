import { type ComponentProps, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter, LayoutPanel, HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Text } from '@astryxdesign/core/Text';
import { Badge } from '@astryxdesign/core/Badge';
import { Token } from '@astryxdesign/core/Token';
import { InfoTip } from '@astryxdesign/core/InfoTip';
import { AspectRatio } from '@astryxdesign/core/AspectRatio';
import { Icon } from '@astryxdesign/core/Icon';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { ChevronDown, ChevronRight, FolderGit2, GitBranch, Maximize2 } from 'lucide-react';
import { useStore } from '../state/store';
import { ClientMessage } from '../protocol/messages';
import { chromePalette } from '../lib/chrome-colors';
import { PaneGit, SessionState } from '../state/types';
import { WindowThumbnail } from './WindowThumbnail';
import { SessionIcon } from './SessionIcon';
import { OwnerToken } from './PaneTitleBar';
import { windowOwners } from '../lib/paneOwners';
import { sortSessions } from '../state/sessionMru';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import { sortWindows } from '../state/windowMru';
import { getAnimations, getSessionSort, getWindowSort } from '../state/configDefaults';
import { KeyHint } from './KeyHint';
import { usePressHint } from '../hooks/usePressHint';
import { dialogSize } from '../lib/dialogSize';
import { NARROW_QUERY, TOUCH_QUERY, plainTextInput } from '../lib/touch';
import {
  gitMatches,
  repoColors,
  sessionRepos,
  sessionWorktrees,
  windowWorktrees,
  worktreeLabel,
  type RepoColor,
} from '../lib/gitIdentity';
import { sumGitCounts, type GitCounts } from '../lib/gitStatus';
import { useWorktreeStatuses } from '../hooks/useWorktreeStatuses';
import { GitIndicators } from './GitIndicators';
import { smartCase } from '../lib/smartCase';

interface Props {
  send: (msg: ClientMessage) => void;
}

/** A flat, keyboard-navigable row in the switcher tree. `windowIndex` is the
 *  backend index (for switch_window / preview lookup); `displayIndex` is its
 *  position in the sorted display order (the number badge). */
type Row =
  | { kind: 'session'; sessionId: string; expanded: boolean }
  | { kind: 'window'; sessionId: string; windowId: string; windowIndex: number; displayIndex: number };

function rowKey(row: Row) {
  return row.kind === 'session' ? `s-${row.sessionId}` : `w-${row.windowId}`;
}

function activeWindowId(sess: SessionState | undefined) {
  return sess?.windows[sess.active_window]?.id ?? sess?.windows[0]?.id;
}

/**
 * The session/window switcher (prefix + s). A centered modal with a session→window
 * tree on the left and a live pane-layout preview of the selected window on the
 * right. Selecting a window switches to it (across sessions); `m` renames the
 * selected session or window and `x` kills the selected session or window.
 *
 * Like WindowGrid it's lazily mounted on first open and kept mounted (display
 * toggles) so the preview mirrors stay warm. It owns the keyboard while open —
 * the keybinding hook early-returns on `switcherOpen`.
 */
export function SessionSwitcher({ send }: Props) {
  const open = useStore((s) => s.switcherOpen);
  const setOpen = useStore((s) => s.setSwitcherOpen);
  const mountedOnce = useRef(false);
  if (open) mountedOnce.current = true;

  const allSessions = useStore((s) => s.allSessions);
  const memberNames = useStore((s) => s.memberNames);
  const config = useStore((s) => s.config);
  const setOverlay = useStore((s) => s.setOverlay);
  const overlay = useStore((s) => s.overlay);
  const location = useLocation();
  const navigate = useNavigate();

  // Which sessions are expanded in the tree. Default: everything collapsed —
  // sessions fold up to a single row each, expand (→ / l) to reveal windows.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selection, setSelection] = useState<{ key?: string; idx: number }>({ idx: 0 });
  // Incremental filter (tmux-style): `/` enters filter mode; typing narrows the
  // tree to sessions whose name (or a window's name) matches.
  const [filterMode, setFilterMode] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [hoveredPaneId, setHoveredPaneId] = useState<string | null>(null);
  // Inline kill confirmation shown in the footer (like the file browser).
  const [pendingKill, setPendingKill] = useState<{
    kind: 'session' | 'window';
    name: string;
    msg: ClientMessage;
  } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const selectedRef = useRef<HTMLLIElement>(null);
  const isNarrow = useMediaQuery(NARROW_QUERY);
  const touch = useMediaQuery(TOUCH_QUERY);
  const pressHint = usePressHint(dialogRef);

  // Track viewport aspect ratio so the preview box matches the real terminal window.
  const viewportAspect = useSyncExternalStore(
    (cb) => {
      window.addEventListener('resize', cb);
      return () => window.removeEventListener('resize', cb);
    },
    () => window.innerWidth / window.innerHeight,
  );

  // The active session/window, derived from the URL (same approach as SessionPool).
  const activeSessionName = useMemo(() => {
    const m = location.pathname.match(/^\/s\/([^/]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }, [location.pathname]);
  const activeSession = activeSessionName ? allSessions.find((s) => s.name === activeSessionName) : undefined;
  const attachedWindowId = activeWindowId(activeSession);

  const query = filterQuery.trim();
  // Re-sorts on open: MRU order lives outside the store.
  const sortedSessions = useMemo(
    () => sortSessions(allSessions, getSessionSort(config)),
    [allSessions, config?.session_sort, open],
  );
  const windowSort = getWindowSort(config);
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const matches = smartCase(query);
    for (const sess of sortedSessions) {
      // Windows in display order (`window_sort`); each carries its backend index
      // (for switch_window/preview) while its sorted position is the number badge.
      const ordered = sortWindows(sess.windows, windowSort).map(({ win, index }, displayIndex) => ({
        win,
        windowIndex: index,
        displayIndex,
      }));
      // A session shows if it matches by name, or if any of its windows match
      // by name, repo, branch, or worktree. While filtering, matching sessions
      // auto-expand so the matches are visible.
      const sessMatch = !query || matches(sess.name);
      const matchingWindows = query
        ? ordered.filter(
            ({ win }) => sessMatch || matches(win.name) || windowWorktrees(win).some((git) => gitMatches(git, matches)),
          )
        : ordered;
      if (query && !sessMatch && matchingWindows.length === 0) continue;

      const isExpanded = query ? true : expanded.has(sess.id);
      out.push({ kind: 'session', sessionId: sess.id, expanded: isExpanded });
      if (isExpanded) {
        for (const { win, windowIndex, displayIndex } of matchingWindows) {
          out.push({ kind: 'window', sessionId: sess.id, windowId: win.id, windowIndex, displayIndex });
        }
      }
    }
    return out;
  }, [sortedSessions, expanded, query, windowSort]);

  const sessionById = useMemo(() => new Map(allSessions.map((s) => [s.id, s])), [allSessions]);
  const colors = useMemo(
    () => repoColors(allSessions.flatMap((s) => sessionRepos(s).map((git) => git.repo_id))),
    [allSessions],
  );
  const worktreeRoots = useMemo(
    () => [...new Set(allSessions.flatMap((s) => sessionWorktrees(s).map((git) => git.worktree_root)))].sort(),
    [allSessions],
  );
  const statuses = useWorktreeStatuses(worktreeRoots, open);
  const worktreeCounts = (git: PaneGit) => statuses.get(git.worktree_root);

  // Resolve against the visible tree so a window always has its current backend index.
  const found = rows.findIndex((row) => rowKey(row) === selection.key);
  const selectedIdx = found >= 0 ? found : Math.max(0, Math.min(selection.idx, rows.length - 1));
  const selected = rows[selectedIdx];
  const selectedKey = selected && rowKey(selected);
  const selectIdx = (idx: number) => setSelection({ key: rowKey(rows[idx]), idx });

  useEffect(() => {
    if (open) selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open, selectedKey, selectedIdx, rows.length]);

  // Delay switching mirrors during rapid navigation. Live snapshots of the
  // same window must neither restart the timer nor leave stale preview data.
  const previewId =
    selected?.kind === 'window' ? selected.windowId : activeWindowId(selected && sessionById.get(selected.sessionId));
  const [debouncedPreviewId, setDebouncedPreviewId] = useState(previewId);
  useEffect(() => {
    if (previewId === debouncedPreviewId) return;
    const timer = setTimeout(() => setDebouncedPreviewId(previewId), 120);
    return () => clearTimeout(timer);
  }, [previewId, debouncedPreviewId]);

  // On open, render the fresh state right away: no filter, a collapsed tree in
  // the current sort, the attached session selected, and its active window in
  // the preview. A stale filter input would otherwise unmount under focus.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      const idx = Math.max(
        0,
        sortedSessions.findIndex((s) => s.id === activeSession?.id),
      );
      const sess = sortedSessions[idx];
      setFilterMode(false);
      setFilterQuery('');
      setHoveredPaneId(null);
      setExpanded(new Set());
      setSelection({ idx });
      setDebouncedPreviewId(activeWindowId(sess));
    }
  } else if (open) {
    // Remember the new position, or adopt the replacement if the selected row vanished.
    if (selection.key !== selectedKey || selection.idx !== selectedIdx) {
      setSelection({ key: selectedKey, idx: selectedIdx });
    }
    // Skip the delay when the selected row or the previewed window vanished.
    const vanished =
      (selection.key && selection.key !== selectedKey) ||
      (debouncedPreviewId && !allSessions.some((s) => s.windows.some((w) => w.id === debouncedPreviewId)));
    if (vanished && previewId !== debouncedPreviewId) setDebouncedPreviewId(previewId);
  }

  // A clicked row can disappear with focus still on its button.
  useEffect(() => {
    if (!open || overlay) return;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus();
  }, [open, overlay, rows]);

  // The preview is debounced independently from the tree cursor. Resolve its
  // owning session from the window itself so a click during that short delay
  // always targets the pane currently visible on screen.
  const debouncedPreviewContext = useMemo(() => {
    if (!debouncedPreviewId) return null;
    for (const sess of allSessions) {
      const windowIndex = sess.windows.findIndex((win) => win.id === debouncedPreviewId);
      if (windowIndex >= 0) return { sess, windowIndex, win: sess.windows[windowIndex] };
    }
    return null;
  }, [allSessions, debouncedPreviewId]);
  const debouncedPreviewWindow = debouncedPreviewContext?.win;
  // Number shown in the preview header — the *display* position (matches the tree
  // badge), not the backend index, so it stays consistent under a window sort.
  const previewWindowIndex =
    debouncedPreviewContext && debouncedPreviewWindow
      ? sortWindows(debouncedPreviewContext.sess.windows, windowSort).findIndex(
          (o) => o.win.id === debouncedPreviewWindow.id,
        )
      : -1;

  const cancel = () => setOpen(false);

  useEffect(() => {
    if (!open) setPendingKill(null);
  }, [open]);

  const exitFilter = () => {
    setFilterMode(false);
    setFilterQuery('');
    setSelection({ idx: 0 });
    // The filter input unmounts; keep keyboard focus inside the dialog.
    dialogRef.current?.focus();
  };

  const switchToWindow = (sess: SessionState, windowIndex: number) => {
    const win = sess.windows[windowIndex];
    if (!win) return;
    send({ type: 'switch_window', session_id: sess.id, index: windowIndex });
    navigate(`/s/${encodeURIComponent(sess.name)}/w/${encodeURIComponent(win.name)}`);
    setOpen(false);
  };

  const switchToPane = (sess: SessionState, windowIndex: number, paneId: string) => {
    const win = sess.windows[windowIndex];
    if (!win || !win.panes.some((pane) => pane.id === paneId)) return;
    // select_pane operates on the session's active window, so preserve this
    // ordering on the control socket when the preview belongs to another window.
    send({ type: 'switch_window', session_id: sess.id, index: windowIndex });
    send({ type: 'select_pane', session_id: sess.id, pane_id: paneId });
    navigate(`/s/${encodeURIComponent(sess.name)}/w/${encodeURIComponent(win.name)}`);
    setOpen(false);
  };

  const activate = (row: Row) => {
    const sess = sessionById.get(row.sessionId);
    if (!sess) return;
    if (row.kind === 'window') {
      switchToWindow(sess, row.windowIndex);
    } else {
      // Enter on a session row switches to its active window.
      switchToWindow(sess, sess.active_window);
    }
  };

  const killRow = (row: Row) => {
    const sess = sessionById.get(row.sessionId);
    if (!sess) return;
    if (row.kind === 'session') {
      setPendingKill({ kind: 'session', name: sess.name, msg: { type: 'kill_session', id: sess.id } });
    } else {
      const win = sess.windows[row.windowIndex];
      if (!win) return;
      setPendingKill({ kind: 'window', name: win.name, msg: { type: 'kill_window', window_id: win.id } });
    }
  };

  const renameRow = (row: Row) => {
    const sess = sessionById.get(row.sessionId);
    if (!sess) return;
    if (row.kind === 'window') {
      const win = sess.windows[row.windowIndex];
      if (!win) return;
      // rename_window operates on the session's active window, so select the
      // highlighted window before opening the prompt.
      send({ type: 'switch_window', session_id: sess.id, index: row.windowIndex });
      setOverlay({
        mode: 'prompt',
        title: 'rename-window',
        value: win.name,
        action: 'rename-window',
        targetSessionId: sess.id,
      });
      return;
    }
    if (sess.owner) {
      useStore.getState().showToast(SYSTEM_SESSION_TIP, 'info');
      return;
    }
    setOverlay({
      mode: 'prompt',
      title: 'rename-session',
      value: sess.name,
      action: 'rename-session',
      targetSessionId: sess.id,
    });
  };

  const setSessionExpanded = (sessionId: string, want: boolean) => {
    setExpanded((prev) => {
      if (prev.has(sessionId) === want) return prev;
      const next = new Set(prev);
      if (want) next.add(sessionId);
      else next.delete(sessionId);
      return next;
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    const n = rows.length;

    if (pendingKill) {
      e.preventDefault();
      if (e.key === 'y' || e.key === 'Y') {
        send(pendingKill.msg);
        setPendingKill(null);
      } else if (e.key === 'n' || e.key === 'N' || e.key === 'Escape') {
        setPendingKill(null);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      // Escape first exits filter mode, then closes the modal.
      if (filterMode) exitFilter();
      else cancel();
      return;
    }

    const down = e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n') || (!filterMode && e.key === 'j');
    const up = e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p') || (!filterMode && e.key === 'k');
    if (down || up) {
      e.preventDefault();
      if (n === 0) return;
      selectIdx((selectedIdx + (down ? 1 : -1) + n) % n);
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (selected) activate(selected);
      return;
    }

    // Filter mode: the input owns text editing; arrows (handled above) move the
    // cursor. j/k/h/l/x are reserved for typing while filtering.
    if (filterMode) return;

    if (e.key === '/') {
      e.preventDefault();
      setFilterMode(true);
      setFilterQuery('');
      setSelection({ idx: 0 });
      return;
    }

    if (e.key === 'c') {
      e.preventDefault();
      if (selected?.kind === 'window') {
        send({ type: 'create_window', session_id: selected.sessionId });
        return;
      }
      setOverlay({
        mode: 'prompt',
        title: 'new-session',
        value: '',
        action: 'new-session',
      });
      return;
    }

    if (e.key === 'n') {
      e.preventDefault();
      setOverlay({
        mode: 'prompt',
        title: 'new-session',
        value: '',
        action: 'new-session',
      });
      return;
    }

    if (e.key === 'm') {
      e.preventDefault();
      if (selected) renameRow(selected);
      return;
    }

    if (n === 0) return;

    // Collapse/expand a session with left/right (or vi h/l). On a window row,
    // left collapses back to its parent session.
    if (selected && (e.key === 'ArrowRight' || e.key === 'l')) {
      e.preventDefault();
      if (selected.kind === 'session') {
        if (selected.expanded) {
          // Already open: move onto its first window.
          const firstWin = rows.findIndex(
            (r, i) => i > selectedIdx && r.kind === 'window' && r.sessionId === selected.sessionId,
          );
          if (firstWin >= 0) selectIdx(firstWin);
        } else {
          setSessionExpanded(selected.sessionId, true);
        }
      }
      return;
    }
    if (selected && (e.key === 'ArrowLeft' || e.key === 'h')) {
      e.preventDefault();
      if (selected.kind === 'window') {
        const parentIdx = rows.findIndex((r) => r.kind === 'session' && r.sessionId === selected.sessionId);
        setSessionExpanded(selected.sessionId, false);
        if (parentIdx >= 0) selectIdx(parentIdx);
      } else if (selected.kind === 'session') {
        setSessionExpanded(selected.sessionId, false);
      }
      return;
    }

    if (e.key === 'x') {
      e.preventDefault();
      if (selected) killRow(selected);
      return;
    }
  };

  if (!mountedOnce.current) return null;

  const c = chromePalette(config?.theme ?? null);
  const animations = getAnimations(config);

  // System sessions come last (`sortSessions`), in a group of their own.
  const firstSystem = rows.findIndex((row) => sessionById.get(row.sessionId)?.owner);
  const selectedSystem = !!(selected && sessionById.get(selected.sessionId)?.owner);
  const renderRow = (row: Row, i: number) => {
    const isSelected = i === selectedIdx;
    const sess = sessionById.get(row.sessionId);
    if (!sess) return null;
    if (row.kind === 'session') {
      const git = {
        gits: sessionRepos(sess),
        kind: 'repo',
        max: 2,
        colors,
        counts: (repo: PaneGit) => repoCounts(sess, repo, statuses),
      } as const;
      const tokens = [
        sess.owner && <Token key="system" label="system" size="sm" color="teal" />,
        sess.runtime.type === 'multipass' && <Token key="sandbox" label="sandbox" size="sm" color="purple" />,
        sess.id === activeSession?.id && <Token key="attached" label="attached" size="sm" color="blue" />,
      ].filter(Boolean);
      return (
        <ListItem
          key={rowKey(row)}
          ref={isSelected ? selectedRef : null}
          data-switcher-row={sess.name}
          data-selected={isSelected || undefined}
          label={<RowLabel name={sess.name} stacked={isNarrow} {...git} />}
          description={isNarrow ? tokenLine(git, tokens) : undefined}
          isSelected={isSelected}
          startContent={
            <HStack gap={2} vAlign="center">
              <Icon icon={row.expanded ? ChevronDown : ChevronRight} size="sm" color="secondary" />
              <SessionIcon session={sess} />
            </HStack>
          }
          endContent={
            <HStack gap={1} vAlign="center">
              {!isNarrow && tokens}
              <Badge variant="neutral" label={sess.windows.length} />
            </HStack>
          }
          onClick={() => {
            selectIdx(i);
            setSessionExpanded(row.sessionId, !row.expanded);
          }}
          onDoubleClick={() => activate(row)}
        />
      );
    }
    const win = sess.windows[row.windowIndex];
    if (!win) return null;
    const paneCount = win.panes.length;
    const owners = windowOwners(win.panes, memberNames);
    const git = { gits: windowWorktrees(win), kind: 'worktree', max: 1, colors, counts: worktreeCounts } as const;
    const tokens =
      owners.length > 0
        ? [
            <OwnerToken
              key="owner"
              name={owners.length > 2 ? `${owners[0]} +${owners.length - 1}` : owners.join(', ')}
              tooltip={`Panes owned by ${owners.join(', ')}`}
            />,
          ]
        : [];
    return (
      <ListItem
        key={rowKey(row)}
        ref={isSelected ? selectedRef : null}
        data-switcher-row={`${sess.name}:${win.name}`}
        data-selected={isSelected || undefined}
        label={<RowLabel name={win.name} stacked={isNarrow} {...git} />}
        description={isNarrow ? tokenLine(git, tokens) : undefined}
        isSelected={isSelected}
        className="pl-8"
        startContent={
          <Token
            label={String(row.displayIndex)}
            size="sm"
            className="tabular-nums"
            color={win.id === attachedWindowId ? 'blue' : 'gray'}
          />
        }
        endContent={
          <HStack gap={2} vAlign="center">
            {!isNarrow && tokens}
            {win.zoomed_pane && <Icon icon={Maximize2} size="sm" color="secondary" label="Zoomed" />}
            <Text color="secondary" className="min-w-[4.5em] text-end">
              {paneCount} {paneCount === 1 ? 'pane' : 'panes'}
            </Text>
          </HStack>
        }
        // Touch has no double-click: a tap switches.
        onClick={() => (touch ? activate(row) : selectIdx(i))}
        onDoubleClick={() => activate(row)}
      />
    );
  };

  const tree = (
    <VStack gap={2}>
      {filterMode && (
        <TextInput
          ref={plainTextInput}
          label="Filter sessions"
          isLabelHidden
          placeholder="Filter sessions, windows, and branches"
          size="sm"
          value={filterQuery}
          hasAutoFocus
          onChange={(value) => {
            setFilterQuery(value);
            setSelection({ idx: 0 });
          }}
        />
      )}
      {rows.length === 0 ? (
        <Text color="secondary">{query ? `No sessions matching "${filterQuery.trim()}".` : 'No sessions.'}</Text>
      ) : (
        <>
          {firstSystem !== 0 && (
            <List density="compact">
              {rows.slice(0, firstSystem < 0 ? undefined : firstSystem).map((row, i) => renderRow(row, i))}
            </List>
          )}
          {firstSystem >= 0 && (
            <List
              density="compact"
              header={
                <HStack gap={1} vAlign="center" paddingInline={2}>
                  <Text size="sm" color="secondary">
                    System
                  </Text>
                  <InfoTip label="About system sessions" content={SYSTEM_SESSION_TIP} />
                </HStack>
              }
            >
              {rows.slice(firstSystem).map((row, i) => renderRow(row, i + firstSystem))}
            </List>
          )}
        </>
      )}
    </VStack>
  );

  const preview = (
    <VStack ref={previewRef} gap={3}>
      <HStack gap={2} vAlign="center">
        <Text className="btm-mono" data-switcher-preview>
          {previewWindowIndex >= 0 ? `${previewWindowIndex}: ` : ''}
          {debouncedPreviewWindow?.name ?? '—'}
        </Text>
        <Text color="secondary">preview</Text>
        {debouncedPreviewWindow && (
          <GitTokens
            gits={windowWorktrees(debouncedPreviewWindow)}
            kind="worktree"
            max={3}
            colors={colors}
            counts={worktreeCounts}
          />
        )}
      </HStack>
      {debouncedPreviewWindow ? (
        <AspectRatio ratio={viewportAspect}>
          <WindowThumbnail
            window={debouncedPreviewWindow}
            visible={open}
            c={c}
            activePaneId={debouncedPreviewWindow.panes[debouncedPreviewWindow.active_pane]?.id ?? null}
            hoveredPaneId={hoveredPaneId}
            onHoveredPaneChange={setHoveredPaneId}
            onSelectPane={(paneId) => {
              if (debouncedPreviewContext) {
                switchToPane(debouncedPreviewContext.sess, debouncedPreviewContext.windowIndex, paneId);
              }
            }}
            animations={animations}
          />
        </AspectRatio>
      ) : (
        <Text color="secondary">No window.</Text>
      )}
    </VStack>
  );

  return (
    <Dialog
      ref={dialogRef}
      tabIndex={-1}
      isOpen={open && !overlay}
      onOpenChange={(value) => {
        if (!value) cancel();
      }}
      {...dialogSize('L', { fixed: true, fullscreen: isNarrow })}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        // MirrorPane's Terminal.open() focuses its textarea; keep keys on the dialog.
        if (previewRef.current?.contains(e.target as Node)) dialogRef.current?.focus();
      }}
    >
      <Layout
        header={
          <DialogHeader
            title="Sessions"
            onOpenChange={(value) => {
              if (!value) cancel();
            }}
          />
        }
        start={
          isNarrow ? undefined : (
            <LayoutPanel width="50%" hasDivider padding={2}>
              {tree}
            </LayoutPanel>
          )
        }
        content={<LayoutContent padding={isNarrow ? 2 : 4}>{isNarrow ? tree : preview}</LayoutContent>}
        footer={
          <LayoutFooter hasDivider>
            <HStack gap={4} wrap="wrap">
              {pendingKill ? (
                <>
                  <Text size="sm">
                    Kill {pendingKill.kind}{' '}
                    <Text size="sm" color="inherit" className="btm-mono text-yellow-vivid">
                      {pendingKill.name}
                    </Text>
                    ?
                  </Text>
                  <KeyHint keys={['y']} label="confirm" onPress={pressHint} />
                  <KeyHint keys={['n']} label="cancel" onPress={pressHint} />
                </>
              ) : (
                (filterMode ? FILTER_HINTS : HINTS)
                  // A system session's name is oodi's.
                  .filter(([, label]) => !(label === 'rename' && selectedSystem && selected?.kind === 'session'))
                  .map(([keys, label]) => <KeyHint key={label} keys={keys} label={label} onPress={pressHint} />)
              )}
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

type GitTokensProps = ComponentProps<typeof GitTokens>;

/** A row's name, then its tokens in the space left, at least 6rem of it. `stacked` leaves them to `tokenLine`. */
function RowLabel({ name, stacked, ...tokens }: { name: string; stacked: boolean } & GitTokensProps) {
  if (stacked) return <span className="btm-mono block truncate">{name}</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className={`btm-mono shrink-0 truncate ${tokens.gits.length ? 'max-w-[calc(100%-6.5rem)]' : 'max-w-full'}`}>
        {name}
      </span>
      <span className="ms-auto flex min-w-0 justify-end">
        <GitTokens {...tokens} />
      </span>
    </span>
  );
}

/** On narrow screens, a row's tokens on a line of their own, which wraps. Undefined without any. */
function tokenLine(git: GitTokensProps, tokens: ReactNode[]) {
  if (git.gits.length === 0 && tokens.length === 0) return undefined;
  return (
    <HStack gap={1} vAlign="center" wrap="wrap" className="pt-0.5">
      {/* Its tokens wrap with the others. */}
      <GitTokens {...git} className="contents" />
      {tokens}
    </HStack>
  );
}

/** The union of a repo's worktrees in a session. */
function repoCounts(sess: SessionState, repo: PaneGit, statuses: ReadonlyMap<string, GitCounts>): GitCounts {
  return sumGitCounts(
    sessionWorktrees(sess)
      .filter((git) => git.repo_id === repo.repo_id)
      .flatMap((git) => statuses.get(git.worktree_root) ?? []),
  );
}

/** Repo or worktree tokens, colored by repo; at most `max`, then a count. */
function GitTokens({
  gits,
  kind,
  max,
  colors,
  counts,
  className = 'min-w-0',
}: {
  gits: PaneGit[];
  kind: 'repo' | 'worktree';
  max: number;
  colors: Map<string, RepoColor>;
  counts: (git: PaneGit) => GitCounts | undefined;
  className?: string;
}) {
  if (gits.length === 0) return null;
  const shown = gits.slice(0, max);
  return (
    <HStack gap={1} vAlign="center" className={className}>
      {shown.map((git) => {
        const status = counts(git);
        return (
          <Token
            key={kind === 'repo' ? git.repo_id : `${git.repo_id}\0${git.worktree_root}`}
            size="sm"
            color={colors.get(git.repo_id)}
            icon={<Icon icon={kind === 'repo' ? FolderGit2 : GitBranch} size="sm" />}
            label={kind === 'repo' ? git.repo_name : worktreeLabel(git)}
            description={kind === 'repo' ? `Repo ${git.repo_id}` : `${git.repo_name} worktree ${git.worktree_root}`}
            endContent={status && <GitIndicators counts={status} plain />}
          />
        );
      })}
      {gits.length > shown.length && <Token size="sm" className="shrink-0" label={`+${gits.length - shown.length}`} />}
    </HStack>
  );
}

const HINTS: [string[], string][] = [
  [['up', 'down'], 'navigate'],
  [['left', 'right'], 'fold'],
  [['/'], 'filter'],
  [['enter'], 'switch'],
  [['c'], 'new'],
  [['m'], 'rename'],
  [['x'], 'kill'],
  [['esc'], 'close'],
];

const FILTER_HINTS: [string[], string][] = [
  [['up', 'down'], 'navigate'],
  [['enter'], 'switch'],
  [['esc'], 'close filter'],
];
