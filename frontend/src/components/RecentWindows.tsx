import { useEffect, useLayoutEffect, useRef, useState, useMemo, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { NARROW_QUERY } from '../lib/touch';
import { useStore } from '../state/store';
import { ControlRequest } from '../protocol/messages';
import { chromePalette } from '../lib/chrome-colors';
import { getWindowMruOrder } from '../state/windowMru';
import type { SessionState } from '../state/types';
import { WindowThumbnail } from './WindowThumbnail';
import { getAnimations, getWindowGridCount } from '../state/configDefaults';
import { usePageKeys } from '../hooks/usePageKeys';
import { lastSession, lastWindowPath, sessionPath } from '../lib/views';
import { Card } from '../ui/Card';
import { cn } from '../ui/cn';
import { PlainKey } from '../ui/KeyHint';
import { Text } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';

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
function buildEntries(allSessions: SessionState[], limit: number, { order, last }: Visit): Entry[] {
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
  for (const id of [...order, ...byWindowId.keys()]) {
    const entry = byWindowId.get(id);
    if (entry && !seen.has(id)) {
      ordered.push(entry);
      seen.add(id);
    }
  }
  const entries = ordered.slice(0, Math.max(1, limit));
  // Other tabs share the history and can push this tab's last window past the limit.
  const current = last && byWindowId.get(last);
  if (current && !entries.includes(current)) entries[entries.length - 1] = current;
  return entries;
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

interface Visit {
  order: string[];
  last: string | null;
}

function startVisit(sessions: SessionState[]): Visit {
  const session = lastSession(sessions);
  return { order: getWindowMruOrder(), last: session?.windows[session.active_window]?.id ?? null };
}

export function RecentWindows({ shown, request }: { shown: boolean; request: ControlRequest }) {
  const allSessions = useStore((s) => s.allSessions);
  const config = useStore((s) => s.config);
  const navigate = useNavigate();
  const limit = getWindowGridCount(config);
  // Read the visit order again even if the session snapshot hasn't changed.
  const [visit, setVisit] = useState(() => startVisit(allSessions));
  const entries = useMemo(() => buildEntries(allSessions, limit, visit), [allSessions, limit, visit]);
  const [selection, setSelection] = useState<Selection>({ windowId: visit.last, idx: 0 });
  const [wasShown, setWasShown] = useState(shown);
  const resolved = resolveSelection(selection, entries);
  if (wasShown !== shown) {
    setWasShown(shown);
    if (shown) {
      const next = startVisit(allSessions);
      setVisit(next);
      setSelection({ windowId: next.last, idx: 0 });
    }
  } else if (shown && resolved !== selection) setSelection(resolved);

  // Paint the tiles before the mirrors take the main thread.
  const [mirrorsReady, setMirrorsReady] = useState(false);
  useEffect(() => {
    if (!shown || mirrorsReady) return;
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => setMirrorsReady(true));
    });
    return () => cancelAnimationFrame(id);
  }, [shown, mirrorsReady]);

  // Narrow windows scroll two columns of fixed-height tiles.
  const narrow = useMediaQuery(NARROW_QUERY);
  const cols = narrow ? Math.min(2, entries.length) : Math.ceil(Math.sqrt(entries.length));
  const rows = Math.ceil(entries.length / cols);

  const { idx: clampedIdx, windowId: selectedWindowId } = resolved;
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
    if (!shown || document.activeElement !== document.body) return;
    gridRef.current?.children[clampedIdx]?.querySelector<HTMLElement>(':scope > button')?.focus();
    // Only as the tiles change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, entries]);
  // Follow slot changes, but leave manual scrolling alone on unrelated updates.
  const selectedRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (shown) selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [shown, selectedWindowId, clampedIdx]);

  // Keep the page visible until the selected window can paint, including any popup.
  const pick = useRef(0);
  useLayoutEffect(() => {
    if (!shown) return;
    // A reply from this visit must not navigate after leaving, even if the page reopens.
    return () => {
      pick.current++;
    };
  }, [shown]);
  const select = async (entry: Entry) => {
    const attempt = ++pick.current;
    const error = await request({ type: 'switch_window', session_id: entry.sessionId, index: entry.windowIndex });
    if (error || attempt !== pick.current) return;
    const session = useStore.getState().allSessions.find((s) => s.id === entry.sessionId);
    if (session) navigate(sessionPath(session));
  };

  usePageKeys(
    [
      {
        action: 'window-move',
        keys: ['up', 'down', 'left', 'right', 'h', 'j', 'k', 'l'],
        hintKeys: ['up', 'down', 'left', 'right'],
        label: 'navigate',
        run: (_, e) => {
          const key = e?.key;
          const step =
            key === 'ArrowRight' || key === 'l'
              ? 1
              : key === 'ArrowLeft' || key === 'h'
                ? -1
                : key === 'ArrowDown' || key === 'j'
                  ? cols
                  : -cols;
          moveTo(Math.max(0, Math.min(entries.length - 1, clampedIdx + step)));
        },
      },
      {
        action: 'window-number',
        keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
        hintKeys: ['1', '9'],
        label: 'jump to window',
        run: (_, e) => {
          const idx = Number(e?.key) - 1;
          if (entries[idx]) moveTo(idx);
        },
      },
      {
        action: 'window-open',
        keys: ['enter'],
        label: 'switch',
        run: () => {
          if (entries[clampedIdx]) void select(entries[clampedIdx]);
        },
      },
      {
        action: 'window-return',
        keys: ['esc'],
        label: 'return to window',
        run: () => navigate(lastWindowPath(allSessions)),
      },
    ],
    null,
    { register: shown },
  );

  const c = chromePalette(config?.theme ?? null);
  const animations = getAnimations(config);

  return (
    <div
      id="page-recent-windows"
      data-tab-panel
      role="region"
      aria-label="Recent windows"
      data-recent-windows={shown ? '' : undefined}
      className={shown ? 'flex h-full min-h-0 flex-col' : 'hidden'}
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
                  {i < 9 && <PlainKey keys={String(i + 1)} />}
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
    </div>
  );
}
