/** The chat's scroller on a desktop and a phone, in light and dark: leaving a reply amid its text, and coming back. */
import assert from 'node:assert/strict';
import { chromium, type BrowserType, type Locator, type Page } from 'playwright';
import {
  checkContrast,
  engines,
  hasFocus,
  launchBrowser,
  poll,
  schemes,
  settled,
  step,
  tabKey,
  testDevices,
} from './browser-test-utils';
import { openFollowingChat, scrollDetails } from './chat-browser-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

async function checkScroller(page: Page, type: BrowserType, phone: boolean, name: string) {
  const { chat, pane, scroller, input, newMessages, place, atBottom, identity } = await openFollowingChat(
    page,
    url,
    token!,
  );
  const check = (what: string, run: () => Promise<void>) =>
    step(`${name}: ${what}`, run).catch(async (error) => {
      const details = await scroller.evaluate(scrollDetails, undefined, { timeout: 1000 }).catch(() => 'no scroller');
      if (error instanceof Error) error.message += `\nChat: ${JSON.stringify(details)}`;
      throw error;
    });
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
  const options = [
    { id: 'allow', label: 'Allow once', kind: 'allow_once' },
    { id: 'deny', label: 'Deny', kind: 'reject_once' },
  ];
  const send = (event: object) =>
    chat.evaluate(
      async (_, { pane, event }) => {
        const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
        const connection = chatConnection(pane);
        connection.receive({
          type: 'events',
          events: [{ seq: connection.state.view.lastSeq + 1, at: Date.now(), ...event }],
        });
      },
      { pane, event },
    );
  /** Streams a reply until stopped. Its spring never rests for long. */
  const stream = (every = 40) =>
    chat.evaluateHandle(
      async (_, { pane, every }) => {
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
        }, every);
        return () => {
          clearInterval(timer);
          send('assistant_message', text);
        };
      },
      { pane, every },
    );
  /** Where a finger or the pointer scrolls the transcript, not the composer. */
  const middle = async () => {
    const box = (await scroller.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 3 };
  };
  /** One step up by the reader. The browser scrolls, unless it can't in a test. */
  const stepUp = async (flick: boolean) => {
    const { x, y } = await middle();
    if (!phone) return page.mouse.wheel(0, -60);
    // Playwright has no swipes, and no input for them in WebKit.
    if (type !== chromium) return scroller.evaluate((el) => void (el.scrollTop -= 60));
    const session = await page.context().newCDPSession(page);
    // Give the finger a steady speed. Uneven CDP round trips can make Chromium fling in reverse.
    const interval = flick ? 20 : 50;
    const start = Date.now() - 6 * interval;
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', step: number) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        timestamp: (start + step * interval) / 1000,
        touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + 15 * step }],
      });
    await touch('touchStart', 0);
    for (let step = 1; step <= 5; step++) await touch('touchMove', step);
    await touch('touchEnd', 6);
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

  const leaves = async (jumps = false) => {
    const { x, y } = await middle();
    if (!phone) await page.mouse.move(x, y);
    for (let attempt = 0; attempt < 4; attempt++) {
      await atBottom(`before step ${attempt}`);
      // Jumps in every frame would undo most steps in WebKit.
      const stop = await stream(jumps ? 16 : undefined);
      // WebKit can scroll before delivering a passive wheel event. Keep the highest position while following.
      const input = !phone ? 'wheel' : type === chromium ? 'touchmove' : null;
      const probe = await scroller.evaluateHandle((el, input) => {
        if (!input) return null;
        const seen = { top: el.scrollTop, eventTop: -1, gap: 0 };
        const observer = new ResizeObserver(() => {
          if (el.hasAttribute('data-chat-following')) seen.top = Math.max(seen.top, el.scrollTop);
        });
        observer.observe(el.firstElementChild!);
        const note = () => {
          observer.disconnect();
          seen.eventTop = el.scrollTop;
          seen.top = Math.max(seen.top, seen.eventTop);
          seen.gap = el.scrollHeight - el.clientHeight - seen.top;
        };
        el.addEventListener(input, note, { capture: true, passive: true, once: true });
        return seen;
      }, input);
      if (jumps)
        await page.waitForTimeout(200 + 10 * attempt); // absence: nothing says when it is between two jumps.
      else await poll(async () => (await place()).gap > 5, { message: 'the spring' });
      await stepUp(attempt % 2 === 1);
      await poll(async () => !(await place()).follow, { message: `step ${attempt} up` });
      const at = await probe.jsonValue();
      await probe.dispose();
      // The browser may take several frames, and a flick goes on.
      if (at) {
        assert(at.eventTop >= 0, `missing ${input} at step ${attempt}`);
        await poll(async () => (await place()).top <= at.top - 30, {
          message: `where step ${attempt} went from ${JSON.stringify(at)}`,
        });
      }
      await atRest();
      const away = await place();
      const details = JSON.stringify({ at, away });
      if (at) assert((jumps || at.gap > 0) && away.top >= at.top - (phone ? 300 : 100), details);
      // The reply goes on without the reader.
      await poll(async () => (await place()).gap > away.gap + 200, { message: 'more of the reply' });
      const later = await place();
      assert(!later.follow && later.top === away.top, JSON.stringify({ away, later }));
      await stop.evaluate((stop) => stop());
      await settled(page);
      const final = await scroller.evaluate(scrollDetails);
      assert.equal(final.top, away.top, JSON.stringify({ at, away, final }));
      await press();
    }
    await atBottom('after the button');
  };
  await check('one step up amid a reply leaves it', () => leaves());
  await check('and with reduced motion, amid its jumps', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await leaves(true);
    await page.emulateMedia({ reducedMotion: null });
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
    // Playwright counts the button as visible even at the start of its wrapper's fade.
    await poll(() => newMessages.evaluate((el) => getComputedStyle(el.parentElement!).opacity === '1'), {
      message: 'New messages becomes opaque',
    });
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

  await check('a message right after a scroll up is new', async () => {
    const gap = await chat.evaluate(async (root, pane) => {
      const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
      const connection = chatConnection(pane);
      const el = root.querySelector('[data-chat-scroller]')!;
      const seq = connection.state.view.lastSeq + 1;
      const event = { seq, at: Date.now(), type: 'assistant_message', id: `scroll-${seq}`, text: 'Right after.' };
      el.scrollTop -= 30;
      // React commits a click's updates in a microtask, before the scroll event.
      const button = document.createElement('button');
      button.onclick = () => connection.receive({ type: 'events', events: [event] });
      button.click();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      return el.scrollHeight - el.clientHeight - el.scrollTop;
    }, pane);
    assert(gap > 30 && gap < 100, `${gap}px`);
    await newMessages.waitFor();
    assert(!(await place()).follow);
    await press();
    await atBottom('after the new message');
  });

  if (!phone)
    await check('a request keeps the wheel to itself, whether or not it scrolls', async () => {
      const text = chat.locator('[data-request-text]');
      const long = 'A longer reason.\n'.repeat(60);
      // WebKit passes the wheel on from one that fits, despite its `contain`.
      for (const detail of type === chromium ? ['Short.', long] : [long]) {
        await send({ type: 'permission', request_id: 'wheel', title: 'Run it', detail, tool_call_id: null, options });
        await text.waitFor();
        await atBottom('above the request');
        const fits = await text.evaluate((el) => el.scrollHeight <= el.clientHeight);
        assert.equal(fits, detail !== long);
        await text.hover();
        const stop = await stream();
        for (let i = 0; i < 4; i++) {
          await poll(async () => (await place()).gap > 5, { message: 'the spring' });
          await page.mouse.wheel(0, -60);
          // absence: the chat doesn't leave, nor makes the step later.
          await page.waitForTimeout(150);
          assert((await place()).follow, `follows after wheel ${i}, ${fits ? 'short' : 'long'}`);
        }
        await stop.evaluate((stop) => stop());
        await send({ type: 'request_done', request_id: 'wheel', outcome: null });
        await text.waitFor({ state: 'detached' });
        await atBottom('without the request');
      }
    });

  if (!phone)
    await check('the keyboard scrolls the list, and comes back', async () => {
      // Keep the caret in Message in WebKit. Focus alone can scroll the transcript.
      const log = chat.getByRole('log');
      const focusLog = () => log.evaluate((el) => el.focus({ preventScroll: true }));
      await input.focus();
      await focusLog();
      assert(await hasFocus(log));
      const before = await place();
      assert(before.follow && before.gap < 1, `before PageUp: ${JSON.stringify(before)}`);
      await page.keyboard.press('PageUp');
      await poll(async () => !(await place()).follow, { message: 'PageUp' });
      await atRest();
      const { top } = await place();
      assert(top < before.top - 200, `PageUp from ${before.top} to ${top}`);
      await receive('While reading.');
      await settled(page);
      assert.equal((await place()).top, top);
      await page.keyboard.press('End');
      await atBottom('after End');
      for (const key of ['PageUp', 'Home']) {
        // WebKit takes the focus away with a click on a button.
        await focusLog();
        const stop = await stream();
        await poll(async () => (await place()).gap > 5, { message: 'the spring' });
        const { top } = await place();
        await page.keyboard.press(key, { delay: 80 });
        await poll(async () => (await place()).top < top - 200, { message: `${key} amid a reply` });
        await atRest();
        assert(!(await place()).follow, key);
        await stop.evaluate((stop) => stop());
        await settled(page);
        await press();
        await atBottom(`after ${key}`);
      }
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

  if (phone)
    await check('turned on its side and back, it keeps following or the reader’s line', async () => {
      const { width, height } = page.viewportSize()!;
      const turn = async (sideways: boolean) => {
        await page.setViewportSize(sideways ? { width: height, height: width } : { width, height });
        await settled(page);
      };
      await turn(true);
      await atBottom('sideways');
      await turn(false);
      await atBottom('upright');
      await scroller.evaluate((el) => void (el.scrollTop -= 400));
      await button.waitFor();
      const { top } = await place();
      await turn(true);
      assert(!(await place()).follow);
      await turn(false);
      const back = await place();
      assert(Math.abs(back.top - top) <= 1 && !back.follow, JSON.stringify({ top, back }));
      await press();
      await atBottom('after turning');
    });

  if (phone)
    await check('Done on the keyboard leaves the focus at the dock', async () => {
      const focus = () =>
        input.evaluate((el) => {
          const focused = document.activeElement!;
          const { outlineStyle } = getComputedStyle(focused);
          return { role: focused.getAttribute('role'), message: focused.contains(el), outlineStyle };
        });
      const dock = { role: 'group', message: true, outlineStyle: 'none' };
      await input.tap();
      const before = await place();
      // What Done does.
      await input.evaluate((el) => (el as HTMLElement).blur());
      assert.deepEqual(await focus(), dock);
      assert.deepEqual(await place(), before);
      await page.keyboard.press(tabKey(page));
      assert(await hasFocus(page.getByRole('button', { name: /^Back to / })), 'Tab reaches Back first');
      await page.keyboard.press(tabKey(page));
      assert(await hasFocus(chat.getByRole('button', { name: 'Go to', exact: true })), 'Tab reaches Go to next');
      await page.keyboard.press(tabKey(page));
      assert(await hasFocus(input), 'Tab goes on to Message');
      assert.equal(await chat.getByRole('group').and(chat.locator('[tabindex="-1"]')).count(), 0);
      // Focus that goes somewhere stays there.
      await chat.getByRole('log').evaluate((el) => el.focus({ preventScroll: true }));
      assert(await hasFocus(chat.getByRole('log')));
      // Answering takes the field away, and doesn't open the keyboard for Message.
      await send({
        type: 'permission',
        request_id: 'focus',
        title: 'Run it',
        detail: null,
        tool_call_id: null,
        options,
      });
      const reason = chat.locator('[data-chat-request]').getByRole('textbox');
      await reason.tap();
      await send({ type: 'request_done', request_id: 'focus', outcome: null });
      await reason.waitFor({ state: 'detached' });
      await settled(page);
      assert(!(await hasFocus(input)));
      await atBottom('without the request');
    });

  await check('tool calls keep focus and open details as a group grows', async () => {
    const log = chat.getByRole('log');
    assert.equal(await log.getAttribute('aria-live'), 'polite');
    await log.getByRole('article', { name: 'Message from user' }).first().waitFor();
    const tools = log.getByRole('article', { name: 'Message from assistant' }).last();
    const call = {
      type: 'tool_call',
      kind: 'execute',
      id: 'one',
      title: 'Build',
      input: { command: 'just build' },
      locations: [],
      edits: [],
    };
    await send(call);
    const build = tools.getByRole('button', { name: 'Running Build just build' });
    await build.waitFor();
    assert.equal(await tools.getByRole('button').count(), 1);
    await build.press('Enter');
    await tools.getByRole('group', { name: 'Code' }).waitFor();
    await send({ ...call, id: 'two', title: 'Test', input: { command: 'just test' } });
    const group = tools.getByRole('button', { name: '2 tool calls', expanded: true });
    await group.waitFor();
    assert(await hasFocus(build));
    // Read all three boxes in the same frame while the transcript follows.
    const geometry = async (button: Locator, title = 'Test') => {
      const { row, mark, label, hidden } = await button.getByText(title, { exact: true }).evaluate((text) => {
        const button = text.closest('button')!;
        const icon = button.querySelector('[data-status], [data-spinner]')!;
        if (icon.hasAttribute('data-status')) {
          if (icon.getAnimations({ subtree: true }).length || !icon.querySelector('[data-level="lit"]'))
            throw new Error(icon.outerHTML);
        }
        return {
          row: button.getBoundingClientRect().toJSON(),
          mark: icon.getBoundingClientRect().toJSON(),
          label: text.getBoundingClientRect().toJSON(),
          hidden: icon.getAttribute('aria-hidden'),
        };
      });
      assert.equal(hidden, 'true');
      assert.deepEqual([mark.width, mark.height], [14, 14]);
      assert(Math.abs(mark.y + 7 - row.y - row.height / 2) < 1);
      return [row.width, row.height, mark.x - row.x, label.x - row.x, label.width];
    };
    const running = tools.getByRole('button', { name: 'Running Test just test', exact: true });
    await atBottom('after the second call');
    const original = await geometry(running);
    const building = await geometry(build, 'Build');
    assert.equal(await tools.locator('[data-spinner]:visible').count(), 2);
    assert.equal(await tools.getByRole('progressbar').count(), 0);
    const update = { type: 'tool_update', id: 'two', status: 'pending', title: null, output: null, edits: [] };
    await send({ type: 'permission', request_id: 'check', title: 'Run the tests?', detail: null, tool_call_id: 'two', options });
    const permission = chat.getByRole('region', { name: 'Permission', exact: true });
    await permission.locator('[data-state-shape="attention"][aria-hidden="true"]').waitFor();
    const test = tools.getByRole('button', { name: 'Pending Test just test', exact: true });
    await test.locator('[data-status="pending"]').waitFor();
    assert.deepEqual(await geometry(test), original);
    assert.equal(await tools.locator('[data-state-shape]').count(), 0);
    await send(update);
    await send({ type: 'request_done', request_id: 'check', outcome: 'Allowed' });
    await permission.waitFor({ state: 'detached' });
    await test.locator('[data-status="pending"]').waitFor();
    assert.equal(await tools.locator('[data-spinner]:visible').count(), 1);
    if (phone) {
      for (const button of [build, test, group]) assert((await button.boundingBox())!.height >= 44);
      await group.tap();
    } else await group.press('Space');
    const summary = tools.getByRole('button', { name: 'Pending Test just test 2', exact: true, expanded: false });
    await summary.locator('[data-status="pending"]').waitFor();
    assert.equal(await tools.getByRole('button').count(), 1);
    assert.equal(await summary.locator('[data-spinner]').count(), 0);
    const folded = await geometry(summary);
    assert.equal(await tools.locator('[data-spinner]:visible').count(), 0);
    await send({ ...update, status: 'running' });
    const active = tools.getByRole('button', { name: 'Running Test just test 2', exact: true });
    assert.deepEqual(await geometry(active), folded);
    assert.equal(await tools.locator('[data-spinner]:visible').count(), 1);
    await send({ ...update, status: 'failed', output: 'No tests' });
    const failed = tools.getByRole('button', { name: 'Error: No tests Test just test 2', exact: true });
    assert.deepEqual(await geometry(failed), folded);
    await failed.press('Enter');
    assert.deepEqual(await geometry(tools.getByRole('button', { name: 'Error: No tests Test just test', exact: true })), original);
    await send({ ...update, id: 'one', status: 'completed' });
    const completed = tools.getByRole('button', { name: 'Complete Build just build', exact: true });
    assert.deepEqual(await geometry(completed, 'Build'), building);
    assert.equal(await tools.locator('[data-spinner]').count(), 0);
    await tools.getByRole('group', { name: 'Code' }).waitFor();
    assert(await hasFocus(group));
    await checkContrast(tools, name);
  });

  await check('streamed code wraps, folds and keeps focus', async () => {
    const reply = chat.getByRole('article', { name: 'Message from assistant' }).last();
    const text = ['```rust', ...Array(10).fill('let value = 2;'), '// ' + 'word'.repeat(180)].join('\n');
    await send({ type: 'assistant_delta', id: 'fence', text });
    const toggle = reply.getByRole('button', { name: 'rust', exact: true });
    const code = reply.getByRole('group', { name: 'rust' });
    await code.waitFor();
    await atBottom('after the code');
    assert(await code.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await toggle.press('Space');
    await code.waitFor({ state: 'hidden' });
    await send({ type: 'assistant_message', id: 'fence', text: text + '\n```\n\nDone.' });
    await reply.getByText('Done.').waitFor();
    assert(await hasFocus(toggle));
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.press('Enter');
    await code.waitFor();
    const copy = reply.getByRole('button', { name: 'Copy code', exact: true });
    if (phone) {
      assert((await toggle.boundingBox())!.height >= 44);
      assert((await copy.boundingBox())!.width >= 44);
    }
    await checkContrast(reply, name);
  });

  await check('a wide table scrolls within the message and list blocks have space', async () => {
    await receive(
      [
        '| Component | Before | After | Improvement |',
        '| --- | --- | --- | --- |',
        '| SessionManager | 1,024 ms | 512 ms | 50% |',
        '',
        '1. Step:',
        '   ```sh',
        '   just check',
        '   ```',
        '   Then test.',
      ].join('\n'),
    );
    const reply = chat.getByRole('article', { name: 'Message from assistant' }).last();
    const table = reply.getByRole('group', { name: 'Table' });
    await table.getByRole('cell', { name: 'SessionManager' }).waitFor();
    if (phone) {
      await table.and(page.locator('[tabindex="0"]')).waitFor();
      assert(
        await table.evaluate((el) => {
          el.scrollLeft = el.scrollWidth;
          return el.scrollLeft > 0;
        }),
      );
    }
    const gaps = await reply.getByRole('listitem').evaluate((item) => {
      const [before, code, after] = Array.from(item.children, (child) => child.getBoundingClientRect());
      return [code.top - before.bottom, after.top - code.bottom];
    });
    assert(
      gaps.every((gap) => gap >= 4),
      JSON.stringify(gaps),
    );
  });

  assert(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth), 'nothing scrolls sideways');
  await identity();
}

for (const type of engines) {
  const browser = await launchBrowser(type);
  try {
    // Each in a chat of its own.
    for (const device of testDevices)
      for (const colorScheme of schemes) {
        const page = await browser.newPage({ ...device.options, colorScheme });
        await checkScroller(page, type, device.phone, `${type.name()} ${device.name} ${colorScheme}`);
        await page.close();
      }
  } finally {
    await browser.close();
  }
}
