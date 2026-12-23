import { useLayoutEffect, useRef, useState } from 'react';
import { openModals } from '../lib/modalGuard';
import { MAX_VISIBLE_TOASTS, type Notification } from '../lib/notifications';

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

/** Where a control in `frame` shows, or null if it doesn't. */
function controlBox(control: Element, frame: DOMRect): Box | null {
  // Pages keeps the hints' space while focus is in an agent or editor.
  if (!control.hasAttribute('data-page-hints') && !control.checkVisibility({ visibilityProperty: true })) return null;
  let { left, right, top, bottom } = control.getBoundingClientRect();
  const status = control.closest('[data-surface-status]')?.getBoundingClientRect();
  if (status) {
    // A very short pane scrolls its buttons.
    left = Math.max(left, status.left);
    right = Math.min(right, status.right);
    top = Math.max(top, status.top);
    bottom = Math.min(bottom, status.bottom);
    // Recent windows scales the panes, which fill the frame, as it closes. Use where they end up.
    const stage = control.closest('[data-panes-stage]')?.getBoundingClientRect();
    if (stage?.width && stage.width !== frame.width) {
      const scale = frame.width / stage.width;
      left = frame.left + (left - stage.left) * scale;
      right = frame.left + (right - stage.left) * scale;
      top = frame.top + (top - stage.top) * scale;
      bottom = frame.top + (bottom - stage.top) * scale;
    }
  }
  return right > left && bottom > top && bottom > frame.top && top < frame.bottom ? { left, right, top, bottom } : null;
}

// Look over the agent first. A full column of task buttons beside it is no obstacle.
// Over panes, stay as close as possible to the usual place at the bottom.
function freeSpace(frame: DOMRect, controls: Element[], reserved: number, fromBottom: boolean) {
  const boxes = controls.map((el) => controlBox(el, frame)).filter((box) => box !== null);
  boxes.sort((a, b) => (fromBottom ? b.bottom - a.bottom : a.top - b.top));
  // Don't count the space we made ourselves on the previous measurement.
  const start = frame.top + reserved;
  return (width: number, height: number) => {
    const extra = Math.max(0, frame.width - width);
    for (const left of extra ? [extra, extra / 2, 0] : [0]) {
      const column = boxes.filter((box) => box.right > frame.left + left && box.left < frame.left + left + width);
      let top = fromBottom ? frame.bottom - height : start;
      for (const box of column) {
        if (fromBottom ? top >= box.bottom : top + height <= box.top) break;
        top = fromBottom ? Math.min(top, box.top - height) : Math.max(top, box.bottom);
      }
      if (top >= start && top + height <= frame.bottom) return { left, top: top - start };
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

/** The card in use by the keyboard or pointer, else the newest. */
function currentCard(cards: HTMLElement[]) {
  const hover = matchMedia('(hover: hover)').matches;
  return (
    cards.find((card) => card.contains(document.activeElement)) ??
    (hover ? cards.find((card) => card.matches(':hover')) : undefined) ??
    cards[cards.length - 1]
  );
}

/**
 * Keep one host (and running timers) as the active modal changes. `keepCard`
 * makes a card the last of the queue, before the stack shrinks to one.
 */
export function useToastLayer(rows: readonly Notification[], keepCard: (key: number) => void) {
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
    /** Retry and Close on the failed surfaces in view. */
    let failureActions: Element[] = [];
    /** What moves them: their surface's area and the group they are in. */
    let failures: Element[] = [];
    let protectedControls: Element[] = [];
    let reserved = 0;
    /** The card shown with a failure in view. */
    let kept: HTMLElement | undefined;
    area.style.setProperty('--toast-space', '0px');
    const layout = () => {
      const modal = modals[modals.length - 1];
      const parent = popup ?? modal ?? area;
      if (host.parentElement !== parent) parent.appendChild(host);

      const frame = (popup ?? area).getBoundingClientRect();
      const hasChat = chats.some((chat) => visibleChat(chat, frame));
      const failed = failureActions.length > 0;
      const column = livePage || failed;
      const compact = !!(modal || page || hasChat || failed);
      // Only chats move for a reserved row, not the panes beside them.
      if (failed && reserved) {
        reserveSpace(area, reserved, 0);
        reserved = 0;
      }
      host.toggleAttribute('data-compact', compact);
      for (const node of [host, probe]) {
        node.toggleAttribute('data-column', column);
        node.toggleAttribute('data-surface-failure', failed);
      }
      // The rest of a stack goes on the next render. Don't measure or show it until then.
      const stack = [...host.querySelectorAll<HTMLElement>('[data-toast-id]')];
      // Placing the card takes it from under the pointer, so choose only once until that render.
      const previous = kept;
      kept = failed ? (stack.find((card) => card === kept) ?? currentCard(stack)) : undefined;
      for (const card of stack) card.style.display = kept && card !== kept ? 'none' : '';
      // Queue it once, or a notification arriving meanwhile would go behind it.
      if (kept && kept !== previous && stack.length > 1) keepCard(Number(kept.dataset.toastId));
      // Trying five lines can clamp the reader's position near the end.
      const text = host.hasAttribute('data-tight') ? host.querySelector<HTMLElement>('[data-btm-toast]') : null;
      const offset = text?.scrollTop ?? 0;
      host.removeAttribute('data-tight');
      const { width, height: fullHeight } = host.getBoundingClientRect();
      let height = fullHeight;
      const fit = height && (popup || column || hasChat) ? freeSpace(frame, protectedControls, reserved, failed) : null;
      const fits = (node: HTMLElement) => {
        const box = node.getBoundingClientRect();
        return fit?.(column ? box.width : frame.width, box.height);
      };
      const summary = (hasChat || failed) && !!host.querySelector('[data-toast-summary]');
      const single = (hasChat || failed) && !!host.querySelector('[data-toast-id]:only-child');
      let position = fits(host);
      // Try the scrolling two-line body before giving up an overlay.
      if (column && fit && !summary && !position) {
        host.setAttribute('data-tight', '');
        height = host.getBoundingClientRect().height;
        if (text && text.scrollTop < offset) text.scrollTop = offset;
        position = fits(host);
      }
      // Reserving a card above a short chat can push Send behind the key panel.
      // Measure the current queue at the current width without removing the bell.
      let collapse = single && !position;
      if (summary && fit) {
        area.appendChild(probe);
        collapse = !fits(probe);
        probe.remove();
      }
      host.style.top = position ? position.top + 'px' : '';
      host.style.left = column ? (position?.left ?? (frame.width - width) / 2) + 'px' : '';
      // The bell replaces a card without room on the next render. Don't show it over the buttons until then.
      host.style.visibility = failed && !position && !summary ? 'hidden' : '';
      // Reserve a row for pages and when controls leave no clear strip.
      const next = compact && !modal && !failed && !position && (!collapse || summary) ? height : 0;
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
    // Swapped panes can move a card without resizing it.
    const moves = new MutationObserver(layout);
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
      // A surface or window that isn't shown is inert. A page covers them all.
      const nextActions =
        active && !modal && !nextPage
          ? [...area.querySelectorAll('[data-surface-action]')].filter((el) => !el.closest('[inert]'))
          : [];
      controls.push(...nextActions);
      const statuses = new Set(nextActions.map((el) => el.closest('[data-surface-status]')!));
      const nextFailures = [...statuses, ...new Set(nextActions.map((el) => el.closest('[role="group"]')!))];
      const observed = [...nextChats, ...nextFailures, ...controls];
      const targets = [...chats, ...failures, ...protectedControls];
      const changed = observed.length !== targets.length || observed.some((el, i) => targets[i] !== el);
      if (changed) {
        for (const el of targets) resize.unobserve(el);
        for (const el of observed) resize.observe(el);
        protectedControls = controls;
        failures = nextFailures;
        failureActions = nextActions;
        moves.disconnect();
        for (const status of statuses) {
          for (let el = status.parentElement; el && el !== area; el = el.parentElement)
            moves.observe(el, { attributes: true, attributeFilter: ['style'] });
        }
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
        host.childElementCount &&
        event.target instanceof Element &&
        (event.target.matches('[data-surface-status]') ||
          (livePage &&
            // The header and sticky dock stay put while the transcript scrolls.
            !event.target.closest('[data-chat-scroller]') &&
            event.target.closest('[data-pages-view]')))
      )
        layout();
    };
    area.addEventListener('scroll', scroll, true);
    return () => {
      measure.current = null;
      area.removeEventListener('scroll', scroll, true);
      resize.disconnect();
      observer.disconnect();
      moves.disconnect();
      area.style.removeProperty('--toast-space');
      host.remove();
    };
  }, [host, probe, keepCard]);

  // A new message can change the fit without resizing the bell.
  useLayoutEffect(() => {
    if (rows.length) measure.current?.();
  }, [rows, capacity]);
  return { host, probe, capacity };
}
