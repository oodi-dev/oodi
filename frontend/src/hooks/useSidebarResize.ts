import { useCallback, useState, type RefObject } from 'react';

export const MIN_SIDEBAR_RATIO = 0.2;
export const MAX_SIDEBAR_RATIO = 0.5;

/** First-panel size as a ratio of the container, resized by dragging a divider. */
export function useSidebarResize(rootRef: RefObject<HTMLElement | null>, initialRatio: number) {
  const [sidebarRatio, setSidebarRatio] = useState(initialRatio);

  const onDividerPointerDown = useCallback(
    (e: React.PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;

      const { left, width } = root.getBoundingClientRect();
      if (width === 0) return;

      const updateSidebarRatio = (event: { clientX: number }) => {
        const ratio = (event.clientX - left) / width;
        setSidebarRatio(Math.max(MIN_SIDEBAR_RATIO, Math.min(MAX_SIDEBAR_RATIO, ratio)));
      };

      updateSidebarRatio(e);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      trackPointerDrag(e, updateSidebarRatio, () => {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      });
    },
    [rootRef],
  );

  return { sidebarRatio, onDividerPointerDown };
}

/**
 * Follows a drag that starts with `e` on a divider, with mouse, pen, or touch.
 * The divider needs `touch-action: none`, or touch scrolls instead. `onEnd`
 * gets the `pointerup`, `pointercancel`, or `lostpointercapture` that ended
 * it, or `null` when the returned function cancels it (for a divider about to
 * go away, whose capture loss the divider doesn't hear).
 */
export function trackPointerDrag(
  e: React.PointerEvent,
  onMove: (event: PointerEvent) => void,
  onEnd: (event: PointerEvent | null) => void,
): () => void {
  e.preventDefault();
  const target = e.currentTarget as HTMLElement;
  const { pointerId } = e;
  target.setPointerCapture(pointerId);
  let ended = false;
  const end = (event: PointerEvent | null) => {
    if (ended) return;
    ended = true;
    target.removeEventListener('pointermove', onMove);
    for (const type of ENDS) target.removeEventListener(type, end);
    if (event === null && target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    onEnd(event);
  };
  target.addEventListener('pointermove', onMove);
  for (const type of ENDS) target.addEventListener(type, end);
  return () => end(null);
}

const ENDS = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;

/** Widens a thin divider's hit area on touch screens. */
export const DIVIDER_TOUCH_TARGET =
  "touch-none pointer-coarse:relative pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']";
