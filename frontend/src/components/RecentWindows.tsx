import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import { useNavigate } from 'react-router-dom';
import { NARROW_QUERY } from '../lib/touch';
import { useStore } from '../state/store';
import { ClientMessage } from '../protocol/messages';
import { chromePalette } from '../lib/chrome-colors';
import { getWindowMruOrder } from '../state/windowMru';
import type { SessionState } from '../state/types';
import { WindowThumbnail } from './WindowThumbnail';
import { getAnimations, getWindowGridCount } from '../state/configDefaults';
import { usePressHint } from '../hooks/usePressHint';
import { Card } from '../ui/Card';
import { cn } from '../ui/cn';
import { KeyCap } from '../ui/KeyCap';
import { KeyHint } from '../ui/KeyHint';
import { Text } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';

interface Props {
  ref: Ref<HTMLDivElement>;
  /** Whether it shows: while open, and while it zooms back into a window. */
  shown: boolean;
  /** The window the window view shows, selected on open. */
  shownWindowId: string | null;
  send: (msg: ClientMessage) => void;
}

interface Entry {
  sessionId: string;
  sessionName: string;
  windowId: string;
  windowName: string;
  windowIndex: number;
  window: SessionState['windows'][number];
}

/**
 * The N most recently viewed windows, most recent first. Windows not yet
 * viewed fill the rest in session/window order, so a fresh tab has some.
 */
function buildEntries(allSessions: SessionState[], limit: number): Entry[] {
  const byWindowId = new Map<string, Entry>();
  for (const sess of allSessions) {
    sess.windows.forEach((win, windowIndex) => {
      byWindowId.set(win.id, {
        sessionId: sess.id,
        sessionName: sess.name,
        windowId: win.id,
        windowName: win.name,
        windowIndex,
        window: win,
      });
    });
  }
  const ordered: Entry[] = [];
  const seen = new Set<string>();
  for (const id of [...getWindowMruOrder(), ...byWindowId.keys()]) {
    const entry = byWindowId.get(id);
    if (entry && !seen.has(id)) {
      ordered.push(entry);
      seen.add(id);
    }
  }
  return ordered.slice(0, Math.max(1, limit));
}

/** The selected tile: its window, followed while shown, and its last slot. */
interface Selection {
  windowId: string | null;
  idx: number;
}

/** `sel` in `entries`: its window's slot, or a nearby tile's if it's gone. */
function resolveSelection(sel: Selection, entries: Entry[]): Selection {
  const found = entries.findIndex((e) => e.windowId === sel.windowId);
  const idx = found >= 0 ? found : Math.max(0, Math.min(sel.idx, entries.length - 1));
  const windowId = entries[idx]?.windowId ?? null;
  return idx === sel.idx && windowId === sel.windowId ? sel : { windowId, idx };
}

/**
 * The window view zoomed out (prefix + w): live thumbnails of recently viewed
 * windows, from every session, each with its split layout of read-only
 * mirrors. Picking one switches to it. `WindowView` places it in the panes
 * area and zooms the shown window into and out of its tile.
 *
 * Mounted on first open and kept, so its mirrors stay warm.
 */
export function RecentWindows({ ref, shown, shownWindowId, send }: Props) {
  const open = useStore((s) => s.recentWindowsOpen);
  const setOpen = useStore((s) => s.setRecentWindowsOpen);
  const allSessions = useStore((s) => s.allSessions);
  const config = useStore((s) => s.config);
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement>(null);
  const pressHint = usePressHint(rootRef);

  // Tiles are laid out as it opens, for the zoom out to find the shown
  // window's, and keep their places while closed, for the zoom back in.
  const limit = getWindowGridCount(config);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selection, setSelection] = useState<Selection>({ windowId: null, idx: 0 });
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      const next = buildEntries(allSessions, limit);
      setEntries(next);
      // Each open selects the shown window.
      setSelection(resolveSelection({ windowId: shownWindowId, idx: 0 }, next));
    }
  }
  // Live changes keep the selected window, or a tile near its slot.
  useEffect(() => {
    if (!open) return;
    const next = buildEntries(allSessions, limit);
    setEntries(next);
    setSelection((sel) => resolveSelection(sel, next));
  }, [open, allSessions, limit]);

  // The first open paints the tiles before the mirrors take the main thread.
  const [mirrorsReady, setMirrorsReady] = useState(false);
  useEffect(() => {
    if (!open || mirrorsReady) return;
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => setMirrorsReady(true));
    });
    return () => cancelAnimationFrame(id);
  }, [open, mirrorsReady]);

  // Narrow windows scroll two columns of fixed-height tiles.
  const narrow = useMediaQuery(NARROW_QUERY);
  const cols = narrow ? Math.min(2, entries.length) : Math.ceil(Math.sqrt(entries.length));
  const rows = Math.ceil(entries.length / cols);

  // A modal closing as it opens (a popup's) keeps focus from it until gone.
  useEffect(() => {
    if (!open) return;
    let tries = 30;
    let id = 0;
    const focus = () => {
      const root = rootRef.current;
      root?.focus();
      if (root && !root.contains(document.activeElement) && --tries > 0) id = requestAnimationFrame(focus);
    };
    focus();
    return () => cancelAnimationFrame(id);
  }, [open]);

  const { idx: clampedIdx, windowId: selectedWindowId } = resolveSelection(selection, entries);
  const selectIdx = (idx: number) => setSelection({ windowId: entries[idx]?.windowId ?? null, idx });
  const gridRef = useRef<HTMLDivElement>(null);
  const tileOf = (el: Element | null) => [...(gridRef.current?.children ?? [])].findIndex((tile) => tile.contains(el));
  /** Selects by key. A focused tile passes the focus on. */
  const moveTo = (idx: number) => {
    if (tileOf(document.activeElement) >= 0)
      gridRef.current?.children[idx]?.querySelector<HTMLElement>(':scope > button')?.focus();
    selectIdx(idx);
  };
  // A focused tile whose window closes takes the focus with it, and so the keys.
  useLayoutEffect(() => {
    if (!open || document.activeElement !== document.body) return;
    (gridRef.current?.children[clampedIdx]?.querySelector<HTMLElement>(':scope > button') ?? rootRef.current)?.focus();
    // Only as the tiles change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries]);
  // Scroll the whole card before WindowView measures its thumbnail for the zoom.
  // Follow slot changes, but leave manual scrolling alone on unrelated updates.
  const selectedRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open, selectedWindowId, clampedIdx]);

  const select = (entry: Entry | undefined) => {
    if (!entry) return;
    send({ type: 'switch_window', session_id: entry.sessionId, index: entry.windowIndex });
    // Sessions are routed by URL.
    navigate(`/s/${encodeURIComponent(entry.sessionName)}/w/${encodeURIComponent(entry.windowName)}`);
    setOpen(false, entry.windowId);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    e.stopPropagation();
    const n = entries.length;
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (n === 0) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      select(entries[clampedIdx]);
      return;
    }
    // Arrow keys and vi-style h/j/k/l both move the highlight.
    const step =
      e.key === 'ArrowRight' || e.key === 'l'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'h'
          ? -1
          : e.key === 'ArrowDown' || e.key === 'j'
            ? cols
            : e.key === 'ArrowUp' || e.key === 'k'
              ? -cols
              : 0;
    if (step) {
      e.preventDefault();
      moveTo(Math.min(n - 1, Math.max(0, clampedIdx + step)));
      return;
    }
    // Digits move the highlight to that 1-based tile.
    if (e.key >= '1' && e.key <= '9') {
      const idx = parseInt(e.key, 10) - 1;
      if (idx < n) {
        e.preventDefault();
        moveTo(idx);
      }
    }
  };

  const c = chromePalette(config?.theme ?? null);
  const animations = getAnimations(config);

  return (
    <div
      ref={(el) => {
        rootRef.current = el;
        if (typeof ref === 'function') ref(el);
        else if (ref) ref.current = el;
      }}
      tabIndex={-1}
      role="region"
      aria-label="Recent windows"
      data-recent-windows={open ? '' : undefined}
      className={cn('absolute inset-0 flex flex-col', !shown && 'hidden')}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        const idx = tileOf(e.target);
        if (idx >= 0) selectIdx(idx);
      }}
    >
      <div
        data-recent-scroller
        className={cn('min-h-0 flex-1', narrow ? 'overflow-y-auto p-2' : 'overflow-hidden p-3')}
      >
        {entries.length === 0 ? (
          <Text color="secondary">No windows.</Text>
        ) : (
          <div
            ref={gridRef}
            className={cn(
              'grid grid-cols-[repeat(var(--columns),minmax(0,1fr))] gap-3',
              narrow ? 'auto-rows-[--spacing(48)]' : 'h-full grid-rows-[repeat(var(--rows),minmax(0,1fr))]',
            )}
            style={{ '--columns': cols, '--rows': rows } as CSSProperties}
          >
            {entries.map((entry, i) => (
              <Card
                key={entry.windowId}
                ref={i === clampedIdx ? selectedRef : null}
                label={`${entry.sessionName} › ${entry.windowName}`}
                selected={i === clampedIdx}
                onClick={() => select(entry)}
                className="flex h-full flex-col gap-2 p-2"
              >
                <div className="flex min-w-0 items-center gap-3">
                  {i < 9 && <KeyCap keys={String(i + 1)} />}
                  <div className="flex min-w-0 flex-1">
                    <Text mono color="secondary" lines={1} className="max-w-max flex-[1_0_45%]">
                      {entry.sessionName}
                    </Text>
                    <Text mono color="secondary">
                      :
                    </Text>
                    <Text mono lines={1}>
                      {entry.windowName}
                    </Text>
                  </div>
                </div>
                <div
                  data-window-thumbnail
                  // Its terminals take no focus, also not from Terminal.open().
                  inert
                  data-recent-window={entry.windowId}
                  className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
                >
                  <WindowThumbnail
                    window={entry.window}
                    visible={shown}
                    isMounted={mirrorsReady}
                    c={c}
                    activePaneId={entry.window.panes[entry.window.active_pane]?.id ?? null}
                    activeIndicator="dim"
                    animations={animations}
                  />
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>
      <footer className="flex shrink-0 flex-wrap gap-x-4.5 gap-y-1 px-2 py-1.5">
        {HINTS.map(([keys, label]) => (
          <KeyHint key={label} keys={keys} label={label} onPress={pressHint} />
        ))}
      </footer>
    </div>
  );
}

const HINTS: [string[], string][] = [
  [['up', 'down', 'left', 'right'], 'navigate'],
  [['1', '9'], 'jump to window'],
  [['enter'], 'switch'],
  [['esc'], 'close'],
];
