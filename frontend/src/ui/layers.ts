import { openModals } from '../lib/modalGuard';
import { isComposing } from './keys';

/** Only the top layer handles Escape, Back and backdrop presses. */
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

/** Undoes the browser's own style of a popover. */
export const POPOVER_RESET = 'inset-auto m-0 overflow-visible border-0 bg-transparent p-0';

/** Marks a popup's outer element, and the sheet around it. */
export const POPUP = 'data-ui-popup';

/** Opened last at the end, as in the browser's top layer. */
let layers: Layer[] = [];
/** Outlives the layer, as focus is still in a closing popup when its item opens a dialog. */
const triggers = new WeakMap<Element, () => Element | null>();

/** Returns a function that removes it. */
export function addLayer(layer: Layer): () => void {
  layers.push(layer);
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

/** Ask open layers to close from the top down, respecting each dialog's close policy. */
export function dismissLayers() {
  for (const layer of [...layers].reverse()) {
    if (layer.isOpen()) layer.close();
  }
}

function topLayer(): Layer | undefined {
  const [modal] = openModals().slice(-1);
  // The rest of the page is inert, and so are popups still open there.
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if (layer.isOpen() && (!modal || modal.contains(layer.element)) && !inClosedDialog(layer.element)) return layer;
  }
}

const inClosedDialog = (element: Element) => element.closest('dialog:not([open])') !== null;

/** Whose each Escape is: the layer on top as it was pressed, as several listeners see it. */
const escapes = new WeakMap<Event, Layer | undefined>();

/** Whether Escape is for `element`'s layer. */
export function hasEscape(e: Event, element: Element | null): boolean {
  return escapes.get(e)?.element === element;
}

export const layerTakesEscape = (event: KeyboardEvent) => escapes.get(event) !== undefined;

/** Gives Escape to the top layer. Returns whether that took it. */
export function takeEscape(e: KeyboardEvent): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false;
  const top = escapes.get(e);
  if (!top) return false;
  // Unhandled, the browser would ask the dialog to close next.
  e.preventDefault();
  // This one ends the composition.
  if (!isComposing(e)) top.close();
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

function triggerOf(element: Element): Element | null {
  const popup = element.closest(`[${POPUP}], dialog`);
  return popup ? (triggers.get(popup)?.() ?? null) : null;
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
      const inside = top && e.target.contains(top.element) ? top : null;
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
      if (top && top.element !== target) dismissed = { dialog: target, layer: top };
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
