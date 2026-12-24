import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';

/** How far it has to move before it is a swipe, in px. */
const SLOP = 8;
/** Lets go of it at this part of its height, or this many px, or this fast in px/ms, to dismiss it. */
const FAR = { part: 0.4, least: 48, speed: 1.2 };

/** Whether `target` takes the finger itself: a control, or text that scrolls. */
function takesIt(target: Element, card: HTMLElement) {
  if (target.closest('a, button')) return true;
  for (let el: Element | null = target; el && el !== card; el = el.parentElement)
    if (el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY !== 'visible') return true;
  return false;
}

/**
 * Dismisses a card that a finger or pen swipes down. Returns how far it is now, in px, or null.
 * Nothing says that it is there, so the card needs a button too.
 */
export function useSwipe(card: RefObject<HTMLElement | null>, onDismiss: () => void) {
  const [offset, setOffset] = useState<number | null>(null);
  const start = useRef<{ id: number; x: number; y: number; time: number; swipes: boolean } | null>(null);
  const cancel = () => {
    start.current = null;
    setOffset(null);
  };
  const down = useEffectEvent((event: PointerEvent) => {
    if (event.pointerType === 'mouse') return;
    // A second finger zooms.
    if (start.current) return cancel();
    if (!event.isPrimary || event.button !== 0 || takesIt(event.target as Element, card.current!)) return;
    const { pointerId: id, clientX: x, clientY: y, timeStamp: time } = event;
    start.current = { id, x, y, time, swipes: false };
  });
  const move = useEffectEvent((event: PointerEvent) => {
    const from = start.current;
    if (from?.id !== event.pointerId) return;
    const [x, y] = [Math.abs(event.clientX - from.x), event.clientY - from.y];
    if (!from.swipes) {
      if (Math.max(x, Math.abs(y)) <= SLOP) return;
      // To the side or up, or it selects text.
      const text = getSelection();
      if (y <= 1.2 * x || (text && !text.isCollapsed && card.current!.contains(text.anchorNode))) return cancel();
      from.swipes = true;
      card.current!.setPointerCapture(event.pointerId);
    }
    setOffset(Math.max(0, y));
  });
  const up = useEffectEvent((event: PointerEvent) => {
    const from = start.current;
    if (from?.id !== event.pointerId) return;
    cancel();
    const y = event.clientY - from.y;
    const far = Math.max(FAR.least, FAR.part * card.current!.offsetHeight);
    if (from.swipes && (y >= far || y / Math.max(1, event.timeStamp - from.time) > FAR.speed)) onDismiss();
  });
  const lost = useEffectEvent((event: PointerEvent) => {
    if (start.current?.id === event.pointerId) cancel();
  });
  // Else the browser pans, and cancels the pointer.
  const touch = useEffectEvent((event: TouchEvent) => {
    if (start.current && event.touches.length === 1 && event.cancelable) event.preventDefault();
  });
  useEffect(() => {
    const element = card.current!;
    const controller = new AbortController();
    const { signal } = controller;
    element.addEventListener('pointerdown', down, { signal });
    element.addEventListener('pointermove', move, { signal });
    element.addEventListener('pointerup', up, { signal });
    element.addEventListener('pointercancel', lost, { signal });
    element.addEventListener('touchmove', touch, { signal, passive: false });
    return () => controller.abort();
  }, [card]);
  return offset;
}
