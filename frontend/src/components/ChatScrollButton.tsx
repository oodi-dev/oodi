import { PureComponent, useEffect, useRef, useState, type RefObject } from 'react';
import { ChatLayoutScrollButton } from '@astryxdesign/core/Chat';
import { useStore } from '../state/store';
import { getAnimations } from '../state/configDefaults';

// As ChatLayout's scroll hook (useChatStreamScroll): the button shows past
// 100px, and a scroll ending within 10px of the bottom follows the stream again.
const BUTTON_THRESHOLD = 100;
const LOCK_THRESHOLD = 10;
// How much larger than its height LowestHeight's scroll range is (index.css).
const LOWEST_SCALE = 8;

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
    const forget = () => {
      cancelAnimationFrame(forgetFrame);
      bottom = el.scrollHeight - el.clientHeight;
      heights = lowest.map((box) => {
        box.scrollTop = box.scrollHeight;
        return box.scrollTop;
      });
    };
    const settle = () => {
      follow.seenTop = el.scrollTop;
      forget();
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
      // Moving or hiding the chat resets them.
      if (now.includes(0)) return false;
      // Not `seenTop`: ChatLayout's spring may have moved on since, so a lower position can still be news to it.
      const drop = now.reduce((sum, height, i) => sum + heights[i] - height, 0) / LOWEST_SCALE;
      // The browser rounds the position and both heights, a pixel in all. A reader's scroll up from there ends above it.
      return drop > 0 && el.scrollTop > bottom - drop - 1.5;
    };
    follow.readerScrolled = () => (bottom = Infinity);
    if (el.clientHeight) settle();
    // Hiding or moving a pooled pane can reset scrollTop even without a scroll event.
    follow.hide = () => {
      // A queued scroll can cancel a return or reach the bottom before the pane loses layout.
      if (el.clientHeight && el.scrollTop !== follow.seenTop) el.dispatchEvent(new Event('scroll'));
      cancelAnimationFrame(springFrame);
      cancelAnimationFrame(forgetFrame);
      if (!el.clientHeight) return;
      // Hiding can interrupt New messages or swallow the wheel's scrollend before ChatLayout locks.
      if ((locked || chasing) && !el.hasAttribute('data-astryx-scroll-anchoring')) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
        el.dispatchEvent(new Event('scroll'));
        el.dispatchEvent(new Event('scrollend'));
      }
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
      if (!atBottom() && el.hasAttribute('data-astryx-scroll-anchoring') && follow.clamped()) {
        el.scrollTop = el.scrollHeight;
        // A spring under way goes on from its own position, before this frame paints.
        cancelAnimationFrame(springFrame);
        springFrame = requestAnimationFrame(() => {
          // Hiding the chat can reset its position.
          if (el.clientHeight) follow.seenTop = el.scrollTop;
        });
      }
      setScrolledUp(dist() > BUTTON_THRESHOLD);
      const up = el.scrollTop < follow.seenTop;
      settle();
      if (up && !atBottom()) {
        locked = false;
        chasing = false;
      } else if (!up && dist() <= LOCK_THRESHOLD) lock();
    };
    const onScrollEnd = (event: Event) => {
      if (!el.clientHeight) return event.stopImmediatePropagation();
      if (dist() <= LOCK_THRESHOLD) lock();
      // Content grew past the smooth scroll's target: this scroll's end locks ChatLayout's hook too.
      else if (chasing) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
    };
    // A new last message while the reader is scrolled away.
    const observer = new MutationObserver(() => {
      const now = messages[messages.length - 1];
      if (!now || now === last) return;
      last = now;
      if (!locked && !chasing) setNewMessages(true);
    });
    // The stream spring owns any outstanding distance, including a new marker.
    // Follow only when dock growth alone opened the gap at the bottom.
    const dock = el.lastElementChild;
    let height = dock?.clientHeight ?? 0;
    const dockResize = new ResizeObserver(([entry]) => {
      if (!el.clientHeight) return;
      const next = entry.target.clientHeight;
      const growth = next - height;
      height = next;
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
      if (dist() <= LOCK_THRESHOLD) return lock();
      chasing = true;
      const reduce =
        matchMedia('(prefers-reduced-motion: reduce)').matches || !getAnimations(useStore.getState().config);
      el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'instant' : 'smooth' });
    };
    return () => {
      observer.disconnect();
      dockResize.disconnect();
      grown.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('scrollend', onScrollEnd);
      for (const box of lowest) box.removeEventListener('scroll', onLowered);
      cancelAnimationFrame(springFrame);
      cancelAnimationFrame(forgetFrame);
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
