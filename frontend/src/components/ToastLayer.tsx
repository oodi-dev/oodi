import { useLayoutEffect, useRef, useState } from 'react';
import { openModals } from '../lib/modalGuard';
import { MAX_VISIBLE_TOASTS, type Notification } from '../lib/notifications';

/**
 * One host for the stack, and so its running timers, as the active modal changes.
 * A popover in the top layer: no dialog can clip it or lay out around it. It lives
 * inside the top modal, as the rest of the page is inert.
 */
export function useToastLayer(rows: readonly Notification[]) {
  const [host] = useState(() => {
    const node = document.createElement('div');
    node.className = 'btm-toasts';
    node.setAttribute('popover', 'manual');
    node.setAttribute('role', 'region');
    node.setAttribute('aria-label', 'Notifications');
    return node;
  });
  const place = useRef<(() => void) | null>(null);
  const [capacity, setCapacity] = useState(1);

  useLayoutEffect(() => {
    const area = document.querySelector<HTMLElement>('[data-toast-area]')!;
    const shown = (selector: string, root: Element | null = host.parentElement) =>
      [...(root?.querySelectorAll(selector) ?? [])].find((el) => el.checkVisibility());
    const layout = () => {
      const { top: start, bottom, right } = area.getBoundingClientRect();
      // Where a phone is and its Back stay in view: above and below the content, or on its side before it.
      const at = shown('[data-place]')?.getBoundingClientRect();
      const beside = !!at && at.right < right - 1;
      const top = at && !beside ? at.bottom : start;
      const bar = beside ? undefined : (shown('[data-screen-bar]') ?? shown('[data-screen-bar]', area));
      const height = (bar?.getBoundingClientRect().top ?? bottom) - top;
      host.style.top = top + 'px';
      host.style.left = beside ? at.right + 'px' : '';
      // Budget the 16px outside the stack and at least one line of controls.
      const controls = host.querySelector<HTMLElement>('[data-toast-controls]');
      const available = height - 16 - Math.max(28, controls?.offsetHeight ?? 0);
      // Allow about four lines of text before adding another card.
      const capacity = Math.max(1, Math.min(MAX_VISIBLE_TOASTS, Math.floor(available / 132)));
      setCapacity(capacity);
      // Each card adds 32px padding, two borders and an 8px gap.
      const count = Math.max(1, Math.min(capacity, host.querySelectorAll('[data-toast-id]').length));
      // Those under a card's text take a line, 8px of it in the padding, after a 12px gap.
      const under = [...host.querySelectorAll<HTMLElement>('[data-toast-buttons]')]
        .filter((el) => el.offsetTop > (el.previousElementSibling as HTMLElement).offsetTop)
        .map((el) => el.offsetHeight + 4);
      const body = Math.max(22, Math.min(180, Math.floor(available / count) - 42 - Math.max(0, ...under)));
      host.style.setProperty('--toast-body', body + 'px');
    };
    let name: Element | undefined;
    const sync = () => {
      const modals = openModals();
      const parent = modals[modals.length - 1] ?? area;
      // Moving a popover closes it. Showing it again puts it above the new modal.
      const moved = host.parentElement !== parent;
      if (moved) parent.appendChild(host);
      const open = host.childElementCount > 0;
      if (host.matches(':popover-open') !== open) host.togglePopover(open);
      const next = open ? shown('[data-place]') : undefined;
      if (next !== name) {
        placeResize.disconnect();
        if (next) placeResize.observe(next, { box: 'border-box' });
        name = next;
      }
      // A dialog removed with focus in a card sends it no blur, which would hold its timer for good.
      if (moved && !host.contains(document.activeElement)) {
        for (const card of host.querySelectorAll('[data-toast-id]'))
          card.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      }
    };
    const resize = new ResizeObserver(layout);
    let frame = 0;
    // The stack is no deeper than the place, so resizing it now would come too late for this frame.
    const placeResize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(layout);
    });
    place.current = () => {
      sync();
      layout();
    };
    place.current();

    resize.observe(area);
    resize.observe(host);
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    return () => {
      place.current = null;
      resize.disconnect();
      placeResize.disconnect();
      cancelAnimationFrame(frame);
      observer.disconnect();
      host.remove();
    };
  }, [host]);

  // Before the first paint of new cards.
  useLayoutEffect(() => place.current?.(), [rows, capacity]);
  return { host, capacity };
}
