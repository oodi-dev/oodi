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

/** Since the width changed, until the height has settled. */
interface Turn {
  /** No height at this width can be more. Such a one is a turning phone's, which is a square for a moment. */
  limit: number;
  /** The last height without a field, and so without a keyboard. */
  clear: number | null;
  /** The full height by the old width, if a field kept the focus. */
  guess: number;
}

/** What a browser's bars may take of a phone's height, about. */
const BARS = 100;

/** Knows an open keyboard by the height that its width has without one. */
export class KeyboardMeter {
  private full = new Map<number, number>();
  private width: number | null = null;
  private turn: Turn | null = null;
  private open = false;

  measure(now: Viewport): boolean {
    if (now.width !== this.width) this.startTurn(now);
    const { turn } = this;
    const height = Math.max(now.page, now.visible);
    if (turn && height > turn.limit) return (this.open &&= now.field);
    if (turn && !now.field) turn.clear = height;
    const full = Math.max(this.fullHeight(now.width), height);
    if (!turn) this.full.set(now.width, full);
    return (this.open = now.field && full - now.visible > KEYBOARD);
  }

  /** Once the height has settled: a turn is over. Without a keyboard it is the full one, as in a split screen. */
  settle(now: Viewport): boolean {
    const height = Math.max(now.page, now.visible);
    // Not a phone's height on its side.
    if (now.field && this.turn && height > this.turn.limit) return (this.open = false);
    const full = Math.max(this.fullHeight(now.width), height);
    this.open = now.field && full - now.visible > KEYBOARD;
    this.full.set(now.width, this.open ? full : height);
    this.turn = null;
    return this.open;
  }

  private fullHeight(width: number) {
    return this.turn?.clear ?? this.full.get(width) ?? this.turn?.guess ?? 0;
  }

  private startTurn({ width, visible, field }: Viewport) {
    const before = this.width;
    this.width = width;
    if (before === null) return;
    const height = this.fullHeight(before);
    // A turned phone is as wide as it was high, with its bars.
    const turned = width >= height * 0.95 && width <= height * 1.5;
    this.turn = {
      limit: turned ? before : Infinity,
      clear: null,
      guess: turned ? before - (width < before ? BARS : 0) : this.open && field ? visible + KEYBOARD + 1 : 0,
    };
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
