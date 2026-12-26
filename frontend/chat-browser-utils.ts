import assert from 'node:assert/strict';
import { webkit, type Locator, type Page } from 'playwright';
import type { ChatServerMessage, SeqEvent } from './src/generated/protocol';
import { poll, settled, waitForAsync } from './browser-test-utils';

/** Read the scroller and focus in the same layout, even for a hidden chat. */
export function scrollDetails(el: Element) {
  const { scrollTop, scrollHeight, clientHeight } = el;
  const active = document.activeElement;
  return {
    mode: el.getAttribute('data-chat-scroll-mode'),
    follow: el.hasAttribute('data-chat-following'),
    top: scrollTop,
    gap: scrollHeight - clientHeight - scrollTop,
    scrollHeight,
    clientHeight,
    focus: active && [active.tagName, active.getAttribute('role'), active.getAttribute('aria-label')].filter(Boolean),
  };
}

// Measure before Playwright scrolls a target into view.
export async function checkChatLayout(chat: Locator, buttons: string[], minTranscript = 120) {
  await settled(chat.page());
  const layout = await chat.evaluate((root) => {
    const pane = root.getBoundingClientRect();
    const scroller = root.querySelector('[data-chat-scroller]')!;
    const dock = scroller.lastElementChild!.getBoundingClientRect();
    const placeholder = root.querySelector('[data-chat-input] > [aria-hidden="true"]')?.getBoundingClientRect();
    const controls = [
      ...root.querySelectorAll<HTMLElement>(
        '[data-chat-dock] button, [data-chat-requests] input, [data-chat-ended] button, [data-chat-pause] button',
      ),
    ];
    const visible = controls.filter((el) => el.offsetWidth && !el.closest('[hidden]'));
    const misses = visible.filter((el) => {
      if (el.matches(':disabled, [aria-disabled="true"]')) return false;
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return (
        r.left < pane.left || r.top < pane.top || r.right > pane.right || r.bottom > pane.bottom || !el.contains(hit)
      );
    });
    const label = (el: HTMLElement) => el.getAttribute('aria-label') || el.innerText || el.tagName;
    const overlap =
      placeholder &&
      visible.some((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.left < placeholder.right &&
          r.right > placeholder.left &&
          r.top < placeholder.bottom &&
          r.bottom > placeholder.top
        );
      });
    return {
      width: pane.width,
      height: pane.height,
      header: root.querySelector('[data-chat-header]')!.getBoundingClientRect().height,
      transcript: dock.top - scroller.getBoundingClientRect().top,
      misses: misses.map((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { control: label(el), at: [r.x, r.y, r.width, r.height], hit: hit?.tagName, elsewhere: !!hit && !root.contains(hit) };
      }),
      overlap,
      buttons: visible.map(label),
      trailing:
        pane.right -
        Math.max(
          ...visible
            .filter((el) => el.closest('[data-chat-composer-row]'))
            .map((el) => el.getBoundingClientRect().right),
        ),
    };
  });
  const details = JSON.stringify(layout);
  assert(layout.transcript >= minTranscript, details);
  if (layout.width === 400) assert(layout.header <= 36, details);
  assert(!layout.overlap, details);
  assert.deepEqual(layout.misses, [], details);
  for (const button of buttons) assert(layout.buttons.includes(button), details);
  return layout.trailing;
}

// Exercise exact split sizes independently of the sidebar and the terminal grid.
export async function atChatSize<T>(chat: Locator, width: number, height: number, check: () => Promise<T>) {
  const original = await chat.evaluate((el) => [el.style.width, el.style.height]);
  const resize = (size: string[]) =>
    chat.evaluate(async (el, [w, h]) => {
      el.style.width = w;
      el.style.height = h;
      // Drawn, as any resize by a person is. Following can't tell WebKit's clamp after a size it never saw.
      for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
    }, size);
  await resize([width + 'px', height + 'px']);
  try {
    return await check();
  } finally {
    await resize(original);
  }
}

export async function checkChatSizes(chat: Locator, buttons: string[]) {
  const positions = [];
  for (const [width, height, minimum] of [
    [173, 760],
    [173, 335, 24],
    [200, 335, 24],
    [243, 335],
    [350, 600],
    [360, 600],
    [400, 330, 115],
  ]) {
    positions.push(await atChatSize(chat, width, height, () => checkChatLayout(chat, buttons, minimum)));
  }
  positions.push(await checkChatLayout(chat, buttons));
  return positions;
}

/** Signs `page` in and opens a Claude chat that follows a 60-line reply. */
export async function openFollowingChat(page: Page, url: string, token: string, { cwd }: { cwd?: string } = {}) {
  // While set, the host's events wait here for the test to deliver.
  const gate: { held: SeqEvent[] | null } = { held: null };
  const sockets: string[] = [];
  await page.routeWebSocket(/\/ws\/chat\//, (ws) => {
    sockets.push(ws.url());
    ws.connectToServer().onMessage((data) => {
      const message: ChatServerMessage = JSON.parse(String(data));
      if (gate.held && message.type === 'events') gate.held.push(...message.events);
      else ws.send(data);
    });
  });
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const shell = await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return [...useStore.getState().terminals.keys()][0] as string;
  });
  const created = await page.request.post(`${url}/api/chats`, {
    data: { pane_id: shell, window: true, agent: 'claude', cwd },
  });
  assert(created.ok(), await created.text());
  const { pane_id: pane } = (await created.json()) as { pane_id: string };
  const chat = page.locator(`[data-chat-pane="${pane}"]`);
  const scroller = chat.locator('[data-chat-scroller]');
  const input = chat.getByRole('combobox', { name: /^(Message|Answer)$/ });
  const ready = chat.locator('[data-chat-header]').getByText('Ready', { exact: true });
  const newMessages = chat.getByRole('button', { name: 'New messages', exact: true });
  const terminal = await page.locator(`[data-pane-id="${pane}"] [data-pane-terminal]`).elementHandle();
  assert(terminal);
  const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);

  const place = () =>
    scroller.evaluate((el) => ({
      top: el.scrollTop,
      gap: el.scrollHeight - el.clientHeight - el.scrollTop,
      follow: el.hasAttribute('data-chat-following'),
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
    // Disabled until the chat connects, when keys go nowhere.
    await poll(() => input.isEnabled(), { message: 'the composer never took input' });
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
            if (!el.hasAttribute('data-chat-following')) return false;
            if (el.scrollHeight - el.clientHeight - el.scrollTop >= 1) return false;
            await new Promise(requestAnimationFrame);
          }
          return true;
        }),
      { message: `at the bottom ${when}` },
    );
  /** Turns the wheel over the transcript, or scrolls it where a browser has no wheel. */
  const wheel = async (by: number) => {
    if (touch && page.context().browser()!.browserType() === webkit)
      return scroller.evaluate((el, by) => void (el.scrollTop += by), by);
    const box = (await scroller.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 60);
    await page.mouse.wheel(0, by);
  };
  const showChat = async (shown: boolean) => {
    // A phone has it in a menu.
    if (touch)
      await page.evaluate(
        async ({ pane, shown }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().toggleChat(pane, shown);
        },
        { pane, shown },
      );
    else if (shown) await page.getByRole('button', { name: 'Show chat', exact: true }).first().click();
    else await chat.getByRole('button', { name: 'Show the terminal', exact: true }).click();
    await chat.waitFor({ state: shown ? 'visible' : 'hidden' });
    await settled(page);
  };

  const empty = chat.getByRole('log').getByText('Send a message to start.');
  await empty.waitFor();
  await say('a long reply');
  await chat.getByText('Line 59 of a long reply.').waitFor();
  await ready.waitFor({ state: 'attached' });
  await following('the long reply');
  assert.equal(await empty.count(), 0);

  const identity = async () => {
    assert(await terminal.evaluate((el) => el.isConnected), 'the same terminal');
    assert.equal(sockets.filter((url) => url.includes(pane)).length, 1, 'one socket for this chat');
  };
  return {
    chat,
    pane,
    gate,
    scroller,
    input,
    ready,
    newMessages,
    place,
    following,
    say,
    atBottom,
    wheel,
    showChat,
    identity,
  };
}
