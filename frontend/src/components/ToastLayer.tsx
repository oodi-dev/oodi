import { useLayoutEffect, useRef, useState } from 'react';
import { openModals } from '../lib/modalGuard';
import { MAX_VISIBLE_TOASTS, type Notification } from '../lib/notifications';

// Look over the agent first. A full column of task buttons beside it is no obstacle.
function freeSpace(frame: DOMRect, controls: Element[], width: number, reserved: number) {
  const boxes = controls
    // Pages keeps the hints' space while focus is in an agent or editor.
    .filter((el) => el.hasAttribute('data-page-hints') || el.checkVisibility({ visibilityProperty: true }))
    .map((el) => el.getBoundingClientRect())
    .filter((box) => box.height && box.width && box.bottom > frame.top && box.top < frame.bottom)
    .sort((a, b) => a.top - b.top);
  // Don't count the space we made ourselves on the previous measurement.
  const start = frame.top + reserved;
  const extra = Math.max(0, frame.width - width);
  const offsets = extra ? [extra, extra / 2, 0] : [0];
  return (height: number) => {
    for (const left of offsets) {
      let top = start;
      for (const box of boxes) {
        if (top + height <= box.top) break;
        if (box.right <= frame.left + left || box.left >= frame.left + left + width) continue;
        top = Math.max(top, box.bottom);
      }
      if (top + height <= frame.bottom) return { left, top: top - start };
    }
    return null;
  };
}

function visibleChat(chat: Element, frame: DOMRect) {
  if (chat.closest('[inert]') || !chat.checkVisibility({ visibilityProperty: true })) return false;
  const box = chat.getBoundingClientRect();
  // A stacked agent can scroll past the detail viewport while remaining laid out.
  const clip = chat.closest('[data-page-section="detail"]')?.getBoundingClientRect() ?? frame;
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.right > clip.left &&
    box.left < clip.right &&
    box.bottom > clip.top &&
    box.top < clip.bottom
  );
}

// A stacked terminal keeps its height. If the reader is past it, keep the
// rows below it still as the top edge of the scroller moves.
function reserveSpace(area: HTMLElement, previous: number, next: number) {
  if (previous === next) return;
  const terminal = area.querySelector('[data-pages-view] [data-task-terminal]');
  const details = terminal?.closest<HTMLElement>('[data-agent-split]');
  const past = terminal && details && terminal.getBoundingClientRect().bottom <= details.getBoundingClientRect().top;
  const top = past ? details.scrollTop : 0;
  area.style.setProperty('--toast-space', next + 'px');
  if (past) details.scrollTop = top + next - previous;
}

/** Keep one host (and running timers) as the active modal changes. */
export function useToastLayer(rows: readonly Notification[]) {
  const [host] = useState(() => {
    const node = document.createElement('div');
    node.className = 'btm-toasts';
    node.setAttribute('role', 'region');
    node.setAttribute('aria-label', 'Notifications');
    return node;
  });
  // Render the next card off-document while the bell owns the visible host.
  const [probe] = useState(() => {
    const node = document.createElement('div');
    node.className = 'btm-toasts';
    node.inert = true;
    node.setAttribute('data-tight', '');
    node.style.visibility = 'hidden';
    node.setAttribute('data-compact', '');
    return node;
  });
  const measure = useRef<(() => void) | null>(null);
  const [capacity, setCapacity] = useState(1);

  useLayoutEffect(() => {
    const area = document.querySelector<HTMLElement>('[data-toast-area]')!;
    let modals: readonly HTMLDialogElement[] = [];
    let popup: HTMLElement | null = null;
    let page: Element | null = null;
    let chats: Element[] = [];
    let livePage = false;
    let protectedControls: Element[] = [];
    let reserved = 0;
    area.style.setProperty('--toast-space', '0px');
    const layout = () => {
      const modal = modals[modals.length - 1];
      const parent = popup ?? modal ?? area;
      if (host.parentElement !== parent) parent.appendChild(host);

      const frame = (popup ?? area).getBoundingClientRect();
      const hasChat = chats.some((chat) => visibleChat(chat, frame));
      const compact = !!(modal || page || hasChat);
      host.toggleAttribute('data-compact', compact);
      host.toggleAttribute('data-live-page', livePage);
      // Trying five lines can clamp the reader's position near the end.
      const text = host.hasAttribute('data-tight') ? host.querySelector<HTMLElement>('[data-btm-toast]') : null;
      const offset = text?.scrollTop ?? 0;
      host.removeAttribute('data-tight');
      const { width, height: fullHeight } = host.getBoundingClientRect();
      let height = fullHeight;
      const fit =
        height && (popup || livePage || hasChat)
          ? freeSpace(frame, protectedControls, livePage ? width : frame.width, reserved)
          : null;
      const summary = hasChat && !!host.querySelector('[data-toast-summary]');
      const single = hasChat && !!host.querySelector('[data-toast-id]:only-child');
      let position = fit?.(height);
      // Try the scrolling two-line body before giving up an overlay.
      if (livePage && fit && !summary && !position) {
        host.setAttribute('data-tight', '');
        height = host.getBoundingClientRect().height;
        if (text && text.scrollTop < offset) text.scrollTop = offset;
        position = fit(height);
      }
      // Reserving a card above a short chat can push Send behind the key panel.
      // Measure the current queue at the current width without removing the bell.
      let collapse = single && !position;
      if (summary && fit) {
        probe.toggleAttribute('data-live-page', livePage);
        area.appendChild(probe);
        collapse = !fit(probe.getBoundingClientRect().height);
        probe.remove();
      }
      host.style.top = position ? position.top + 'px' : '';
      host.style.left = livePage ? (position?.left ?? (frame.width - width) / 2) + 'px' : '';
      // Reserve a row for pages and when controls leave no clear strip.
      const next = compact && !modal && !position && (!collapse || summary) ? height : 0;
      reserveSpace(area, reserved, next);
      reserved = next;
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
    const sync = (remeasure = false) => {
      modals = openModals();
      const modal = modals[modals.length - 1];
      const body = modal?.querySelector<HTMLElement>('[data-popup-body]') ?? null;
      if (popup !== body) {
        if (popup) resize.unobserve(popup);
        popup = body;
        if (popup) resize.observe(popup);
      }
      const active = host.childElementCount > 0;
      const nextPage = active && !modal ? area.querySelector('[data-pages-view]') : null;
      const scope = nextPage ?? area;
      const nextChats = active && !modal ? [...scope.querySelectorAll('[data-chat-pane]:not([inert])')] : [];
      const nextLivePage = !!nextPage?.querySelector('[data-task-agent], [data-page-editor]');
      const controls = popup
        ? [...popup.querySelectorAll('[data-pane-search], [data-pane-widget]')]
        : nextLivePage || nextChats.length
          ? [
              ...scope.querySelectorAll(
                '[data-chat-pane]:not([inert]) :is([data-chat-header], [data-chat-plan], [data-chat-pause], [data-chat-ended], [data-chat-dock]), ' +
                  '[data-page-section="detail"] :is(button, a[href]):not([data-task-agent] *, [data-page-editor] *), ' +
                  '[data-page-filter], [data-page-title], [data-page-action], [data-page-actions], [data-page-hints]',
              ),
            ]
          : [];
      const observed = [...nextChats, ...controls];
      const targets = [...chats, ...protectedControls];
      const changed = observed.length !== targets.length || observed.some((el, i) => targets[i] !== el);
      if (changed) {
        for (const el of targets) resize.unobserve(el);
        for (const el of observed) resize.observe(el);
        protectedControls = controls;
      }
      if (
        remeasure ||
        changed ||
        page !== nextPage ||
        livePage !== nextLivePage ||
        host.parentElement !== (popup ?? modal ?? area)
      ) {
        page = nextPage;
        chats = nextChats;
        livePage = nextLivePage;
        layout();
      }
    };

    measure.current = () => sync(true);
    sync();
    const observer = new MutationObserver(() => sync());
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'data-pages-view', 'inert'],
    });
    const scroll = (event: Event) => {
      if (
        livePage &&
        host.childElementCount &&
        event.target instanceof Element &&
        // The header and sticky dock stay put while the transcript scrolls.
        !event.target.closest('[data-chat-scroller]') &&
        event.target.closest('[data-pages-view]')
      )
        layout();
    };
    area.addEventListener('scroll', scroll, true);
    return () => {
      measure.current = null;
      area.removeEventListener('scroll', scroll, true);
      resize.disconnect();
      observer.disconnect();
      area.style.removeProperty('--toast-space');
      host.remove();
    };
  }, [host, probe]);

  // A new message can change the fit without resizing the bell.
  useLayoutEffect(() => {
    if (rows.length) measure.current?.();
  }, [rows, capacity]);
  return { host, probe, capacity };
}
