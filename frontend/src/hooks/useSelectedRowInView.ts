import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Where a row sits in its scroll viewport's band below the sticky header, in
 * layout pixels from the viewport's top: an opening dialog may be scaled.
 */
function measure(viewport: HTMLElement, row: HTMLElement, header: HTMLElement | null) {
  const view = viewport.getBoundingClientRect();
  let scale = 1;
  for (let el: Element | null = viewport; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.transform !== 'none') scale *= new DOMMatrixReadOnly(style.transform).d;
    if (style.scale !== 'none') {
      const [x, y = x] = style.scale.split(' ');
      scale *= Number(y);
    }
  }
  const box = row.getBoundingClientRect();
  const top = (box.top - view.top) / scale;
  return {
    top,
    bottom: top + box.height / scale,
    bandTop: viewport.clientTop + (header?.offsetHeight ?? 0),
    bandBottom: viewport.clientTop + viewport.clientHeight,
  };
}

/**
 * Keeps a list's selected row in view below its sticky header. `reveal`
 * scrolls the viewport, and no other ancestor, just enough to show the row.
 * When the viewport, its content, header or row resizes, a row that was whole
 * before is revealed again; a list the user scrolled away stays put.
 */
export function useSelectedRowInView(
  locate: (viewport: HTMLElement) => { row: HTMLElement | null; header: HTMLElement | null },
) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const locateRef = useRef(locate);
  locateRef.current = locate;
  const shownRef = useRef(true);
  // Where reveal last scrolled to, so its own scroll events are ignored.
  const revealedTopRef = useRef<number | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const watchedRef = useRef<Element[]>([]);

  const reveal = useCallback(() => {
    if (!viewport) return;
    const { row, header } = locateRef.current(viewport);
    // Their sizes can change without the viewport's.
    const watch = [row, header].filter((el): el is HTMLElement => !!el);
    for (const el of watchedRef.current) if (!watch.includes(el as HTMLElement)) observerRef.current?.unobserve(el);
    for (const el of watch) observerRef.current?.observe(el);
    watchedRef.current = watch;
    if (!row) return;
    const { top, bottom, bandTop, bandBottom } = measure(viewport, row, header);
    // A row taller than the band shows its top.
    if (top < bandTop) viewport.scrollTop -= bandTop - top;
    else if (bottom > bandBottom) viewport.scrollTop += Math.min(bottom - bandBottom, top - bandTop);
    revealedTopRef.current = viewport.scrollTop;
    shownRef.current = true;
  }, [viewport]);

  useEffect(() => {
    if (!viewport) return;
    const onScroll = () => {
      if (revealedTopRef.current !== null && Math.abs(viewport.scrollTop - revealedTopRef.current) < 1) return;
      revealedTopRef.current = null;
      const { row, header } = locateRef.current(viewport);
      if (!row) return;
      const { top, bottom, bandTop, bandBottom } = measure(viewport, row, header);
      shownRef.current = top >= bandTop - 0.5 && bottom <= bandBottom + 0.5;
    };
    // Media queries and the list's own width re-render it after a resize; reveal once that settles.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => shownRef.current && reveal());
    });
    observerRef.current = observer;
    viewport.addEventListener('scroll', onScroll, { passive: true });
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      observer.disconnect();
      observerRef.current = null;
      watchedRef.current = [];
      cancelAnimationFrame(frame);
    };
  }, [viewport, reveal]);

  return { viewportRef: setViewport, reveal };
}
