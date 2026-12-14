import { useCallback, useRef } from 'react';

/** Watch the selected row in a scroll area with a sticky header. */
function watchRow(viewport: HTMLElement, row: HTMLElement, header: HTMLElement, index: number) {
  // The opening dialog scales the whole viewport. Convert its border box back
  // to layout pixels, the units of scrollTop. A hidden list has no box.
  function measure() {
    const view = viewport.getBoundingClientRect();
    if (!view.height) return;
    const scale = view.height / parseFloat(getComputedStyle(viewport).height);
    const box = row.getBoundingClientRect();
    return {
      above: (header.getBoundingClientRect().bottom - box.top) / scale,
      below: (box.bottom - view.top) / scale - viewport.clientTop - viewport.clientHeight,
    };
  }

  let shown = true;
  let lastTop = viewport.scrollTop;
  const reveal = () => {
    shown = true;
    const gap = measure();
    if (!gap) return;
    // If the row is taller than the space below the header, show its top.
    if (gap.above > 0) viewport.scrollTop -= gap.above;
    else if (gap.below > 0) viewport.scrollTop += Math.min(gap.below, -gap.above);
    lastTop = viewport.scrollTop;
  };
  const onScroll = () => {
    if (viewport.scrollTop === lastTop) return;
    lastTop = viewport.scrollTop;
    const gap = measure();
    if (gap) shown = gap.above <= 0.5 && gap.below <= 0.5;
  };

  // Media queries and column changes can reflow the list after a resize.
  let frame = 0;
  const refresh = () => {
    if (shown) reveal();
  };
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(refresh);
  });
  observer.observe(viewport);
  if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
  observer.observe(header);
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

/** Lists call select after resolving focus. Explicit navigation can reveal the same row again. */
export function useSelectedRowInView() {
  const viewport = useRef<HTMLElement | null>(null);
  const watched = useRef<ReturnType<typeof watchRow> | null>(null);
  const viewportRef = useCallback((node: HTMLElement | null) => {
    watched.current?.dispose();
    watched.current = null;
    viewport.current = node;
  }, []);
  const select = useCallback((index: number) => {
    const list = viewport.current;
    const row = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    // A fresh sample with the same selection and position leaves manual scrolling alone.
    const previous = watched.current;
    if (previous && previous.row === row && previous.index === index) return previous.refresh();
    previous?.dispose();
    const header = list?.querySelector<HTMLElement>('.sticky');
    watched.current = list && row && header ? watchRow(list, row, header, index) : null;
  }, []);
  const reveal = useCallback(() => watched.current?.reveal(), []);
  return { viewportRef, select, reveal };
}

export type RowScroll = ReturnType<typeof useSelectedRowInView>;
