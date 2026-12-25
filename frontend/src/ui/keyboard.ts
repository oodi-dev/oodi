import { useSyncExternalStore } from 'react';

const NOT_TEXT = ['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'];

/** Whether the on-screen keyboard is for this element. */
export const takesText = (element: Element | null) =>
  element instanceof HTMLElement &&
  (element.matches('textarea, input')
    ? !NOT_TEXT.includes((element as HTMLInputElement).type)
    : element.isContentEditable);

/** What a keyboard covers at least; a browser's own bars are smaller. */
const KEYBOARD = 100;

export interface Viewport {
  width: number;
  /** The page's height, which Android shrinks for its keyboard, and iOS doesn't. */
  page: number;
  /** The visible height, which both shrink. */
  visible: number;
  /** A text field has the focus. */
  field: boolean;
}

/** Knows an open keyboard by the height a width had before it. */
export class KeyboardMeter {
  private tallest = new Map<number, number>();
  private width: number | null = null;
  /** The width just changed, and the height may still follow: a turning phone is a square for a moment. */
  private turning = false;
  private open = false;

  measure({ width, page, visible, field }: Viewport): boolean {
    const height = Math.max(page, visible);
    if (width !== this.width) {
      this.turning = this.width !== null;
      this.width = width;
      // Turned with the keyboard open: the full height isn't known until it closes.
      if (this.open && field && !this.tallest.has(width)) this.tallest.set(width, visible + KEYBOARD + 1);
    }
    const full = Math.max(this.tallest.get(width) ?? 0, height);
    if (!this.turning) this.tallest.set(width, full);
    this.open = field && full - visible > KEYBOARD;
    return this.open;
  }

  /** Once the height has settled. Without a field it is the full one, as in a split screen. */
  settle({ width, page, visible, field }: Viewport) {
    this.turning = false;
    if (!field) this.tallest.set(width, Math.max(page, visible));
  }
}

let open = false;
const listeners = new Set<() => void>();

export function setKeyboardOpen(next: boolean) {
  if (next === open) return;
  open = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const isKeyboardOpen = () => open;

/** Whether a touchscreen's keyboard is open. */
export const useKeyboardOpen = () => useSyncExternalStore(subscribe, isKeyboardOpen);
