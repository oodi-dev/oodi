/** The chat's scroller on a desktop and a phone, in light and dark: leaving a reply amid its text, and coming back. */
import assert from 'node:assert/strict';
import { chromium, type BrowserContextOptions, type BrowserType, type Page } from 'playwright';
import { checkContrast, engines, launchBrowser, poll, settled, step } from './browser-test-utils';
import { openFollowingChat } from './chat-browser-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

const DEVICES = {
  desktop: { viewport: { width: 1300, height: 900 } },
  phone: { viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true },
} satisfies Record<string, BrowserContextOptions>;

async function checkScroller(page: Page, type: BrowserType, device: keyof typeof DEVICES, name: string) {
  const { chat, pane, scroller, newMessages, place, atBottom, identity } = await openFollowingChat(page, url, token!);
  const phone = device === 'phone';
  const check = (what: string, run: () => Promise<void>) => step(`${name}: ${what}`, run);
  const button = chat.getByRole('button', { name: /^(Scroll to bottom|New messages)$/ });
  const press = () => (phone ? button.tap() : button.click());
  const receive = (text: string, type = 'assistant_message') =>
    chat.evaluate(
      async (_, { pane, text, type }) => {
        const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
        const connection = chatConnection(pane);
        const seq = connection.state.view.lastSeq + 1;
        connection.receive({ type: 'events', events: [{ seq, at: Date.now(), type, id: `scroll-${seq}`, text }] });
      },
      { pane, text, type },
    );
  /** Streams a reply until stopped. Its spring never rests for long. */
  const stream = () =>
    chat.evaluateHandle(async (_, pane) => {
      const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
      const connection = chatConnection(pane);
      const id = `stream-${connection.state.view.lastSeq}`;
      let text = '';
      const send = (type: string, text: string) => {
        const seq = connection.state.view.lastSeq + 1;
        connection.receive({ type: 'events', events: [{ seq, at: Date.now(), type, id, text }] });
      };
      const timer = setInterval(() => {
        const more = 'Another line of the reply.\n\n';
        text += more;
        send('assistant_delta', more);
      }, 40);
      return () => {
        clearInterval(timer);
        send('assistant_message', text);
      };
    }, pane);
  /** Where a finger or the pointer scrolls the transcript, not the composer. */
  const middle = async () => {
    const box = (await scroller.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 3 };
  };
  /** One step up by the reader. The browser scrolls, unless it can't in a test. */
  const stepUp = async () => {
    const { x, y } = await middle();
    if (!phone) return page.mouse.wheel(0, -60);
    // Playwright has no swipes, and no input for them in WebKit.
    if (type !== chromium) return scroller.evaluate((el) => void (el.scrollTop -= 60));
    const session = await page.context().newCDPSession(page);
    const touch = (type: string, dy?: number) =>
      session.send('Input.dispatchTouchEvent', {
        type: type as 'touchStart',
        touchPoints: dy === undefined ? [] : [{ x, y: y + dy }],
      });
    await touch('touchStart', 0);
    for (let dy = 15; dy <= 75; dy += 15) await touch('touchMove', dy);
    await touch('touchEnd');
    await session.detach();
  };

  /** Once the reader's own scroll is over. `settled` can't tell while a reply comes in. */
  const atRest = () =>
    scroller.evaluate(async (el) => {
      for (let still = 0, top = -1; still < 10; still = el.scrollTop === top ? still + 1 : 0) {
        top = el.scrollTop;
        // absence: no more movement.
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 10)));
      }
    });

  await check('one step up amid a reply leaves it', async () => {
    const { x, y } = await middle();
    if (!phone) await page.mouse.move(x, y);
    for (let attempt = 0; attempt < 4; attempt++) {
      await atBottom(`before step ${attempt}`);
      const stop = await stream();
      // The spring's gap when the step comes, and where the chat was.
      const spring = await scroller.evaluateHandle((el) => {
        const seen = { gap: 0, top: 0 };
        const note = () =>
          Object.assign(seen, { top: el.scrollTop, gap: el.scrollHeight - el.clientHeight - el.scrollTop });
        for (const type of ['wheel', 'touchmove']) el.addEventListener(type, note, { capture: true, once: true });
        return seen;
      });
      await poll(async () => (await place()).gap > 5, { message: 'the spring' });
      await stepUp();
      await poll(async () => !(await place()).follow, { message: `step ${attempt} up` });
      const at = await spring.jsonValue();
      // The browser may take several frames, and a flick goes on.
      if (at.top) await poll(async () => (await place()).top <= at.top - 30, { message: `where step ${attempt} went` });
      await atRest();
      const away = await place();
      const details = JSON.stringify({ at, away });
      if (at.top) assert(at.gap > 0 && away.top >= at.top - (phone ? 300 : 100), details);
      // The reply goes on without the reader.
      await poll(async () => (await place()).gap > away.gap + 200, { message: 'more of the reply' });
      const later = await place();
      assert(!later.follow && later.top === away.top, JSON.stringify({ away, later }));
      await stop.evaluate((stop) => stop());
      await settled(page);
      assert.equal((await place()).top, away.top);
      await press();
    }
    await atBottom('after the button');
  });

  await check('the button says when a message arrives, and goes at the bottom', async () => {
    await scroller.evaluate((el) => void (el.scrollTop -= 400));
    const arrow = chat.getByRole('button', { name: 'Scroll to bottom', exact: true });
    await arrow.waitFor();
    await arrow.focus();
    const focused = await page.evaluateHandle(() => document.activeElement);
    await receive('A message.');
    await newMessages.waitFor();
    assert(await newMessages.evaluate((el, focused) => el === focused && el === document.activeElement, focused));
    await checkContrast(scroller.locator('> :last-child > :first-child'), `${name}: New messages`);
    const box = (await newMessages.boundingBox())!;
    const { left, right, dock } = await scroller.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect();
      const composer = el.lastElementChild!.lastElementChild!.getBoundingClientRect();
      return { left, right, dock: composer.top };
    });
    assert(Math.abs(box.x + box.width / 2 - (left + right) / 2) <= 1 && box.y + box.height <= dock, 'centered above');
    // Back by hand.
    await scroller.evaluate((el) => void (el.scrollTop = el.scrollHeight));
    await newMessages.waitFor({ state: 'hidden' });
    await atBottom('by hand');
    await scroller.evaluate((el) => void (el.scrollTop -= 400));
    await arrow.waitFor();
    await receive('Another message.');
    await newMessages.waitFor();
    await press();
    await button.waitFor({ state: 'hidden' });
    await atBottom('after New messages');
  });

  if (!phone)
    await check('the keyboard scrolls the list, and comes back', async () => {
      await chat.getByRole('log').focus();
      await page.keyboard.press('PageUp');
      await poll(async () => !(await place()).follow, { message: 'PageUp' });
      await atRest();
      const { top } = await place();
      await receive('While reading.');
      await settled(page);
      assert.equal((await place()).top, top);
      await page.keyboard.press('End');
      await atBottom('after End');
    });

  await check('a reply with a new height springs', async () => {
    const height = await chat.evaluate((el) => el.style.height);
    const { before, tops, gaps } = await chat.evaluate(
      async (root, { pane, text }) => {
        const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
        const connection = chatConnection(pane);
        const el = root.querySelector('[data-chat-scroller]')!;
        const before = el.scrollTop;
        root.style.height = `${root.offsetHeight - 60}px`;
        const seq = connection.state.view.lastSeq + 1;
        const event = { seq, at: Date.now(), type: 'assistant_message', id: `scroll-${seq}`, text };
        connection.receive({ type: 'events', events: [event] });
        const tops: number[] = [];
        const gaps: number[] = [];
        for (let i = 0; i < 30; i++) {
          // After the paint.
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
          tops.push(el.scrollTop);
          gaps.push(el.scrollHeight - el.clientHeight - el.scrollTop);
        }
        return { before, tops, gaps };
      },
      { pane, text: Array.from({ length: 40 }, (_, i) => `Line ${i} of a tall reply.`).join('\n\n') },
    );
    const details = JSON.stringify({ before, tops, gaps });
    assert(
      tops.every((top, i) => top >= (i ? tops[i - 1] : before)),
      details,
    );
    // The first frame that shows it has the resize corrected, and the reply still to come.
    const first = tops.findIndex((_, i) => gaps[i] > 1);
    assert(first >= 0 && gaps[first] > 500 && tops[first] >= before + 55, details);
    await atBottom('after the reply');
    await chat.evaluate((el, height) => (el.style.height = height), height);
    await atBottom('at the old height');
  });

  if (phone)
    await check('an on-screen keyboard keeps the last line, or the reader’s, in view', async () => {
      const { width, height } = page.viewportSize()!;
      const resize = async (height: number) => {
        await page.setViewportSize({ width, height });
        await settled(page);
      };
      await resize(height - 300);
      await atBottom('over the keyboard');
      await resize(height);
      await atBottom('without the keyboard');
      await scroller.evaluate((el) => void (el.scrollTop -= 400));
      await button.waitFor();
      const { top } = await place();
      await resize(height - 300);
      assert(Math.abs((await place()).top - top) <= 1 && !(await place()).follow);
      await resize(height);
      assert(Math.abs((await place()).top - top) <= 1 && !(await place()).follow);
      await press();
      await atBottom('at the end');
    });

  assert(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth), 'nothing scrolls sideways');
  await identity();
}

for (const type of engines) {
  const browser = await launchBrowser(type);
  try {
    // Each in a chat of its own.
    for (const device of ['desktop', 'phone'] as const)
      for (const colorScheme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ ...DEVICES[device], colorScheme });
        await checkScroller(page, type, device, `${type.name()} ${device} ${colorScheme}`);
        await page.close();
      }
  } finally {
    await browser.close();
  }
}
