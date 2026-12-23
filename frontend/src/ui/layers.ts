import { openModals } from '../lib/modalGuard';

/**
 * The open dialogs and popups of `src/ui/`, and who answers Escape, Android's
 * Back, and a press on a dialog's backdrop: only the top one. Base UI and Astryx
 * each know just their own, so this decides before either does.
 */
export interface Layer {
  element: HTMLElement;
  /** False once it is closing. */
  isOpen: () => boolean;
  /** Asks it to close. A layer that has to stay does nothing. */
  close: () => void;
  /** What opened it, for a dialog opened from inside it. */
  trigger?: () => Element | null;
}

declare global {
  interface Window {
    /** Chromium only. */
    CloseWatcher?: new () => EventTarget & { destroy: () => void };
  }
}

/** Marks a popup's outer element, and the sheet around it. */
export const POPUP = 'data-ui-popup';

/** Astryx's popups, which it closes itself. Toasts and the key overlay aren't layers. */
const FOREIGN = `[popover]:popover-open:not([${POPUP}], .btm-toasts, .btm-toasts *, [data-key-overlay])`;

/** Opened last at the end, as in the browser's top layer. */
let layers: Layer[] = [];
/** When each layer opened, also Astryx's. */
const opened = new WeakMap<Element, number>();
let count = 0;
/** Outlives the layer, as focus is still in a closing popup when its item opens a dialog. */
const triggers = new WeakMap<Element, () => Element | null>();

/** Returns a function that removes it. */
export function addLayer(layer: Layer): () => void {
  layers.push(layer);
  opened.set(layer.element, ++count);
  if (layer.trigger) triggers.set(layer.element, layer.trigger);
  // In a dialog or sheet, that gets the Back.
  const alone = layer.element.popover && !openModals().length;
  const watcher = alone && window.CloseWatcher ? new window.CloseWatcher() : null;
  watcher?.addEventListener('close', () => layer.isOpen() && layer.close());
  return () => {
    layers = layers.filter((other) => other !== layer);
    watcher?.destroy();
  };
}

/** Whether one of Astryx's popups is open in `element`. */
export const hasForeignPopup = (element: Element) => element.querySelector(FOREIGN) !== null;

/** The layer on top, or `foreign` if that is one of Astryx's. */
function topLayer(): Layer | 'foreign' | undefined {
  const [modal] = openModals().slice(-1);
  // The rest of the page is inert, and so are popups still open there.
  const [top] = layers
    .filter(({ element, isOpen }) => isOpen() && (modal ? modal.contains(element) : true) && !inClosedDialog(element))
    .slice(-1);
  const since = top ? opened.get(top.element)! : 0;
  const foreign = [...(modal ?? document).querySelectorAll(FOREIGN)];
  return foreign.some((element) => (opened.get(element) ?? 0) > since) ? 'foreign' : top;
}

const inClosedDialog = (element: Element) => element.closest('dialog:not([open])') !== null;

/** Whose each Escape is: the layer on top as it was pressed, as several listeners see it. */
const escapes = new WeakMap<Event, Layer | 'foreign' | undefined>();

/** Whether Escape is for `element`'s layer. */
export function hasEscape(e: Event, element: Element | null): boolean {
  const top = escapes.get(e);
  return typeof top === 'object' && top.element === element;
}

/** Whether Escape is for one of Astryx's popups. */
export const isForeignEscape = (e: Event) => escapes.get(e) === 'foreign';

const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

/** Gives Escape to the top layer. Returns whether that took it. */
export function takeEscape(e: KeyboardEvent): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false;
  const top = escapes.get(e);
  if (!top || top === 'foreign') return false;
  // Unhandled, the browser would ask the dialog to close next.
  e.preventDefault();
  // This one ends the composition.
  if (!composing(e)) top.close();
  return true;
}

/** Whether a popup of `src/ui/` has the keyboard. A sheet always does, as the page around it is inert. */
export const popupHasFocus = (target: EventTarget | null) =>
  (target instanceof Element && target.closest(`[${POPUP}]`) !== null) ||
  openModals()
    .slice(-1)
    .some((modal) => modal.hasAttribute(POPUP));

// ── Focus ────────────────────────────────────────────────────────────────────

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';
/** The control pressed since the last key. Safari doesn't focus buttons on a press. */
let pressed: Element | null = null;
/** What had the focus before that press. */
let focusedBefore: Element | null = null;
let lastKey = '';

/** Whether the user moves the focus with the keyboard, rather than a closing layer giving it back. */
export const movesFocus = () => /^(Tab|Arrow|Home$|End$|Page)/.test(lastKey);

/** What a context menu in `area` is for, which gets the focus back: the control under the press, or what had the focus. */
export function invokerIn(area: Element | null): HTMLElement | null {
  const target = pressed && area?.contains(pressed) ? pressed : (focusedBefore ?? document.activeElement);
  return target instanceof HTMLElement && target !== document.body ? target : null;
}

/** What had the focus as each dialog opened, for the case that both it and one over it close. */
const openers = new WeakMap<Element, Element[]>();

/** What opened the popup that holds `element`, also one of Astryx's. */
function triggerOf(element: Element): Element | null {
  // Not the menu in one of our popups, which isn't in `triggers`.
  const popup = element.closest(`[${POPUP}], [popover], [role="menu"]:not([${POPUP}] > *), dialog`);
  if (!popup || popup.matches(`dialog:not([${POPUP}])`)) return null;
  const trigger = triggers.get(popup);
  if (trigger) return trigger();
  const ids = [popup, ...popup.querySelectorAll('[id]')].map((el) => el.id).filter(Boolean);
  return ids.length
    ? document.querySelector(ids.map((id) => `[aria-haspopup][aria-controls~="${CSS.escape(id)}"]`).join())
    : null;
}

/**
 * Remembers what opens `dialog` now. Returns a function that focuses it again:
 * the control itself, what opened the menu it was in, the dialog around it, or
 * what opened that.
 */
export function rememberFocus(dialog: Element): () => void {
  const active = document.activeElement;
  let origin = pressed && (!active || active.contains(pressed)) ? pressed : active;
  const chain: Element[] = [];
  while (origin && origin !== document.body && !chain.includes(origin)) {
    chain.push(origin);
    origin = triggerOf(origin);
  }
  const outer = chain[chain.length - 1]?.closest('dialog');
  if (outer) chain.push(outer, ...(openers.get(outer) ?? []));
  openers.set(dialog, chain);
  return () => {
    for (const element of chain) {
      if (!(element instanceof HTMLElement) || !element.isConnected) continue;
      element.focus({ preventScroll: true });
      if (document.activeElement === element) return;
    }
  };
}

// ── The page's events ────────────────────────────────────────────────────────

if (typeof document !== 'undefined') {
  window.addEventListener(
    'beforetoggle',
    (e) => {
      if (e.target instanceof Element && e.newState === 'open') opened.set(e.target, ++count);
    },
    true,
  );

  // On import, and so before Astryx's own listener, which skips handled keys.
  document.addEventListener('keydown', (e) => {
    if (takeEscape(e)) e.stopImmediatePropagation();
  });

  // Android's Back, or an Escape the page never saw. `modalGuard` renews the dialog if it can't be refused.
  window.addEventListener(
    'cancel',
    (e) => {
      if (!(e.target instanceof HTMLDialogElement)) return;
      const own = layers.some(({ element }) => element === e.target);
      const top = topLayer();
      const inside = typeof top === 'object' && e.target.contains(top.element) ? top : null;
      if (!own && !inside) return;
      e.preventDefault();
      e.stopPropagation();
      inside?.close();
    },
    true,
  );

  // A press on the backdrop of a dialog with a popup open closes just the popup.
  let dismissed: { dialog: Element; layer: Layer } | null = null;
  window.addEventListener(
    'pointerdown',
    (e) => {
      const target = e.target instanceof Element ? e.target : null;
      pressed = target?.closest(FOCUSABLE) ?? null;
      focusedBefore = document.activeElement;
      dismissed = null;
      lastKey = '';
      if (!(target instanceof HTMLDialogElement)) return;
      // Not at the edge of a sheet, below its content.
      const { left, right, top: edge } = target.getBoundingClientRect();
      if (target.hasAttribute(POPUP) && e.clientX >= left && e.clientX <= right && e.clientY >= edge) return;
      const top = topLayer();
      if (typeof top === 'object' && top.element !== target) dismissed = { dialog: target, layer: top };
    },
    true,
  );
  window.addEventListener(
    'click',
    (e) => {
      if (dismissed?.dialog === e.target) {
        e.stopPropagation();
        if (dismissed?.layer.isOpen()) dismissed.layer.close();
      }
      dismissed = null;
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (e) => {
      pressed = null;
      focusedBefore = null;
      lastKey = e.key;
      if (e.key === 'Escape') escapes.set(e, topLayer());
    },
    true,
  );
}
