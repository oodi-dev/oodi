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

/** Marks an open popup's outer element. */
export const POPUP = 'data-ui-popup';

/** Astryx's popups, which it closes itself. Toasts and the key overlay aren't layers. */
const FOREIGN = `[popover]:popover-open:not([${POPUP}], .btm-toasts, .btm-toasts *)`;

/** Opened last at the end, as in the browser's top layer. */
let layers: Layer[] = [];
/** Outlives the layer, as focus is still in a closing popup when its item opens a dialog. */
const triggers = new WeakMap<Element, () => Element | null>();

/** Returns a function that removes it. */
export function addLayer(layer: Layer): () => void {
  layers.push(layer);
  if (layer.trigger) triggers.set(layer.element, layer.trigger);
  // In a dialog, that gets the Back.
  const watcher = layer.trigger && !openModals().length && window.CloseWatcher ? new window.CloseWatcher() : null;
  watcher?.addEventListener('close', () => layer.isOpen() && layer.close());
  return () => {
    layers = layers.filter((other) => other !== layer);
    watcher?.destroy();
  };
}

/** Whether one of Astryx's popups is open in `element`. */
export const hasForeignPopup = (element: Element) => element.querySelector(FOREIGN) !== null;

/** The layer on top, unless that is one of Astryx's. */
function topLayer(): Layer | undefined {
  const [modal] = openModals().slice(-1);
  // The rest of the page is inert, and so are popups still open there.
  const [top] = layers.filter((layer) => layer.isOpen() && (!modal || modal.contains(layer.element))).slice(-1);
  return top && hasForeignPopup(top.element) ? undefined : top;
}

const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

/** Gives Escape to the top layer. Returns whether that took it. */
export function takeEscape(e: KeyboardEvent): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false;
  const top = topLayer();
  if (!top) return false;
  // Unhandled, the browser would ask the dialog to close next.
  e.preventDefault();
  // This one ends the composition.
  if (!composing(e)) top.close();
  return true;
}

/** Whether a popup of `src/ui/` has the keyboard. */
export const popupHasFocus = (target: EventTarget | null) =>
  target instanceof Element && target.closest(`[${POPUP}]`) !== null;

// ── Focus ────────────────────────────────────────────────────────────────────

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';
/** The control pressed since the last key. Safari doesn't focus buttons on a press. */
let pressed: Element | null = null;
let lastKey = '';

/** Whether the user moves the focus with the keyboard, rather than a closing layer giving it back. */
export const movesFocus = () => /^(Tab|Arrow|Home$|End$|Page)/.test(lastKey);

/** What opened the popup that holds `element`, also one of Astryx's. */
function triggerOf(element: Element): Element | null {
  const popup = element.closest(`[${POPUP}], [popover], [role="menu"]`);
  if (!popup) return null;
  const trigger = triggers.get(popup);
  if (trigger) return trigger();
  const ids = [popup, ...popup.querySelectorAll('[id]')].map((el) => el.id).filter(Boolean);
  return ids.length
    ? document.querySelector(ids.map((id) => `[aria-haspopup][aria-controls~="${CSS.escape(id)}"]`).join())
    : null;
}

/**
 * Remembers what opens a dialog now. Returns a function that focuses it again:
 * the control itself, or what opened the menu it was in.
 */
export function rememberFocus(): () => void {
  const active = document.activeElement;
  let origin = pressed && (!active || active.contains(pressed)) ? pressed : active;
  const chain: Element[] = [];
  while (origin && origin !== document.body && !chain.includes(origin)) {
    chain.push(origin);
    origin = triggerOf(origin);
  }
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
      const inside = !!top && e.target.contains(top.element);
      if (!own && !inside) return;
      e.preventDefault();
      e.stopPropagation();
      if (inside) top.close();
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
      const top = topLayer();
      dismissed =
        target instanceof HTMLDialogElement && top && top.element !== target ? { dialog: target, layer: top } : null;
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
      lastKey = e.key;
    },
    true,
  );
}
