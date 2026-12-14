import { useCallback, useRef } from 'react';

/** Watch the selected row in a scroll area, below an optional sticky header. */
function watchRow(viewport: HTMLElement, row: HTMLElement, header: HTMLElement | null, index: number) {
  // The opening dialog scales the whole viewport. Convert its border box back
  // to layout pixels, the units of scrollTop. A hidden list has no box.
  function measure() {
    const view = viewport.getBoundingClientRect();
    if (!view.height) return;
    const scale = view.height / parseFloat(getComputedStyle(viewport).height);
    const box = row.getBoundingClientRect();
    const top = header ? header.getBoundingClientRect().bottom : view.top + viewport.clientTop * scale;
    return {
      above: (top - box.top) / scale,
      below: (box.bottom - view.top) / scale - viewport.clientTop - viewport.clientHeight,
    };
  }
  // Reflow can clamp scrollTop before the observer runs. Such a scroll isn't the user's.
  const layout = () => `${viewport.clientWidth}x${viewport.clientHeight}:${viewport.scrollHeight}`;

  let shown = true;
  let lastTop = viewport.scrollTop;
  let lastLayout = layout();
  const reveal = () => {
    shown = true;
    const gap = measure();
    if (!gap) return;
    // If the row is taller than the visible space, show its top.
    if (gap.above > 0) viewport.scrollTop -= gap.above;
    else if (gap.below > 0) viewport.scrollTop += Math.min(gap.below, -gap.above);
    lastTop = viewport.scrollTop;
    lastLayout = layout();
  };
  const onScroll = () => {
    if (viewport.scrollTop === lastTop) return;
    lastTop = viewport.scrollTop;
    const current = layout();
    if (current !== lastLayout) {
      lastLayout = current;
      return;
    }
    const gap = measure();
    if (gap) shown = gap.above <= 0.5 && gap.below <= 0.5;
  };

  // Media queries and column changes can reflow the list after a resize.
  let frame = 0;
  const refresh = () => {
    if (shown) reveal();
    // A later manual scroll back to the row must use the new dimensions.
    else lastLayout = layout();
  };
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(refresh);
  });
  observer.observe(viewport);
  if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
  if (header) observer.observe(header);
  observer.observe(row);
  viewport.addEventListener('scroll', onScroll, { passive: true });
  reveal();
  return {
    row,
    index,
    refresh,
    reveal,
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      viewport.removeEventListener('scroll', onScroll);
    },
  };
}

export interface RowInViewOptions {
  /** Selector for the selected row at an index. Keep it stable. */
  row?: (index: number) => string;
  /** Selector for a sticky header inside the viewport, or null for none. */
  header?: string | null;
}

const SELECTED_ROW = () => '[aria-selected="true"]';

/** Lists call select after resolving focus. Explicit navigation can reveal the same row again. */
export function useSelectedRowInView({ row: rowSelector = SELECTED_ROW, header = '.sticky' }: RowInViewOptions = {}) {
  const viewport = useRef<HTMLElement | null>(null);
  const watched = useRef<ReturnType<typeof watchRow> | null>(null);
  const viewportRef = useCallback((node: HTMLElement | null) => {
    watched.current?.dispose();
    watched.current = null;
    viewport.current = node;
  }, []);
  const select = useCallback(
    (index: number) => {
      const list = viewport.current;
      const row = list?.querySelector<HTMLElement>(rowSelector(index));
      // A fresh sample with the same selection and position leaves manual scrolling alone.
      const previous = watched.current;
      if (previous && previous.row === row && previous.index === index) return previous.refresh();
      previous?.dispose();
      const sticky = header ? list?.querySelector<HTMLElement>(header) : null;
      watched.current = list && row && (sticky || !header) ? watchRow(list, row, sticky ?? null, index) : null;
    },
    [rowSelector, header],
  );
  const reveal = useCallback(() => watched.current?.reveal(), []);
  return { viewportRef, select, reveal };
}

export type RowScroll = ReturnType<typeof useSelectedRowInView>;
