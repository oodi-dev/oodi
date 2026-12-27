import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { collapsedRect, sameBounds, type Bounds } from '../state/layout';
import { PANE_MOTION } from '../lib/paneMotion';
import type { LayoutNode, LayoutRect } from '../state/types';

/** A closed pane's empty box, shrinking to the edge it grew from. */
export interface PaneGhost {
  key: string;
  windowId: string;
  from: Bounds;
  to: Bounds;
}

interface Options {
  /** The shown window; null while its session is hidden. */
  windowId: string | null;
  layout: LayoutNode | undefined;
  /** The pane filling the window (`filledBy`): zoomed, or the one a one-pane view shows. */
  filled: string | null;
  /** A narrow desktop showing the active pane without a server zoom. */
  narrowFill: boolean;
  /** Narrow screens and phones, where only one pane shows (`useOnePane`). */
  onePane: boolean;
  rects: LayoutRect[];
  /** The pane area, whose boxes' animations decide when it has settled. */
  containerRef: RefObject<HTMLDivElement | null>;
}

const FULL: Bounds = { top: 0, left: 0, width: 100, height: 100 };

/**
 * Layout motion for the shown window. When its layout changes (a split, a
 * close, a layout cycle), each rect gets the one it moves `from`, which
 * `usePaneMotion` animates; new panes grow from the outer edge of their split,
 * and closed ones leave a box shrinking back to it. Zooming grows the pane's
 * box to fill the window, and unzooming shrinks it back, with the window's
 * other panes shown until it settles; the filled pane's rect is the window,
 * and it and an unzooming pane are raised. Window switches, drags, and the
 * one-pane view don't animate. `settling` holds while boxes move, when
 * dividers would sit ahead of the edges they move.
 */
export function useLayoutMotion({ windowId, layout, filled, narrowFill, onePane, rects, containerRef }: Options) {
  // The shown window's layout and rects as last committed, to animate from.
  const shownRef = useRef<{
    windowId: string;
    layoutKey: string;
    layout: LayoutNode;
    rects: Map<string, LayoutRect>;
    filled: string | null;
    onePane: boolean;
  } | null>(null);
  const [ghosts, setGhosts] = useState<PaneGhost[]>([]);
  // The last motion: its window, the pane it unzooms, and whether boxes still move.
  const [motionState, setMotionState] = useState<{
    windowId: string;
    unzooming: string | null;
    moving: boolean;
  } | null>(null);
  const motion = useRef(0);

  const layoutKey = layout ? JSON.stringify(layout) : '';
  const prev = shownRef.current;
  const same = windowId !== null && !!layout && prev !== null && prev.windowId === windowId;
  const layoutMoved = same && !filled && !prev.filled && prev.layoutKey !== layoutKey;
  const zoomMoved = same && !onePane && !prev.onePane && prev.filled !== filled;
  const moved = layoutMoved || zoomMoved;
  // The one-pane view drops any motion still running.
  const last = !onePane && motionState?.windowId === windowId ? motionState : null;
  // Raised over the other panes, with the zoom line, until it settles.
  const unzooming = zoomMoved ? (filled ? null : prev.filled) : (last?.moving && !filled && last.unzooming) || null;
  const targets = rects.map<LayoutRect>((rect) =>
    rect.paneId === filled
      ? { ...FULL, paneId: rect.paneId, raised: narrowFill ? 'narrow' : 'zoom' }
      : rect.paneId === unzooming
        ? { ...rect, raised: 'zoom' }
        : rect,
  );
  const moving = moved
    ? targets.map((rect) => {
        const was = prev.rects.get(rect.paneId);
        // Geometry only: a rect's own `from` would chain every earlier one.
        const from = was ? bounds(was) : filled ? null : collapsedRect(layout, rect.paneId, rect);
        return from && !sameBounds(from, rect) ? { ...rect, from } : rect;
      })
    : targets;
  const rectByPane = new Map(moving.map((r) => [r.paneId, r]));

  useLayoutEffect(() => {
    if (onePane && prev && !prev.onePane) {
      // Their targets may not change (a zoomed pane fills the window either way).
      for (const animation of document.getAnimations()) {
        const target = (animation.effect as KeyframeEffect | null)?.target;
        if (animation.id === PANE_MOTION && !target?.hasAttribute('data-pane-ghost')) animation.cancel();
      }
    }
    if (moved && prev && windowId !== null) {
      const closed = [...prev.rects.values()].flatMap((rect) => {
        if (rectByPane.has(rect.paneId)) return [];
        const to = collapsedRect(prev.layout, rect.paneId, bounds(rect));
        return to ? [{ key: rect.paneId, windowId, from: bounds(rect), to }] : [];
      });
      if (closed.length) setGhosts((current) => [...current, ...closed]);
      // Panes' layout effects, which start their animations, ran first.
      const animations = (containerRef.current?.getAnimations({ subtree: true }) ?? []).filter(
        (animation) => animation.id === PANE_MOTION,
      );
      const id = ++motion.current;
      // A new object, so the panes this render showed for the motion rerender without it.
      setMotionState({ windowId, unzooming, moving: animations.length > 0 });
      void Promise.all(animations.map((animation) => animation.finished.catch(() => {}))).then(() => {
        if (motion.current === id) setMotionState(null);
      });
    }
    shownRef.current =
      windowId !== null && layout ? { windowId, layoutKey, layout, rects: rectByPane, filled, onePane } : null;
  });

  // Outlines belong to the window that closed them.
  useEffect(() => {
    setGhosts((current) => {
      const kept = current.filter((ghost) => ghost.windowId === windowId && !filled);
      return kept.length === current.length ? current : kept;
    });
  }, [windowId, filled]);
  const removeGhost = useCallback((ghost: PaneGhost) => setGhosts((current) => current.filter((g) => g !== ghost)), []);

  return {
    rects: moving,
    rectByPane,
    ghosts: ghosts.filter((ghost) => ghost.windowId === windowId && !filled),
    removeGhost,
    // Until the effect learns whether any box moves.
    settling: moved || !!last?.moving,
  };
}

const bounds = ({ top, left, width, height }: Bounds): Bounds => ({ top, left, width, height });
