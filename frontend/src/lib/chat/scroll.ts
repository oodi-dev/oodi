import { readingPlace, readingShift, type ReadingPlace } from './readingPlace';

/**
 * - `following`: at the newest line, or on a spring to it
 * - `arriving`: the reader reached the bottom, and their scroll may not have ended
 * - `returning`: a smooth scroll to the bottom, after a click
 * - `away`: at the reader's own place
 */
type Mode = 'following' | 'arriving' | 'returning' | 'away';

/** What the button above the dock shows. */
export type ChatScrollState = { scrolledUp: boolean; unread: boolean };

export interface ChatScrollElements {
  /** Scrolls. Its first child is the content, its last the dock. */
  viewport: HTMLElement;
  /** The `log` in the content. */
  list: HTMLElement;
  /** The chat with its header. */
  pane: HTMLElement;
  /** The scrolling boxes of each `LowestHeight` (index.css). */
  lowest: HTMLElement[];
}

export interface ChatScrollOptions {
  onState: (state: ChatScrollState) => void;
  /** Whether a return may scroll smoothly. */
  animations: () => boolean;
}

/** A scroll that ends this close to the bottom follows again. */
const NEAR = 10;
/** The button shows further from the bottom than this. */
const BUTTON = 100;
/** WebKit can clamp to a layout whose header and dock are still shorter, by up to 80px so far. */
const UNSETTLED = 100;
/** How much larger than its height the scroll range of a `LowestHeight` is (index.css). */
const LOWEST_SCALE = 8;
/** Any scroll by the browser shows within this time. */
const INPUT_MS = 50;
/** The spring is tuned for this. */
const FRAME_MS = 1000 / 60;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whether an inner scroller can take the input instead. */
function takesScroll(target: EventTarget | null, viewport: Element, direction: 'up' | 'down' = 'up') {
  for (let box = target as Element | null; box && box !== viewport; box = box.parentElement) {
    const { overflowY, overscrollBehaviorY } = getComputedStyle(box);
    if (!/auto|scroll/.test(overflowY)) continue;
    // One with `contain` keeps the wheel to itself even if everything in it fits.
    if (overscrollBehaviorY !== 'auto') return true;
    if (direction === 'up' ? box.scrollTop > 0 : box.scrollHeight - box.clientHeight - box.scrollTop >= 1) return true;
  }
  return false;
}

/** The only owner of the chat's scroll position. See "Following live replies" in docs/engineering/chat.md. */
export class ChatScroll {
  private mode: Mode = 'following';
  private state: ChatScrollState = { scrolledUp: false, unread: false };
  /** The position and sizes dealt with. While away only `resized` may record a new size, or the reader's line is lost. */
  private seen;
  /** The bottom and the boxes' positions since which a clamp shows. */
  private lowest: { bottom: number; heights: number[] } = { bottom: 0, heights: [] };
  /** Whether the transcript ever filled the viewport. Until then nothing springs. */
  private filled = false;

  /** What a reader away from the bottom reads, to find again after a resize. */
  private place?: ReadingPlace;
  /** Set while the browser or a resize chose the place, which says nothing about following, even at the bottom. */
  private held?: { shift?: number };
  /** From before the pane lost its layout. */
  private saved?: { top: number; anchors: { row: Element; offset: number }[] };

  private frame = 0;
  private velocity = 0;
  /** In fractions of a pixel, which `scrollTop` rounds. */
  private position = 0;
  private tick = 0;

  private lowestFrame = 0;
  /** WebKit can roll a jump back to its starting position around a wheel event. */
  private lastJump?: { from: number; reported?: number };
  private finger?: { x: number; y: number; swiping: boolean };
  /** Positions that don't yet show the reader's scroll. */
  private awaiting?: { top: number; rollback?: number };
  private inputTimer?: ReturnType<typeof setTimeout>;
  private inputFrame = 0;
  private contentWidth = 0;
  private lastMessage?: Element;
  private readonly el: HTMLElement;
  private readonly content: Element;
  private readonly dock: Element;
  private readonly messages: HTMLCollectionOf<Element>;
  private readonly resizes: ResizeObserver;
  private readonly mutations: MutationObserver;

  constructor(
    private readonly elements: ChatScrollElements,
    private readonly options: ChatScrollOptions,
  ) {
    const { viewport, list, lowest } = elements;
    this.el = viewport;
    this.content = viewport.firstElementChild!;
    this.dock = viewport.lastElementChild!;
    this.messages = list.getElementsByTagName('article');
    this.lastMessage = this.newest();
    this.seen = this.read();
    // Runs after layout and before paint.
    this.resizes = new ResizeObserver((entries) => {
      const has = (box: Element) => entries.some(({ target }) => target === box);
      const rewrapped = this.content.clientWidth !== this.contentWidth;
      this.contentWidth = this.content.clientWidth;
      // Not by the viewport's size alone, as a scroll event can have dealt with a new one.
      this.layout(has(this.content) && !has(viewport) && !rewrapped);
    });
    for (const box of [viewport, this.content, this.dock]) this.resizes.observe(box);
    this.mutations = new MutationObserver(this.changed);
    this.mutations.observe(list, { childList: true, subtree: true });
    viewport.addEventListener('scroll', this.onScroll, { passive: true });
    viewport.addEventListener('scrollend', this.onScrollEnd);
    viewport.addEventListener('wheel', this.onWheel, { passive: true });
    viewport.addEventListener('touchstart', this.onTouchStart, { passive: true });
    viewport.addEventListener('touchmove', this.onTouchMove, { passive: true });
    viewport.addEventListener('keydown', this.onKeyDown);
    for (const box of lowest) box.addEventListener('scroll', this.onLowered, { passive: true });
    this.become('following');
    if (viewport.clientHeight) this.jump();
  }

  destroy() {
    const { viewport, lowest } = this.elements;
    this.resizes.disconnect();
    this.mutations.disconnect();
    viewport.removeEventListener('scroll', this.onScroll);
    viewport.removeEventListener('scrollend', this.onScrollEnd);
    viewport.removeEventListener('wheel', this.onWheel);
    viewport.removeEventListener('touchstart', this.onTouchStart);
    viewport.removeEventListener('touchmove', this.onTouchMove);
    viewport.removeEventListener('keydown', this.onKeyDown);
    for (const box of lowest) box.removeEventListener('scroll', this.onLowered);
    this.stopSpring();
    this.forgetInput();
    cancelAnimationFrame(this.lowestFrame);
  }

  // ── What is where ──────────────────────────────────────────────────────────

  private bottom = () => this.el.scrollHeight - this.el.clientHeight;
  private gap = () => this.bottom() - this.el.scrollTop;
  private atBottom = () => this.gap() < 1;
  private newest = (): Element | undefined => this.messages[this.messages.length - 1];
  private is = (mode: Mode) => this.mode === mode;

  private read() {
    const { el } = this;
    const { list, pane } = this.elements;
    return {
      top: el.scrollTop,
      width: el.clientWidth,
      height: el.clientHeight,
      bottom: this.bottom(),
      listWidth: list.offsetWidth,
      listHeight: list.offsetHeight,
      paneHeight: pane.offsetHeight,
    };
  }

  /** Everything up to here is dealt with. */
  private record() {
    this.seen = this.read();
    this.resetLowest();
  }

  private resetLowest() {
    cancelAnimationFrame(this.lowestFrame);
    this.lowest = {
      bottom: this.bottom(),
      heights: this.elements.lowest.map((box) => {
        box.scrollTop = box.scrollHeight;
        return box.scrollTop;
      }),
    };
  }

  /** Whether a layout since then had a bottom this low, so the browser may have moved the chat onto it. */
  private clamped() {
    const now = this.elements.lowest.map((box) => box.scrollTop);
    // Moving or hiding the chat resets them.
    if (now.includes(0)) return false;
    const { bottom, heights } = this.lowest;
    const drop = now.reduce((sum, height, i) => sum + heights[i] - height, 0) / LOWEST_SCALE;
    const { scrollTop } = this.el;
    // The browser rounds the position and both heights, a pixel in all.
    if (drop > 0 && scrollTop > bottom - drop - 1.5) return true;
    // WebKit clamps to a taller pane's bottom before its header and dock grow too.
    const growth = this.elements.pane.offsetHeight - this.seen.paneHeight;
    return growth > 0 && Math.abs(this.seen.bottom - growth - scrollTop) <= 1.5;
  }

  /** While following, only a reader moves the chat up to where no bottom has been. */
  private readerLeft = () => this.el.scrollTop < this.seen.top && !this.atBottom() && !this.clamped();

  // ── State ──────────────────────────────────────────────────────────────────

  private become(mode: Mode) {
    this.mode = mode;
    if (import.meta.env.VITE_OODI_TEST) this.el.dataset.chatScrollMode = mode;
    this.forgetInput();
    const following = mode === 'following';
    this.el.toggleAttribute('data-chat-following', following);
    // Away, the browser may keep the reader's text in place.
    this.el.style.overflowAnchor = following ? 'none' : '';
    if (!following) this.stopSpring();
    if (mode === 'away') return;
    this.held = undefined;
    if (following) this.place = undefined;
    this.show(following ? { scrolledUp: false, unread: false } : { unread: false });
  }

  private show(next: Partial<ChatScrollState>) {
    const state = { ...this.state, ...next };
    if (state.scrolledUp === this.state.scrolledUp && state.unread === this.state.unread) return;
    this.state = state;
    this.options.onState(state);
  }

  /** Stops following, as the reader scrolls up. */
  private leave() {
    this.become('away');
    this.record();
    this.place = readingPlace(this.el);
    this.show({ scrolledUp: this.gap() > BUTTON });
  }

  /** Follows again, at the bottom at once. */
  private follow() {
    this.become('following');
    this.jump();
  }

  // ── Following ──────────────────────────────────────────────────────────────

  private jump() {
    this.stopSpring();
    const { scrollTop } = this.el;
    this.el.scrollTop = this.el.scrollHeight;
    if (this.el.scrollTop !== scrollTop) this.lastJump = { from: scrollTop };
    this.record();
    if (this.seen.bottom > 0) this.filled = true;
  }

  /** Shows the newest line: at once after a resize, and on the spring for output, also when both come together. */
  private catchUp() {
    const { seen } = this;
    const { list } = this.elements;
    // Less than a pixel more text can round the height up by one. Rewrapped, what is new can't be told from what isn't.
    const output = list.offsetWidth === seen.listWidth ? list.offsetHeight - seen.listHeight : 0;
    if (this.atBottom()) return this.record();
    if (output <= 1 || !this.filled || reducedMotion()) return this.jump();
    const from = this.bottom() - output;
    if (this.el.scrollTop < from) this.el.scrollTop = from;
    this.spring();
  }

  private spring() {
    this.record();
    this.velocity = 0;
    this.position = this.el.scrollTop;
    this.tick = 0;
    this.frame = requestAnimationFrame(this.step);
  }

  private step = (now: number) => {
    this.frame = 0;
    const { el } = this;
    if (!this.is('following') || !el.clientHeight) return;
    if (this.readerLeft()) return this.leave();
    if (Math.abs(this.position - el.scrollTop) > 1) this.position = el.scrollTop;
    const bottom = this.bottom();
    const gap = bottom - this.position;
    if (gap < 0.5 && this.velocity < 0.1) return this.jump();
    this.velocity = (0.7 * this.velocity + 0.05 * gap) / 1.25;
    const frames = this.tick ? (now - this.tick) / FRAME_MS : 1;
    this.tick = now;
    this.position += this.velocity * frames;
    // Still running, it would have a resize spring too.
    if (this.position >= bottom) return this.jump();
    el.scrollTop = this.position;
    this.record();
    this.frame = requestAnimationFrame(this.step);
  };

  private stopSpring() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  // ── Away ───────────────────────────────────────────────────────────────────

  private hold() {
    this.held = { shift: this.place && readingShift(this.el, this.place) };
  }

  /** Whether Chromium's scroll anchoring moved a held reader along with their text, as what's above it changed. */
  private anchored() {
    if (!this.place || this.held?.shift === undefined) return false;
    const shift = readingShift(this.el, this.place);
    return shift !== undefined && Math.abs(shift - this.held.shift) < 1;
  }

  /**
   * Chromium still anchors to where the text was before a smaller bottom moved the reader, and more output would take
   * them back towards it. A scroll makes it anchor anew.
   */
  private stay() {
    const top = this.el.scrollTop;
    this.el.scrollTop = top - 1;
    this.el.scrollTop = top;
  }

  /** Not following: keeps the reader's line in place, or a return going. Whether the viewport has a new size. */
  private resized() {
    const { el, seen } = this;
    const rewrapped = el.clientWidth !== seen.width;
    const growth = el.clientHeight - seen.height;
    if (!rewrapped && !growth) return false;
    const away = this.is('away');
    const top = el.scrollTop;
    // At the same width the browser only moves up, onto a smaller bottom.
    const readerScrolled = !rewrapped && top < seen.top && !this.atBottom() && !this.clamped();
    const unsettled = away && growth > 0 && seen.bottom - seen.top < growth + UNSETTLED;
    if (readerScrolled && !unsettled) {
      // Left to its event.
      this.seen = { ...seen, width: el.clientWidth, height: el.clientHeight };
    } else if (!away) {
      this.follow();
    } else if (rewrapped || top <= seen.top) {
      const shift = this.place && readingShift(el, this.place);
      // Out of reach, the browser stops at the bottom. The place keeps the line's offset for the next layout.
      if (shift && Math.abs(shift) >= 0.5) el.scrollTop = top + shift;
      this.stay();
      this.record();
      this.hold();
    }
    return true;
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  private onScroll = () => {
    const { el } = this;
    // A busy layout can outlast INPUT_MS before WebKit even reports the jump.
    if (this.lastJump) this.lastJump.reported ??= performance.now();
    // A hidden pane says nothing about the reader.
    if (!el.clientHeight) return;
    if (this.is('following')) {
      if (this.readerLeft()) this.leave();
      else if (this.frame) this.record();
      // A lower bottom moved the chat, and output or another resize may have opened a gap since.
      else if (el.scrollTop < this.seen.top) this.catchUp();
      else this.seen.top = el.scrollTop;
      return;
    }
    this.resized();
    if (this.is('following')) return;
    const { seen } = this;
    const top = el.scrollTop;
    this.record();
    this.show({ scrolledUp: this.gap() > BUTTON });
    // Already dealt with, or not the reader's.
    if (this.held && (top === seen.top || this.anchored())) return;
    if (top < seen.top && !this.stillWaiting(top)) {
      // Only the browser moves a reader up and closer to the bottom, as the transcript or the dock shrinks.
      const lowered = this.atBottom() || (seen.bottom - seen.top > NEAR && this.gap() <= NEAR);
      if (lowered && !this.is('away')) return;
      this.become('away');
      if (lowered) {
        this.held ??= {};
        this.stay();
      }
    } else if (top > seen.top) {
      this.held = undefined;
      // Without waiting for `scrollend`, which more output would come before.
      if (this.gap() <= NEAR) this.become('arriving');
    }
    // Keep the line a smaller bottom moved, unless it was rendered again.
    if (!this.held || !this.atBottom() || !this.place?.node.isConnected) this.place = readingPlace(el);
    if (this.held) this.hold();
  };

  private onScrollEnd = () => {
    if (!this.el.clientHeight || this.is('following')) return;
    // From the chat's own last write.
    if (this.stillWaiting(this.el.scrollTop)) return;
    this.resized();
    if (this.held || this.is('following')) return;
    if (this.gap() <= NEAR) {
      // Where the reader left it.
      this.become('following');
      this.record();
    }
    // Output came after the reader was at the bottom, or after the click.
    else if (!this.is('away')) this.follow();
  };

  /**
   * WebKit scrolls off the main thread, where the chat's own writes undo a step up before its event. The last one still
   * does so after leaving, so a step that got lost is made again.
   */
  private onWheel = ({ deltaY, deltaMode, ctrlKey, target, timeStamp }: WheelEvent) => {
    // With Ctrl it zooms. Less than a pixel may not scroll at all.
    if (deltaY > -1 || ctrlKey || !this.is('following') || takesScroll(target, this.el)) return;
    if (!this.moving(timeStamp)) return this.waitAtRest();
    const top = this.el.scrollTop;
    const from = this.recentJump(timeStamp);
    // Count a reversed jump toward the step, whether it happens before or after the event.
    const goal = Math.max(top, this.seen.top) + deltaY;
    const scrolled = top < this.seen.top && top !== from;
    this.leave();
    // Only a turn in pixels says how far.
    if (scrolled || deltaMode || top - goal < 1) return;
    const rollback = from !== undefined && from - goal >= 1 ? from : undefined;
    this.afterInput(() => (this.el.scrollTop = goal), rollback);
  };

  private onTouchStart = ({ touches }: TouchEvent) => {
    const touch = touches.length === 1 && touches[0];
    this.finger = touch ? { x: touch.clientX, y: touch.clientY, swiping: false } : undefined;
  };

  private onTouchMove = ({ touches, target, timeStamp }: TouchEvent) => {
    const finger = this.finger;
    if (!finger || touches.length !== 1) {
      this.finger = undefined;
      return;
    }
    const { clientX, clientY } = touches[0];
    const dy = clientY - finger.y;
    if (!finger.swiping) {
      // A finger can wobble before it picks a direction.
      const dx = Math.abs(clientX - finger.x);
      if (Math.max(dx, Math.abs(dy)) < 4) return;
      if (dy <= dx || takesScroll(target, this.el)) {
        this.finger = undefined;
        return;
      }
      finger.swiping = true;
    }
    // A pause can outlast the input check. Protect further movement of the same finger.
    finger.y = clientY;
    if (dy <= 0 || !this.is('following')) return;
    // A jump between touchmove and scroll takes back part of the swipe. Leave the distance to the browser.
    if (!this.moving(timeStamp)) return this.waitAtRest();
    if (!this.readerLeft()) this.leaveForScroll();
  };

  private onKeyDown = (event: KeyboardEvent) => {
    const { key, shiftKey, target } = event;
    const up = key === 'ArrowUp' || key === 'PageUp' || key === 'Home' || (key === ' ' && shiftKey);
    if ((!up && key !== 'End') || event.defaultPrevented || !this.content.contains(target as Node)) return;
    if ((target as Element).closest('input, textarea, select, [contenteditable]')) return;
    const plainInLog =
      !shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && this.elements.list.contains(target as Node);
    // WebKit can still send Home and End to the composer's caret after Tab moved focus to the log.
    if (
      (key === 'Home' || key === 'End') &&
      plainInLog &&
      this.dock.contains(document.getSelection()?.anchorNode ?? null) &&
      !takesScroll(target, this.el, key === 'Home' ? 'up' : 'down')
    ) {
      event.preventDefault();
      if (key === 'End') {
        if (!this.is('following')) this.toBottom();
        return;
      }
      if (!this.bottom()) return;
      this.el.scrollTop = 0;
      return this.leave();
    }
    // Any write would end WebKit's native scroll.
    if (!up || !this.is('following') || takesScroll(target, this.el)) return;
    if (!this.moving(event.timeStamp)) return this.waitAtRest();
    this.leaveForScroll(plainInLog && key === 'PageUp');
  };

  private leaveForScroll(pageUp = false) {
    this.leave();
    this.afterInput(() => {
      // Restarting the spring here can cancel a late Page Up before its first frame.
      const page = pageUp ? this.el.clientHeight - this.dock.clientHeight : 0;
      if (page > 0 && this.el.scrollTop > 0) {
        this.el.scrollTop -= page;
        return;
      }
      this.become('following');
      if (reducedMotion()) this.jump();
      else this.spring();
    });
  }

  /** At rest only the browser scrolls. Hold any output that gets here first. */
  private waitAtRest() {
    this.afterInput(() => {
      if (!this.frame && !this.readerLeft() && (this.bottom() !== this.seen.bottom || !this.atBottom())) this.catchUp();
    });
  }

  /** Use the input time, as a busy page can take longer than INPUT_MS to deliver it. */
  private recentJump(at: number) {
    const jump = this.lastJump;
    return jump && (jump.reported === undefined || at - jump.reported < INPUT_MS) ? jump.from : undefined;
  }

  private moving = (at: number) =>
    !!this.frame || this.recentJump(at) !== undefined || this.bottom() > this.seen.bottom;

  private stillWaiting = (top: number) => top === this.awaiting?.top || top === this.awaiting?.rollback;

  /** Release held output while following, or recover missing movement while away. A mode change cancels the check. */
  private afterInput(run: () => void, rollback?: number) {
    this.forgetInput();
    this.awaiting = { top: this.seen.top, rollback };
    // In a frame, as a busy page hears of the browser's scrolls only then.
    const check = () => {
      const waiting = this.stillWaiting(this.el.scrollTop);
      this.awaiting = undefined;
      if (this.is('following') || waiting) run();
    };
    this.inputTimer = setTimeout(() => (this.inputFrame = requestAnimationFrame(check)), INPUT_MS);
  }

  private forgetInput() {
    this.awaiting = undefined;
    clearTimeout(this.inputTimer);
    cancelAnimationFrame(this.inputFrame);
  }

  /**
   * One box can shrink as the other grows, which leaves the chat's position alone and no scroll event to deal with it.
   * Any that did come runs before this frame's callbacks, so a later scroll is the reader's.
   */
  private onLowered = ({ currentTarget }: Event) => {
    if (!this.el.clientHeight) return;
    const box = currentTarget as HTMLElement;
    if (box.scrollTop >= this.lowest.heights[this.elements.lowest.indexOf(box)]) return;
    const top = this.el.scrollTop;
    cancelAnimationFrame(this.lowestFrame);
    this.lowestFrame = requestAnimationFrame(() => {
      // Hidden, or moved since: its event deals with it. Only the boxes, as `layout` has yet to see any new output.
      if (this.el.clientHeight && this.el.scrollTop >= top) this.resetLowest();
    });
  };

  /** After layout, before paint. `output` is whether only the content changed. */
  private layout(output: boolean) {
    const { el } = this;
    if (!el.clientHeight) return;
    // A newly shown pane can get its layout only now.
    if (this.saved) return this.restore();
    if (this.is('following')) {
      // Hold output until the reader scrolls or the input check runs.
      if (this.stillWaiting(el.scrollTop) && this.bottom() > this.seen.bottom) return;
      // The spring follows any bottom by itself. A reader's scroll is left to its event.
      if (!this.frame && !this.readerLeft()) this.catchUp();
      return;
    }
    if (this.resized()) {
      // The position may be the same, and no scroll event follows.
      if (this.is('away')) this.show({ scrolledUp: this.gap() > BUTTON });
      return;
    }
    if (this.is('arriving') && this.gap() > NEAR && el.scrollTop >= this.seen.top) {
      // Output came before the scroll's end.
      this.become('following');
      return this.catchUp();
    }
    if (!this.is('away')) return;
    // More of the same message can leave the reader behind without a scroll event.
    this.show({ scrolledUp: this.gap() > BUTTON });
    // A queued scroll finds its own place.
    if (!output || el.scrollTop !== this.seen.top) return;
    // The reader's place is now where the line is, even if it was out of reach. Nothing is written here: before
    // Safari 27 that stops the momentum of a scroll.
    const shift = this.place && readingShift(el, this.place);
    if (shift === undefined || Math.abs(shift) >= 0.5) this.place = readingPlace(el);
    if (this.held) this.hold();
    this.record();
  }

  private changed = () => {
    // Rendered again, maybe at the same size. Observing anew reports back after the next layout.
    if (this.place && !this.place.node.isConnected) {
      this.resizes.unobserve(this.content);
      this.resizes.observe(this.content);
    }
    const newest = this.newest();
    if (!newest || newest === this.lastMessage) return;
    this.lastMessage = newest;
    // The reader may have scrolled up just before it, with the event still queued.
    if (!this.is('away') && !this.saved && this.el.clientHeight && this.el.scrollTop < this.seen.top) {
      if (!this.is('following')) this.onScroll();
      else if (this.readerLeft()) this.leave();
    }
    if (this.is('away')) this.show({ unread: true });
  };

  // ── For the chat ───────────────────────────────────────────────────────────

  /** The button: back to the newest line. */
  toBottom = () => {
    if (this.gap() <= NEAR || reducedMotion() || !this.options.animations()) return this.follow();
    this.become('returning');
    this.el.scrollTo({ top: this.el.scrollHeight, behavior: 'smooth' });
  };

  /** Before a commit that expires rows or changes what's above the transcript: a move up so far is the reader's. */
  beforeCommit = () => {
    if (this.el.clientHeight && !this.saved && this.is('following') && this.readerLeft()) this.leave();
  };

  /** After it, a move up is the browser's. Text can come before its scroll event. */
  afterCommit = () => {
    const { el } = this;
    if (!el.clientHeight || this.saved || !this.is('following') || el.scrollTop >= this.seen.top) return;
    if (this.atBottom()) return this.record();
    // WebKit can clamp before the commit's new rows are in. `layout` deals with what is new.
    el.scrollTop = this.seen.top;
    if (this.atBottom()) return this.record();
    this.seen.top = el.scrollTop;
    this.resetLowest();
  };

  /** Before the pane loses its layout, which can reset the position even in the same place in the DOM. */
  hide = () => {
    const { el } = this;
    if (!el.clientHeight) return;
    // A queued scroll can cancel a return or reach the bottom.
    if (el.scrollTop !== this.seen.top) this.onScroll();
    // Its `scrollend` won't come.
    if (this.is('arriving') || this.is('returning')) this.follow();
    this.stopSpring();
    this.forgetInput();
    cancelAnimationFrame(this.lowestFrame);
    this.saved = { top: el.scrollTop, anchors: [] };
    if (this.is('following')) return;
    // A reply can evict the first visible row while the rest survive.
    const edge = el.getBoundingClientRect().top;
    const end = this.dock.getBoundingClientRect().top;
    for (const row of el.querySelectorAll('[data-chat-row], [data-chat-marker]')) {
      const rect = row.getBoundingClientRect();
      if (rect.top >= end) break;
      if (rect.bottom > edge) this.saved.anchors.push({ row, offset: rect.top - edge });
    }
  };

  /** Once it has its layout again, before paint. */
  restore = () => {
    const { el, saved } = this;
    if (!saved || !el.clientHeight) return;
    this.saved = undefined;
    if (this.is('following')) return this.jump();
    el.scrollTop = saved.top;
    const shift = this.place && readingShift(el, this.place);
    if (shift !== undefined) {
      if (Math.abs(shift) >= 0.5) el.scrollTop += shift;
    } else {
      const anchor = saved.anchors.find(({ row }) => el.contains(row));
      const edge = el.getBoundingClientRect().top;
      const top = anchor ? el.scrollTop + anchor.row.getBoundingClientRect().top - edge - anchor.offset : saved.top;
      el.scrollTop = top;
      this.place = readingPlace(el);
      // Out of reach in a taller pane, the line still belongs further up.
      if (this.place) this.place.line -= top - el.scrollTop;
    }
    // At the bottom of a taller pane too, this isn't the reader's return.
    this.stay();
    this.record();
    this.hold();
    this.show({ scrolledUp: this.gap() > BUTTON });
  };
}
