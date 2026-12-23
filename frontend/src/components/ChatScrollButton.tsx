import { PureComponent, useEffect, useRef, useState, type RefObject } from 'react';
import { ChatLayoutScrollButton } from '@astryxdesign/core/Chat';
import { useStore } from '../state/store';
import { getAnimations } from '../state/configDefaults';
import { readingPlace, readingShift, type ReadingPlace } from '../lib/chat/readingPlace';

// As ChatLayout's scroll hook (useChatStreamScroll): the button shows past
// 100px, and a scroll ending within 10px of the bottom follows the stream again.
const BUTTON_THRESHOLD = 100;
const LOCK_THRESHOLD = 10;
// WebKit can clamp to a layout in which the header and the dock are still shorter, by up to 80px so far.
const UNSETTLED = 100;
// How much larger than its height LowestHeight's scroll range is (index.css).
const LOWEST_SCALE = 8;

// ChatLayout jumps to new text then. Our own setting doesn't reach it.
const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** What the chat's resize guards share with the scroll button. */
export type ChatFollow = {
  /** The position the scroll listeners last saw. */
  seenTop: number;
  hide: () => void;
  show: () => void;
  /** Whether a resize may have moved the position up since, onto what was the bottom then. */
  clamped: () => boolean;
  /** Until the next scroll event, a position above the last one is a reader's, whatever resizes. */
  readerScrolled: () => void;
};
export const newChatFollow = (): ChatFollow => ({
  seenTop: 0,
  hide: () => {},
  show: () => {},
  clamped: () => false,
  readerScrolled: () => {},
});

// Read before React hides the entire pane, restore after it has layout again.
export class PaneScroll extends PureComponent<{ visible: boolean; follow: RefObject<ChatFollow> }> {
  getSnapshotBeforeUpdate() {
    if (!this.props.visible) this.props.follow.current.hide();
    return null;
  }

  componentDidUpdate() {
    if (this.props.visible) this.props.follow.current.show();
  }

  render() {
    return null;
  }
}

/**
 * Remembers the lowest height of the box it's in, even one that no event
 * reports because the box grew back before the next frame. The browser clamps
 * the inner scroller's position as it lays the page out, as it does the
 * transcript's (index.css).
 */
export function LowestHeight() {
  return (
    <div data-chat-lowest-height aria-hidden>
      <div>
        <div />
      </div>
    </div>
  );
}

/**
 * ChatLayout's scroll button, whose "New messages" also goes once the reader
 * scrolls back to the bottom, not only on a click. It tracks the layout's
 * scroller by the same rules as ChatLayout's own scroll hook.
 */
export function ChatScrollButton({
  scrollRef,
  follow: followRef,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  follow: RefObject<ChatFollow>;
}) {
  const [scrolledUp, setScrolledUp] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  // Scrolls to the bottom, following content that grows meanwhile.
  const chaseRef = useRef<() => void>(() => {});

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = () => el.scrollHeight - el.scrollTop - el.offsetHeight;
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 1;
    let locked = true;
    // Headed for the bottom after a click, until there or scrolled up.
    let chasing = false;
    const follow = followRef.current;
    const lowest = [...el.querySelectorAll('[data-chat-lowest-height] > div')];
    let bottom = 0;
    let heights: number[] = [];
    let saved: { top: number; anchors: { row: Element; offset: number }[] } | undefined;
    let springFrame = 0;
    let forgetFrame = 0;
    let measureFrame = 0;
    // The scroller's size and the distance to the bottom when last settled.
    let width = 0;
    let height = 0;
    let gap = 0;
    // ChatLayout's spring starts whenever the message list's size changes, and only then.
    const list = el.querySelector<HTMLElement>('.astryx-chat-message-list')!;
    let listWidth = 0;
    let listHeight = 0;
    const pane = el.closest<HTMLElement>('[data-chat-pane]')!;
    let paneHeight = 0;
    let settledBottom = 0;
    // Follows again from a few pixels above the bottom, without a spring.
    let resting = false;
    // What a reader away from the bottom reads, to find again after a resize.
    let place: ReadingPlace | undefined;
    // The browser or a resize put the reader here, which says nothing about following, even at the bottom.
    let held = false;
    // How far the place then was from its offset.
    let heldShift: number | undefined;
    const following = () => el.hasAttribute('data-astryx-scroll-anchoring');
    // ChatLayout unlocks after this, on the same scroll event.
    const away = () => !locked && !chasing;
    const forget = () => {
      cancelAnimationFrame(forgetFrame);
      bottom = el.scrollHeight - el.clientHeight;
      heights = lowest.map((box) => {
        box.scrollTop = box.scrollHeight;
        return box.scrollTop;
      });
    };
    const measure = () => {
      listWidth = list.offsetWidth;
      listHeight = list.offsetHeight;
      paneHeight = pane.offsetHeight;
      settledBottom = el.scrollHeight - el.clientHeight;
      gap = settledBottom - follow.seenTop;
    };
    const settle = () => {
      follow.seenTop = el.scrollTop;
      width = el.clientWidth;
      height = el.clientHeight;
      measure();
      forget();
    };
    const hold = () => {
      held = true;
      heldShift = place && readingShift(el, place);
    };
    /** Whether Chromium's scroll anchoring moved a held reader along with their text, as what's above it changed. */
    const anchored = () => {
      if (!held || !place || heldShift === undefined) return false;
      const shift = readingShift(el, place);
      return shift !== undefined && Math.abs(shift - heldShift) < 1;
    };
    // Chromium still anchors to where the text was before a smaller bottom moved the reader, and more output would take
    // them back towards it. A scroll makes it anchor anew.
    const stay = () => {
      const top = el.scrollTop;
      el.scrollTop = top - 1;
      el.scrollTop = top;
    };
    // Reaches the bottom for ChatLayout too, which otherwise waits for a scrollend.
    const finishReturn = () => {
      held = false;
      el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
      settle();
      el.dispatchEvent(new Event('scroll'));
      el.dispatchEvent(new Event('scrollend'));
    };
    /** Shows the newest line, and tells both listeners before more output or a scroll. */
    const pin = () => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event('scroll'));
      const pinned = el.scrollTop;
      // A spring in its last, invisible steps would move back up before the next paint. Later output is left to it.
      const keep = () => {
        // Hiding the chat can reset its position.
        if (!el.clientHeight) return;
        if (el.scrollTop < pinned && following() && !atBottom()) {
          el.scrollTop = pinned;
          el.dispatchEvent(new Event('scroll'));
          springFrame = requestAnimationFrame(keep);
        } else follow.seenTop = el.scrollTop;
      };
      cancelAnimationFrame(springFrame);
      springFrame = requestAnimationFrame(keep);
    };
    /** Keeps the newest line of a following chat above the dock, unless ChatLayout's spring is on its way there. */
    const keepUp = () => {
      const lowered = el.scrollTop < follow.seenTop;
      // A reader's scroll is queued.
      if (!atBottom() && lowered && !follow.clamped()) return;
      // Where it was, whether or not its scroll event has come or a clamp followed.
      const atOldBottom = Math.max(el.scrollTop, follow.seenTop) >= settledBottom - 1;
      // Less than a pixel more text can round the height up without a scroll. `pin` allows for a spring that short.
      const sameList = list.offsetWidth === listWidth && Math.abs(list.offsetHeight - listHeight) <= 1;
      const idle = (atOldBottom || resting) && sameList;
      if (idle || prefersReducedMotion()) return pin();
      // The spring may have nowhere to go, and then no scroll event settles this size. It has ended or moved by then.
      cancelAnimationFrame(measureFrame);
      measureFrame = requestAnimationFrame(() => {
        if (el.clientWidth !== width || el.clientHeight !== height || el.scrollTop < follow.seenTop) return;
        if (el.clientHeight && following()) measure();
      });
    };
    /**
     * Whether the scroller's size changed. Keeps an away reader's line in place, a following chat at its newest line,
     * and a return to the bottom going.
     */
    const resized = () => {
      const rewrapped = el.clientWidth !== width;
      if (!rewrapped && el.clientHeight === height) return false;
      const growth = el.clientHeight - height;
      width = el.clientWidth;
      height = el.clientHeight;
      const { seenTop } = follow;
      const top = el.scrollTop;
      if (following()) {
        keepUp();
        return true;
      }
      // At the same width the browser only moves up, onto a smaller bottom. Leave a reader's queued scroll to its event.
      const queued = !rewrapped && top < seenTop && !atBottom() && !follow.clamped();
      if (queued && !(away() && growth > 0 && gap < growth + UNSETTLED)) return true;
      // Headed for the bottom, or there with its scrollend to come.
      if (chasing || (locked && gap <= LOCK_THRESHOLD)) finishReturn();
      else if (away() && (rewrapped || top <= seenTop)) {
        const shift = place && readingShift(el, place);
        // Out of reach, the browser stops at the bottom. The place keeps the line's offset for the next layout.
        if (shift && Math.abs(shift) >= 0.5) el.scrollTop = top + shift;
        stay();
        settle();
        hold();
      }
      return true;
    };
    // One box can shrink as the other grows, which leaves the chat's position alone and no scroll event to settle it.
    // Any that did come runs before this frame's callbacks, so a later scroll is the reader's.
    const onLowered = ({ currentTarget }: Event) => {
      if (!el.clientHeight) return;
      const box = currentTarget as Element;
      if (box.scrollTop >= heights[lowest.indexOf(box)]) return;
      const top = el.scrollTop;
      cancelAnimationFrame(forgetFrame);
      forgetFrame = requestAnimationFrame(() => {
        // Hidden, a reader's scroll is queued, or a layout since clamped the chat: its event settles it.
        if (el.clientHeight && bottom !== Infinity && el.scrollTop >= top) forget();
      });
    };
    // ChatLayout can jump to grown content before any scroll event raises the heights. A lower box waits for its event.
    const grown = new ResizeObserver(() => {
      // A newly shown pane can still be waiting for layout.
      if (!el.clientHeight) return;
      if (saved) return follow.show();
      if (bottom === Infinity) return;
      if (!heights.length || lowest.every((box, i) => box.scrollTop >= heights[i])) forget();
    });
    follow.clamped = () => {
      const now = lowest.map((box) => box.scrollTop);
      // Moving or hiding the chat resets them. A reader's scroll is known to be queued.
      if (now.includes(0) || bottom === Infinity) return false;
      // Not `seenTop`: ChatLayout's spring may have moved on since, so a lower position can still be news to it.
      const drop = now.reduce((sum, height, i) => sum + heights[i] - height, 0) / LOWEST_SCALE;
      // The browser rounds the position and both heights, a pixel in all. A reader's scroll up from there ends above it.
      if (drop > 0 && el.scrollTop > bottom - drop - 1.5) return true;
      // WebKit clamps to a taller pane's bottom before its header and dock grow too.
      const growth = pane.offsetHeight - paneHeight;
      return growth > 0 && Math.abs(settledBottom - growth - el.scrollTop) <= 1.5;
    };
    follow.readerScrolled = () => (bottom = Infinity);
    if (el.clientHeight) settle();
    // Hiding or moving a pooled pane can reset scrollTop even without a scroll event.
    follow.hide = () => {
      // A queued scroll can cancel a return or reach the bottom before the pane loses layout.
      if (el.clientHeight && el.scrollTop !== follow.seenTop) el.dispatchEvent(new Event('scroll'));
      cancelAnimationFrame(springFrame);
      cancelAnimationFrame(forgetFrame);
      cancelAnimationFrame(measureFrame);
      if (!el.clientHeight) return;
      // Hiding can interrupt New messages or swallow the wheel's scrollend before ChatLayout locks.
      if ((locked || chasing) && !following()) finishReturn();
      saved = { top: el.scrollTop, anchors: [] };
      if (locked) return;
      // A reply can evict the first visible row while the rest survive.
      const edge = el.getBoundingClientRect().top;
      const end = el.lastElementChild!.getBoundingClientRect().top;
      for (const row of el.querySelectorAll('[data-chat-row], [data-chat-marker]')) {
        const rect = row.getBoundingClientRect();
        if (rect.top >= end) break;
        if (rect.bottom > edge) saved.anchors.push({ row, offset: rect.top - edge });
      }
    };
    follow.show = () => {
      if (!saved || !el.clientHeight) return;
      const { anchors, top } = saved;
      saved = undefined;
      const anchor = anchors.find(({ row }) => el.contains(row));
      el.scrollTop = anchor
        ? el.scrollTop + anchor.row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset
        : top;
      settle();
    };
    const messages = el.getElementsByClassName('astryx-chat-message');
    let last: Element | undefined = messages[messages.length - 1];

    const lock = () => {
      locked = true;
      chasing = false;
      setNewMessages(false);
    };
    // Runs before ChatLayout's own listener, which its effect adds after this one.
    const onScroll = (event: Event) => {
      // Neither listener can infer direction or the bottom from a hidden pane.
      if (!el.clientHeight) return event.stopImmediatePropagation();
      // The reader was at the bottom until a resize and more output, or another resize, opened a gap.
      if (!atBottom() && following() && follow.clamped()) {
        el.scrollTop = el.scrollHeight;
        // A spring under way goes on from its own position, before this frame paints.
        cancelAnimationFrame(springFrame);
        springFrame = requestAnimationFrame(() => {
          // Hiding the chat can reset its position.
          if (el.clientHeight) follow.seenTop = el.scrollTop;
        });
      }
      resized();
      setScrolledUp(dist() > BUTTON_THRESHOLD);
      const { seenTop } = follow;
      const up = el.scrollTop < seenTop;
      if (el.scrollTop !== seenTop) resting = false;
      // Only the browser moves a reader up and closer to the bottom, as the transcript or the dock shrinks.
      const lowered = up && (atBottom() || (gap > LOCK_THRESHOLD && dist() <= LOCK_THRESHOLD));
      settle();
      // Already dealt with, or not the reader's.
      if (held && (el.scrollTop === seenTop || anchored())) return;
      held = away() && !following() && up && (held || lowered);
      if (held && lowered) stay();
      if (up && !atBottom()) {
        locked = false;
        chasing = false;
      } else if (!up && dist() <= LOCK_THRESHOLD) lock();
      // Keep the line a smaller bottom moved, unless it was rendered again.
      if (!held || !atBottom() || !place?.node.isConnected) place = away() ? readingPlace(el) : undefined;
      if (held) hold();
    };
    const onScrollEnd = (event: Event) => {
      if (!el.clientHeight) return event.stopImmediatePropagation();
      resized();
      if (held) return event.stopImmediatePropagation();
      if (dist() <= LOCK_THRESHOLD) {
        // ChatLayout follows again on this event, but stays where it is.
        if (!following()) resting = true;
        lock();
      }
      // Content grew past the smooth scroll's target: this scroll's end locks ChatLayout's hook too.
      else if (chasing) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
      // Or past the bottom that the reader had reached.
      else if (locked && !following() && el.scrollTop >= follow.seenTop) finishReturn();
    };
    // A new last message while the reader is scrolled away.
    const observer = new MutationObserver(() => {
      const now = messages[messages.length - 1];
      // Rendered again, maybe at the same size. Observing anew reports back after the next layout.
      if (place && !place.node.isConnected) {
        layout.unobserve(content);
        layout.observe(content);
      }
      if (!now || now === last) return;
      last = now;
      if (!locked && !chasing) setNewMessages(true);
    });
    const content = el.firstElementChild!;
    let contentWidth = 0;
    // Runs after layout and before paint, so a moved line never shows elsewhere.
    const layout = new ResizeObserver((entries) => {
      if (!el.clientHeight || saved) return;
      const rewrapped = content.clientWidth !== contentWidth;
      contentWidth = content.clientWidth;
      const settled = !resized() && !rewrapped;
      if (!away()) return;
      // More of the same message can leave the reader behind without a scroll event.
      setScrolledUp(dist() > BUTTON_THRESHOLD);
      // A queued scroll finds its own place.
      if (!settled || el.scrollTop !== follow.seenTop || !entries.some(({ target }) => target === content)) return;
      // Other output or an expanded row: the reader's place is now where the line is, even if it was out of reach.
      const shift = place && readingShift(el, place);
      if (shift === undefined || Math.abs(shift) >= 0.5) place = readingPlace(el);
      if (held) hold();
    });
    layout.observe(el);
    layout.observe(content);
    // The stream spring owns any outstanding distance, including a new marker.
    // Follow only when dock growth alone opened the gap at the bottom.
    const dock = el.lastElementChild;
    let dockHeight = dock?.clientHeight ?? 0;
    const dockResize = new ResizeObserver(([entry]) => {
      if (!el.clientHeight) return;
      const next = entry.target.clientHeight;
      const growth = next - dockHeight;
      dockHeight = next;
      if (locked && growth > 0 && Math.abs(dist() - growth) <= 1) el.scrollTop = el.scrollHeight;
    });
    if (dock) dockResize.observe(dock);
    observer.observe(el, { childList: true, subtree: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('scrollend', onScrollEnd);
    for (const box of lowest) {
      grown.observe(box);
      box.addEventListener('scroll', onLowered, { passive: true });
    }
    chaseRef.current = () => {
      setNewMessages(false);
      // Already there, no scroll ends.
      if (dist() <= LOCK_THRESHOLD) return following() ? lock() : finishReturn();
      held = false;
      chasing = true;
      const reduce = prefersReducedMotion() || !getAnimations(useStore.getState().config);
      el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'instant' : 'smooth' });
    };
    return () => {
      observer.disconnect();
      dockResize.disconnect();
      layout.disconnect();
      grown.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('scrollend', onScrollEnd);
      for (const box of lowest) box.removeEventListener('scroll', onLowered);
      cancelAnimationFrame(springFrame);
      cancelAnimationFrame(forgetFrame);
      cancelAnimationFrame(measureFrame);
      chaseRef.current = () => {};
      Object.assign(follow, newChatFollow());
    };
  }, [scrollRef, followRef]);

  return (
    <>
      <ChatLayoutScrollButton
        isVisible={scrolledUp || newMessages}
        label={newMessages ? 'New messages' : undefined}
        onClick={() => chaseRef.current()}
      />
      <LowestHeight />
    </>
  );
}
