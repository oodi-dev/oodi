/** Chat keeps a reader’s place, or keeps following, across switches to another session and back. */
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import type { SessionSnapshot } from './src/generated/protocol';
import { command, engines, launchBrowser, poll, settled, step, testDevices } from './browser-test-utils';
import { openFollowingChat } from './chat-browser-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

type SessionTrial = { reduced: boolean; scenario: 'smooth' | 'wheel' | 'quiet' | 'output' };

async function checkSessionTrips(
  chat: Locator,
  pane: string,
  name: string,
  { reduced, scenario }: SessionTrial,
  showChat: (shown: boolean) => Promise<void>,
  atBottom: (when: string) => Promise<unknown>,
  wheel: (by: number) => Promise<void>,
  identity: () => Promise<void>,
  phone: boolean,
) {
  const page = chat.page();
  const scroller = chat.locator('[data-chat-scroller]');
  const original = await scroller.elementHandle();
  const samePane = await page.evaluateHandle(async (pane) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
    const term = useStore.getState().terminals.get(pane);
    const connection = chatConnection(pane);
    return () =>
      !!term &&
      term === useStore.getState().terminals.get(pane) &&
      connection === chatConnection(pane) &&
      connection.state.connected;
  }, pane);
  const unread = chat.getByRole('button', { name: 'New messages', exact: true });
  const destination = [name, reduced ? 'reduced' : 'normal', scenario].join('-');
  await command(page, { type: 'create_session', name: destination });
  await settled(page);
  const { home, other } = await page.evaluate(async (destination) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const sessions: SessionSnapshot[] = useStore.getState().allSessions;
    const session = (name: string) => {
      const s = sessions.find((s) => s.name === name)!;
      const win = s.windows[s.active_window];
      return {
        name,
        id: s.id,
        route: '/s/' + encodeURIComponent(name) + '/w/' + encodeURIComponent(win.name),
        pane: win.panes[win.active_pane].id,
      };
    };
    return { home: session(decodeURIComponent(location.pathname.split('/')[2])), other: session(destination) };
  }, destination);
  assert.equal(home.pane, pane);
  const visit = async (target: typeof home) => {
    if (phone) {
      await page.evaluate(async (route) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn(route);
      }, target.route);
      return arrived(target);
    }
    await page.getByRole('button', { name: 'Go to', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    await dialog.getByRole('combobox').fill('s ' + target.name);
    await dialog.locator(`[data-go-to-row="session:${target.id}"]`).click();
    await dialog.waitFor({ state: 'hidden' });
    await arrived(target);
  };
  const arrived = async (target: typeof home) => {
    await settled(page);
    assert.equal(new URL(page.url()).pathname, target.route);
    await page.locator(`[data-pane-id="${target.pane}"] [data-pane-terminal]`).waitFor({ state: 'attached' });
    if (target === other) {
      assert.equal(await scroller.evaluate((el) => el.clientHeight), 0);
    } else {
      await scroller.waitFor();
      assert(await scroller.evaluate((el, original) => el === original, original));
      assert(await samePane.evaluate((check) => check()), 'same live terminal and chat connection');
      await identity();
    }
  };

  let seq = 0;
  const reply = async (count = 1) => {
    const texts = Array.from({ length: count }, () => 'Session reply ' + ++seq);
    await chat.evaluate(
      async (_, { pane, texts }) => {
        const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
        const connection = chatConnection(pane);
        const seq = connection.state.view.lastSeq + 1;
        connection.receive({
          type: 'events',
          events: texts.map((text, i) => ({ seq: seq + i, at: Date.now(), type: 'assistant_message', id: text, text })),
        });
      },
      { pane, texts },
    );
    await chat.getByText(texts.at(-1)!, { exact: true }).waitFor({ state: 'attached' });
    await settled(page);
  };

  const output = scenario === 'output';
  // The fixture is one assistant row, before the replies. Measure the first fully visible line of text.
  const reading = () =>
    scroller.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const dock = el.lastElementChild!.getBoundingClientRect().top;
      const walker = document.createTreeWalker(el.querySelector('[role=log]')!, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walker.nextNode()) {
        const line = walker.currentNode.textContent!;
        if (!/^(Line \d+ of a long reply\.|Session reply \d+)$/.test(line)) continue;
        range.selectNodeContents(walker.currentNode);
        const rect = range.getBoundingClientRect();
        if (rect.width && rect.top >= top && rect.bottom <= dock)
          return {
            line,
            offset: rect.top - top,
            top: el.scrollTop,
            follow: el.hasAttribute('data-chat-following'),
          };
      }
      throw new Error('no visible fixture line');
    });

  const scrollAndReturn = async (top: number) => {
    await wheel(-35);
    await poll(async () => (await reading()).top < top, { message: 'scroll up after return' });
    await settled(page);
    const moved = await reading();
    assert(!moved.follow && moved.top < top);
    await reply();
    assert.deepEqual(await reading(), moved);
    await unread.waitFor();
    await unread.click();
    await atBottom('after New messages');
    await reply();
    await atBottom('following later text');
    assert(!(await unread.isVisible()));
  };

  if (scenario === 'smooth' || scenario === 'wheel') {
    const smooth = scenario === 'smooth';
    // Engines can send both events in the same frame. Hold only the pending native events.
    const holdUntilHidden = async (...events: string[]) => {
      const release = await scroller.evaluateHandle((el, events) => {
        const hold = (event: Event) => {
          if (event.target === el && event.isTrusted) event.stopImmediatePropagation();
        };
        for (const event of events) el.addEventListener(event, hold, true);
        return () => {
          for (const event of events) el.removeEventListener(event, hold, true);
        };
      }, events);
      return async () => {
        await scroller.waitFor({ state: 'hidden' });
        await arrived(other);
        await release.evaluate((stop) => stop());
        await release.dispose();
      };
    };
    await step(destination + ' leave before scrollend', async () => {
      if (smooth) await command(page, { type: 'update_config', update: { animations: true } });
      let gap = 0;
      for (let attempt = 1; ; attempt++) {
        await settled(page);
        await atBottom('before scrolling away');
        await scroller.evaluate((el) => (el.scrollTop -= 550));
        await poll(() => scroller.evaluate((el) => !el.hasAttribute('data-chat-following')), {
          message: 'scrolled away before returning',
        });
        await reply();
        await unread.waitFor();
        // Go to would let the scroll finish. Navigate on the first smooth step or the wheel's last step.
        const hidden = await holdUntilHidden('scrollend');
        const departure = await scroller.evaluateHandle(
          async (el, { smooth, route }) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const start = el.scrollTop;
            let gap = -1;
            const leave = () => {
              const distance = el.scrollHeight - el.clientHeight - el.scrollTop;
              if (el.scrollTop <= start || (!smooth && distance >= 1)) return;
              gap = distance;
              el.removeEventListener('scroll', leave);
              useStore.getState().navigateFn(route);
            };
            el.addEventListener('scroll', leave);
            return () => gap;
          },
          { smooth, route: other.route },
        );
        if (smooth) await unread.click();
        else await wheel(700);
        await hidden();
        gap = await departure.evaluate((read) => read());
        await departure.dispose();
        console.log('  departure gap ' + gap);
        if (!smooth || gap > 10 || attempt === 5) break;
        // A busy machine can paint a smooth scroll only once it has ended. Then scroll away and leave again.
        await visit(home);
        await atBottom('after a scroll that ended before leaving');
      }
      assert(smooth ? gap > 10 : gap === 0);
      if (smooth) await command(page, { type: 'update_config', update: { animations: false } });
      await reply();
      await visit(home);
      await atBottom('after interrupted return');
      await reply();
      await atBottom('following after interrupted return');
      assert(!(await unread.isVisible()));
      await scrollAndReturn(await scroller.evaluate((el) => el.scrollTop));
    });
    if (smooth) return;
    return step(destination + ' leave before scroll', async () => {
      await scroller.evaluate((el) => (el.scrollTop -= 300));
      await poll(async () => !(await reading()).follow, { message: 'reading before queued scroll' });
      // Stop short first, then finish the return. Hide before either native event reaches the listeners.
      for (const gap of [35, 0]) {
        const hidden = await holdUntilHidden('scroll', 'scrollend');
        const top = await scroller.evaluate(
          async (el, { gap, route }) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            el.scrollTop = el.scrollHeight - el.clientHeight - gap;
            const top = el.scrollTop;
            useStore.getState().navigateFn(route);
            return top;
          },
          { gap, route: other.route },
        );
        await hidden();
        await reply();
        await visit(home);
        if (gap) {
          const back = await reading();
          assert(!back.follow && back.top === top);
          await unread.waitFor();
        } else {
          await atBottom('after queued return');
          await reply();
          await atBottom('following after queued return');
          assert(!(await unread.isVisible()));
        }
      }
    });
  }

  for (const trip of ['first', 'warm', 'repeat']) {
    await step(destination + ' ' + trip, async () => {
      await atBottom('before leaving');
      await scroller.evaluate((el) => (el.scrollTop -= 550));
      await poll(async () => !(await reading()).follow, { message: 'reading older messages' });
      const before = await reading();
      assert(before.top > 0 && before.line.startsWith('Line '), JSON.stringify(before));
      await showChat(false);
      assert(await scroller.evaluate((el) => el.clientHeight > 0));
      await showChat(true);
      assert.deepEqual(await reading(), before);
      const observed = await scroller.evaluateHandle((el) => {
        const tops: number[] = [];
        const record = (event: Event) => {
          if (event.target === el && el.clientHeight) tops.push(el.scrollTop);
        };
        el.addEventListener('scroll', record, { capture: true });
        return () => {
          el.removeEventListener('scroll', record, { capture: true });
          return tops;
        };
      });
      await visit(other);
      if (output) await reply();
      // An event queued before hiding can arrive after the pane has lost layout.
      if (trip === 'repeat')
        await scroller.evaluate((el) => {
          el.dispatchEvent(new Event('scroll'));
          el.dispatchEvent(new Event('scrollend'));
        });
      await visit(home);
      const back = await reading();
      const tops = await observed.evaluate((stop) => stop());
      await observed.dispose();
      console.log('  ' + JSON.stringify({ before, back, tops }));
      assert(tops.every((top) => top === before.top));
      assert.deepEqual(back, before);
      assert.equal(await unread.isVisible(), output);
      await reply();
      await unread.waitFor();
      assert.deepEqual(await reading(), before);

      await scrollAndReturn(before.top);
    });
  }
  // A window dragged taller, or a phone whose keyboard closed, with the chat in the background.
  await step(destination + ' taller on return', async () => {
    const size = page.viewportSize()!;
    const small = { ...size, height: size.height - 250 };
    await page.setViewportSize(small);
    await atBottom('in the smaller window');
    await scroller.evaluate((el) => (el.scrollTop -= 100));
    const spot = () =>
      scroller.evaluate((el) => ({
        top: el.scrollTop,
        gap: el.scrollHeight - el.clientHeight - el.scrollTop,
        follow: el.hasAttribute('data-chat-following'),
      }));
    await poll(async () => !(await spot()).follow, { message: 'reading near the bottom' });
    if (output) {
      await reply();
      await unread.waitFor();
    }
    await settled(page);
    const before = await spot();
    await visit(other);
    await page.setViewportSize(size);
    await visit(home);
    const back = await spot();
    assert(back.gap < 1, JSON.stringify({ before, back }));
    // absence: no scroll event takes it for the reader's return.
    await page.waitForTimeout(200);
    assert(!(await spot()).follow);
    assert.equal(await unread.isVisible(), output);
    await page.setViewportSize(small);
    await settled(page);
    assert.deepEqual(await spot(), before);
    await page.setViewportSize(size);
    await reply();
    await unread.waitFor();
    await unread.click();
    await atBottom('after the taller return');
  });
  await visit(other);
  if (output) await reply();
  await visit(home);
  await atBottom('following on return');
  await reply();
  await atBottom('following after return');
  assert(!(await unread.isVisible()));
  await scrollAndReturn(await scroller.evaluate((el) => el.scrollTop));
  if (reduced && output)
    await step(destination + ' first visible row expires', async () => {
      await reply(400);
      await atBottom('after filling the transcript');
      const rows = scroller.locator('[data-chat-row="assistant"]');
      assert.equal(await rows.count(), 400);
      // Hide half the sixth row. Six new messages will evict it, leaving the seventh visible.
      await rows.nth(5).evaluate((row) => {
        const el = row.closest('[data-chat-scroller]')!;
        const rect = row.getBoundingClientRect();
        el.scrollTop += rect.top + rect.height / 2 - el.getBoundingClientRect().top;
      });
      await settled(page);
      const anchor = await rows.nth(6).elementHandle();
      const offset = () =>
        anchor.evaluate((row) => {
          const el = row.closest('[data-chat-scroller]')!;
          return row.getBoundingClientRect().top - el.getBoundingClientRect().top;
        });
      const before = await offset();
      assert(before > 0 && before < 40);
      await visit(other);
      await reply(6);
      await visit(home);
      assert(await rows.first().evaluate((el, anchor) => el === anchor, anchor));
      assert.equal(await offset(), before);
      await unread.waitFor();
      await unread.click();
      await atBottom('after eviction');
    });
  await identity();
}

const trials: SessionTrial[] = [{ reduced: false, scenario: 'smooth' }];
for (const reduced of [false, true]) {
  for (const scenario of ['wheel', 'quiet', 'output'] as const) trials.push({ reduced, scenario });
}
for (const type of engines) {
  for (const { name, phone, options } of testDevices) {
    for (const trial of trials) {
      const browser = await launchBrowser(type);
      try {
        const page = await browser.newPage(options);
        await page.emulateMedia({ reducedMotion: trial.reduced ? 'reduce' : 'no-preference' });
        const opened = await openFollowingChat(page, url, token);
        const { chat, pane, showChat, atBottom, wheel, identity } = opened;
        const where = `${type.name()}-${name}`;
        await checkSessionTrips(chat, pane, where, trial, showChat, atBottom, wheel, identity, phone);
      } finally {
        await browser.close();
      }
    }
  }
}
