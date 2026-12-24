import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { ChatScrollElements, ChatScrollState } from './src/lib/chat/scroll';

/** The reader's line, at `y` in the content. `readingPlace` itself needs a real layout, as in the browser tests. */
type Line = { node: { isConnected: boolean }; y: number; line: number };
let chat: Chat;
mock.module('./src/lib/chat/readingPlace', () => ({
  readingPlace: (): Line => ({ node: { isConnected: true }, y: chat.top, line: 0 }),
  // Reads as if text above it had grown by `chat.above`.
  readingShift: (_: unknown, { y, line }: Line) => y + chat.above - chat.top - line,
}));
const { ChatScroll } = await import('./src/lib/chat/scroll');

/** An element with the geometry that a getter gives it. Scrolls clamp as a browser's do. */
class Box extends EventTarget {
  editable = false;
  closest() {
    return this.editable ? this : null;
  }
  contains(box: Box | null): boolean {
    return !!box && (box === this || this.contains(box.parentElement));
  }
  position = 0;
  attributes = new Set<string>();
  style: Record<string, string> = {};
  parentElement: Box | null = null;
  firstElementChild: Box | null = null;
  lastElementChild: Box | null = null;
  constructor(
    readonly size: () => { width?: number; height: number; scroll?: number },
    readonly onWrite: () => void = () => {},
  ) {
    super();
  }
  get clientWidth() {
    return this.size().width ?? 0;
  }
  get offsetWidth() {
    return this.clientWidth;
  }
  get clientHeight() {
    return this.size().height;
  }
  get offsetHeight() {
    return this.clientHeight;
  }
  get scrollHeight() {
    return Math.max(this.size().scroll ?? 0, this.clientHeight);
  }
  clamp() {
    this.position = Math.max(0, Math.min(this.position, this.scrollHeight - this.clientHeight));
  }
  get scrollTop() {
    return this.position;
  }
  set scrollTop(top: number) {
    this.position = top;
    this.clamp();
    this.onWrite();
  }
  scrollTo({ top }: { top: number }) {
    chat.smooth = top;
  }
  toggleAttribute(name: string, on: boolean) {
    if (on) this.attributes.add(name);
    else this.attributes.delete(name);
  }
  getBoundingClientRect() {
    return { top: 0, bottom: this.clientHeight };
  }
  querySelectorAll() {
    return [];
  }
}

/** A chat 400px wide and 500px high, with a header of 40px, a dock of 100px and 1,000px of messages. */
class Chat {
  width = 400;
  pane = 540;
  header = 40;
  dock = 100;
  text = 1000;
  /** How much of the text's growth is above the reader. */
  above = 0;
  /** Where a smooth scroll is headed. */
  smooth?: number;
  writes = 0;
  states: ChatScrollState[] = [];
  readonly articles = [{}];
  frames: FrameRequestCallback[] = [];
  now = 0;
  resized!: (entries: { target: unknown }[]) => void;
  mutated!: () => void;

  readonly list = new Box(() => ({ width: this.width, height: this.text }));
  readonly content = new Box(() => ({ width: this.width, height: this.text }));
  readonly dockBox = new Box(() => ({ width: this.width, height: this.dock }));
  readonly paneBox = new Box(() => ({ height: this.pane }));
  readonly viewport: Box = new Box(
    () => ({ width: this.width, height: this.pane && this.pane - this.header, scroll: this.text + this.dock }),
    () => this.writes++,
  );
  /** As index.css sizes them: eight times the transcript below the viewport's height, and eight times the dock. */
  readonly lowest = [() => 8 * (this.text - (this.pane - this.header) + 10_000), () => 8 * this.dock].map(
    (height) => new Box(() => ({ height: height(), scroll: 2 * height() })),
  );
  scroll!: InstanceType<typeof ChatScroll>;
  private last = { width: 0, height: 0, text: 0, dock: 0 };

  start() {
    this.viewport.firstElementChild = this.content;
    this.viewport.lastElementChild = this.dockBox;
    Object.assign(this.content, { contains: (box: Box) => box !== this.dockBox });
    Object.assign(this.dockBox, { contains: (box: Box) => box === this.dockBox });
    Object.assign(this.list, { getElementsByTagName: () => this.articles });
    const elements = { viewport: this.viewport, list: this.list, pane: this.paneBox, lowest: this.lowest };
    this.scroll = new ChatScroll(elements as unknown as ChatScrollElements, {
      onState: (state) => this.states.push(state),
      animations: () => true,
    });
    this.frame();
    this.writes = 0;
    return this;
  }
  get top() {
    return this.viewport.position;
  }
  get bottom() {
    return this.viewport.scrollHeight - this.viewport.clientHeight;
  }
  get gap() {
    return this.bottom - this.top;
  }
  get following() {
    return this.viewport.attributes.has('data-chat-following');
  }
  get state() {
    return this.states.at(-1) ?? { scrolledUp: false, unread: false };
  }

  read() {
    const { following, top, gap, writes, smooth, state } = this;
    return { following, top, gap, writes, smooth, state, springs: this.frames.length > 0 };
  }

  /** What the browser does as it lays the page out, before any event. */
  change(size: Partial<Pick<Chat, 'width' | 'pane' | 'header' | 'dock' | 'text' | 'above'>>) {
    Object.assign(this, size);
    this.viewport.clamp();
    for (const box of this.lowest) box.clamp();
  }
  private seenTop = 0;
  private boxTops: number[] = [];
  /** The next frame's scroll events, callbacks, and observers, in the order that a browser runs them. */
  frame() {
    this.now += 1000 / 60;
    this.lowest.forEach((box, i) => {
      if (box.position === this.boxTops[i]) return;
      this.boxTops[i] = box.position;
      const event = new Event('scroll');
      box.dispatchEvent(event);
    });
    if (this.top !== this.seenTop) {
      this.seenTop = this.top;
      this.viewport.dispatchEvent(new Event('scroll'));
    }
    const frames = this.frames;
    this.frames = [];
    for (const callback of frames) callback(this.now);
    const now = { width: this.width, height: this.viewport.clientHeight, text: this.text, dock: this.dock };
    const targets = [
      (now.width !== this.last.width || now.height !== this.last.height) && this.viewport,
      (now.width !== this.last.width || now.text !== this.last.text) && this.content,
      (now.width !== this.last.width || now.dock !== this.last.dock) && this.dockBox,
    ].filter(Boolean);
    this.last = now;
    if (targets.length) this.resized(targets.map((target) => ({ target })));
  }
  settle() {
    for (let i = 0; i < 300; i++) this.frame();
  }
  /** The reader's scroll, whose event comes with the next frame. */
  drag(by: number) {
    this.viewport.position += by;
    this.viewport.clamp();
  }
  end() {
    this.viewport.dispatchEvent(new Event('scrollend'));
  }
  wheel(deltaY: number, target: Box = this.list, ctrlKey = false, timeStamp = this.now) {
    const event = new Event('wheel');
    Object.defineProperties(event, {
      target: { value: target },
      deltaY: { value: deltaY },
      ctrlKey: { value: ctrlKey },
      timeStamp: { value: timeStamp },
    });
    // Only the listener's own, as `target` is read-only once dispatched.
    this.listeners.wheel(event);
  }
  touch(type: 'touchstart' | 'touchmove', y: number, x = 0, target = this.list, fingers = 1) {
    const touches = Array(fingers).fill({ clientY: y, clientX: x });
    this.listeners[type]({ target, touches, timeStamp: this.now } as unknown as Event);
  }
  key(key: string, target: Box = this.list, shiftKey = false) {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperties(event, { target: { value: target }, timeStamp: { value: this.now } });
    this.listeners.keydown(Object.assign(event, { key, shiftKey }));
    return event.defaultPrevented;
  }
  listeners: Record<string, (event: Event) => void> = {};
  message(height: number) {
    this.articles.push({});
    this.change({ text: this.text + height });
    this.mutated();
  }
}

let reduced = false;
const originals = new Map<string, unknown>();
const stub = (name: string, value: unknown) => {
  originals.set(name, Reflect.get(globalThis, name));
  Reflect.set(globalThis, name, value);
};

beforeEach(() => {
  reduced = false;
  chat = new Chat();
  stub('matchMedia', () => ({ matches: reduced }));
  stub('document', { getSelection: () => null });
  stub('requestAnimationFrame', (callback: FrameRequestCallback) => chat.frames.push(callback) && callback);
  stub('cancelAnimationFrame', (id: unknown) => (chat.frames = chat.frames.filter((frame) => frame !== id)));
  stub('getComputedStyle', (box: Box) => box.style);
  stub('performance', { now: () => chat.now });
  stub(
    'ResizeObserver',
    class {
      constructor(callback: Chat['resized']) {
        chat.resized = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  stub(
    'MutationObserver',
    class {
      constructor(callback: () => void) {
        chat.mutated = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const listen = chat.viewport.addEventListener.bind(chat.viewport);
  chat.viewport.addEventListener = (type: string, listener: unknown, options?: unknown) => {
    chat.listeners[type] = listener as (event: Event) => void;
    listen(type, listener as EventListener, options as AddEventListenerOptions);
  };
  chat.start();
});
afterEach(() => {
  chat.scroll.destroy();
  for (const [name, value] of originals) Reflect.set(globalThis, name, value);
});

/** Scrolls up, away from the bottom. */
const away = (by = 300) => {
  chat.drag(-by);
  chat.frame();
  chat.end();
  expect(chat.following).toBe(false);
  chat.writes = 0;
};

/** Follows again by the reader's scroll, amid the spring of more output. */
const springing = () => {
  chat.drag(chat.gap);
  chat.frame();
  chat.end();
  chat.settle();
  chat.message(400);
  for (let i = 0; i < 8; i++) chat.frame();
  expect(chat.read()).toMatchObject({ following: true, springs: true });
};

test('starts at the bottom and follows', () => {
  expect(chat.read()).toMatchObject({ following: true, top: 600, gap: 0, state: { scrolledUp: false, unread: false } });
  expect(chat.viewport.style.overflowAnchor).toBe('none');
});

test('output springs to the bottom, only ever down', () => {
  chat.message(200);
  chat.frame();
  const tops = [chat.top];
  expect(chat.gap).toBe(200);
  while (chat.frames.length) {
    chat.frame();
    tops.push(chat.top);
    expect(tops.length).toBeLessThan(200);
  }
  expect(tops.length).toBeGreaterThan(20);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('output jumps with reduced motion, and until the transcript first fills the viewport', () => {
  reduced = true;
  chat.message(200);
  chat.frame();
  expect(chat.gap).toBe(0);
  chat.scroll.destroy();
  reduced = false;
  chat = Object.assign(chat, { text: 100, position: 0 });
  chat.viewport.position = 0;
  chat.start();
  chat.message(900);
  chat.frame();
  expect(chat.read()).toMatchObject({ gap: 0, springs: false });
});

test('a new size corrects at once', () => {
  for (const size of [{ pane: 480 }, { dock: 160 }, { header: 80 }, { width: 300, text: 1300 }, { pane: 700 }]) {
    chat.change(size);
    chat.frame();
    expect(chat.read()).toMatchObject({ following: true, gap: 0 });
  }
});

test('a reply that comes with a new height springs, after the height is corrected', () => {
  // In one layout, in the frame after, and with a dock that grows.
  chat.change({ pane: 480 });
  chat.message(400);
  chat.frame();
  expect(chat.read()).toMatchObject({ gap: 400, top: 660 });
  chat.settle();
  expect(chat.gap).toBe(0);

  chat.change({ pane: 420 });
  chat.frame();
  expect(chat.gap).toBe(0);
  chat.message(400);
  chat.frame();
  expect(chat.gap).toBeGreaterThan(350);
  chat.settle();

  chat.change({ dock: 200 });
  chat.message(400);
  chat.frame();
  expect(chat.gap).toBe(400);
  chat.settle();

  // Taller, the browser moves the chat up first, and its event comes with the text already in.
  chat.change({ pane: 500 });
  chat.message(400);
  chat.frame();
  expect(chat.gap).toBeGreaterThan(350);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('the spring ends once it is at the bottom, and a resize then corrects at once', () => {
  const reach = {
    'a shorter reply': () => chat.change({ text: chat.text - 300 }),
    'a slow frame': () => (chat.now += 1000),
  };
  for (const [how, run] of Object.entries(reach)) {
    chat.message(400);
    for (let i = 0; i < 8; i++) chat.frame();
    run();
    chat.frame();
    expect([how, chat.read()]).toMatchObject([how, { following: true, gap: 0, springs: false }]);
    chat.change({ pane: chat.pane - 60 });
    chat.frame();
    expect([how, chat.gap]).toEqual([how, 0]);
  }
});

test('a 3px scroll up leaves, and output leaves the reader there', () => {
  chat.drag(-3);
  chat.message(50);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 597 });
  expect(chat.viewport.style.overflowAnchor).toBe('');
  chat.writes = 0;
  chat.message(200);
  chat.frame();
  expect(chat.read()).toMatchObject({ top: 597, writes: 0, state: { scrolledUp: true, unread: true } });
});

test('a message right after a queued scroll up is unread', () => {
  chat.drag(-30);
  chat.message(58);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 570, state: { scrolledUp: false, unread: true } });
  chat.scroll.toBottom();
  chat.drag(-30);
  chat.message(58);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 540, state: { scrolledUp: true, unread: true } });
});

test('a message amid the spring is not unread', () => {
  chat.message(400);
  for (let i = 0; i < 8; i++) chat.frame();
  chat.message(58);
  chat.frame();
  chat.drag(-3);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, state: { scrolledUp: true, unread: false } });
});

test('a scroll up during the spring leaves', () => {
  chat.message(400);
  for (let i = 0; i < 8; i++) chat.frame();
  chat.drag(-3);
  const { top } = chat;
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top });
});

test('a wheel up stops the spring before its scroll comes', () => {
  chat.message(400);
  for (let i = 0; i < 8; i++) chat.frame();
  chat.wheel(-60);
  const { top } = chat;
  chat.frame();
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top });
  // The browser gets to it only now.
  chat.drag(-60);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top: top - 60 });
});

test('a wheel up that the browser lost scrolls after all', async () => {
  chat.message(400);
  for (let i = 0; i < 8; i++) chat.frame();
  chat.wheel(-60);
  const { top } = chat;
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top: top - 60 });
});

test('a lost wheel up is not made once the chat is hidden or gone', async () => {
  const lose = () => {
    chat.message(400);
    for (let i = 0; i < 8; i++) chat.frame();
    chat.wheel(-60);
    return chat.top;
  };
  let top = lose();
  trip();
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top });
  chat.scroll.toBottom();
  chat.end();
  chat.settle();
  top = lose();
  // Its frame is already queued.
  await Bun.sleep(80);
  chat.scroll.destroy();
  chat.settle();
  expect(chat.top).toBe(top);
});

test('a wheel up is not made twice', async () => {
  for (const before of [true, false]) {
    springing();
    const { top } = chat;
    // Its scroll can come before the event or after it.
    if (before) chat.drag(-60);
    chat.wheel(-60);
    if (!before) chat.drag(-60);
    await Bun.sleep(80);
    chat.settle();
    expect(chat.read()).toMatchObject({ following: false, top: top - 60 });
  }
});

test('other wheel turns leave the spring alone', () => {
  const code = new Box(() => ({ height: 100, scroll: 300 }));
  code.style = { overflowY: 'auto', overscrollBehaviorY: 'auto' };
  code.position = 50;
  const contained = new Box(() => ({ height: 100, scroll: 300 }));
  const short = new Box(() => ({ height: 60, scroll: 60 }));
  contained.style = short.style = { overflowY: 'auto', overscrollBehaviorY: 'contain' };
  chat.message(400);
  for (let i = 0; i < 8; i++) chat.frame();
  chat.wheel(60);
  chat.wheel(-60, chat.list, true);
  // A code block, and requests that keep the wheel to themselves, also a short one.
  chat.wheel(-60, code);
  chat.wheel(-60, contained);
  chat.wheel(-60, short);
  expect(chat.following).toBe(true);
  // At its top, the code block passes the wheel on.
  code.position = 0;
  chat.wheel(-60, code);
  expect(chat.following).toBe(false);
});

test('a wheel up between jumps leaves, also as the end of the last one still comes', async () => {
  reduced = true;
  chat.message(200);
  chat.frame();
  const { top } = chat;
  chat.wheel(-60);
  chat.end();
  expect(chat.read()).toMatchObject({ following: false, top });
  chat.message(200);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top });
  await Bun.sleep(80);
  chat.settle();
  chat.end();
  expect(chat.read()).toMatchObject({ following: false, top: top - 60 });
});

test('a jump reversed before the wheel counts toward the step', async () => {
  reduced = true;
  chat.message(48);
  chat.frame();
  const { top } = chat;
  chat.message(24);
  chat.drag(-48);
  chat.wheel(-60);
  chat.frame();
  chat.end();
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top: top - 60 });
});

test('a full wheel step back to the position before a jump is not made twice', async () => {
  reduced = true;
  const { top } = chat;
  chat.message(60);
  chat.frame();
  chat.drag(-60);
  chat.wheel(-60);
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top });
});

test('a jump rolls back after a delayed wheel event, before its check', async () => {
  reduced = true;
  chat.message(24);
  chat.frame();
  chat.frame();
  const { top, now } = chat;
  chat.now += 55;
  chat.wheel(-60, chat.list, false, now);
  expect(chat.following).toBe(false);
  chat.drag(-24);
  chat.frame();
  chat.end();
  chat.message(48);
  chat.frame();
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top: top - 60 });
});

test('a slow frame cannot jump over a wheel step while output waits for layout', async () => {
  reduced = true;
  chat.message(24);
  chat.frame();
  chat.frame();
  chat.now += 90;
  const { top } = chat;
  chat.message(48);
  chat.wheel(-60);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top });
  await Bun.sleep(80);
  chat.settle();
  expect(chat.top).toBe(top - 60);
});

test('a wheel just after a slow jump reaches the browser still gets its step', async () => {
  reduced = true;
  chat.message(24);
  chat.frame();
  chat.now += 70;
  chat.frame();
  const { top } = chat;
  chat.wheel(-60);
  chat.end();
  chat.message(24);
  chat.frame();
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top: top - 60 });
});

test('a wheel while a jump awaits its scroll event leaves even on a slow frame', async () => {
  reduced = true;
  chat.message(24);
  chat.frame();
  chat.now += 100;
  chat.wheel(-60);
  expect(chat.following).toBe(false);
  chat.drag(-24);
  chat.frame();
  // The native scroll catches up before the check.
  chat.drag(-36);
  chat.frame();
  const { writes, top } = chat;
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, writes, top });
});

test('Home and End on the log with a caret left in the dock', () => {
  Object.assign(document, { getSelection: () => ({ anchorNode: chat.dockBox }) });
  chat.key('PageUp');
  away();
  chat.message(28);
  chat.frame();
  expect(chat.key('End', chat.dockBox)).toBe(false);
  expect(chat.key('End', chat.list, true)).toBe(false);
  expect(chat.key('End')).toBe(true);
  expect(chat.smooth).toBe(chat.viewport.scrollHeight);
  chat.drag(chat.gap);
  chat.frame();
  chat.end();
  expect(chat.following).toBe(true);
  springing();
  expect(chat.key('Home')).toBe(true);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top: 0 });
});

test('a key that scrolls up stops the spring, unless nothing scrolls', async () => {
  for (const [key, shift] of [['PageUp'], ['Home'], ['ArrowUp'], [' ', true]] as const) {
    springing();
    const { top } = chat;
    chat.key(key, chat.list, shift);
    expect([key, chat.following]).toEqual([key, false]);
    chat.drag(-100);
    await Bun.sleep(80);
    chat.settle();
    expect([key, chat.read()]).toMatchObject([key, { following: false, top: top - 100 }]);
  }
  springing();
  // For the text in the dock, and down.
  chat.key('ArrowUp', chat.dockBox);
  chat.key('PageDown');
  chat.key(' ');
  expect(chat.following).toBe(true);
  // Nothing scrolls, so the spring goes on.
  chat.key('ArrowUp');
  const { top } = chat;
  await Bun.sleep(80);
  chat.frame();
  chat.frame();
  expect(chat.following).toBe(true);
  expect(chat.top).toBeLessThan(top + 60);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('a reply starting between Page Up and its first scroll cannot cancel the key', () => {
  reduced = true;
  chat.settle();
  const { top, writes } = chat;
  chat.key('PageUp');
  chat.message(28);
  chat.frame();
  expect(chat.read()).toMatchObject({ top, writes });
  chat.drag(-400);
  chat.frame();
  chat.end();
  expect(chat.read()).toMatchObject({ following: false, top: top - 400, writes });
});

test('Page Up on the moving log still moves one visible page if WebKit has not scrolled', async () => {
  springing();
  const { top } = chat;
  chat.key('PageUp');
  chat.end();
  chat.message(24);
  await Bun.sleep(80);
  chat.settle();
  const page = chat.viewport.clientHeight - chat.dock;
  expect(chat.read()).toMatchObject({ following: false, top: top - page });
});

test('a wheel up at rest waits for the scroll', () => {
  chat.settle();
  chat.wheel(-60);
  expect(chat.following).toBe(true);
});

test('output between an idle wheel and its scroll cannot take back the step', () => {
  reduced = true;
  chat.message(24);
  chat.frame();
  chat.frame();
  chat.now += 90;
  const { top } = chat;
  chat.wheel(-60);
  chat.message(48);
  chat.frame();
  chat.drag(-60);
  chat.frame();
  chat.end();
  expect(chat.read()).toMatchObject({ following: false, top: top - 60 });
});

test('an idle wheel with no native scroll lets output catch up', async () => {
  chat.settle();
  chat.wheel(-60);
  chat.message(48);
  chat.frame();
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('a finger moving down stops jumps before the first scroll and leaves momentum alone', () => {
  reduced = true;
  chat.message(28);
  chat.frame();
  chat.touch('touchstart', 100);
  chat.message(56);
  const { top, writes } = chat;
  chat.touch('touchmove', 130);
  chat.end();
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top, writes });
  chat.drag(-67);
  chat.frame();
  chat.message(56);
  chat.drag(-30);
  chat.frame();
  chat.end();
  expect(chat.read()).toMatchObject({ following: false, top: top - 97, writes });
});

test('a swipe can start with a wobble or a pause before scrolling', async () => {
  for (const [x, y] of [[1, 100], [0, 102], [0, 110]] as const) {
    springing();
    chat.touch('touchstart', 100);
    chat.touch('touchmove', y, x);
    if (y < 104) expect(chat.following).toBe(true);
    await Bun.sleep(80);
    chat.frame();
    expect(chat.following).toBe(true);
    chat.touch('touchmove', 130);
    expect(chat.following).toBe(false);
    const { top, writes } = chat;
    chat.message(28);
    chat.frame();
    chat.drag(-60);
    chat.frame();
    chat.end();
    expect(chat.read()).toMatchObject({ following: false, top: top - 60, writes });
  }
});

test('an idle wheel releases held output even after moving partway down', async () => {
  chat.settle();
  chat.wheel(-60);
  chat.message(48);
  chat.frame();
  chat.drag(20);
  chat.frame();
  chat.end();
  expect(chat.gap).toBe(28);
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('End with a caret in the dock leaves the spring following the reply', () => {
  Object.assign(document, { getSelection: () => ({ anchorNode: chat.dockBox }) });
  springing();
  expect(chat.key('End')).toBe(true);
  expect(chat.read()).toMatchObject({ following: true, smooth: undefined, springs: true });
  chat.message(48);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('horizontal, upward, nested and multi-finger gestures leave the spring alone', async () => {
  springing();
  const nested = new Box(() => ({ height: 50, scroll: 100 }));
  nested.style = { overflowY: 'auto', overscrollBehaviorY: 'auto' };
  nested.position = 40;
  for (const [x, y, target, fingers] of [[50, 5], [0, -50], [0, 50, nested], [0, 50, chat.list, 2]] as const) {
    chat.touch('touchstart', 0, 0, target);
    chat.touch('touchmove', y, x, target, fingers);
    expect(chat.following).toBe(true);
  }
  chat.touch('touchstart', 0);
  chat.touch('touchmove', 35);
  expect(chat.following).toBe(false);
  await Bun.sleep(80);
  chat.settle();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('Home and End reach links in the log but leave fields and inner scrollers alone', () => {
  Object.assign(document, { getSelection: () => ({ anchorNode: chat.dockBox }) });
  const link = new Box(() => ({ height: 16 }));
  link.parentElement = chat.list;
  away();
  link.editable = true;
  expect(chat.key('End', link)).toBe(false);
  link.editable = false;
  const nested = new Box(() => ({ height: 50, scroll: 100 }));
  nested.parentElement = chat.list;
  nested.style = { overflowY: 'auto', overscrollBehaviorY: 'auto' };
  link.parentElement = nested;
  expect(chat.key('End', link)).toBe(false);
  nested.position = 50;
  expect(chat.key('Home', link)).toBe(false);
  link.parentElement = chat.list;
  reduced = true;
  expect(chat.key('End', link)).toBe(true);
  expect(chat.following).toBe(true);
  expect(chat.key('Home', link)).toBe(true);
  expect(chat.read()).toMatchObject({ following: false, top: 0 });
});

test('a smaller bottom that the browser moved the chat to is no scroll up', () => {
  // The transcript gets shorter, and text opens a gap before the scroll event.
  chat.change({ text: 900 });
  expect(chat.top).toBe(500);
  chat.change({ text: 1100 });
  chat.frame();
  chat.settle();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
  // Wider and back within a frame.
  chat.change({ width: 600, text: 800 });
  chat.change({ width: 400, text: 1100 });
  chat.frame();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('a scroll up from a smaller bottom leaves', () => {
  chat.change({ text: 900 });
  chat.drag(-3);
  chat.change({ text: 1100 });
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 497 });
});

test('one box that shrinks as the other grows says nothing about a later scroll', () => {
  chat.change({ text: 950, dock: 150 });
  chat.frame();
  chat.frame();
  chat.drag(-35);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 565 });
});

test('a scroll that ends within 10px of the bottom follows, and stays where it is', () => {
  away();
  expect(chat.state.scrolledUp).toBe(true);
  chat.drag(288);
  chat.frame();
  chat.end();
  expect(chat.following).toBe(false);
  chat.drag(7);
  chat.frame();
  expect(chat.following).toBe(false);
  chat.end();
  expect(chat.read()).toMatchObject({ following: true, gap: 5, state: { scrolledUp: false, unread: false } });
  // Another resize then goes to the bottom.
  chat.change({ pane: 480 });
  chat.frame();
  expect(chat.gap).toBe(0);
});

test('output before the end of the scroll to the bottom follows', () => {
  away();
  chat.drag(300);
  chat.frame();
  chat.message(200);
  chat.frame();
  expect(chat.following).toBe(true);
  chat.settle();
  expect(chat.read()).toMatchObject({ gap: 0, state: { scrolledUp: false, unread: false } });
});

test('the button scrolls smoothly, and follows at its end or once output overtakes it', () => {
  away();
  chat.message(50);
  chat.frame();
  expect(chat.state).toEqual({ scrolledUp: true, unread: true });
  chat.scroll.toBottom();
  expect(chat.read()).toMatchObject({ following: false, smooth: 1150, state: { scrolledUp: true, unread: false } });
  chat.drag(200);
  chat.frame();
  chat.message(100);
  chat.frame();
  // Short of the new bottom.
  chat.drag(150);
  chat.frame();
  expect(chat.gap).toBe(100);
  chat.end();
  expect(chat.read()).toMatchObject({ following: true, gap: 0, state: { scrolledUp: false, unread: false } });
});

test('a scroll up cancels a return', () => {
  away();
  chat.scroll.toBottom();
  chat.drag(100);
  chat.frame();
  chat.drag(-20);
  chat.frame();
  chat.end();
  chat.message(50);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 380, state: { scrolledUp: true, unread: true } });
});

test('the button jumps with reduced motion', () => {
  away();
  reduced = true;
  chat.scroll.toBottom();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('a resize finishes a return at once', () => {
  away();
  chat.scroll.toBottom();
  chat.drag(100);
  chat.frame();
  chat.change({ pane: 480 });
  chat.frame();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('away, a taller pane holds the reader at the bottom without following', () => {
  away(50);
  // Their line would need 50px more below it.
  chat.change({ pane: 700 });
  chat.frame();
  chat.end();
  expect(chat.read()).toMatchObject({ following: false, gap: 0 });
  chat.frame();
  chat.message(200);
  chat.frame();
  const { top } = chat;
  chat.settle();
  expect(chat.read()).toMatchObject({ following: false, top, state: { unread: true } });
  // Down again is the reader's.
  chat.drag(200);
  chat.frame();
  chat.end();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
});

test('away, the line returns once a pane shrinks again', () => {
  away(50);
  chat.change({ pane: 700 });
  chat.frame();
  expect(chat.top).toBe(440);
  chat.change({ pane: 540 });
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 550 });
});

test('away, the arrow keeps up with a resize that leaves the position alone', () => {
  chat.change({ text: 418 });
  chat.frame();
  chat.drag(-58);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 0, gap: 18, state: { scrolledUp: false } });
  chat.change({ pane: 340 });
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 0, gap: 218, state: { scrolledUp: true } });
  chat.change({ pane: 700 });
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 0, gap: 0, state: { scrolledUp: false } });
});

test('away, rewrapped text above moves the position with the line', () => {
  away();
  chat.change({ width: 300, text: 1300, above: 200 });
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 500 });
});

test('away, a reply that ends shorter holds the reader', () => {
  away(50);
  chat.change({ text: 900 });
  chat.frame();
  chat.end();
  expect(chat.read()).toMatchObject({ following: false, gap: 0 });
});

test('a commit that shortens the transcript keeps following', () => {
  chat.scroll.beforeCommit();
  chat.change({ header: 10 });
  chat.scroll.afterCommit();
  expect(chat.read()).toMatchObject({ top: 570, gap: 0 });
  // Text before the scroll event.
  chat.message(100);
  chat.frame();
  expect(chat.read()).toMatchObject({ following: true, gap: 100 });
  chat.settle();
  expect(chat.gap).toBe(0);
});

test('WebKit’s clamp between the removed and the new row is undone, and the rest springs', () => {
  chat.scroll.beforeCommit();
  chat.change({ text: 900 });
  chat.message(150);
  expect(chat.top).toBe(500);
  chat.scroll.afterCommit();
  expect(chat.read()).toMatchObject({ following: true, top: 600, gap: 50 });
  chat.frame();
  expect(chat.gap).toBeGreaterThan(40);
  chat.settle();
  expect(chat.gap).toBe(0);
});

test('a scroll up queued before a commit is the reader’s', () => {
  chat.drag(-3);
  chat.scroll.beforeCommit();
  chat.change({ text: 1050 });
  chat.scroll.afterCommit();
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top: 597 });
});

/** Hides the pane as `display: none` does, and shows it again. */
const trip = (meanwhile: () => void = () => {}, pane = chat.pane) => {
  chat.scroll.hide();
  chat.change({ pane: 0 });
  chat.viewport.position = 0;
  chat.viewport.dispatchEvent(new Event('scroll'));
  chat.end();
  chat.frame();
  meanwhile();
  chat.frame();
  chat.change({ pane });
  chat.scroll.restore();
};

test('a hidden chat comes back as it was', () => {
  trip(() => chat.message(100));
  expect(chat.read()).toMatchObject({ following: true, gap: 0, state: { unread: false } });
  away();
  const { top } = chat;
  trip(() => chat.message(100));
  expect(chat.read()).toMatchObject({ following: false, top, state: { unread: true } });
});

test('a hidden chat that comes back taller holds the reader, and their line returns', () => {
  away(150);
  const { top } = chat;
  trip(() => chat.message(20), 790);
  chat.frame();
  chat.end();
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, gap: 0, state: { unread: true } });
  chat.change({ pane: 540 });
  chat.frame();
  chat.frame();
  expect(chat.read()).toMatchObject({ following: false, top, state: { unread: true } });
});

test('hiding finishes a return, also one whose events are still queued', () => {
  away();
  chat.scroll.toBottom();
  chat.drag(100);
  chat.frame();
  trip();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
  away();
  chat.drag(300);
  trip();
  expect(chat.read()).toMatchObject({ following: true, gap: 0 });
  away();
  chat.drag(265);
  const { top } = chat;
  trip();
  expect(chat.read()).toMatchObject({ following: false, top });
});
