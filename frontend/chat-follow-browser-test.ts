/** Chat keeps following live replies when its header shrinks as background work resumes. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type BrowserType } from 'playwright';
import type { ChatServerMessage, SeqEvent } from './src/generated/protocol';
import { command, launchBrowser, poll, settled, step, waitForAsync } from './browser-test-utils';
import { atChatSize } from './chat-browser-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const agents = process.env.OODI_TEST_AGENTS;
assert(agents, 'OODI_TEST_AGENTS is required');

/** When the reply's first text arrives, relative to the header's resize and its scroll event. */
type Order = 'before scroll' | 'after scroll' | 'same commit';
/** A 3px scroll up by the reader, with its event still queued. */
type Reader = 'before resize' | 'after resize';
type Sample = { event: string; top: number; height: number; client: number; header: number; follow: boolean };

async function checkFollowing(type: BrowserType) {
  const browser = await launchBrowser(type);
  const check = <T>(name: string, run: () => Promise<T>) => step(`${type.name()}: ${name}`, run);
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    // While set, the host's events wait here for the test to deliver.
    let held: SeqEvent[] | null = null;
    const sockets: string[] = [];
    await page.routeWebSocket(/\/ws\/chat\//, (ws) => {
      sockets.push(ws.url());
      ws.connectToServer().onMessage((data) => {
        const message: ChatServerMessage = JSON.parse(String(data));
        if (held && message.type === 'events') held.push(...message.events);
        else ws.send(data);
      });
    });
    await page.goto(url);
    await page.getByLabel('Access token').fill(token!);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const shell = await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return [...useStore.getState().terminals.keys()][0] as string;
    });
    const created = await page.request.post(`${url}/api/chats`, {
      data: { pane_id: shell, window: true, agent: 'claude' },
    });
    assert(created.ok(), await created.text());
    const { pane_id: pane } = (await created.json()) as { pane_id: string };
    const chat = page.locator(`[data-chat-pane="${pane}"]`);
    const scroller = chat.locator('[data-chat-scroller]');
    const input = chat.getByRole('combobox', { name: 'Message', exact: true });
    const waiting = chat.locator('[data-chat-waiting]');
    const ready = chat.locator('[data-chat-header]').getByText('Ready', { exact: true });
    const newMessages = chat.getByRole('button', { name: 'New messages', exact: true });
    const terminal = await page.locator(`[data-pane-id="${pane}"] [data-pane-terminal]`).elementHandle();
    assert(terminal);

    const place = () =>
      scroller.evaluate((el) => ({
        top: el.scrollTop,
        gap: el.scrollHeight - el.clientHeight - el.scrollTop,
        follow: el.hasAttribute('data-astryx-scroll-anchoring'),
      }));
    const following = async (when: string, details: unknown = null) => {
      let last: unknown;
      await poll(
        async () => {
          const now = await place();
          last = now;
          return now.follow && now.gap < 10;
        },
        { timeout: 20_000, message: () => `following ${when}: ${JSON.stringify({ last, details })}` },
      );
      assert(!(await newMessages.isVisible()), `New messages ${when}`);
    };
    // Focused without a click, which could scroll the transcript.
    const say = async (text: string) => {
      await input.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    };

    // For a few frames, as the spring can still be moving when it first reads as there.
    const atBottom = (when: string) =>
      poll(
        () =>
          scroller.evaluate(async (el) => {
            for (let i = 0; i < 5; i++) {
              if (!el.hasAttribute('data-astryx-scroll-anchoring')) return false;
              if (el.scrollHeight - el.clientHeight - el.scrollTop >= 1) return false;
              await new Promise(requestAnimationFrame);
            }
            return true;
          }),
        { message: `at the bottom ${when}` },
      );
    // Rewrapping the transcript amid a scroll can stop the chat following.
    const toBottom = async () => {
      await settled(page);
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await atBottom('after a resize');
    };

    const wait = async () => {
      await say('start background work');
      await waiting.waitFor({ state: 'attached' });
      await settled(page);
    };
    /** Ends the background job and delivers the turn it starts. */
    const resume = async (order: Order, reader?: Reader, grow = 0): Promise<Sample[]> => {
      const events: SeqEvent[] = (held = []);
      writeFileSync(join(agents!, 'background-done'), '');
      await poll(() => events.at(-1)?.type === 'turn_ended', { message: 'the resumed turn' });
      const text = events.findIndex((event) => event.type === 'assistant_delta');
      // With the finished message: a delta alone fades its text in after the commit.
      const end = events.findIndex((event) => event.type === 'assistant_message') + 1;
      assert(text > 0 && end > text && events.slice(0, text).some((event) => event.type === 'turn_started'));
      const log = await chat.evaluate(
        async (root, { pane, start, text, end, order, reader, grow }) => {
          const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
          const connection = chatConnection(pane);
          const el = root.querySelector<HTMLElement>('[data-chat-scroller]')!;
          const header = root.querySelector<HTMLElement>('[data-chat-header]')!;
          const log: Sample[] = [];
          // Numbers only: no transcript text.
          const note = (event: string) => {
            if (log.length === 20) log.shift();
            log.push({
              event,
              top: el.scrollTop,
              height: el.scrollHeight,
              client: el.clientHeight,
              header: Number(header.getBoundingClientRect().height.toFixed(2)),
              follow: el.hasAttribute('data-astryx-scroll-anchoring'),
            });
          };
          const onScroll = (event: Event) => event.isTrusted && note('scroll');
          el.addEventListener('scroll', onScroll, { capture: true });
          // React commits a click's updates in a microtask, so no frame can run in between.
          const commit = async (events: SeqEvent[]) => {
            const button = document.createElement('button');
            button.onclick = () => connection.receive({ type: 'events', events });
            button.click();
            for (let i = 0; i < 5; i++) await Promise.resolve();
          };
          const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const scrollUp = () => {
            el.scrollTop -= 3;
            note('reader');
          };
          note('waiting');
          if (reader === 'before resize') scrollUp();
          if (grow) {
            root.style.height = `${root.offsetHeight + grow}px`;
            note('grown');
          }
          if (order === 'same commit') await commit([...start, ...text]);
          else {
            await commit(start);
            // Reading the geometry lays the page out, which moves scrollTop to the new bottom.
            note('resize');
            if (reader === 'after resize') scrollUp();
            if (order === 'after scroll') await frames();
            await commit(text);
          }
          note('text');
          await frames();
          await commit(end);
          note('end');
          el.removeEventListener('scroll', onScroll, { capture: true });
          return log;
        },
        {
          pane,
          start: events.slice(0, text),
          text: events.slice(text, end),
          end: events.slice(end),
          order,
          reader,
          grow,
        },
      );
      held = null;
      await ready.waitFor({ state: 'attached' });
      return log;
    };
    const at = (log: Sample[], event: string) => {
      const index = log.findIndex((sample) => sample.event === event);
      assert(index >= 0, `no ${event}: ${JSON.stringify(log)}`);
      return { index, ...log[index] };
    };
    /** The header shrank under a reader at the bottom, and the text came when `order` says. */
    const checkOrder = (log: Sample[], order: Order, shrinks: boolean) => {
      const details = JSON.stringify(log);
      const before = at(log, 'waiting');
      const text = at(log, 'text');
      assert(before.follow && before.height - before.client - before.top < 1, details);
      assert.equal(text.header < before.header, shrinks, details);
      const scroll = log.findIndex((sample) => sample.event === 'scroll');
      if (order === 'same commit') return;
      const resize = at(log, 'resize');
      if (!shrinks) return assert.equal(resize.top, before.top, details);
      assert(resize.top < before.top && resize.height - resize.client - resize.top < 1, details);
      assert(text.height > resize.height, details);
      if (order === 'before scroll') assert(scroll < 0 || scroll > text.index, details);
      else assert(scroll > resize.index && scroll < text.index, details);
    };
    const evidence = (log: Sample[]) =>
      log
        .map((s) => `${s.event} ${s.top}/${s.height}/${s.client} header ${s.header}${s.follow ? '' : ' away'}`)
        .join(', ');
    const titles = (show: boolean) =>
      command(page, { type: 'update_config', update: { show_pane_titles: show } }).then(() => settled(page));
    const showChat = async (shown: boolean) => {
      if (shown) await page.getByRole('button', { name: 'Show chat', exact: true }).first().click();
      else await chat.getByRole('button', { name: 'Show the terminal', exact: true }).click();
      await chat.waitFor({ state: shown ? 'visible' : 'hidden' });
      await settled(page);
    };

    await say('a long reply');
    await chat.getByText('Line 59 of a long reply.').waitFor();
    await ready.waitFor({ state: 'attached' });
    await following('the long reply');

    // Widths where Waiting takes a line that Working leaves, and a folded header where it doesn't.
    const cases: { size: [number, number]; titles: boolean; toasts?: boolean; order?: Order; folded?: boolean }[] = [
      { size: [625, 871], titles: true },
      { size: [625, 871], titles: true, toasts: true },
      { size: [625, 871], titles: true, order: 'after scroll' },
      { size: [625, 871], titles: true, order: 'same commit' },
      { size: [500, 871], titles: true, toasts: true },
      { size: [520, 871], titles: false },
      { size: [850, 871], titles: true },
      { size: [860, 871], titles: false, toasts: true },
      { size: [400, 371], titles: false, folded: true },
      { size: [400, 371], titles: true, folded: true, toasts: true },
    ];
    for (const { size, titles: titled, toasts, order = 'before scroll', folded } of cases) {
      const name = `${size.join('×')}, titles ${titled ? 'on' : 'off'}${toasts ? ', notification' : ''}, text ${order}`;
      await check(name, async () => {
        await titles(titled);
        // The pane number moves with the titles, so the header wraps at other widths.
        const number = '[aria-label^="Pane "]';
        assert.equal(await chat.locator('[data-chat-header]').locator(number).count(), titled ? 0 : 1);
        assert.equal(await chat.locator('[data-pane-title-bar]').locator(number).count(), titled ? 1 : 0);
        if (toasts) {
          await page.evaluate(async () => {
            const { showNotification } = await import('/src/lib/notifications.ts' as string);
            showNotification({ message: 'Pending', level: 'info', persistent: true });
          });
          await page.locator('[data-btm-toast]').waitFor();
        }
        await atChatSize(chat, ...size, async () => {
          await toBottom();
          for (const completion of ['first', 'second']) {
            await wait();
            await atBottom(`before the ${completion} job`);
            const log = await resume(order);
            console.log(`  ${completion}: ${evidence(log)}`);
            checkOrder(log, order, !folded);
            await following(`after the ${completion} job`, log);
          }
        });
        if (toasts) {
          assert.equal(await page.locator('[data-btm-toast]').count(), 1);
          await page.evaluate(async () =>
            (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications(),
          );
          await page.locator('[data-btm-toast]').waitFor({ state: 'detached' });
        }
      });
    }

    await titles(true);
    await atChatSize(chat, 625, 871, async () => {
      await check('the terminal switch keeps following', async () => {
        await toBottom();
        for (const completion of ['first', 'second']) {
          await wait();
          await atBottom(`before the ${completion} visible job`);
          checkOrder(await resume('before scroll'), 'before scroll', true);
          await following(`after the ${completion} visible job`);
        }
        // Not scrolled there: the spring settles by itself.
        await atBottom('before hiding');
        const covered = page.locator(`[data-pane-id="${pane}"] [data-pane-terminal]`);
        const inert = () => covered.evaluate((el) => !!el.closest('[inert]'));
        assert(await inert(), 'the covered terminal is inert');
        const { top } = await place();
        await showChat(false);
        assert(!(await inert()), 'the shown terminal takes focus');
        await showChat(true);
        assert.equal((await place()).top, top);
        await following('on return');
        // The job ends under the terminal.
        await wait();
        await atBottom('before the covered job');
        await showChat(false);
        checkOrder(await resume('before scroll'), 'before scroll', true);
        await showChat(true);
        await following('on return from the terminal');
      });

      for (const order of ['before scroll', 'same commit'] as const) {
        await check(`a pane that just grew keeps following, text ${order}`, async () => {
          await atChatSize(chat, 625, 800, async () => {
            await toBottom();
            await wait();
            await atBottom('before growing');
            const log = await resume(order, undefined, 54);
            console.log(`  ${evidence(log)}`);
            const [before, grown, text] = ['waiting', 'grown', 'text'].map((event) => at(log, event));
            assert(grown.top < before.top && grown.height - grown.client - grown.top < 1, JSON.stringify(log));
            const scroll = log.findIndex((sample) => sample.event === 'scroll');
            assert(scroll < 0 || scroll > text.index, JSON.stringify(log));
            await following('after growing', log);
          });
          await toBottom();
        });
      }

      // Follows by jumps then. WebKit used to stop as the turn ended and Waiting showed.
      await check('reduced motion keeps following', async () => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await toBottom();
        for (const order of ['before scroll', 'same commit'] as const) {
          await wait();
          await following('while waiting with reduced motion');
          const log = await resume(order);
          await following(`after text ${order} with reduced motion`, log);
        }
        await page.emulateMedia({ reducedMotion: null });
      });

      for (const reader of ['before resize', 'after resize'] as const) {
        await check(`a 3px scroll up ${reader} stays`, async () => {
          await toBottom();
          await wait();
          await atBottom('before scrolling up');
          const log = await resume('before scroll', reader);
          console.log(`  ${evidence(log)}`);
          const text = at(log, 'text');
          assert(
            log.every(({ event }, i) => event !== 'scroll' || i > text.index),
            JSON.stringify(log),
          );
          await settled(page);
          const away = await place();
          assert(!away.follow && away.top === text.top, JSON.stringify({ away, log }));
          // Later replies, a hidden pane and an inactive session leave the reader's place.
          await wait();
          await newMessages.waitFor();
          assert.equal((await place()).top, text.top);
          if (reader === 'before resize') await showChat(false);
          else await chat.evaluate((el) => (el.style.display = 'none'));
          await resume('before scroll');
          if (reader === 'before resize') await showChat(true);
          else await chat.evaluate((el) => (el.style.display = 'flex'));
          await newMessages.waitFor();
          await settled(page);
          const back = await place();
          assert(!back.follow, JSON.stringify({ back, text }));
          // WebKit forgets the scroll position of an element with display: none.
          if (reader === 'before resize' || type === chromium) assert.equal(back.top, text.top);
          // Until the reader returns.
          await newMessages.click();
          await following('the reader’s return');
          await wait();
          await atBottom('before the next job');
          checkOrder(await resume('before scroll'), 'before scroll', true);
          await following('after returning');
        });
      }
    });

    // Other changes above the transcript, each followed by text before the scroll event.
    const shrink = async (change: 'model' | 'settings' | 'plan' | 'collapse') => {
      const set = (tall: boolean) =>
        chat.evaluate(
          async (root, { pane, change, tall }) => {
            const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
            const connection = chatConnection(pane);
            const el = root.querySelector<HTMLElement>('[data-chat-scroller]')!;
            const log: { event: string; top: number; gap: number; follow: boolean }[] = [];
            const note = (event: string) =>
              log.push({
                event,
                top: el.scrollTop,
                gap: el.scrollHeight - el.clientHeight - el.scrollTop,
                follow: el.hasAttribute('data-astryx-scroll-anchoring'),
              });
            const click = async (target: HTMLElement) => {
              target.click();
              for (let i = 0; i < 5; i++) await Promise.resolve();
            };
            const send = async (event: object) => {
              const events = [{ seq: connection.state.view.lastSeq + 1, at: Date.now(), ...event }];
              const button = document.createElement('button');
              button.onclick = () => connection.receive({ type: 'events', events });
              await click(button);
            };
            const planToggle = () => root.querySelector<HTMLElement>('[data-chat-plan] button')!;
            const onScroll = (event: Event) => event.isTrusted && note('scroll');
            el.addEventListener('scroll', onScroll, { capture: true });
            note('before');
            if (change === 'model') {
              const { info } = connection.state.view;
              await send({ type: 'session_info', info: { ...info, model: tall ? 'long-name-'.repeat(12) : 'short' } });
            } else if (change === 'settings') {
              await click(root.querySelector<HTMLElement>('[aria-label="Chat settings"]')!);
            } else if (change === 'plan' || tall) {
              const content = tall ? 'A step long enough to wrap. '.repeat(10) : 'Short';
              await send({ type: 'plan', entries: [{ content, status: 'pending' }] });
              if (planToggle().getAttribute('aria-expanded') === 'false') await click(planToggle());
            } else await click(planToggle());
            note('after');
            if (!tall) await send({ type: 'assistant_message', id: crypto.randomUUID(), text: 'More output.' });
            note('text');
            el.removeEventListener('scroll', onScroll, { capture: true });
            return log;
          },
          { pane, change, tall },
        );
      await set(true);
      await toBottom();
      const log = await set(false);
      const details = JSON.stringify(log);
      const [before, after, text] = log;
      assert.deepEqual(
        log.map(({ event }) => event),
        ['before', 'after', 'text'],
        details,
      );
      assert(before.follow && before.gap < 1 && after.top < before.top && after.gap < 1 && text.gap > 10, details);
      await following(`after the ${change} change`, log);
    };
    await titles(false);
    for (const change of ['model', 'plan', 'collapse'] as const) {
      await check(`${change} shrinking keeps following`, () => atChatSize(chat, 520, 871, () => shrink(change)));
    }
    await check('closing Chat settings keeps following', () => atChatSize(chat, 400, 371, () => shrink('settings')));

    for (const away of [false, true]) {
      await check(`expiry during streaming, reader ${away ? 'away' : 'following'}`, async () => {
        await page.mouse.move(0, 0);
        await toBottom();
        if (away) {
          await scroller.evaluate((el) => (el.scrollTop -= 550));
          await poll(async () => !(await place()).follow, { message: 'reader scrolled up' });
        }
        const before = await place();
        const height = () => scroller.evaluate((el) => el.clientHeight);
        const client = await height();
        const card = page.locator('.astryx-toast').filter({ hasText: 'Streaming' });
        const stream = away ? 'Away' : 'Following';
        await page.evaluate(
          async ({ pane, stream }) => {
            const { showNotification } = await import('/src/lib/notifications.ts' as string);
            const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
            const connection = chatConnection(pane);
            const id = crypto.randomUUID();
            showNotification({ message: 'Streaming', level: 'info' });
            const send = (type: string, id: string, text: string) => {
              const seq = connection.state.view.lastSeq + 1;
              connection.receive({ type: 'events', events: [{ seq, at: Date.now(), type, id, text }] });
            };
            let count = 0;
            const timer = setInterval(() => {
              if (++count >= 60 || !document.querySelector('.astryx-toast')) {
                clearInterval(timer);
                send('assistant_message', id, (stream + ' reply.\n\n').repeat(count));
                send('assistant_message', crypto.randomUUID(), stream + ' later');
                return;
              }
              send('assistant_delta', id, stream + ' reply.\n\n');
            }, 220);
          },
          { pane, stream },
        );
        await card.waitFor();
        await chat
          .getByText(stream + ' reply.')
          .first()
          .waitFor();
        assert.equal(await height(), client);
        assert.equal(
          await page.locator('[data-toast-area]').evaluate((el) => el.style.getPropertyValue('--toast-space')),
          '0px',
        );
        await card.waitFor({ state: 'detached', timeout: 10_000 });
        assert.equal(await height(), client);
        await chat.getByText(stream + ' later').waitFor();
        await settled(page);
        if (away) {
          await newMessages.waitFor();
          assert.equal((await place()).top, before.top);
          assert(!(await place()).follow);
        } else await following('after expiry and later text');
        const after = await place();
        assert(after.top + after.gap > before.top + before.gap);
        console.log('expiry', client, before, after);
      });
    }
    assert(await terminal.evaluate((el) => el.isConnected), 'the same terminal');
    assert.equal(sockets.filter((url) => url.includes(pane)).length, 1, 'one socket for this chat');
  } finally {
    await browser.close();
  }
}

for (const type of [chromium, webkit]) await checkFollowing(type);
