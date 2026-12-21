import { useLayoutEffect, useState } from 'react';
import { MAX_VISIBLE_TOASTS } from '../lib/notifications';

// A toast must not change a live terminal's grid or break a chat's scroll anchoring.
// Look for a strip between controls, normally at the top of the transcript.
function freeTop(area: HTMLElement, controls: Element[], height: number, reserved: number) {
  const frame = area.getBoundingClientRect();
  const boxes = controls
    .filter((el) => el.checkVisibility())
    .map((el) => el.getBoundingClientRect())
    .filter((box) => box.height && box.width)
    .sort((a, b) => a.top - b.top);
  // Don't count the space we made ourselves on the previous measurement.
  const start = frame.top + reserved;
  let top = start;
  for (const box of boxes) {
    if (top + height <= box.top) break;
    top = Math.max(top, box.bottom);
  }
  return top + height <= frame.bottom ? top - start : null;
}

/** Keep one host (and running timers) as the active modal changes. */
export function useToastLayer() {
  const [host] = useState(() => {
    const node = document.createElement('div');
    node.className = 'btm-toasts';
    node.setAttribute('role', 'region');
    node.setAttribute('aria-label', 'Notifications');
    return node;
  });
  const [capacity, setCapacity] = useState(1);

  useLayoutEffect(() => {
    const area = document.querySelector<HTMLElement>('[data-toast-area]')!;
    let modals: HTMLDialogElement[] = [];
    let popup: HTMLElement | null = null;
    let compact = false;
    let live = false;
    let hasChat = false;
    let cardHeight = 0;
    let protectedControls: Element[] = [];
    let reserved = 0;
    const layout = () => {
      const modal = modals[modals.length - 1];
      const parent = popup ?? modal ?? area;
      if (host.parentElement !== parent) parent.appendChild(host);

      host.toggleAttribute('data-compact', compact);
      const height = host.offsetHeight;
      // Reserving a card above a short chat can push Send behind the key panel.
      // Keep its measured height so the smaller summary doesn't immediately
      // make the card look like it would fit again.
      const top = live && height ? freeTop(popup ?? area, protectedControls, height, reserved) : null;
      const summary = hasChat && !!host.querySelector('[data-toast-summary]');
      const single = hasChat && !!host.querySelector('[data-toast-id]:only-child');
      if (single) cardHeight = height;
      const collapse = summary ? freeTop(area, protectedControls, cardHeight, reserved) == null : single && top == null;
      host.style.top = top == null ? '' : top + 'px';
      // Reserve a row for pages and when controls leave no clear strip.
      reserved = compact && !modal && top == null && (!collapse || summary) ? height : 0;
      area.style.setProperty('--toast-space', reserved + 'px');
      if (compact || !height) {
        setCapacity(collapse ? 0 : 1);
        return;
      }

      // Budget 16px outside the stack and at least one line of controls.
      const controls = host.querySelector<HTMLElement>('[data-toast-controls]');
      const available = area.clientHeight - 16 - Math.max(28, controls?.offsetHeight ?? 0);
      const limit = area.clientWidth < 768 ? 2 : MAX_VISIBLE_TOASTS;
      // Allow about four lines of text before adding another card.
      const capacity = Math.max(1, Math.min(limit, Math.floor(available / 132)));
      setCapacity(capacity);
      // Each card adds 32px padding, two borders and an 8px gap.
      const count = Math.max(1, Math.min(capacity, host.querySelectorAll('[data-toast-id]').length));
      const body = Math.max(22, Math.min(180, Math.floor(available / count) - 42));
      host.style.setProperty('--toast-body', body + 'px');
    };

    const resize = new ResizeObserver(layout);
    resize.observe(area);
    resize.observe(host);
    const sync = (records: MutationRecord[] = []) => {
      const open = [...document.querySelectorAll<HTMLDialogElement>('dialog:modal')];
      modals = modals.filter((dialog) => open.includes(dialog));
      for (const { attributeName, target } of records) {
        if (attributeName === 'open' && target instanceof HTMLDialogElement && open.includes(target)) {
          modals = modals.filter((dialog) => dialog !== target);
          modals.push(target);
        }
      }
      for (const dialog of open) if (!modals.includes(dialog)) modals.push(dialog);
      const modal = modals[modals.length - 1];
      const body = modal?.querySelector<HTMLElement>('[data-popup-body]') ?? null;
      if (popup !== body) {
        if (popup) resize.unobserve(popup);
        popup = body;
        if (popup) resize.observe(popup);
      }
      const active = host.childElementCount > 0;
      const page = active ? area.querySelector('[data-pages-view]') : null;
      const scope = page ?? area;
      const chat = active && scope.querySelector('[data-chat-pane]:not([inert])');
      const next = !!(modal || page || chat);
      const chatVisible = !modal && !!chat;
      const hasLivePane =
        !!popup || (!modal && !!(chat || page?.querySelector('[data-task-agent], [data-page-editor]')));
      const controls = popup
        ? [...popup.querySelectorAll('[data-pane-search], [data-pane-widget]')]
        : hasLivePane
          ? [
              ...scope.querySelectorAll(
                '[data-chat-pane]:not([inert]) :is([data-chat-header], [data-chat-plan], [data-chat-pause], [data-chat-resume], [data-chat-dock]), ' +
                  '[data-page-title], [data-page-action], [data-page-actions], [data-page-hints]',
              ),
            ]
          : [];
      const changed =
        controls.length !== protectedControls.length || controls.some((el, i) => protectedControls[i] !== el);
      if (changed) {
        for (const el of protectedControls) resize.unobserve(el);
        for (const el of controls) resize.observe(el);
        protectedControls = controls;
      }
      if (
        changed ||
        compact !== next ||
        live !== hasLivePane ||
        hasChat !== chatVisible ||
        host.parentElement !== (popup ?? modal ?? area)
      ) {
        compact = next;
        live = hasLivePane;
        hasChat = chatVisible;
        layout();
      }
    };

    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'data-pages-view', 'inert'],
    });
    const scroll = (event: Event) => {
      if (
        live &&
        host.childElementCount &&
        event.target instanceof Element &&
        event.target.closest('[data-pages-view]')
      )
        layout();
    };
    area.addEventListener('scroll', scroll, true);
    return () => {
      area.removeEventListener('scroll', scroll, true);
      resize.disconnect();
      observer.disconnect();
      area.style.removeProperty('--toast-space');
      host.remove();
    };
  }, [host]);
  return { host, capacity };
}
