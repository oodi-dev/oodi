/** Chats (`oodi agent-host` and the chat surface) against the fake agents on an isolated stack. */
import assert from 'node:assert/strict';
import { atChatSize, checkChatLayout, checkChatSizes, scrollDetails } from './chat-browser-utils';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, devices, webkit, type Locator, type Page, type WebSocketRoute } from 'playwright';
import type { ChatServerMessage, ChatSnapshot, SeqEvent } from './src/generated/protocol';
import {
  command,
  dismissNotifications,
  engineOr,
  expectActionKeys,
  expectPageHints,
  holdLimitResumes,
  launchBrowser,
  poll,
  runFromCommands,
  schemeOr,
  section,
  settled,
  tabKey,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const agents = process.env.OODI_TEST_AGENTS;
assert(agents, 'OODI_TEST_AGENTS is required');

const chatLog = (agent: string): Record<string, unknown>[] => {
  try {
    return readFileSync(join(agents, `chat-${agent}.log`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};

async function signIn(page: Page) {
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token!);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });
}

const firstPane = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return [...useStore.getState().terminals.keys()][0] as string;
  });

const surface = (page: Page, pane: string) => page.locator(`[data-chat-pane="${pane}"]`);
const composer = (page: Page, pane: string) =>
  surface(page, pane).getByRole('combobox', { name: 'Message', exact: true });

/** WebKit would offer them over the chat. Headless Chromium starts out declining. */
const declineNotifications = () => Object.defineProperty(Notification, 'permission', { value: 'denied' });

async function showSettings(chat: Locator) {
  const toggle = chat.getByRole('button', { name: 'Chat settings', expanded: false });
  if (await toggle.isVisible()) await toggle.click();
}

const showChat = (page: Page, pane: string, shown: boolean) =>
  page.evaluate(async ({ pane, shown }) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().toggleChat(pane, shown);
  }, { pane, shown });

async function checkHiddenMenus(page: Page, pane: string) {
  const chat = surface(page, pane);
  const header = chat.locator('[data-chat-header]');
  const actions = header.getByRole('button', { name: 'Chat actions' });
  const close = page.getByRole('menuitem', { name: 'End the chat and close the pane' });

  await actions.click();
  await close.waitFor();
  await showChat(page, pane, false);
  await chat.waitFor({ state: 'hidden' });
  await close.waitFor({ state: 'detached' });
  await showChat(page, pane, true);
  await actions.waitFor();
  assert.equal(await close.count(), 0);

  const { session_id, index } = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const session = useStore.getState().allSessions[0];
    return { session_id: session.id as string, index: session.active_window as number };
  });
  assert.notEqual(index, 0);
  await actions.click();
  await close.waitFor();
  await command(page, { type: 'switch_window', session_id, index: 0 });
  await chat.waitFor({ state: 'hidden' });
  await close.waitFor({ state: 'detached' });
  await command(page, { type: 'switch_window', session_id, index });
  await actions.waitFor();
  assert.equal(await close.count(), 0);

  const model = header.getByRole('button', { name: 'fake-gpt', exact: true });
  await model.click();
  const menu = page.getByRole('menu', { name: 'Model' });
  await menu.getByRole('menuitemradio', { checked: true }).waitFor();
  await atChatSize(chat, 300, 600, async () => {
    await model.waitFor({ state: 'hidden' });
    await menu.waitFor({ state: 'detached' });
  });
  await model.waitFor();
  assert.equal(await menu.count(), 0);
}

async function checkSplitHeader(page: Page, pane: string, draft: string) {
  const chat = surface(page, pane);
  const header = chat.locator('[data-chat-header]');
  const button = (name: string) => header.getByRole('button', { name, exact: true });
  const menus = ['fake-gpt', 'high effort', 'Auto'];
  const actions = ['Render LaTeX', 'Show the terminal', 'Chat actions'];
  await header.locator('[data-chat-settings]').getByText('high effort', { exact: true }).waitFor({ state: 'attached' });
  const input = composer(page, pane);
  const original = await input.elementHandle();
  await clickInPlace(input);
  await page.keyboard.type(draft);
  await page.evaluate(() => document.fonts.ready);

  // At 767px the chat fills the window. One pixel wider, all three panes show.
  const sizes = [
    { width: 1280, height: 800 },
    { width: 767, height: 600 },
    { width: 768, height: 600 },
    { width: 800, height: 600 },
    page.viewportSize()!,
  ];
  for (const size of sizes) {
    const { width } = size;
    await page.setViewportSize(size);
    await settled(page);
    const narrow = width === 768 || width === 800;
    const box = (await chat.boundingBox())!;
    assert.equal(box.width < 200, narrow, `chat width ${box.width} at ${width}px`);
    assert.equal(await header.locator('[data-chat-context]').isVisible(), width === 767);
    assert(await original.evaluate((el) => el.isConnected && el === document.activeElement), `Message at ${width}px`);
    assert.equal(await input.inputValue(), draft);

    const number = header.locator('[aria-label^="Pane "]');
    const badge = (await number.boundingBox())!;
    assert(badge.width > 0 && badge.x >= box.x && badge.x + badge.width <= box.x + box.width);
    const actionsBox = (await button('Chat actions').boundingBox())!;
    assert(badge.x >= actionsBox.x + actionsBox.width, 'pane number follows Chat actions');
    const compact = await button('Chat settings').isVisible();
    if (compact) {
      assert((await header.boundingBox())!.height <= 70);
      await button('Chat settings').click();
      await clickInPlace(input);
    }
    // Check the text itself before focus can reveal a cut label in a tooltip.
    for (const name of menus) {
      const [space, text] = await button(name)
        .getByText(name, { exact: true })
        .evaluate((el) => [el.clientWidth, el.scrollWidth]);
      assert(space > 0 && space >= text, `${name} at ${width}px has ${space}px for ${text}px of text`);
    }
    // A tooltip from the previous Shift+Tab pass can cover the resized header.
    const tooltips = page.getByRole('tooltip').filter({ visible: true });
    await until('header tooltips to close', async () => (await tooltips.count()) === 0);
    for (const name of [...menus, ...actions]) {
      const fits = await button(name).evaluate((el) => {
        const r = el.getBoundingClientRect();
        const pane = el.closest('[data-chat-pane]')!.getBoundingClientRect();
        const inside = r.left >= pane.left && r.right <= pane.right && r.top >= pane.top && r.bottom <= pane.bottom;
        return inside && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      assert(fits, `${name} reachable at ${width}px`);
    }
    const model = (await button('fake-gpt').boundingBox())!;
    const action = (await button('Chat actions').boundingBox())!;
    if (!compact) {
      assert.equal(model.y, action.y, `actions beside the model at ${width}px`);
      continue;
    }
    assert(model.y >= action.y + action.height, `menus below actions at ${width}px`);

    // Skip the transcript, then visit the header in reverse tab order.
    const visited: string[] = [];
    for (let i = 0; i < 10 && visited.at(-1) !== 'high effort'; i++) {
      await page.keyboard.press(tabKey(page, true));
      const name = await header.evaluate((el) => {
        const focused = el.querySelector(':focus');
        return focused?.getAttribute('aria-label') ?? focused?.textContent;
      });
      if (name) visited.push(name);
    }
    assert.deepEqual(visited, [...actions].reverse().concat('Auto', 'high effort'), `Shift+Tab at ${width}px`);
    await page.keyboard.press('Enter');
    const high = page.getByRole('menuitemradio', { name: 'high', checked: true, exact: true });
    await high.waitFor();
    await page.getByRole('menuitemradio').and(page.locator(':focus')).waitFor();
    await page.keyboard.press('Escape');
    await high.waitFor({ state: 'hidden' });
    await button('high effort').and(page.locator(':focus')).waitFor();
    await button('Chat settings').click();
    await clickInPlace(input);
  }
}

async function checkComposerDock(input: Locator, forcedColors = false) {
  // index.css goes by the dock's place in the scroller, and the button's in the dock.
  const dock = await input.evaluate((el) => {
    const container = el.closest('[data-chat-scroller]')?.lastElementChild;
    const chat = el.closest('[data-chat-pane]');
    const dockStyle = container && getComputedStyle(container);
    return {
      hasComposer: container?.lastElementChild?.contains(el),
      floating: container?.firstElementChild && getComputedStyle(container.firstElementChild).position === 'absolute',
      fade: dockStyle?.backgroundImage,
      dockBackground: dockStyle?.backgroundColor,
      chatBackground: chat && getComputedStyle(chat).backgroundColor,
    };
  });
  const details = JSON.stringify(dock);
  assert(dock.hasComposer, details);
  assert.equal(dock.floating, false, details);
  assert(dock.chatBackground, details);
  if (forcedColors) {
    assert.equal(dock.dockBackground, dock.chatBackground, details);
  } else {
    assert(dock.fade?.startsWith('linear-gradient(') && dock.fade.includes(`${dock.chatBackground} 24px`), details);
  }
}

// Clicked where it shows. A locator click first scrolls its target into view,
// which for the docked composer can scroll a transcript still catching up with
// a reply up a little, as a reader would, so the chat stops following.
async function clickInPlace(target: Locator, focuses = true) {
  await target.waitFor();
  const box = (await target.boundingBox())!;
  await target.page().mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  if (!focuses) return;
  await until('the click focused it', () => target.evaluate((el) => el.contains(document.activeElement)));
}

async function say(page: Page, pane: string, text: string) {
  const input = composer(page, pane);
  await clickInPlace(input);
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

async function shows(page: Page, pane: string, text: string, timeout = 20_000) {
  await surface(page, pane).getByText(text, { exact: false }).first().waitFor({ timeout });
}

async function agentState(page: Page, pane: string): Promise<string | null> {
  const agents = (await (await page.request.get(`${url}/api/agents`)).json()) as {
    pane_id: string;
    status: { state: string };
  }[];
  return agents.find((a) => a.pane_id === pane)?.status.state ?? null;
}

/** `state`; `done` takes `idle` too, as the shown pane's turn end is seen at once. */
async function waitState(page: Page, pane: string, state: string) {
  let last: string | null = null;
  try {
    await poll(
      async () => {
        last = await agentState(page, pane);
        return last === state || (state === 'done' && last === 'idle');
      },
      { timeout: 20_000, interval: 100 },
    );
  } catch {
    const screen = await (await page.request.get(`${url}/api/panes/${pane}/capture`)).text();
    assert.fail(`agent state stayed ${last}, not ${state}:\n${screen}`);
  }
}

async function until(what: string, check: () => boolean | Promise<boolean>, timeout = 20_000) {
  await poll(check, { timeout, interval: 100, message: `timed out waiting for ${what}` });
}

async function createChat(page: Page, body: Record<string, unknown>): Promise<string> {
  const response = await page.request.post(`${url}/api/chats`, { data: body });
  assert(response.ok(), await response.text());
  const { pane_id } = (await response.json()) as { pane_id: string };
  await surface(page, pane_id).waitFor({ timeout: 20_000 });
  return pane_id;
}

async function checkRequestFits(chat: Locator) {
  const panel = chat.locator('[data-chat-requests]');
  const toggle = panel.getByRole('button', { name: 'Collapse request' });
  const geometry = await toggle.evaluate((el) => {
    const root = el.closest('[data-chat-scroller]')!;
    const bounds = root.getBoundingClientRect();
    const header = el.getBoundingClientRect();
    const row = root.querySelector('[data-chat-composer-row]')!.getBoundingClientRect();
    return {
      scroller: bounds.height,
      transcript: header.top - bounds.top,
      card: row.top - header.bottom,
      bottom: bounds.bottom - row.bottom,
      clickable: el.contains(document.elementFromPoint(header.x + header.width / 2, header.y + header.height / 2)),
    };
  });
  assert(
    geometry.transcript >= 22 && geometry.card >= 20 && geometry.bottom >= 0 && geometry.clickable,
    JSON.stringify(geometry),
  );
  await toggle.click();
  await panel.getByRole('button', { name: 'Expand request' }).click();
}

// A separate tab receives controlled snapshots without changing the host.
async function checkChatTile(source: Page, pane: string) {
  const page = await source.context().newPage();
  await page.clock.install();
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(`**/ws/chat/${pane}*`, (ws) => {
    sockets.push(ws);
  });
  const original: ChatSnapshot = await (await source.request.get(`${url}/api/panes/${pane}/chat`)).json();
  const empty = { ...original, events: [], last_seq: 0, partial: false };
  const send = (chat: ChatSnapshot) => sockets.at(-1)!.send(JSON.stringify({ type: 'snapshot', chat }));
  const message = (seq: number, text: string): SeqEvent => ({
    type: 'assistant_message',
    id: String(seq),
    at: Date.now(),
    seq,
    text,
  });
  const tile = page.locator(`[data-agent-tile="${pane}"] [data-agent-chat]`);
  const visit = async (path: string) => {
    await page.evaluate(async (path) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(path);
    }, path);
    await settled(page);
  };
  const reopen = async (expire = false) => {
    const count = sockets.length;
    await visit('/tasks');
    await tile.waitFor({ state: 'detached' });
    if (expire) await page.clock.fastForward(5001);
    await visit('/live');
    await until('a new tile subscription', () => sockets.length > count);
    return new URL(sockets.at(-1)!.url()).searchParams;
  };

  await page.goto(`${url}/live`);
  await tile.getByText('Loading chat…').waitFor();
  await until('a tile socket', () => sockets.length > 0);
  const initial = sockets.length;
  await sockets.at(-1)!.close();
  await until('a retry before the first snapshot', () => sockets.length > initial);
  await tile.getByText('Reconnecting…').waitFor();
  send(empty);
  await tile.getByText('No messages yet').waitFor();
  send({ ...empty, events: [message(1, 'First reply')], last_seq: 1 });
  await tile.getByText('First reply').waitFor();
  const query = await reopen();
  assert.equal(query.get('chat'), original.id);
  assert.equal(query.get('since'), '1');
  send({ ...empty, partial: true, events: [message(2, 'Second reply')], last_seq: 2 });
  await tile.getByText('Second reply').waitFor();
  await tile.getByText('First reply').waitFor();

  await reopen();
  const replacement = { ...empty, id: 'replacement' };
  send({ ...replacement, events: [message(1, 'Different chat')], last_seq: 1 });
  await tile.getByText('Different chat').waitFor();
  assert.equal(await tile.getByText('First reply').count(), 0);
  const expired = await reopen(true);
  assert(!expired.has('chat') && !expired.has('since'));
  send(replacement);
  await tile.getByText('No messages yet').waitFor();
  const count = sockets.length;
  await sockets.at(-1)!.close();
  await tile.getByText('Reconnecting…').waitFor();
  await until('the tile reconnects', () => sockets.length > count);
  send({ ...replacement, live: false });
  await tile.getByText('Chat ended').waitFor();
  const expectClamped = async (text: Locator) => {
    await text.waitFor();
    assert(
      await text.evaluate((el) => {
        const height = 3 * parseFloat(getComputedStyle(el).lineHeight);
        return Math.abs(el.clientHeight - height) <= 1 && el.scrollHeight > el.clientHeight;
      }),
    );
  };
  const failure = {
    message: 'Missing executable. ' + 'Check the path. '.repeat(60),
    unsent: null,
    model: null,
    effort: null,
    seq: 1,
    at: Date.now(),
  };
  send({ ...replacement, live: false, state: { ...empty.state, start_failure: failure } });
  await tile.getByText('The agent couldn’t start').waitFor();
  await expectClamped(tile.getByText(/Missing executable/));
  assert.equal(await tile.getByText('Chat ended').count(), 0);

  const permission: SeqEvent = {
    type: 'permission',
    request_id: 'grant',
    title: 'Grant more access',
    at: Date.now(),
    seq: 1,
    detail: 'Network access needed\n' + 'Reason for access. '.repeat(80),
    tool_call_id: null,
    options: [],
  };
  const pending = [permission, { ...permission, request_id: 'edit', seq: 2 }];
  send({ ...replacement, last_seq: 2, events: pending, state: { ...empty.state, pending } });
  const request = tile.locator('[data-agent-request]');
  await request.getByText('Permission 1 of 2 · Grant more access').waitFor();
  await expectClamped(request.getByText(/Network access needed/));

  const question: SeqEvent = {
    type: 'question',
    request_id: 'choose',
    seq: 3,
    at: Date.now(),
    questions: [{ id: 'q', header: null, question: 'Continue? '.repeat(100), multi_select: false, options: [] }],
  };
  send({ ...replacement, last_seq: 3, events: [question], state: { ...empty.state, pending: [question] } });
  await expectClamped(request.getByText(/^Question · Continue/));

  // The pending request predates the rendered tail. A streaming reply must stay above it.
  const history = Array.from({ length: 39 }, (_, i) => message(i + 4, 'Reply ' + i));
  const reply: SeqEvent = { type: 'assistant_delta', seq: 43, at: Date.now(), id: 'reply', text: 'Reply 39' };
  history.push(reply);
  send({ ...replacement, last_seq: 43, events: [question, ...history], state: { ...empty.state, pending: [question] } });
  await tile.getByText('Reply 39', { exact: true }).waitFor();
  assert.equal(await tile.locator('article').count(), 24);
  await expectClamped(request.getByText(/^Question · Continue/));
  const delta = { ...reply, seq: 44, text: ' updated' };
  sockets.at(-1)!.send(JSON.stringify({ type: 'events', events: [delta] }));
  const latest = tile.getByText('Reply 39 updated');
  await latest.waitFor();
  assert(await latest.evaluate((el) => {
    const preview = el.closest('[data-agent-chat]')!;
    const bounds = el.getBoundingClientRect();
    return bounds.top >= preview.getBoundingClientRect().top &&
      bounds.bottom <= preview.querySelector('[data-agent-request]')!.getBoundingClientRect().top;
  }));
  await page.close();
}

// Give a second tab a full transcript without changing the host's history.
async function checkChatEviction(source: Page, pane: string) {
  const page = await source.context().newPage();
  await page.setViewportSize({ width: 1200, height: 800 });
  let socket!: WebSocketRoute;
  const snapshot = Promise.withResolvers<void>();
  let seq = 0;
  const message = (
    text: string,
    type: 'assistant_delta' | 'assistant_message' = 'assistant_message',
    id = String(seq + 1),
  ): SeqEvent => ({ type, seq: ++seq, at: Date.now(), id, text });
  const send = (event: SeqEvent) => socket.send(JSON.stringify({ type: 'events', events: [event] }));
  await page.routeWebSocket(`**/ws/chat/${pane}*`, (ws) => {
    socket = ws;
    ws.connectToServer().onMessage(async (data) => {
      await snapshot.promise;
      const reply: ChatServerMessage = JSON.parse(String(data));
      if (reply.type === 'snapshot' && reply.chat) {
        reply.chat.events = Array.from({ length: 400 }, (_, i) =>
          message(`History ${i}` + (i < 6 ? '\n\nExtra paragraph.'.repeat(4) : '')),
        );
        reply.chat.last_seq = seq;
      }
      ws.send(JSON.stringify(reply));
    });
  });
  await page.goto(source.url());
  const chat = surface(page, pane);
  const scroller = chat.locator('[data-chat-scroller]');
  const rows = chat.locator('[data-chat-row]');
  const button = chat.getByRole('button', { name: /^(Scroll to bottom|New messages)$/ });
  const following = async () => {
    await until('following after eviction', () =>
      scroller.evaluate(
        (el) => el.hasAttribute('data-chat-following') && el.scrollHeight - el.clientHeight - el.scrollTop < 1,
      ),
    );
    await button.waitFor({ state: 'hidden' });
  };
  const header = chat.locator('[data-chat-header]');
  const visibleSpinners = chat.locator('[data-spinner]:visible');
  await scroller.getByText('Loading…', { exact: true }).waitFor();
  await header.getByText('Reconnecting…', { exact: true }).waitFor();
  assert.equal(await visibleSpinners.count(), 1, 'only the transcript shows a spinner during initial load');
  assert.equal(await scroller.locator('[data-spinner]:visible').count(), 1);
  snapshot.resolve();
  await shows(page, pane, 'History 399');
  await following();
  const append = async (type: 'assistant_delta' | 'assistant_message' = 'assistant_message') => {
    const text = `Live ${seq + 1}`;
    send(message(text, type));
    await shows(page, pane, text);
    assert.equal(await rows.count(), 400);
  };
  const evict = async (sameHeight = false) => {
    // Force the browser to clamp, then grow the new row before the queued scroll event.
    const before = await scroller.evaluate((el, sameHeight) => {
      const top = el.scrollTop;
      const list = el.querySelector('[data-chat-row]')!.parentElement!;
      const observer = new MutationObserver(() => {
        observer.disconnect();
        const row = list.lastElementChild as HTMLElement;
        row.dataset.clamped = String(el.scrollTop);
        row.style.paddingBottom = sameHeight ? `${top - el.scrollTop}px` : '20px';
      });
      observer.observe(list, { childList: true });
      return top;
    }, sameHeight);
    await append();
    const clamped = await rows.last().getAttribute('data-clamped');
    assert(clamped && Number(clamped) < before, 'expected a smaller bottom');
    if (sameHeight) {
      // No net resize to start the spring until the next line.
      await settled(page);
      assert(await scroller.evaluate((el) => el.hasAttribute('data-chat-following')));
      send(message(`Live ${seq}\n\nNext line`, 'assistant_message', String(seq)));
      await shows(page, pane, 'Next line');
    }
    await following();
  };
  await evict();
  await evict(true);
  await scroller.evaluate((el) => (el.scrollTop -= 800));
  await button.waitFor();
  await append('assistant_delta');
  await chat.getByRole('button', { name: 'New messages' }).waitFor();
  send(message('Finished while away', 'assistant_message', String(seq)));
  await shows(page, pane, 'Finished while away');
  await append();
  await settled(page);
  assert(
    await scroller.evaluate(
      (el) => !el.hasAttribute('data-chat-following') && el.scrollHeight - el.clientHeight - el.scrollTop > 400,
    ),
  );
  await button.click();
  await following();
  // A taller row expires while the spring is still short of the bottom, and past the new one.
  const spring = await scroller.evaluate(
    async (el, { pane, grown, next }) => {
      const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
      const receive = (event: SeqEvent) => chatConnection(pane).receive({ type: 'events', events: [event] });
      const frame = () => new Promise(requestAnimationFrame);
      const range = () => el.scrollHeight - el.clientHeight;
      receive(grown);
      // Its first steps are small, whatever the frame rate.
      for (let i = 0; i < 100 && range() - el.scrollTop < 1; i++) await frame();
      await frame();
      const { scrollTop: top } = el;
      const gap = range() - top;
      receive(next);
      for (let i = 0; i < 100 && range() >= top; i++) await frame();
      return { top, gap, range: range(), follow: el.hasAttribute('data-chat-following') };
    },
    {
      pane,
      grown: message(`Live ${seq}\n\nAnother line`, 'assistant_message', String(seq)),
      next: message('After the spring'),
    },
  );
  assert(spring.gap >= 1 && spring.range < spring.top && spring.follow, JSON.stringify(spring));
  await shows(page, pane, 'After the spring');
  await following();
  await evict();

  // Whole messages can clamp WebKit between removal and insertion.
  for (let i = 0; i < 3; i++) {
    await append();
    await settled(page);
    await following();
  }

  // Inactive sessions stay mounted under display: none.
  await scroller.evaluate((el) => (el.scrollTop -= 800));
  await button.waitFor();
  await chat.evaluate((el) => (el.style.display = 'none'));
  await scroller.waitFor({ state: 'hidden' });
  for (let i = 0; i < 5; i++) {
    const text = `Background ${i}`;
    send(message(text));
    await rows.last().getByText(text).waitFor({ state: 'attached' });
  }
  await chat.evaluate((el) => (el.style.display = 'flex'));
  await chat.getByRole('button', { name: 'New messages' }).waitFor();
  assert(await scroller.evaluate((el) => !el.hasAttribute('data-chat-following')));
  await button.click();
  await following();

  // After the first snapshot, a lost connection leaves only the header spinner.
  await page.routeWebSocket(`**/ws/chat/${pane}*`, () => {});
  await socket.close();
  await atChatSize(chat, 243, 600, async () => {
    const reconnecting = header.getByText('Reconnecting…', { exact: true });
    await reconnecting.waitFor();
    await settled(page);
    assert.equal(await visibleSpinners.count(), 1);
    assert(await header.locator('[data-spinner]').isVisible());
    assert(await reconnecting.evaluate((el) =>
      el.clientWidth < el.scrollWidth && getComputedStyle(el).textOverflow === 'ellipsis',
    ), 'the narrow header truncates the connection state');
  });
  await page.close();
}

const pasteImages = (input: Locator, files: string[]) =>
  input.evaluate(async (el, names) => {
    const clipboardData = new DataTransfer();
    const canvas = new OffscreenCanvas(1, 1);
    canvas.getContext('2d');
    const png = await canvas.convertToBlob();
    for (const name of names) clipboardData.items.add(new File([png], name, { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, files);

// Check the full tap target before a press can scroll the control into view.
async function checkTapTargets(controls: Locator) {
  const missed = await controls.evaluateAll((buttons) =>
    buttons.filter((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      // WebKit's overlay scrollbar intercepts the right edge. Measure the buttons
      // there. For a thumbnail the target extends beyond the visible button.
      const thumbnail = button.closest('[data-thumbnail]');
      if (!thumbnail && (width < 44 || height < 44)) return true;
      return (thumbnail ? [-21, 21] : [0]).some((dx) => [-21, 21].some((dy) =>
        !button.contains(document.elementFromPoint(x + width / 2 + dx, y + height / 2 + dy)),
      ));
    }).map((button) => button.ariaLabel ?? button.textContent),
  );
  assert.deepEqual(missed, []);
}

async function checkRequestFocus(page: Page) {
  // Hold the first answer until focus has left the card.
  const release = Promise.withResolvers<void>();
  await page.routeWebSocket(/\/ws\/chat\//, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage(async (message) => {
      if (JSON.parse(String(message)).type === 'answer') await release.promise;
      server.send(message);
    });
  });
  const pane = await createChat(page, { pane_id: await firstPane(page), window: true, agent: 'codex' });
  const chat = surface(page, pane);
  const input = composer(page, pane);
  const card = chat.locator('[data-chat-request]');
  const focused = (target: Locator) => target.evaluate((el) => el === document.activeElement);
  const tabTo = async (target: Locator, key = tabKey(page, true)) => {
    await target.waitFor();
    for (let i = 0; i < 12 && !(await focused(target)); i++) await page.keyboard.press(key);
    assert(await focused(target), `${key} did not reach ${target}`);
  };
  const hit = (target: Locator) => target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const pane = el.closest('[data-chat-pane]')!.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    if (r.left < pane.left || r.right > pane.right || r.top < pane.top || r.bottom > pane.bottom ||
        !el.contains(document.elementFromPoint(x, y))) {
      throw Error(`Cannot reach ${el.getAttribute('aria-label') || el.textContent}`);
    }
    return { x, y };
  });
  const extra = ['Screenshot 2026-12-21 at 10.15.23.png', 'Screenshot 2026-12-21 at 10.15.24.png', 'c.png'];
  const checkImages = async (filename: string, deny?: Locator) => {
    const row = chat.locator('[data-chat-images]');
    const names = [filename, ...extra];
    const decision = deny && await hit(deny);
    const previews = row.getByRole('img');
    const boxes = () => previews.evaluateAll(els => els.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    }));
    const before = await boxes();
    assert.equal(before.length, names.length);
    assert(await row.evaluate(el => el.scrollLeft === 0 && el.scrollWidth <= el.clientWidth));
    for (const [i, name] of names.entries()) {
      const box = before[i];
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await settled(page);
      await hit(row.getByRole('button', { name: `Remove ${name}`, exact: true }));
      if (deny) assert.deepEqual(await hit(deny), decision);
      const caption = row.getByText(name, { exact: true });
      await hit(caption);
      assert(await caption.evaluate(el => {
        if (el.clientWidth < 24 || el.scrollLeft !== 0) return false;
        el.scrollLeft = el.scrollWidth;
        return el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
      }), name);
      const after = await boxes();
      // After approval the dock can settle on a fractional pixel as the transcript follows.
      const dy = after[0].y - before[0].y;
      assert(deny ? dy === 0 : Math.abs(dy) < 1, `Draft images moved by ${dy}px`);
      assert.deepEqual(after, before.map(box => ({ ...box, y: box.y + dy })));
    }
    await page.mouse.move(0, 0);
  };
  const red = card.getByRole('button', { name: 'Red', exact: true });
  const actions = chat.getByRole('button', { name: 'Chat actions', exact: true });
  await input.and(page.locator('textarea:focus')).waitFor();
  await page.keyboard.type('a question');
  await page.keyboard.press('Enter');
  await tabTo(red);
  await page.keyboard.press('Enter');
  assert(await focused(red), 'focus moved before the answer arrived');
  await tabTo(actions);
  assert(await card.isVisible());
  release.resolve();
  await card.waitFor({ state: 'detached' });
  await shows(page, pane, 'You picked Red.');
  await waitState(page, pane, 'done');
  await settled(page);
  assert(await focused(actions), 'answer stole focus from Chat actions');
  await tabTo(input, tabKey(page));

  for (const size of [
    { width: 1300, height: 900 },
    { width: 850, height: 620 },
  ]) {
    await page.setViewportSize(size);
    await settled(page);
    const long = size.width === 850;
    const decision = long ? 'Deny' : 'Allow once';
    for (const answer of [decision, 'Red', 'Amber']) {
      const permission = answer === decision;
      await page.keyboard.type(permission ? 'ask permission' : 'async question then finish');
      await page.keyboard.press('Enter');
      await card.waitFor();
      if (!permission) await chat.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'hidden' });
      assert(await focused(input), 'Message lost focus when a request appeared');
      const filename = long ? `draft-${'panorama'.repeat(18)}-final.png` : 'draft.png';
      const image = chat.getByAltText(filename);
      const remove = chat.getByRole('button', { name: `Remove ${filename}`, exact: true });
      if (permission) {
        await page.keyboard.type('unsent ');
        await pasteImages(input, [filename]);
        await image.waitFor();
        const deny = card.getByRole('button', { name: 'Deny', exact: true });
        const tip = page.getByRole('tooltip').filter({ hasText: filename });
        const buttons = ['Allow once', 'Deny', 'Deny and stop', 'Stop', 'Send now', 'Send'];
        const inspect = async (decide = false) => {
          await page.mouse.move(0, 0);
          await tip.waitFor({ state: 'hidden' });
          await checkChatLayout(chat, buttons, 12);
          const point = await hit(deny);
          const box = (await image.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.waitForTimeout(600); // absence: no tooltip over the permission buttons
          await checkChatLayout(chat, buttons, 12);
          assert.equal(await tip.count(), 0);
          const label = chat.getByText(filename, { exact: true });
          await hit(label);
          const bounds = (await label.boundingBox())!;
          assert(bounds.y >= box.y && bounds.y + bounds.height <= box.y + box.height);
          if (long) assert(await label.evaluate(el => {
            el.scrollLeft = el.scrollWidth;
            return el.scrollLeft > 0 && el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
          }));
          await hit(remove);
          assert.deepEqual(await hit(deny), point);
          await page.mouse.move(point.x, point.y, { steps: 6 });
          assert.deepEqual(await hit(deny), point);
          if (decide) await page.mouse.click(point.x, point.y);
        };
        const compact = [[243, 335], [360, 200], [173, 335]];
        await inspect();
        for (const [width, height] of compact) {
          await atChatSize(chat, width, height, () => inspect(answer === 'Deny' && width === 173));
        }
        await page.mouse.move(0, 0);
        if (answer === 'Allow once') {
          await pasteImages(input, extra);
          await chat.getByAltText('c.png').waitFor();
          for (const titles of [false, true]) {
            if (titles) await command(page, { type: 'update_config', update: { show_pane_titles: true } });
            for (const [width, height] of compact) {
              await atChatSize(chat, width, height, async () => {
                await checkChatLayout(chat, buttons, titles ? (width === 243 ? 75 : 4) : 12);
                if (titles) {
                  const title = chat.locator('[data-pane-title]');
                  assert((await title.boundingBox())!.width >= 24);
                  assert(await chat.locator('[aria-label="Pane 0"]').isVisible());
                  assert.equal(await chat.locator('[data-pane-title-bar]').getByText('blocked', { exact: true }).count(), 0);
                  for (const button of await chat.locator('[data-chat-header] button:visible:enabled').all()) {
                    await hit(button);
                  }
                }
                assert.equal((await chat.locator('[data-composer-attachments]').boundingBox())!.height, 33);
                await checkImages(filename, deny);
              });
            }
          }
          await command(page, { type: 'update_config', update: { show_pane_titles: false } });
          await settled(page);
        }
      }
      if (answer !== 'Deny') {
        if (answer === 'Amber') {
          await tabTo(card.getByRole('textbox', { name: 'Other answer' }));
          await page.keyboard.type(answer);
        } else {
          await tabTo(card.getByRole('button', { name: answer, exact: true }));
        }
        await page.keyboard.press('Enter');
      }
      await card.waitFor({ state: 'detached' });
      assert(await focused(input), `Message lost focus after ${answer} at ${size.width}px`);
      await page.keyboard.type('next draft');
      const reply = answer === 'Deny' ? 'Okay, I won’t.' : permission ? 'There is hello.txt' : `You said: ${answer}`;
      await chat.locator('[data-chat-row="assistant"]').last().getByText(reply).waitFor();
      await waitState(page, pane, 'done');
      await settled(page);
      assert.equal(await input.inputValue(), permission ? 'unsent next draft' : 'next draft');
      if (permission) {
        assert(await image.isVisible(), 'lost the draft attachment');
        if (long) {
          await tabTo(remove);
          await hit(remove);
          await page.keyboard.press('Enter');
        } else {
          for (const width of [173, 243]) {
            await atChatSize(chat, width, 335, async () => {
              await settled(page);
              await checkImages(filename);
            });
          }
          await settled(page);
          await tabTo(remove);
          await hit(remove);
          await hit(chat.getByText(filename, { exact: true }));
          await input.focus();
          const box = (await image.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await settled(page);
          const point = await hit(remove);
          await page.mouse.click(point.x, point.y);
        }
        await image.waitFor({ state: 'detached' });
        await input.focus();
      }
      await page.keyboard.press('Control+c');
    }
  }
  await page.setViewportSize({ width: 375, height: 420 });
  await settled(page);
  const panel = chat.locator('[data-chat-requests]');
  const scroller = chat.locator('[data-chat-scroller]');
  const bottom = () =>
    until('following the dock', () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2));
  // A resize amid the last reply's scrolling can stop the chat following.
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await bottom();
  await until('following after the resize', () => scroller.evaluate((el) => el.hasAttribute('data-chat-following')));
  await say(page, pane, 'async question pair');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  await panel.getByText('1 of 2').waitFor();
  await panel.getByText('Which color?').filter({ visible: true }).waitFor();
  assert(await focused(input));
  await shows(page, pane, 'Progress.');
  const draft = panel.getByLabel('Other answer');
  await draft.fill('Green');
  // Safari on a Mac doesn't focus a clicked button.
  await clickInPlace(button('Next request'), page.context().browser()!.browserType() !== webkit);
  const why = panel.getByRole('textbox', { name: 'Your answer' });
  assert.equal(await why.getAttribute('placeholder'), 'Your answer…');
  await why.fill('Because');
  await shows(page, pane, 'Still working.');
  await bottom();
  const bounds = await panel.boundingBox();
  const message = await input.boundingBox();
  assert(
    bounds && message && bounds.y > 0 && bounds.y + bounds.height <= message.y && message.y + message.height <= 420,
  );
  await clickInPlace(input);
  await page.keyboard.insertText('line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8');
  await settled(page);
  assert(await input.evaluate((el) => el.scrollHeight > el.clientHeight), 'long draft should scroll inside Message');
  await checkRequestFits(chat);
  await clickInPlace(input);
  await input.fill('');
  await settled(page);
  // The floating button must leave the transcript beside it clickable.
  await scroller.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
  const jump = chat.getByRole('button', { name: 'Scroll to bottom' });
  await jump.waitFor();
  const floating = await jump.evaluate((el) => {
    const root = el.closest('[data-chat-scroller]')!;
    const dock = root.lastElementChild!;
    const box = el.getBoundingClientRect();
    const beside = document.elementFromPoint(root.getBoundingClientRect().left + 10, box.y + box.height / 2);
    return {
      aboveDock: box.bottom <= dock.getBoundingClientRect().top,
      overTranscript: root.firstElementChild!.contains(beside),
    };
  });
  assert(floating.aboveDock && floating.overTranscript, JSON.stringify(floating));
  await jump.click();
  await bottom();
  await page.setViewportSize({ width: 360, height: 260 });
  await settled(page);
  await checkRequestFits(chat);
  // The folded header leaves enough room until the viewport is even shorter.
  await page.setViewportSize({ width: 360, height: 206 });
  await button('Expand request').click();
  await settled(page);
  await checkRequestFits(chat);
  await page.setViewportSize({ width: 375, height: 420 });
  await settled(page);
  await button('Collapse request').click();
  await bottom();
  await button('Expand request').click();
  await bottom();
  assert.equal(await why.inputValue(), 'Because');
  await button('Collapse request').click();
  const marker = chat.locator('[data-chat-marker]').filter({ hasText: 'Which color?' });
  await marker.focus();
  await until('reading older messages', () => scroller.evaluate((el) => !el.hasAttribute('data-chat-following')));
  const top = await scroller.evaluate((el) => el.scrollTop);
  await marker.press('Enter');
  await settled(page);
  assert(await focused(panel.getByRole('region')));
  assert.equal(await scroller.evaluate((el) => el.scrollTop), top);
  assert.equal(await draft.inputValue(), 'Green');
  await say(page, pane, 'keep going');
  await shows(page, pane, 'Received keep going');
  await panel.getByText('1 of 2').waitFor();
  await button('Skip').click();
  await chat.locator('[data-chat-row="question-done"]').filter({ hasText: 'Which color? · dismissed' }).waitFor();
  assert.equal(await why.inputValue(), 'Because');
  await button('Skip').click();
  await panel.waitFor({ state: 'detached' });
  await checkComposerDock(input);
  await waitState(page, pane, 'done');
  // Opening a panel and adding a marker share the same scroll animation.
  await page.setViewportSize({ width: 850, height: 620 });
  await settled(page);
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await bottom();
  await until('following before opening', () => scroller.evaluate((el) => el.hasAttribute('data-chat-following')));
  const frames = await scroller.evaluateHandle((el) => {
    const log = { positions: [] as number[], newMessages: false, stop: false };
    function sample() {
      if (log.stop) return;
      log.positions.push(el.scrollTop);
      if (el.querySelector('[aria-label="New messages"]')) log.newMessages = true;
      requestAnimationFrame(sample);
    }
    sample();
    return log;
  });
  await say(page, pane, 'async question pair then finish');
  await panel.getByText('1 of 2').waitFor();
  await chat.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'hidden' });
  await bottom();
  const { positions, newMessages } = await frames.evaluate((log) => {
    log.stop = true;
    return log;
  });
  assert(
    positions.at(-1)! > positions[0] && positions.every((y, i) => !i || y >= positions[i - 1]),
    JSON.stringify(positions),
  );
  assert(!newMessages);

  // Withdraw requests from another client with focus on disappearing controls.
  const other = await page.context().newPage();
  await other.goto(page.url());
  const skip = surface(other, pane).getByRole('button', { name: 'Skip', exact: true });
  await skip.waitFor();
  await page.bringToFront();
  for (const name of ['Next request', 'Collapse request']) {
    const header = button(name);
    await header.focus();
    assert(await focused(header));
    await skip.evaluate((el) => (el as HTMLElement).click());
    await header.waitFor({ state: 'detached' });
    await settled(page);
    assert(await focused(input), `focus lost when ${name} disappeared`);
  }
  await other.close();
  await waitState(page, pane, 'done');
  return pane;
}

async function checkSplitRequest(page: Page, pane: string) {
  await page.setViewportSize({ width: 1000, height: 600 });
  const chat = surface(page, pane);
  const marker = chat.locator('[data-chat-marker]').first();
  const collapse = chat.getByRole('button', { name: 'Collapse request' });
  const clickMarker = async () => {
    await marker.click();
    await settled(page);
    assert(await chat.getByRole('region', { name: 'Question' }).evaluate((el) => el === document.activeElement));
  };
  await say(page, pane, 'async question');
  await collapse.click();
  await clickMarker();
  await collapse.click();
  const split = await page.request.post(`${url}/api/panes/${pane}/split`, { data: { direction: 'right' } });
  assert(split.ok(), await split.text());
  const shell = (await split.json()).pane_id;
  await page.locator(`[data-pane-id="${shell}"]`).first().waitFor();
  await settled(page);
  await clickMarker();
  await page.setViewportSize({ width: 1000, height: 267 });
  await settled(page);
  await checkRequestFits(chat);

  // A running turn adds Send now and Stop beside Send. Keep space to type.
  const narrow = await page.request.post(`${url}/api/panes/${pane}/split`, {
    data: { direction: 'right', select: false },
  });
  assert(narrow.ok(), await narrow.text());
  await page.setViewportSize({ width: 800, height: 300 });
  await settled(page);
  const input = composer(page, pane);
  await clickInPlace(input);
  await page.keyboard.type('continue');
  await chat.getByRole('button', { name: 'Send now', exact: true }).waitFor();
  await settled(page);
  const width = await input.evaluate((el) => el.clientWidth);
  assert(width >= 72, `Message shrank to ${width}px`);
  const send = chat.getByRole('button', { name: 'Send', exact: true });
  assert(
    await send.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }),
    'Send was clipped',
  );
  await clickInPlace(send, false);
  await shows(page, pane, 'Received continue');
}

const browser = await launchBrowser(engineOr(chromium));
try {
  const context = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  await context.addInitScript(declineNotifications);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page);
  const first = await firstPane(page);

  section('a Claude chat beside the first pane');
  // Claude Code: a chat beside the first pane, with a first message.
  const claude = await createChat(page, { pane_id: first, agent: 'claude', prompt: 'hello there' });
  await shows(page, claude, 'You said: hello there');
  await waitState(page, claude, 'done');
  const args = chatLog('claude')[0].args as string[];
  assert(args.includes('--input-format') && args.includes('--session-id'), args.join(' '));
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'auto', 'auto mode by default');

  // Layout order follows swaps even while the terminal is covered.
  const chatPane = surface(page, claude);
  const session_id = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions[0].id as string;
  });
  const chatNumber = async (index: number) => {
    await settled(page);
    const number = chatPane.locator(`[aria-label="Pane ${index}"]`);
    assert.equal(await number.count(), 1);
    assert(await number.isVisible());
    return number.evaluate((el) => getComputedStyle(el).color);
  };
  const activeColor = await chatNumber(1);
  await command(page, { type: 'select_pane', session_id, pane_id: first });
  assert.notEqual(await chatNumber(1), activeColor);
  await chatPane.locator('[aria-label="Pane 1"]').click();
  await composer(page, claude).and(page.locator(':focus')).waitFor();
  assert.equal(await chatNumber(1), activeColor);
  await command(page, { type: 'swap_pane', session_id, delta: -1 });
  await chatNumber(0);
  await command(page, { type: 'swap_pane', session_id, delta: 1 });
  const zoomLine = page.locator('[data-zoom-line]');
  assert.equal(await zoomLine.count(), 0);
  await command(page, { type: 'zoom_pane', session_id, pane_id: claude });
  await chatNumber(1);
  const [line, zoomed] = await Promise.all(
    [zoomLine, chatPane].map((el) =>
      el.evaluate((el) => {
        const { x, y, width } = el.getBoundingClientRect();
        return { box: [x, y, width], z: Number(getComputedStyle(el).zIndex) };
      }),
    ),
  );
  assert.deepEqual(line.box, zoomed.box);
  assert(line.z > zoomed.z, 'the zoom line shows over the chat');
  await command(page, { type: 'update_config', update: { show_pane_titles: true } });
  await chatNumber(1);
  assert.equal(await chatPane.locator('[data-chat-header] [aria-label="Pane 1"]').count(), 0);
  await chatPane.getByText(/^\d+×\d+$/).waitFor();
  await command(page, { type: 'zoom_pane', session_id, pane_id: claude });
  await chatNumber(1);
  await command(page, { type: 'update_config', update: { show_pane_titles: false } });
  await chatNumber(1);

  // The context window's use is in the header, and on the chat's tile on Live agents.
  const contextText = (scope: Locator) => scope.locator('[data-chat-context]').first();
  await until(
    'the context in the header',
    async () => (await contextText(surface(page, claude)).textContent()) === '42k / 1M · 4%',
  );
  await contextText(surface(page, claude)).hover();
  await page.getByText('42,000 of 1,000,000 tokens in context (4% used)', { exact: true }).waitFor();
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn('/live');
  });
  await page
    .locator(`[data-agent-row="${claude}"]`)
    .getByRole('button', { name: 'Show live pane', exact: true })
    .click();
  const tile = page.locator(`[data-agent-tile="${claude}"]`);
  await until('the context on the tile', async () => (await contextText(tile).textContent()) === '42k / 1M · 4%');
  // The tile's Open chat has a key: i, back in the window with the chat shown.
  await page.locator('[data-pages-view]').focus();
  await settled(page);
  await expectPageHints(page, ['i: open chat']);
  await expectActionKeys(page);
  await page.keyboard.press('i');
  await page.locator('[data-pages-view]').waitFor({ state: 'detached' });
  await composer(page, claude).waitFor();

  section('chat tile states and transcript retention');
  await checkChatTile(page, claude);

  // Its effort is in the header, with the efforts its model takes.
  await surface(page, claude).getByRole('button', { name: 'max effort', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'low', checked: false, exact: true }).click();
  await surface(page, claude).getByRole('button', { name: 'low effort', exact: true }).waitFor();
  assert(
    chatLog('claude').some(
      (e) =>
        (e.control as { subtype?: string; settings?: { effortLevel?: string } } | undefined)?.settings?.effortLevel ===
        'low',
    ),
  );

  section('reading it over REST and MCP, and focus');
  // REST and MCP read it without deltas.
  const read = (await (await page.request.get(`${url}/api/panes/${claude}/chat`)).json()) as {
    live: boolean;
    state: { context: { used: number; size: number | null } | null };
    events: { type: string; text?: string }[];
  };
  assert(read.live);
  assert.deepEqual(read.state.context, { used: 42_000, size: 1_000_000 });
  assert(read.events.some((e) => e.type === 'assistant_message' && e.text === 'You said: hello there'));
  assert(!read.events.some((e) => e.type === 'assistant_delta'));

  // The input keeps focus through a turn, so the next message needs no click.
  await say(page, claude, 'keep focus');
  await shows(page, claude, 'You said: keep focus');
  await waitState(page, claude, 'done');
  assert(await composer(page, claude).evaluate((input) => input === document.activeElement), 'the input lost focus');
  // So does a popup over the chat's pane, once it closes. Behind it, the pane stays the active one.
  const dimmed = () => surface(page, claude).evaluate((el) => el.hasAttribute('data-pane-tinted'));
  assert(!(await dimmed()));
  const popupDone = join(agents, 'popup-done');
  const popup = await page.request.post(`${url}/api/panes/${claude}/popup`, {
    data: { command: { shell: `until [ -e '${popupDone}' ]; do sleep 0.1; done` } },
  });
  assert(popup.ok(), await popup.text());
  await page.waitForSelector('dialog[open] [data-popup]');
  await page.waitForFunction(() => document.activeElement?.closest('[data-popup]') != null);
  assert(!(await dimmed()), 'the pane behind a popup stays the active one');
  writeFileSync(popupDone, '');
  await page.waitForSelector('dialog[open] [data-popup]', { state: 'detached' });
  await until('the input focused after the popup', () =>
    composer(page, claude).evaluate((input) => input === document.activeElement),
  );

  section('a usage limit');
  // A usage limit pauses the chat: a banner and a waiting agent, not a
  // failure, until a second after the reset (the stack's resume delay),
  // when oodi prompts the agent to go on.
  const limitResumed = surface(page, claude).getByText('You said: Your usage limit has reset; continue where you left off.');
  const pauseBanner = surface(page, claude).locator('[data-chat-pause]');
  const releaseResume = holdLimitResumes(agents);
  await say(page, claude, 'hit the limit');
  await pauseBanner.waitFor();
  const stateToken = surface(page, claude).locator('[data-chat-state] [data-state-shape]');
  await surface(page, claude).locator('[data-chat-row="turn"] [data-state-shape="info"]').last().waitFor();
  assert.equal(await stateToken.getAttribute('data-state-shape'), 'pending');
  // A reset across local midnight includes the date before the time.
  assert.match(await pauseBanner.innerText(), /Usage limit reached · resumes at (?:.+, )?\d{1,2}:\d{2}/);
  await waitState(page, claude, 'waiting');
  const pausedStatus = (
    (await (await page.request.get(`${url}/api/agents`)).json()) as {
      pane_id: string;
      status: { message: string | null };
    }[]
  ).find((a) => a.pane_id === claude)?.status;
  assert.match(pausedStatus?.message ?? '', /^Usage limit reached · resumes at /, JSON.stringify(pausedStatus));
  releaseResume();
  await limitResumed.waitFor({ timeout: 20_000 });
  await pauseBanner.waitFor({ state: 'detached' });
  await waitState(page, claude, 'done');
  // Don't resume cancels the pause; the agent stays waiting on the user.
  const releaseCanceled = holdLimitResumes(agents);
  await say(page, claude, 'hit the limit');
  await pauseBanner.waitFor();
  await pauseBanner.getByRole('button', { name: "Don't resume", exact: true }).click();
  await pauseBanner.waitFor({ state: 'detached' });
  assert.equal(await stateToken.getAttribute('data-state-shape'), 'attention');
  releaseCanceled();
  // absence: past the reset and the resume delay, no resume comes.
  await page.waitForTimeout(5_000);
  assert.equal(await limitResumed.count(), 1, 'a canceled pause resumed');
  assert.equal(await agentState(page, claude), 'waiting');
  // Keep the pause through all sizes so only Resume now can send the prompt.
  await say(page, claude, 'hit the limit for manual resume');
  await pauseBanner.waitFor();
  await checkChatSizes(surface(page, claude), ['Resume now', "Don't resume"]);
  await pauseBanner.getByRole('button', { name: 'Resume now', exact: true }).click();
  await until('the second resume', async () => (await limitResumed.count()) === 2, 2_000);
  await pauseBanner.waitFor({ state: 'detached' });
  await waitState(page, claude, 'done');

  section('prompt suggestions');
  // Prompt suggestions: asked for, kept by the server, shown as ghost text
  // in the empty composer while idle; Tab takes one without sending it.
  assert.equal(args[args.indexOf('--prompt-suggestions') + 1], 'true', args.join(' '));
  const ghost = surface(page, claude).locator('[data-chat-suggestion]');
  const suggestion = async () =>
    (
      (await (await page.request.get(`${url}/api/panes/${claude}/chat`)).json()) as {
        state: { suggestion: string | null };
      }
    ).state.suggestion;
  await say(page, claude, 'suggest something');
  await shows(page, claude, 'You said: suggest something');
  await ghost.waitFor();
  assert.equal(await suggestion(), 'run the tests');
  await surface(page, claude)
    .locator('[data-chat-input][data-chat-ghost]')
    .getByText('run the tests', { exact: true })
    .waitFor();
  // Typing hides it; emptying the input brings it back.
  await page.keyboard.type('x');
  await ghost.waitFor({ state: 'detached' });
  await page.keyboard.press('Backspace');
  await ghost.waitFor();
  const prompts = () => chatLog('claude').filter((entry) => entry.prompt !== undefined).length;
  const sent = prompts();
  await page.keyboard.press('Tab');
  await until(
    'the suggestion in the input',
    async () => (await composer(page, claude).inputValue()).trim() === 'run the tests',
  );
  await ghost.waitFor({ state: 'detached' });
  assert(await composer(page, claude).evaluate((input) => input === document.activeElement), 'Tab moved focus');
  assert.equal(prompts(), sent, 'Tab sent the suggestion');
  // Sending clears it, for every tab.
  await page.keyboard.press('Enter');
  await shows(page, claude, 'You said: run the tests');
  await waitState(page, claude, 'done');
  assert.equal(await suggestion(), null);
  assert.equal(await ghost.count(), 0);
  // A long one stays on the input's one line, and Tab takes it whole.
  await say(page, claude, 'suggest long');
  await shows(page, claude, 'You said: suggest long');
  await ghost.waitFor();
  const placeholder = surface(page, claude)
    .locator('[data-chat-input][data-chat-ghost] > [aria-hidden="true"]')
    .first();
  const box = await placeholder.evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    clipped: el.scrollWidth > el.clientWidth,
  }));
  assert(box.clipped && box.height < 30, JSON.stringify(box));
  await page.keyboard.press('Tab');
  await until('the whole suggestion', async () =>
    (await composer(page, claude).inputValue()).trim().endsWith('and report back'),
  );
  await page.keyboard.press('Control+c');
  await until('an empty input', async () => (await composer(page, claude).inputValue()).trim() === '');
  // Sent before the host's echo arrives, a message hides it at once.
  await say(page, claude, 'suggest again');
  await shows(page, claude, 'You said: suggest again');
  await ghost.waitFor();
  const slow = await context.newPage();
  await slow.routeWebSocket(/\/ws\/chat\//, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => setTimeout(() => server.send(message), 1000));
  });
  await slow.goto(page.url());
  const slowGhost = surface(slow, claude).locator('[data-chat-suggestion]');
  await slowGhost.waitFor();
  // The pane's terminal, under the chat, leaves focus in the input once
  // its replay shows.
  await slow.locator(`[data-pane-id="${claude}"] [data-pane-terminal]`).waitFor();
  await waitForAsync(slow, async (pane) => !!document.activeElement?.closest(`[data-chat-pane="${pane}"]`), claude);
  await composer(slow, claude).fill('my own next prompt');
  await composer(slow, claude).press('Enter');
  assert.equal(await slowGhost.count(), 0, 'the suggestion showed before the echo');
  await composer(slow, claude).press('Tab');
  assert.equal((await composer(slow, claude).inputValue()).trim(), '');
  await shows(page, claude, 'You said: my own next prompt');
  await waitState(page, claude, 'done');
  await ghost.waitFor({ state: 'detached' });
  await slow.close();

  section('a permission request, across an upgrade');
  // A permission: the pane shows blocked until it's answered.
  await say(page, claude, 'ask permission');
  const card = surface(page, claude).locator('[data-chat-row="permission"]');
  await card.waitFor();
  await waitState(page, claude, 'blocked');
  // Permission blocks a running call. The status is part of its button's accessible name.
  const call = surface(page, claude).locator('[data-chat-row="tools"]').last();
  const waiting = call.getByRole('button', { name: /^Pending / });
  await waiting.locator('[data-status="pending"]').waitFor();
  assert.equal(await waiting.locator('[data-spinner], [data-state-shape]').count(), 0);
  assert.equal(await card.locator('[data-state-shape]').getAttribute('data-state-shape'), 'attention');
  // Another tab sees it too; the first answer wins.
  const other = await context.newPage();
  await other.goto(page.url());
  await surface(other, claude).locator('[data-chat-row="permission"]').waitFor();
  // Upgrade with a live permission request. The host and its protocol request survive.
  const info = await (await page.request.get(`${url}/api/info`)).json();
  const upgrade = await page.request.post(`${url}/api/server/upgrade`, { data: { executable: info.executable } });
  assert(upgrade.ok(), await upgrade.text());
  await until('the upgraded server', async () => {
    try {
      const current = await (await page.request.get(`${url}/api/info`)).json();
      return current.pid === info.pid && current.instance !== info.instance;
    } catch {
      return false;
    }
  });
  await waitState(page, claude, 'blocked');
  const monitor = await context.newPage();
  await monitor.goto(`${url}/live`);
  const preview = monitor.locator(`[data-agent-tile="${claude}"] [data-agent-chat]`);
  const permissionPreview = preview.getByText(/^Permission · .+/);
  await permissionPreview.waitFor();
  assert.equal(await preview.getByRole('button', { name: 'Allow once' }).count(), 0);
  assert.equal(await preview.getByRole('combobox').count(), 0);
  assert(
    await preview.evaluate((el) => {
      for (const item of el.querySelectorAll<HTMLElement>('a,button,[tabindex]')) {
        item.focus();
        if (el.contains(document.activeElement)) return false;
      }
      return true;
    }),
  );
  await surface(other, claude).getByRole('button', { name: 'Allow once', exact: true }).click();
  await permissionPreview.waitFor({ state: 'detached' });
  await preview.getByText('There is hello.txt').waitFor();
  await shows(page, claude, 'There is hello.txt');
  assert.equal(chatLog('claude').filter((entry) => entry.args).length, 1, 'the same agent survived the upgrade');
  await surface(other, claude).locator('[data-chat-row="permission"]').waitFor({ state: 'detached' });
  await card.waitFor({ state: 'detached' });
  await other.close();
  await checkChatLayout(surface(page, claude), ['Start dictation', 'Send']);
  // The tool call's row.
  const tools = surface(page, claude).locator('[data-chat-row="tools"]').first();
  await tools.waitFor();
  assert((await tools.innerText()).includes('ls'), await tools.innerText());
  await waiting.waitFor({ state: 'hidden' });

  section('a question and a plan');
  // A question.
  await say(page, claude, 'a question');
  await waitState(page, claude, 'blocked');
  const questionPreview = preview.getByText(/^Question · .+/);
  await questionPreview.waitFor();
  await preview.getByText('Red · Blue').waitFor();
  assert(
    await preview.locator('[data-agent-request]').evaluate((el) => {
      const tile = el.closest('[data-agent-chat]')!.getBoundingClientRect();
      const request = el.getBoundingClientRect();
      return request.top >= tile.top && Math.abs(request.bottom - tile.bottom) < 1;
    }),
  );
  const previewBox = (await preview.boundingBox())!;
  await monitor.mouse.click(previewBox.x + previewBox.width / 2, previewBox.y + previewBox.height / 2);
  await surface(monitor, claude).locator('[data-chat-row="question"]').waitFor();
  await monitor.close();
  await surface(page, claude).getByRole('button', { name: 'Blue', exact: true }).click();
  await shows(page, claude, 'You picked Blue.');

  await say(page, claude, 'four choices');
  const four = surface(page, claude).locator('[data-chat-requests]');
  const writeIn = four.getByLabel('Other answer');
  await writeIn.fill('Another approach');
  for (const [width, height] of [[243, 335], [173, 760]]) {
    await atChatSize(surface(page, claude), width, height, async () => {
      await checkChatLayout(surface(page, claude), [
        'Rewrite the module', 'Patch the existing one', 'Add a feature flag', 'Leave it alone for now', 'Answer', 'Skip',
      ], 24);
      const prompt = four.locator('[data-request-text]').getByText('Which approach?', { exact: true });
      assert(await prompt.evaluate((el) => {
        const text = el.getBoundingClientRect();
        const box = el.parentElement!.getBoundingClientRect();
        return text.top >= box.top && text.bottom <= box.bottom + 1;
      }), 'the question fits above the choices');
      assert.equal(await writeIn.inputValue(), 'Another approach');
    });
  }
  await four.getByRole('button', { name: 'Answer', exact: true }).click();
  await shows(page, claude, 'You picked Another approach.');

  // A plan is pinned.
  await say(page, claude, 'make a plan');
  const plan = surface(page, claude).locator('[data-chat-plan]');
  await plan.getByText('Plan · 1/3').waitFor();
  await plan.getByText('Write the fix').waitFor();

  section('narrow and compact chats');
  // In a narrow chat, rows with long unbroken words (a path, a URL) wrap them
  // rather than run past the transcript's edge.
  const wideViewport = page.viewportSize()!;
  const overflowing = () =>
    surface(page, claude).evaluate((root) => {
      const scroller = root.querySelector<HTMLElement>('[data-chat-scroller]')!;
      const edge = scroller.getBoundingClientRect().right;
      return [...root.querySelectorAll<HTMLElement>('[data-chat-row], [data-chat-row] *, [data-chat-plan] *')]
        .filter((el) => {
          // Code blocks scroll on purpose.
          if (el.closest('pre')) return false;
          const rect = el.getBoundingClientRect();
          const scrolls = ['auto', 'scroll'].includes(getComputedStyle(el).overflowX);
          return (rect.width > 0 && rect.right > edge + 0.5) || (scrolls && el.scrollWidth > el.clientWidth + 1);
        })
        .map((el) => `${el.closest('[data-chat-row]')?.getAttribute('data-chat-row') ?? 'plan'}: ${el.tagName} ${(el.textContent ?? '').slice(0, 30)}`);
    });
  const fits = (what: string) =>
    until(`${what} fits a narrow chat`, async () => (await overflowing()).length === 0).catch(async (error) => {
      throw new Error(`${error}: ${JSON.stringify(await overflowing())}`);
    });
  const layoutChat = surface(page, claude);
  // Start the size checks with an empty queue.
  await page.mouse.move(0, 0);
  await page.locator('[data-btm-toast]').filter({ hasText: 'Upgrading oodi' }).waitFor({ state: 'detached' });
  const idle = await checkChatSizes(layoutChat, ['Send']);
  await atChatSize(layoutChat, 200, 335, async () => {
    await checkChatLayout(layoutChat, ['Send'], 160);
    assert.equal((await layoutChat.locator('[data-chat-header]').boundingBox())!.height, 36);
  });
  await say(page, claude, 'slow job');
  await layoutChat.getByRole('button', { name: 'Stop', exact: true }).waitFor();
  const working = await checkChatSizes(layoutChat, ['Stop']);
  assert.deepEqual(working, idle);
  await composer(page, claude).fill('unsent steer');
  assert.deepEqual(await checkChatSizes(layoutChat, ['Send now', 'Stop', 'Send']), idle);
  await composer(page, claude).fill('');
  await composer(page, claude).press('Escape');
  await waitState(page, claude, 'done');
  await say(page, claude, 'a long path please');
  const request = layoutChat.locator('[data-chat-requests]');
  await request.getByText('Allow once', { exact: true }).waitFor();
  assert.deepEqual(
    await checkChatSizes(layoutChat, ['Allow once', 'Always allow', 'Deny', 'Inspect request', 'Stop']),
    working,
  );
  await atChatSize(layoutChat, 360, 200, async () => {
    await plan.locator('button[aria-expanded="false"]').waitFor();
    await checkChatLayout(layoutChat, ['Allow once', 'Always allow', 'Deny'], 12);
  });
  const reason = request.getByLabel('Reason for denying (optional)');
  await reason.fill('keep this reason');
  const inspect = request.getByRole('button', { name: 'Inspect request' });
  await inspect.press('Enter');
  const details = page.getByRole('dialog', { name: 'Permission' });
  await details.getByText(/x{60}\/key/).waitFor();
  await page.keyboard.press('Escape');
  await details.waitFor({ state: 'detached' });
  await inspect.and(page.locator(':focus')).waitFor();
  // A 400×371 split. Hit-test before scrolling.
  await page.setViewportSize({ width: 850, height: 400 });
  await settled(page);
  // Notifications may cover controls.
  await dismissNotifications(page);
  const checkCompactChat = () =>
    checkChatLayout(layoutChat, ['Allow once', 'Always allow', 'Deny', 'Inspect request', 'Start dictation', 'Stop']);
  await checkCompactChat();
  await layoutChat.locator('[data-chat-scroller]').evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
  await layoutChat.getByRole('button', { name: /^(Scroll to bottom|New messages)$/ }).waitFor();
  await inspect.press('Enter');
  await details.waitFor();
  await showChat(page, claude, false);
  // Role queries omit a modal under an inert chat even when it still blocks the terminal.
  await page.locator('dialog:modal').waitFor({ state: 'detached' });
  await settled(page);
  assert(
    !(await layoutChat
      .getByRole('button', { name: /^(Scroll to bottom|New messages)$/, includeHidden: true })
      .isVisible()),
  );
  await showChat(page, claude, true);
  await inspect.waitFor();
  await composer(page, claude).and(page.locator(':focus')).waitFor();
  await checkCompactChat();
  assert.equal(await page.locator('dialog:modal').count(), 0);
  assert.equal(await reason.inputValue(), 'keep this reason');
  await page.setViewportSize({ width: 360, height: wideViewport.height });
  await settled(page);
  const planEntry = surface(page, claude).locator('[data-chat-plan]').getByText('Read /var/folders');
  if (!(await planEntry.isVisible()))
    await surface(page, claude).locator('[data-chat-plan]').getByText('Plan · 0/1').click();
  await planEntry.waitFor();
  await surface(page, claude).getByText('Thought', { exact: true }).last().click();
  await surface(page, claude).locator('[data-chat-row="thinking"]').getByText('Looking at /var/folders').waitFor();
  await fits('a permission card');
  await layoutChat.locator('[data-chat-plan]').getByText('Plan · 0/1').click();
  await page.setViewportSize(wideViewport);
  await settled(page);
  await request.getByRole('button', { name: 'Allow once' }).click();
  const question = layoutChat.locator('[data-chat-row="question"]');
  await question.waitFor();
  await question.getByLabel('Other answer').fill('maybe');
  assert.deepEqual(await checkChatSizes(layoutChat, ['Yes', 'No', 'Skip', 'Answer', 'Stop']), working);
  await question.getByLabel('Other answer').fill('');
  await page.setViewportSize({ width: 360, height: wideViewport.height });
  await settled(page);
  await fits('a question card');
  const cardEdge = await question.locator('[data-chat-request]').evaluate((card) => ({
    right: card.getBoundingClientRect().right,
    edge: card.closest('[data-chat-scroller]')!.getBoundingClientRect().right,
  }));
  assert(cardEdge.right <= cardEdge.edge, JSON.stringify(cardEdge));
  await question.getByRole('button', { name: 'Yes', exact: true }).click();
  await shows(page, claude, 'You picked Yes.');
  await shows(page, claude, 'Removed');
  await waitState(page, claude, 'done');
  await fits('a finished question, tool rows, and markdown');
  await page.setViewportSize(wideViewport);
  await settled(page);

  section('Markdown and math');
  // Markdown renders without raw HTML or remote images; links open apart.
  await say(page, claude, 'markdown please');
  await surface(page, claude).getByRole('link', { name: 'link', exact: true }).waitFor();
  const markdown = await surface(page, claude).evaluate((root) => ({
    images: [...root.querySelectorAll('img')].map((img) => img.getAttribute('src')),
    bold: [...root.querySelectorAll('b')].length,
    link: root.querySelector<HTMLAnchorElement>('a[href^="https://example.com"]:not([href$=".png"])')?.rel ?? null,
    xss: (window as { __chatXss?: number }).__chatXss ?? null,
  }));
  assert(!markdown.images.some((src) => src?.startsWith('https://example.com')), JSON.stringify(markdown));
  assert.equal(markdown.bold, 0);
  assert.equal(markdown.xss, null);
  assert(markdown.link?.includes('noopener'), JSON.stringify(markdown));
  await waitState(page, claude, 'done');
  // Math renders only once toggled, from the header or the toggle-latex key.
  const katex = () => surface(page, claude).evaluate((root) => root.querySelectorAll('.katex').length);
  assert.equal(await katex(), 0);
  await shows(page, claude, 'Euler: $e^{i\\pi} + 1 = 0$');
  const mathToggle = surface(page, claude).getByRole('button', { name: 'Render LaTeX' });
  await mathToggle.click();
  await until('math rendered', async () => (await katex()) === 3);
  assert.equal(await surface(page, claude).locator('.katex-display').count(), 1);
  // A formula too wide for the pane scrolls within the message.
  const wide = await surface(page, claude).evaluate((root) => {
    const span = [...root.querySelectorAll<HTMLElement>('[data-chat-math-inline]')].find((s) =>
      s.textContent?.includes('a30'),
    )!;
    return {
      right: span.getBoundingClientRect().right,
      edge: root.getBoundingClientRect().right,
      scrolls: span.scrollWidth > span.clientWidth,
    };
  });
  assert(wide.right <= wide.edge && wide.scrolls, JSON.stringify(wide));
  // In narrow panes the header wraps, keeping its controls inside.
  const viewport = page.viewportSize()!;
  for (const width of [viewport.width, 320, 280]) {
    await page.setViewportSize({ width, height: viewport.height });
    if (width === 320) await surface(page, claude).getByRole('button', { name: 'Chat settings' }).click();
    // Its menus wrap rather than truncate.
    await until(`header menus untruncated at ${width}px`, () =>
      surface(page, claude).evaluate((root) =>
        [...root.querySelectorAll<HTMLElement>('[data-chat-header] button *')].every(
          (el) => el.scrollWidth <= el.clientWidth,
        ),
      ),
    );
    for (const name of ['Render LaTeX', 'Chat actions', 'low effort']) {
      const button = surface(page, claude).getByRole('button', { name, exact: true });
      await until(`${name} inside the pane at ${width}px`, () =>
        button.evaluate((button) => {
          const pane = button.closest('[data-chat-pane]')!.getBoundingClientRect();
          const rect = button.getBoundingClientRect();
          return rect.width > 0 && rect.left >= pane.left && rect.right <= pane.right;
        }),
      );
    }
    if (width < viewport.width)
      assert(!(await surface(page, claude).locator('[data-chat-context]').isVisible()), `context hidden at ${width}px`);
  }
  // There the effort is still picked from the header.
  await surface(page, claude).getByRole('button', { name: 'low effort', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'max', checked: false, exact: true }).click();
  await until('max effort from a narrow header', () =>
    chatLog('claude').some(
      (e) => (e.control as { settings?: { effortLevel?: string } } | undefined)?.settings?.effortLevel === 'max',
    ),
  );
  await surface(page, claude).getByRole('button', { name: 'max effort', exact: true }).waitFor();
  await surface(page, claude).getByRole('button', { name: 'Chat settings' }).click();
  await mathToggle.click();
  await until('math source shown', async () => (await katex()) === 0);
  await page.setViewportSize(viewport);
  // A failed KaTeX load turns math back off, and turning it on retries.
  const offline = await context.newPage();
  await offline.route('**/katexRender*', (route) => route.abort());
  await offline.goto(page.url());
  await shows(offline, claude, 'Euler: $e^{i\\pi} + 1 = 0$');
  const offlineToggle = surface(offline, claude).getByRole('button', { name: 'Render LaTeX' });
  await offlineToggle.click();
  await offline.getByText("Couldn't load the LaTeX renderer", { exact: true }).waitFor();
  await until('the toggle off', async () => (await offlineToggle.getAttribute('aria-pressed')) === 'false');
  await offline.unroute('**/katexRender*');
  // The toast covers the header's corner.
  await offline.getByRole('button', { name: 'Dismiss notification' }).click();
  await offline.locator('[data-toast-id]').waitFor({ state: 'detached' });
  await offlineToggle.click();
  await until(
    'math rendered after a retry',
    async () => (await surface(offline, claude).evaluate((root) => root.querySelectorAll('.katex').length)) === 3,
  );
  await offline.close();

  section('paths, Esc and Send now');
  // The compact chat test scrolled up. Start here following, before focusing a tool by keyboard.
  const scroller = surface(page, claude).locator('[data-chat-scroller]');
  const jumpToLatest = surface(page, claude).getByRole('button', { name: /^(Scroll to bottom|New messages)$/ });
  if (await jumpToLatest.isVisible()) await jumpToLatest.click();
  await until('following before the edit', async () => {
    const { follow, gap } = await scroller.evaluate(scrollDetails);
    return follow && gap < 1;
  });
  // An edit's path opens in the native editor.
  await say(page, claude, 'edit it');
  await shows(page, claude, 'Edited hello.txt.');
  const edited = surface(page, claude).locator('[data-chat-row="tools"]').last();
  const edit = edited.getByRole('button', { name: /Complete .*\+1 -1 .*hello.txt/ });
  await edit.press('Enter');
  await edited.getByRole('group', { name: /hello.txt/ }).getByText('+Hello, world.').waitFor();
  await edit.press('Space');
  await edited.getByRole('link', { name: /hello.txt/ }).first().press('Enter');
  const editor = page.locator(`[data-editor-pane="${claude}"]`);
  await editor.waitFor({ state: 'visible' });
  await editor.locator('.cm-content').waitFor();
  await editor.locator('.cm-content').click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Show chat', exact: true }).first().click();
  await surface(page, claude).waitFor({ state: 'visible' });

  // Esc interrupts a turn.
  await say(page, claude, 'something slow');
  await surface(page, claude).getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await composer(page, claude).press('Escape');
  await shows(page, claude, 'Interrupted');

  // A prompt during a turn goes to Claude at once, which runs it after an interrupt.
  await say(page, claude, 'something slow again');
  await surface(page, claude).getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await surface(page, claude)
    .locator('[data-chat-input]')
    .getByText(/^Steer the turn, or (Ctrl|Cmd)\+Enter to send now…$/)
    .waitFor();
  await say(page, claude, 'and steer it');
  await shows(page, claude, 'Sent during a turn');
  await until('the steer written', () => chatLog('claude').some((e) => e.prompt === 'and steer it'));
  await clickInPlace(surface(page, claude).getByRole('button', { name: 'Stop', exact: true }).first(), false);
  await shows(page, claude, 'You said: and steer it');
  await waitState(page, claude, 'done');
  const afterStop = await scroller.evaluate(scrollDetails);
  assert(afterStop.follow, `following after Stop: ${JSON.stringify(afterStop)}`);

  // Ctrl+Enter during a turn sends now: the turn ends, and the message is answered.
  await say(page, claude, 'something slow once more');
  await surface(page, claude).getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await clickInPlace(composer(page, claude));
  // With a command picked in the `/` menu, which takes a plain Enter.
  await page.keyboard.type('answer this now /re');
  await page.getByRole('option', { name: /review/ }).first().waitFor();
  await surface(page, claude).getByRole('button', { name: 'Send now', exact: true }).waitFor();
  // An IME still using the key (key code 229) gets it: nothing is sent.
  await composer(page, claude).evaluate((input) =>
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, keyCode: 229, bubbles: true, cancelable: true }),
    ),
  );
  await settled(page);
  // Sending would have emptied the box at once.
  assert.equal((await composer(page, claude).inputValue()).trim(), 'answer this now /re');
  await page.keyboard.press('Control+Enter');
  await shows(page, claude, 'Sent now');
  await until('the prompt sent now', () =>
    chatLog('claude').some((e) => e.prompt === 'answer this now /re' && e.priority === 'now'),
  );
  await shows(page, claude, 'Stopped for the next message');
  await shows(page, claude, 'You said: answer this now /re');
  await waitState(page, claude, 'done');
  // With no turn running, it sends as Enter does.
  await clickInPlace(composer(page, claude));
  await page.keyboard.type('no turn now');
  await page.keyboard.press('Control+Enter');
  await shows(page, claude, 'You said: no turn now');
  assert(chatLog('claude').some((e) => e.prompt === 'no turn now' && !e.priority));
  await waitState(page, claude, 'done');

  // send_prompt goes to the chat, and waits for its reply.
  const prompt = await page.request.post(`${url}/api/panes/${claude}/prompt`, {
    data: { prompt: 'from automation', timeout_ms: 20_000 },
  });
  assert(prompt.ok(), await prompt.text());
  const outcome = (await prompt.json()) as { started: boolean; screen: string | null };
  assert(outcome.started, JSON.stringify(outcome));
  assert.equal(outcome.screen, 'You said: from automation');

  section('background work');
  // Background work outlives its turn: the agent waits, then resumes by itself.
  for (const resumeWhileAway of [false, true]) {
    await say(page, claude, 'start background work');
    const waiting = surface(page, claude).locator('[data-chat-waiting]');
    await waiting.waitFor();
    assert.equal(await waiting.innerText(), 'Waiting on 1 shell');
    // Gray, with the dashed ring of what resumes by itself.
    assert.equal(await waiting.getAttribute('data-color'), 'gray');
    await waiting.locator('[data-state-shape="pending"]').waitFor();
    await waitState(page, claude, 'waiting');
    const listed = (await (await page.request.get(`${url}/api/agents`)).json()) as {
      pane_id: string;
      status: { background: string | null };
    }[];
    assert.equal(listed.find((a) => a.pane_id === claude)?.status.background, '1 shell');
    // Look away while the Stop hook arrives, then read the waiting chat.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true });
      window.dispatchEvent(new Event('blur'));
    });
    await settled(page);
    const stop = await page.request.post(`${url}/api/panes/${claude}/notify`, {
      data: { agent: 'claude', hook_event_name: 'Stop', last_assistant_message: 'Watching CI' },
    });
    assert.equal(stop.status(), 204);
    const toast = page.locator('[data-btm-toast]').filter({ hasText: 'Claude is waiting on 1 shell' });
    await toast.waitFor({ timeout: 5000 });
    assert.match(await toast.innerText(), /Watching CI/);
    const unread = () =>
      page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const session = useStore.getState().allSessions[0];
        const win = session.windows[session.active_window];
        return win.panes[win.active_pane].unread != null;
      });
    assert(await unread());
    const returnToChat = async () => {
      await page.evaluate(() => {
        delete (document as { hasFocus?: unknown }).hasFocus;
        window.dispatchEvent(new Event('focus'));
      });
      await until('waiting chat acknowledged', async () => !(await unread()));
      await toast.waitFor({ state: 'detached', timeout: 5000 });
    };
    if (!resumeWhileAway) {
      await returnToChat();
      assert.equal(await agentState(page, claude), 'waiting');
    }

    // Its own resumption would look like a waited-for prompt's turn.
    const busy = await page.request.post(`${url}/api/panes/${claude}/prompt`, {
      data: { prompt: 'hi', timeout_ms: 1_000 },
    });
    assert.equal(busy.status(), 409, await busy.text());
    writeFileSync(join(agents, 'background-done'), '');
    await shows(page, claude, 'The background job finished.');
    await waitState(page, claude, 'done');
    await waiting.waitFor({ state: 'detached' });

    if (resumeWhileAway) {
      assert(await unread());
      await returnToChat();
    }
  }

  section('the terminal under the chat and New messages');
  // The terminal under the chat shows the transcript too.
  await surface(page, claude).getByRole('button', { name: 'Show the terminal', exact: true }).click();
  await surface(page, claude).waitFor({ state: 'hidden' });
  const screen = await (await page.request.get(`${url}/api/panes/${claude}/capture`)).text();
  assert(screen.includes('from automation'), screen);
  assert(screen.includes('background: 1 shell'), screen);
  await page.getByRole('button', { name: 'Show chat', exact: true }).first().click();
  await surface(page, claude).waitFor({ state: 'visible' });

  // A reply while scrolled up shows New messages, which goes once scrolled back down.
  const newMessages = surface(page, claude).getByRole('button', { name: 'New messages', exact: true });
  await until('a scrollable chat', () => scroller.evaluate((el) => el.scrollHeight > el.clientHeight + 200));
  // It starts out following the newest message.
  let latest: ReturnType<typeof scrollDetails>;
  await poll(
    async () => {
      latest = await scroller.evaluate(scrollDetails);
      return latest.follow && latest.gap < 10;
    },
    { timeout: 20_000, interval: 100, message: () => `following the newest: ${JSON.stringify(latest)}` },
  );
  assert(!(await newMessages.isVisible()), 'New messages while following');
  // Scrolled directly: under the pointer, a code block or formula may take the wheel.
  const scrollTo = (top: 'top' | 'bottom') =>
    scroller.evaluate((el, top) => el.scrollTo({ top: top === 'top' ? 0 : el.scrollHeight, behavior: 'instant' }), top);
  // The chat stops following in its (async) scroll listener, which shows the button.
  const unlocked = () =>
    surface(page, claude).evaluate((root) => {
      const button = root.querySelector('[aria-label="Scroll to bottom"]');
      const el = root.querySelector('[data-chat-scroller]')!;
      return !el.hasAttribute('data-chat-following') && !!button && !button.closest('[inert]');
    });
  await scroller.evaluate((el) => el.scrollTo({ top: 120, behavior: 'instant' }));
  await until('scrolled up', () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight > 200));
  await until('unlocked', unlocked);
  const switchScrolledChat = async (name: string) => {
    const button = layoutChat.getByRole('button', { name, exact: true });
    const toggle = layoutChat.getByRole('button', { name: 'Show the terminal' });
    for (const reducedMotion of ['no-preference', 'reduce'] as const) {
      await page.emulateMedia({ reducedMotion });
      await button.focus();
      await settled(page);
      const top = await scroller.evaluate((el) => el.scrollTop);
      // Keep focus on the scroll button through the toggle. Inspect the first hidden
      // frame before a fade can finish. Role queries already omit the inert chat.
      const hidden = await toggle.evaluate(async (toggle, name) => {
        const chat = toggle.closest('[data-chat-pane]')!;
        const control = chat.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
        const box = control.getBoundingClientRect();
        toggle.click();
        await new Promise(requestAnimationFrame);
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return (
          chat.hasAttribute('inert') && getComputedStyle(control).visibility === 'hidden' && !!hit && !chat.contains(hit)
        );
      }, name);
      assert(hidden, name + ' over the terminal with ' + reducedMotion);
      await settled(page);
      const pill = layoutChat.getByRole('button', { name, exact: true, includeHidden: true });
      assert(!(await pill.isVisible()));
      await pill.evaluate((el) => el.focus());
      assert(!(await layoutChat.evaluate((el) => el.contains(document.activeElement))));
      await page.getByRole('button', { name: 'Show chat', exact: true }).first().click();
      await composer(page, claude).and(page.locator(':focus')).waitFor();
      await button.waitFor();
      assert.equal(await scroller.evaluate((el) => el.scrollTop), top);
    }
  };
  await switchScrolledChat('Scroll to bottom');
  await layoutChat.getByRole('button', { name: 'Scroll to bottom' }).click();
  await until('jumped to latest', () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 10));
  await page.emulateMedia({ reducedMotion: null });
  await scrollTo('top');
  await until('unlocked after jumping', unlocked);
  await checkComposerDock(composer(page, claude));
  // WebKit matches the media query, but forces no colors.
  if (browser.browserType() === chromium) {
    await page.emulateMedia({ forcedColors: 'active' });
    await checkComposerDock(composer(page, claude), true);
    await page.emulateMedia({ forcedColors: null });
  }
  const away = await page.request.post(`${url}/api/panes/${claude}/prompt`, {
    data: { prompt: 'while away', timeout_ms: 20_000 },
  });
  assert(away.ok(), await away.text());
  await newMessages.waitFor();
  await switchScrolledChat('New messages');
  await page.emulateMedia({ reducedMotion: null });
  await scrollTo('bottom');
  await newMessages.waitFor({ state: 'hidden' });
  const atBottom = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 10);
  await until('following again', atBottom);
  // Following again, the next reply stays in view without New messages.
  const next = await page.request.post(`${url}/api/panes/${claude}/prompt`, {
    data: { prompt: 'while following', timeout_ms: 20_000 },
  });
  assert(next.ok(), await next.text());
  await shows(page, claude, 'You said: while following');
  await settled(page);
  // absence: following, the reply must not raise New messages.
  await page.waitForTimeout(300);
  assert(!(await newMessages.isVisible()), 'New messages while following');
  await until('following the reply', atBottom);
  // Clicked while the reply streams, it reaches the bottom and follows it.
  await scrollTo('top');
  await until('scrolled up again', () => scroller.evaluate((el) => el.scrollTop < 1));
  await until('unlocked again', unlocked);
  const long = page.request.post(`${url}/api/panes/${claude}/prompt`, {
    data: { prompt: 'a long reply', timeout_ms: 20_000 },
  });
  await newMessages.click();
  await until('following the stream', () =>
    scroller.evaluate(
      (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 10 && el.hasAttribute('data-chat-following'),
    ),
  );
  assert((await long).ok());
  await shows(page, claude, 'Line 59 of a long reply.');
  await until('at the end of the stream', atBottom);
  assert(!(await newMessages.isVisible()), 'New messages after following the stream');

  await checkChatEviction(page, claude);

  // /compact and /clear divide the transcript; the rows above fade, as the agent no longer sees them.
  const slash = async (text: string) => {
    await say(page, claude, text);
    // Enter may first pick the command from its menu.
    await settled(page);
    if ((await composer(page, claude).inputValue()).trim()) await composer(page, claude).press('Enter');
  };
  const reset = (text: string) => surface(page, claude).locator('[data-chat-row="reset"]', { hasText: text });
  await slash('/compact');
  await reset('Context compacted').waitFor({ timeout: 20_000 });
  await slash('/clear');
  await reset('Context cleared').waitFor({ timeout: 20_000 });
  await say(page, claude, 'after the clear');
  await shows(page, claude, 'You said: after the clear');
  const opacity = (text: string) =>
    surface(page, claude)
      .locator('[data-chat-row]', { hasText: text })
      .last()
      .evaluate((row) => getComputedStyle(row).opacity);
  assert.equal(await opacity('You said: from automation'), '0.6');
  assert.equal(await opacity('Context compacted'), '0.6');
  assert.equal(await opacity('Context cleared'), '1');
  assert.equal(await opacity('You said: after the clear'), '1');
  // The pane prints it too.
  const printed = await (await page.request.get(`${url}/api/panes/${claude}/capture`)).text();
  assert(printed.includes('── context cleared ──'), printed);
  // The cleared conversation is a new session, which Resume and the TUI continue.
  const cleared = (await (await page.request.get(`${url}/api/panes/${claude}/chat`)).json()) as {
    session_id: string;
    events: { type: string; kind?: string }[];
  };
  assert.notEqual(cleared.session_id, (read as unknown as { session_id: string }).session_id);
  assert(cleared.events.some((e) => e.type === 'context_reset' && e.kind === 'cleared'));

  section('a reload and a server restart');
  // A draft survives reload in its own tab.
  await clickInPlace(composer(page, claude));
  await page.keyboard.type('unsent draft');
  const secondTab = await context.newPage();
  await secondTab.goto(page.url());
  await composer(secondTab, claude).waitFor();
  assert(!(await composer(secondTab, claude).inputValue()).includes('unsent draft'));
  await secondTab.close();
  await page.reload();
  await surface(page, claude).waitFor();
  await until('the kept draft', async () => (await composer(page, claude).inputValue()) === 'unsent draft');
  await composer(page, claude).fill('');

  // A server restart restores the transcript read-only until Resume.
  const session = cleared;
  const shutdown = await page.request.post(`${url}/api/server/shutdown`);
  assert(shutdown.ok(), await shutdown.text());
  await until(
    'the restarted server',
    async () => {
      try {
        const current = await (await page.request.get(`${url}/api/info`)).json();
        return current.pid !== info.pid;
      } catch {
        return false;
      }
    },
    30_000,
  );
  await surface(page, claude).getByRole('button', { name: 'Resume', exact: true }).waitFor({ timeout: 20_000 });
  try {
    await shows(page, claude, 'You said: from automation');
    await reset('Context cleared').waitFor();
  } catch (error) {
    const restored = await (await page.request.get(`${url}/api/panes/${claude}/chat`)).json();
    assert.fail(
      `Missing restored history (${restored.events?.length} saved events): ${await surface(page, claude).innerText()}\n${error}`,
    );
  }
  await checkChatSizes(layoutChat, ['Resume']);
  await surface(page, claude).getByRole('button', { name: 'Resume', exact: true }).click();
  await surface(page, claude)
    .getByRole('button', { name: 'Resume', exact: true })
    .waitFor({ state: 'detached', timeout: 20_000 });
  const lastArgs = () =>
    chatLog('claude')
      .filter((entry) => entry.args)
      .at(-1)!.args as string[];
  await until('the resumed agent', () => lastArgs().includes('--resume'));
  const resumed = lastArgs();
  assert(resumed.includes('--resume'), resumed.join(' '));
  assert(session.session_id && resumed.includes(session.session_id), resumed.join(' '));
  await say(page, claude, 'back again');
  await shows(page, claude, 'You said: back again');
  await shows(page, claude, 'You said: hello there');

  section('the Claude TUI, and Codex');
  // Continue in the TUI: the chat goes, the agent's TUI runs in the pane.
  await surface(page, claude).getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Continue in the TUI', exact: true }).click();
  await surface(page, claude).waitFor({ state: 'detached', timeout: 20_000 });
  const tui = async () => (await page.request.get(`${url}/api/panes/${claude}/capture`)).text();
  await until('the TUI', async () => (await tui()).includes(`Resumed claude session ${session.session_id}`));

  // Split the first pane again with the Claude TUI still beside it.
  const codex = await createChat(page, { pane_id: first, agent: 'codex', prompt: 'hello' });
  await shows(page, codex, 'You said: hello');
  await waitState(page, codex, 'done');
  await checkSplitHeader(page, codex, 'async question');
  // Send the surviving draft. A prompt during a turn steers Codex.
  await page.keyboard.press('Enter');
  await waitState(page, codex, 'blocked');
  await shows(page, codex, 'Sleep for 30s');
  await surface(page, codex).getByRole('button', { name: 'Blue', exact: true }).click();
  await shows(page, codex, 'Received Blue');
  await waitState(page, codex, 'done');
  await say(page, codex, 'async question then finish');
  await shows(page, codex, 'Reply when ready.');
  await surface(page, codex).getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'hidden' });
  await waitState(page, codex, 'blocked');
  await surface(page, codex).getByRole('button', { name: 'Red', exact: true }).click();
  await shows(page, codex, 'You said: Red');
  await waitState(page, codex, 'done');
  await say(page, codex, 'something slow');
  await surface(page, codex).getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await say(page, codex, 'and also this');
  await shows(page, codex, 'Sent during a turn');
  await until('the steer', () => chatLog('codex').some((e) => e.steer === 'and also this'));
  await clickInPlace(surface(page, codex).getByRole('button', { name: 'Stop', exact: true }).first(), false);
  await shows(page, codex, 'Interrupted');
  // Send now, as touch screens do: Codex's turn is interrupted, then the message starts one.
  await say(page, codex, 'something slow');
  await surface(page, codex).getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await clickInPlace(composer(page, codex));
  await page.keyboard.type('now please');
  await clickInPlace(surface(page, codex).getByRole('button', { name: 'Send now', exact: true }), false);
  await shows(page, codex, 'Stopped for the next message');
  await shows(page, codex, 'You said: now please');
  await waitState(page, codex, 'done');
  await say(page, codex, 'ask permission');
  await surface(page, codex).getByRole('button', { name: 'Allow once', exact: true }).click();
  await shows(page, codex, 'There is **hello.txt**'.replace(/\*/g, ''));
  // Its mode changes with the next turn, keeping the sandbox Codex merged from the user's config.
  const codexMode = (name: string) => surface(page, codex).getByRole('button', { name, exact: true });
  await showSettings(surface(page, codex));
  await codexMode('Auto').click();
  await page.getByRole('menuitemradio', { name: 'Auto', checked: true, exact: true }).waitFor();
  await page.getByRole('menuitemradio', { name: 'Ask', checked: false, exact: true }).click();
  await say(page, codex, 'hello codex');
  await codexMode('Ask').waitFor();
  const switched = chatLog('codex').findLast((e) => e.mode)?.mode as Record<string, unknown>;
  assert.equal(switched.approvalPolicy, 'untrusted');
  assert.equal(switched.approvalsReviewer, 'user');
  assert.deepEqual(switched.sandboxPolicy, {
    type: 'workspaceWrite',
    writableRoots: ['/fake-root'],
    networkAccess: true,
  });
  // A nearly full context shows as a warning.
  await say(page, codex, 'full context');
  const codexContext = surface(page, codex).locator('[data-chat-context]');
  await until('the full context', async () => (await codexContext.textContent()) === '850k / 1M · 85%');
  assert.match((await codexContext.getAttribute('class')) ?? '', /\btext-warning\b/);

  // A model without efforts, named as it resolves, offers none.
  const haiku = await createChat(page, {
    pane_id: first,
    agent: 'claude',
    model: 'fake-haiku-1',
    prompt: 'hello haiku',
  });
  await shows(page, haiku, 'You said: hello haiku');
  await until('the model read as taking no effort', async () => {
    const read = (await (await page.request.get(`${url}/api/panes/${haiku}/chat`)).json()) as {
      events: { type: string; info?: { efforts: string[] | null } }[];
    };
    return read.events.some((e) => e.type === 'session_info' && e.info?.efforts?.length === 0);
  });
  await showSettings(surface(page, haiku));
  assert.equal(
    await surface(page, haiku)
      .getByRole('button', { name: /effort$/ })
      .count(),
    0,
  );
  await surface(page, haiku).getByRole('button', { name: 'Chat actions', exact: true }).click();
  assert.equal(await page.getByRole('menuitem', { name: /^Effort/ }).count(), 0);
  await page.getByRole('menuitem', { name: 'End the chat and close the pane', exact: true }).click();
  await page.locator(`[data-pane-id="${haiku}"]`).first().waitFor({ state: 'detached', timeout: 20_000 });

  section('Ctrl+C and Ctrl+D');
  // Ctrl+C stops a turn, else clears the input, else closes the pane when pressed twice.
  const keys = await createChat(page, { pane_id: first, agent: 'claude', prompt: 'hello keys' });
  await shows(page, keys, 'You said: hello keys');
  await waitState(page, keys, 'done');
  const keysInput = composer(page, keys);
  const hint = surface(page, keys).locator('[data-chat-hint]');
  const paneOf = (pane: string) => page.locator(`[data-pane-id="${pane}"]`).first();
  await say(page, keys, 'something slow');
  await surface(page, keys).getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await keysInput.press('Control+c');
  await shows(page, keys, 'Interrupted');
  await waitState(page, keys, 'done');
  assert.equal(await hint.count(), 0, 'stopping a turn arms nothing');
  // The stop didn't count: the next press only arms, and the hint times out.
  await keysInput.press('Control+c');
  await hint.getByText('Press Ctrl+C again to close', { exact: true }).waitFor();
  await hint.waitFor({ state: 'detached', timeout: 5_000 });
  await keysInput.press('Control+c');
  await hint.getByText('Press Ctrl+C again to close', { exact: true }).waitFor();
  // Another key disarms.
  await keysInput.press('ArrowLeft');
  await hint.waitFor({ state: 'detached', timeout: 5_000 });
  // The empty hint's live region takes no room.
  const status = surface(page, keys).locator('[data-chat-status]');
  assert.equal(await status.evaluate((node) => node.getBoundingClientRect().height), 0);
  // A layout without Latin letters: Ctrl+C by its key's position.
  await keysInput.evaluate((input) =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'с', code: 'KeyC', ctrlKey: true, bubbles: true })),
  );
  await hint.getByText('Press Ctrl+C again to close', { exact: true }).waitFor();
  await keysInput.press('ArrowLeft');
  await hint.waitFor({ state: 'detached', timeout: 5_000 });
  // A held key is one press: its repeats only arm.
  await page.keyboard.down('Control');
  for (let i = 0; i < 3; i++) await page.keyboard.down('c');
  await page.keyboard.up('c');
  await page.keyboard.up('Control');
  await hint.getByText('Press Ctrl+C again to close', { exact: true }).waitFor();
  // Closing would be a control command, ahead of settled's ping.
  await settled(page);
  assert.equal(await paneOf(keys).count(), 1, 'a held Ctrl+C keeps the pane');
  await keysInput.press('ArrowLeft');
  await hint.waitFor({ state: 'detached', timeout: 5_000 });
  // Text is cleared.
  await page.keyboard.type('a draft');
  await keysInput.press('Control+c');
  await until('the input cleared', async () => (await keysInput.inputValue()).trim() === '');
  assert.equal(await hint.count(), 0);
  // A selection, in the transcript or the input, leaves Ctrl+C to copying.
  await page.keyboard.type('keep me');
  for (const where of ['transcript', 'input']) {
    const focused = await keysInput.evaluate((input, where) => {
      if (where === 'input') (input as HTMLTextAreaElement).select();
      else
        document.getSelection()!.selectAllChildren(
          [...input.closest('[data-chat-pane]')!.querySelectorAll('*')].find(
            (el) => !el.children.length && el.textContent?.includes('You said: hello keys'),
          )!,
        );
      return document.activeElement === input;
    }, where);
    assert(focused, `the input kept focus with a selection in the ${where}`);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+c');
    assert.equal(await hint.count(), 0, `a selection in the ${where}`);
    assert((await keysInput.inputValue()).includes('keep me'), where);
  }
  await keysInput.evaluate((input) => (input as HTMLTextAreaElement).setSelectionRange(0, 0));
  await keysInput.press('Control+c');
  await until('the input cleared', async () => (await keysInput.inputValue()).trim() === '');
  // Idle and empty, a second press ends the chat and closes its pane.
  await keysInput.press('Control+c');
  await hint.getByText('Press Ctrl+C again to close', { exact: true }).waitFor();
  await keysInput.press('Control+c');
  await paneOf(keys).waitFor({ state: 'detached', timeout: 20_000 });

  // A task's chat doesn't close; Ctrl+D in an empty input closes others too.
  const owned = await createChat(page, { pane_id: first, agent: 'claude', prompt: 'hello task' });
  await shows(page, owned, 'You said: hello task');
  await waitState(page, owned, 'done');
  const setTasks = (pane: string | null) =>
    page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.setState({
        // Enough of a task for the sidebar's task counts too.
        tasks: pane
          ? [
              {
                id: 999,
                phase: 'running',
                attention: null,
                steps: [{ kind: 'implement', launched: true }],
                planner_pane: null,
                implementer_pane: pane,
              },
            ]
          : [],
      });
    }, pane);
  await setTasks(owned);
  const ownedInput = composer(page, owned);
  const ownedHint = surface(page, owned).locator('[data-chat-hint]');
  await ownedInput.click();
  await ownedInput.press('Control+c');
  await ownedHint.getByText('This chat belongs to a task', { exact: true }).waitFor();
  await ownedInput.press('Control+c');
  // Closing would be a control command, ahead of settled's ping.
  await settled(page);
  await ownedHint.getByText('This chat belongs to a task', { exact: true }).waitFor();
  assert.equal(await paneOf(owned).count(), 1, "the task's chat stays");
  await setTasks(null);
  await ownedInput.press('Control+d');
  await ownedHint.getByText('Press Ctrl+D again to close', { exact: true }).waitFor();
  await ownedInput.press('Control+d');
  await paneOf(owned).waitFor({ state: 'detached', timeout: 20_000 });

  section('an ended chat');
  // An agent that died leaves an ended chat, which Ctrl+C still closes.
  const crashed = await createChat(page, { pane_id: first, agent: 'claude', prompt: 'hello ended' });
  await shows(page, crashed, 'You said: hello ended');
  await waitState(page, crashed, 'done');
  await say(page, crashed, 'crash now');
  await shows(page, crashed, "The agent isn't running");
  // As a restart mid-turn leaves it: a turn still running in the ended chat.
  await page.evaluate(async (pane) => {
    const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
    const connection = chatConnection(pane);
    connection.state.view.running = true;
    connection.state.view.version++;
    connection.emit({ view: connection.state.view });
  }, crashed);
  const crashedInput = composer(page, crashed);
  await crashedInput.focus();
  await page.keyboard.press('Control+c');
  await surface(page, crashed)
    .locator('[data-chat-hint]')
    .getByText('Press Ctrl+C again to close', { exact: true })
    .waitFor();
  await page.keyboard.press('Control+c');
  await paneOf(crashed).waitFor({ state: 'detached', timeout: 20_000 });

  section('an agent that cannot start');
  // An old CLI: the chat says so, also after a reload, and keeps the first message.
  mkdirSync(agents, { recursive: true });
  const oldVersion = join(agents, 'version-claude');
  writeFileSync(oldVersion, '2.1.200 (Claude Code)\n');
  // checkChatSizes widens the pane. A neighboring split would cover Try again.
  const old = await createChat(page, { pane_id: first, window: true, agent: 'claude', prompt: 'hello old version' });
  const notice = surface(page, old).locator('[data-chat-start-failure]');
  const tryAgain = surface(page, old).getByRole('button', { name: 'Try again', exact: true });
  const tooOld = async () => {
    await notice.getByText('Claude Code 2.1.200 is too old').waitFor({ timeout: 20_000 });
    assert.equal(await notice.locator('[data-state-shape]').getAttribute('data-state-shape'), 'error');
    assert.equal(await surface(page, old).locator('[data-chat-state] [data-state-shape]').getAttribute('data-state-shape'), 'error');
    // WebKit's innerText leaves out what is scrolled out of view.
    const text = (await notice.textContent())!;
    for (const part of ['2.1.336 or newer', '/claude', 'Not sent yet: hello old version'])
      assert(text.includes(part), text);
    await tryAgain.waitFor();
    assert.equal(await surface(page, old).getByText('Send a message to start.').count(), 0);
  };
  await tooOld();
  await page.reload();
  await tooOld();
  await checkChatSizes(surface(page, old), ['Try again']);
  const failures = async () => {
    const chat = await (await page.request.get(`${url}/api/panes/${old}/chat`)).json();
    return chat.events.filter((event: SeqEvent) => event.type === 'start_failed').length as number;
  };
  // Still too old, then starting and exiting with why.
  await tryAgain.click();
  await until('the second failure', async () => (await failures()) === 2, 20_000);
  await tooOld();
  rmSync(oldVersion);
  const exits = join(agents, 'exit-claude');
  writeFileSync(exits, '\x1b[31mCannot read the settings\x1b[0m\ntoken=abc123\n');
  await tryAgain.click();
  await notice.getByText('claude exited (exit status: 4).').waitFor({ timeout: 20_000 });
  const why = (await notice.textContent())!;
  assert(why.includes('\nCannot read the settings\ntoken=[hidden]'), why);
  // Updated, the same chat works and the message goes out once.
  rmSync(exits);
  await tryAgain.click();
  await shows(page, old, 'You said: hello old version');
  await waitState(page, old, 'done');
  assert.equal(await notice.count(), 0);
  assert.equal(await surface(page, old).getByText('hello old version', { exact: true }).count(), 1);
  assert.equal(chatLog('claude').filter((entry) => entry.prompt === 'hello old version').length, 1);
  await composer(page, old).focus();
  await page.keyboard.press('Control+d');
  await surface(page, old).getByText('Press Ctrl+D again to close', { exact: true }).waitFor();
  await page.keyboard.press('Control+d');
  await paneOf(old).waitFor({ state: 'detached', timeout: 20_000 });

  // An agent that runs, but refuses the session, keeps the message too.
  const refuses = join(agents, 'refuse-thread');
  writeFileSync(refuses, '');
  const refused = await createChat(page, { pane_id: first, agent: 'codex', prompt: 'hello refused' });
  const refusal = surface(page, refused).locator('[data-chat-start-failure]');
  await refusal.getByText("Codex couldn't start the thread: not signed in").waitFor({ timeout: 20_000 });
  await refusal.getByText('Not sent yet: hello refused').waitFor();
  rmSync(refuses);
  await surface(page, refused).getByRole('button', { name: 'Try again', exact: true }).click();
  await shows(page, refused, 'You said: hello refused');
  await waitState(page, refused, 'done');
  assert.equal(await refusal.count(), 0);
  assert.equal(chatLog('codex').filter((entry) => entry.prompt === 'hello refused').length, 1);
  assert((await page.request.delete(`${url}/api/panes/${refused}`)).ok());
  await paneOf(refused).waitFor({ state: 'detached', timeout: 20_000 });

  section('Antigravity, Grok and OpenCode');
  // Antigravity CLI over ACP, ending the chat.
  const agy = await createChat(page, { pane_id: first, agent: 'agy', prompt: 'hello agy' });
  await shows(page, agy, 'You said: hello agy');
  await until(
    'the context over ACP',
    async () => (await surface(page, agy).locator('[data-chat-context]').textContent()) === '42k / 1M · 4%',
  );
  await say(page, agy, 'a question');
  await waitState(page, agy, 'blocked');
  await surface(page, agy).getByRole('button', { name: 'Blue', exact: true }).click();
  await shows(page, agy, 'You picked Blue.');
  await say(page, agy, 'multiple question');
  const agyCard = surface(page, agy).locator('[data-chat-row="question"]');
  await agyCard.getByRole('button', { name: 'Red, white', exact: true }).click();
  await agyCard.getByRole('button', { name: 'Blue', exact: true }).click();
  await agyCard.getByPlaceholder('Other…').fill('Other, Blue');
  await surface(page, agy).getByRole('button', { name: 'Collapse request' }).click();
  await surface(page, agy).getByRole('button', { name: 'Expand request' }).click();
  await agyCard.getByRole('button', { name: 'Answer', exact: true }).click();
  await shows(page, agy, 'You picked 1,2 with Other, Blue.');
  await surface(page, agy).getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'End the chat and close the pane', exact: true }).click();
  await surface(page, agy).waitFor({ state: 'detached', timeout: 20_000 });
  await page.locator(`[data-pane-id="${agy}"]`).first().waitFor({ state: 'detached', timeout: 20_000 });

  // Grok Build over ACP: `grok agent stdio`, with auto mode asked for when the session opens.
  const grok = await createChat(page, { pane_id: first, agent: 'grok', prompt: 'hello grok' });
  await shows(page, grok, 'You said: hello grok');
  const grokSession = chatLog('grok').find((e) => e.session)?.session as Record<string, unknown>;
  assert.deepEqual(grokSession._meta, { autoMode: true });
  assert.deepEqual(chatLog('grok')[0].args, []);
  await say(page, grok, 'a question');
  await waitState(page, grok, 'blocked');
  await surface(page, grok).getByRole('button', { name: 'Blue', exact: true }).click();
  await shows(page, grok, 'You picked Blue.');
  await say(page, grok, 'multiple question');
  const grokCard = surface(page, grok).locator('[data-chat-row="question"]');
  await grokCard.getByRole('button', { name: 'Red, white', exact: true }).click();
  await grokCard.getByRole('button', { name: 'Blue', exact: true }).click();
  await grokCard.getByPlaceholder('Other…').fill('Other, Blue');
  await grokCard.getByRole('button', { name: 'Answer', exact: true }).click();
  await shows(page, grok, 'You picked Red, white, Blue, Other, Blue.');
  await surface(page, grok).getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'End the chat', exact: true }).click();
  await surface(page, grok).waitFor({ state: 'detached', timeout: 20_000 });
  // Closed, so later steps' splits leave the first pane room.
  assert((await page.request.delete(`${url}/api/panes/${grok}`)).ok());
  await page.locator(`[data-pane-id="${grok}"]`).first().waitFor({ state: 'detached' });

  // OpenCode lists its own models and efforts, including on resume.
  const oc = await createChat(page, {
    pane_id: first, agent: 'opencode', resume: 'ses_test', model: 'local/other', effort: 'high', prompt: 'hello opencode',
  });
  await shows(page, oc, 'You said: hello opencode');
  const ocChat = surface(page, oc);
  await showSettings(ocChat);
  await ocChat.getByRole('button', { name: 'high effort', exact: true }).waitFor();
  await ocChat.getByRole('button', { name: 'local/other', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'local/test', checked: false, exact: true }).click();
  await ocChat.getByRole('button', { name: 'local/test', exact: true }).waitFor();
  await ocChat.getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Continue in the TUI', exact: true }).click();
  await ocChat.waitFor({ state: 'detached', timeout: 20_000 });
  await until('the OpenCode session in the TUI', async () =>
    (await (await page.request.get(`${url}/api/panes/${oc}/capture`)).text()).includes('Resumed opencode session ses_test'),
  );
  assert((await page.request.delete(`${url}/api/panes/${oc}`)).ok());
  await paneOf(oc).waitFor({ state: 'detached' });

  const copilot = await createChat(page, {
    pane_id: first,
    agent: 'copilot',
    prompt: 'hello copilot',
    model: 'fake-copilot-fast',
    effort: 'high',
  });
  await shows(page, copilot, 'You said: hello copilot');
  const settings = chatLog('copilot').flatMap((entry) => entry['session/set_config_option'] ?? []) as Record<string, string>[];
  assert.deepEqual(settings.map(({ configId, value }) => [configId, value]), [
    ['allow_all', 'auto'], ['model', 'fake-copilot-fast'], ['reasoning_effort', 'high'],
  ]);
  await showSettings(surface(page, copilot));
  await surface(page, copilot).getByRole('button', { name: 'high effort', exact: true }).waitFor();
  await surface(page, copilot).getByRole('button', { name: 'Copilot Fast', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Copilot Standard', checked: false, exact: true }).click();
  await surface(page, copilot).getByRole('button', { name: 'Copilot Standard', exact: true }).waitFor();
  await surface(page, copilot).getByRole('button', { name: 'Chat actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Continue in the TUI', exact: true }).click();
  await surface(page, copilot).waitFor({ state: 'detached', timeout: 20_000 });
  await until('the Copilot TUI', async () =>
    (await (await page.request.get(`${url}/api/panes/${copilot}/capture`)).text()).includes(`Resumed copilot session ${settings[0].sessionId}`),
  );
  assert((await page.request.delete(`${url}/api/panes/${copilot}`)).ok());
  await page.locator(`[data-pane-id="${copilot}"]`).first().waitFor({ state: 'detached' });

  section('New chat and the chat button');
  // New chat (prefix + A) lists the installed agents, the default first; Enter starts one beside the active pane.
  const started = (agent: string) => chatLog(agent).filter((entry) => entry.args).length;
  const picker = page.getByRole('dialog', { name: 'New chat', exact: true });
  const openNewChat = async (keys: () => Promise<void>) => {
    await page.locator(`[data-pane-terminal]`).first().click();
    await keys();
    await page.getByRole('heading', { name: 'New chat', exact: true }).waitFor();
  };
  const prefixA = async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Shift+A');
  };
  await openNewChat(prefixA);
  const choices = picker.getByRole('list').getByRole('button');
  assert.deepEqual(
    await choices.evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent?.trim()),
    ),
    ['Codex', 'Claude Code', 'Antigravity CLI', 'Grok Build', 'OpenCode', 'GitHub Copilot CLI'],
  );
  await picker.getByRole('button', { name: 'Codex', exact: true }).and(picker.locator(':focus')).waitFor();
  // The selection shows focus, without a ring as well.
  const rings = await page.evaluate(() => {
    const out: string[] = [];
    for (let el = document.activeElement; el && el.tagName !== 'DIALOG'; el = el.parentElement)
      for (const pseudo of [null, '::before', '::after']) {
        const style = getComputedStyle(el, pseudo);
        if (style.outlineStyle !== 'none' && style.outlineWidth !== '0px') out.push(`${el.tagName}${pseudo ?? ''}`);
      }
    return out;
  });
  assert.deepEqual(rings, []);
  let before = started('codex');
  await page.keyboard.press('Enter');
  await picker.waitFor({ state: 'hidden' });
  await until('new-chat', () => started('codex') > before);

  // The palette's New chat opens the same menu; arrow keys pick another agent.
  await openNewChat(async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press(':');
    await page.keyboard.type('New chat');
    await page.keyboard.press('Enter');
  });
  before = started('claude');
  await page.keyboard.press('ArrowDown');
  await picker.getByRole('button', { name: 'Claude Code', exact: true }).and(picker.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await until('new-chat claude', () => started('claude') > before);

  // The status bar's chat button hides and shows the active pane's chat, or starts one.
  const activeChat = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const win = session.windows[session.active_window];
      const pane = win.panes[win.active_pane];
      return pane.chat ? (pane.id as string) : null;
    });
  await until('the new chat is active', async () => (await activeChat()) !== null);
  const activeChatPane = (await activeChat())!;
  await surface(page, activeChatPane).waitFor();
  await runFromCommands(page, 'Toggle chat');
  await until(
    'the chat hidden',
    async () => (await surface(page, activeChatPane).getAttribute('aria-hidden')) === 'true',
  );
  await runFromCommands(page, 'Toggle chat');
  await until(
    'the chat shown',
    async () => (await surface(page, activeChatPane).getAttribute('aria-hidden')) !== 'true',
  );
  before = started('agy');
  await runFromCommands(page, 'New chat');
  await picker.getByRole('button', { name: 'Antigravity CLI', exact: true }).click();
  await until('a chat from Commands', () => started('agy') > before);

  await page.setViewportSize({ width: 700, height: 900 });
  const narrowTools = page.getByRole('toolbar', { name: 'Terminal controls' }).getByRole('button', { name: 'Tools' });
  await narrowTools.click();
  await page.getByRole('menuitem', { name: 'Hide chat', exact: true }).waitFor();
  await page.getByRole('menuitem', { name: 'Codex', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1300, height: 900 });

  // The no-agent config still offers the toggle over existing chats.
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.setState((state: { config: object }) => ({ config: { ...state.config, chat_agents: [] } }));
  });
  await runFromCommands(page, 'Toggle chat');
  await page.locator(`[data-pane-id="${first}"] [data-pane-terminal]`).click();
  await prefixA();
  await page
    .getByRole('region', { name: 'Notifications' })
    .getByText(/No chat agent is installed/)
    .waitFor();
  assert.equal(await picker.count(), 0);

  assert.deepEqual(errors, []);
  await context.close();
  section();
} finally {
  await browser.close();
}

// Answer requests with the keyboard, then split the chat to check the pane map.
const fine = await launchBrowser(engineOr(chromium));
try {
  const context = await fine.newContext({ viewport: { width: 1300, height: 900 } });
  await context.addInitScript(declineNotifications);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page);
  const codex = await checkRequestFocus(page);
  section('hidden headers close their portaled menus');
  await checkHiddenMenus(page, codex);
  section('one pane in a narrow window');
  // The status bar's Tools menu has the window's panes.
  await page.setViewportSize({ width: 375, height: 660 });
  const split = await page.request.post(`${url}/api/panes/${codex}/split`, { data: { direction: 'down' } });
  assert(split.ok(), await split.text());
  const { pane_id: shell } = (await split.json()) as { pane_id: string };
  const shellPane = page.locator(`[data-pane-id="${shell}"]`).first();
  await shellPane.waitFor();
  const pickPane = async (name: RegExp) => {
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    await page.getByRole('group', { name: 'Panes in this window' }).getByRole('menuitem', { name }).click();
  };
  await pickPane(/^Pane 0\b/);
  const input = composer(page, codex);
  const draft = 'a draft in a narrow window';
  await clickInPlace(input);
  await page.keyboard.type(draft);
  // Wide, both panes show; the draft stays.
  await page.setViewportSize({ width: 1000, height: 700 });
  await shellPane.waitFor();
  assert.equal(await input.inputValue(), draft);
  await page.setViewportSize({ width: 767, height: 600 });
  await shellPane.waitFor({ state: 'hidden' });
  await pickPane(/^Pane 1\b/);
  await shellPane.waitFor();
  await input.waitFor({ state: 'hidden' });
  await pickPane(/^Pane 0\b/);
  await input.waitFor();
  assert.equal(await input.inputValue(), draft);
  const requests = await createChat(page, { pane_id: codex, window: true, agent: 'codex' });
  await checkSplitRequest(page, requests);
  assert.deepEqual(errors, []);
  await context.close();
  section();
} finally {
  await fine.close();
}

// On a phone, the composer shares the bar with Back.
const phone = await launchBrowser(engineOr(webkit));
try {
  const context = await phone.newContext({ ...devices['iPhone 15'], colorScheme: schemeOr('dark') });
  const page = await context.newPage();
  await signIn(page);
  const pane = await firstPane(page);
  const response = await page.request.post(`${url}/api/chats`, {
    data: { session_id: null, pane_id: pane, window: true, agent: 'claude' },
  });
  assert(response.ok(), await response.text());
  const { pane_id } = (await response.json()) as { pane_id: string };
  await surface(page, pane_id).waitFor({ state: 'visible', timeout: 20_000 });
  const input = surface(page, pane_id).getByRole('combobox');
  await checkComposerDock(input);
  await input.tap();
  await page.keyboard.type('hi from a phone');
  await page.keyboard.press('Enter');
  await shows(page, pane_id, 'You said: hi from a phone');
  await checkChatEviction(page, pane_id);
  const inputBox = await input.boundingBox();
  const back = await page.getByRole('button', { name: /^Back to / }).boundingBox();
  assert(
    inputBox && back && back.x + back.width <= inputBox.x && Math.abs(back.y - inputBox.y) < 4,
    JSON.stringify({ inputBox, back }),
  );
  const phoneChat = surface(page, pane_id);
  await input.fill('four choices');
  await page.keyboard.press('Enter');
  const prompt = phoneChat.locator('[data-request-text]');
  await prompt.getByText('Which approach?', { exact: true }).waitFor();
  for (const [width, height] of [[173, 700], [200, 700], [243, 600], [300, 600]]) {
    await atChatSize(phoneChat, width, height, async () => {
      await settled(page);
      const text = await prompt.evaluate((el) => [el.clientHeight, el.scrollHeight]);
      assert.equal(text[0], text[1], `the question fits at ${width}×${height}`);
    });
  }
  // A draft image and the keyboard leave little room for the choices.
  await pasteImages(input, ['draft.png']);
  const removeDraft = phoneChat.getByRole('button', { name: 'Remove draft.png' });
  await removeDraft.waitFor();
  const lastChoice = phoneChat.getByRole('button', { name: 'Leave it alone for now' });
  const skip = phoneChat.getByRole('button', { name: 'Skip', exact: true });
  for (const [width, height] of [[320, 300], [360, 200]]) {
    await atChatSize(phoneChat, width, height, async () => {
      await settled(page);
      for (const button of [lastChoice, skip]) {
        await button.scrollIntoViewIfNeeded();
        await checkTapTargets(button);
      }
    });
  }
  await removeDraft.tap();
  await removeDraft.waitFor({ state: 'detached' });
  await skip.tap();
  await waitState(page, pane_id, 'done');
  await input.fill('slow job');
  await page.keyboard.press('Enter');
  await waitState(page, pane_id, 'working');
  await checkChatLayout(phoneChat, []);
  await page.getByRole('button', { name: 'Chat settings' }).tap();
  const stop = page.getByRole('dialog', { name: 'Chat settings' }).getByRole('button', { name: 'Stop', exact: true });
  await checkTapTargets(stop);
  await stop.tap();
  await waitState(page, pane_id, 'done');
  await input.fill('a long path please');
  await page.keyboard.press('Enter');
  const allow = phoneChat.getByRole('button', { name: 'Allow once' });
  await allow.waitFor();
  await checkChatLayout(phoneChat, ['Allow once', 'Always allow', 'Deny']);
  await checkTapTargets(phoneChat.locator('[data-chat-header] button:visible, [data-chat-requests] button:visible'));
  await pasteImages(input, ['draft.png']);
  await removeDraft.waitFor();
  await atChatSize(phoneChat, 320, 344, async () => {
    await settled(page);
    assert(await prompt.evaluate((el) => el.clientHeight >= parseFloat(getComputedStyle(el).lineHeight)),
      'the permission keeps a readable line above its actions');
    await allow.scrollIntoViewIfNeeded();
    await checkTapTargets(allow);
  });
  await removeDraft.tap();
  await removeDraft.waitFor({ state: 'detached' });
  await allow.tap();
  const yes = phoneChat.getByRole('button', { name: 'Yes', exact: true });
  await yes.waitFor();
  // The composer's buttons are 44px high.
  await checkChatLayout(phoneChat, ['Yes', 'No', 'Skip'], 110);
  await checkTapTargets(phoneChat.locator('[data-chat-requests] button:visible'));
  await yes.tap();
  await waitState(page, pane_id, 'done');
  section('a phone');
  await pasteImages(input, ['before.png', 'after.png']);
  const remove = phoneChat.getByRole('button', { name: 'Remove after.png', exact: true });
  await remove.waitFor();
  await settled(page);
  await checkTapTargets(phoneChat.locator('[data-chat-images] button'));
  await remove.tap();
  await remove.waitFor({ state: 'detached' });
  await phoneChat.getByRole('button', { name: 'Remove before.png', exact: true }).tap();
  await phoneChat.locator('[data-chat-images]').waitFor({ state: 'detached' });
  // A write-in uses the same focused field on a phone.
  await input.tap();
  await page.keyboard.type('a question');
  await page.keyboard.press('Enter');
  const other = phoneChat.getByRole('combobox', { name: 'Answer' });
  await other.waitFor();
  assert(await other.evaluate((el) => document.activeElement === el));
  await page.keyboard.type('Amber');
  await page.keyboard.press('Enter');
  await other.waitFor({ state: 'detached' });
  await shows(page, pane_id, 'You picked Amber.');
  assert(await input.evaluate((el) => document.activeElement === el), 'Message kept the focus after answering');
  // Such as the one that the images stay.
  await dismissNotifications(page);
  await input.fill('crash now');
  await page.keyboard.press('Enter');
  const resume = phoneChat.getByRole('button', { name: 'Resume', exact: true });
  await resume.waitFor();
  await checkChatLayout(phoneChat, ['Resume']);
  // A resumed agent that can't start says why there too.
  const oldVersion = join(agents, 'version-claude');
  writeFileSync(oldVersion, '2.1.200 (Claude Code)\n');
  await resume.tap();
  await phoneChat.locator('[data-chat-start-failure]').getByText('2.1.200 is too old').waitFor({ timeout: 20_000 });
  await checkChatLayout(phoneChat, ['Try again']);
  rmSync(oldVersion);
  const tryAgain = phoneChat.getByRole('button', { name: 'Try again', exact: true });
  await tryAgain.tap();
  await tryAgain.waitFor({ state: 'detached' });
  const frame = page.locator('[data-screen-bar]:visible');
  await page.locator('[data-place]:visible').getByRole('button', { name: 'Terminal', exact: true }).tap();
  await until(
    'the terminal without the chat',
    async () => (await surface(page, pane_id).getAttribute('aria-hidden')) === 'true',
  );
  await frame.getByRole('button', { name: /^Back to / }).tap();
  await until(
    'the chat again',
    async () => (await surface(page, pane_id).getAttribute('aria-hidden')) !== 'true',
  );
  const created = await page.request.post(`${url}/api/chats`, {
    data: { session_id: null, pane_id, window: true, agent: 'codex' },
  });
  assert(created.ok(), await created.text());
  await phoneChat.waitFor({ state: 'hidden' });
  const codex = page.locator('[data-chat-pane]:visible');
  const message = codex.getByRole('combobox', { name: 'Message' });
  await message.fill('async question pair');
  await message.press('Enter');
  const requests = codex.locator('[data-chat-requests]');
  await requests.getByText('1 of 2').waitFor();
  await atChatSize(codex, 173, 480, async () => {
    await settled(page);
    const arrows = requests.getByRole('button', { name: /^(Previous|Next) request$/ });
    await checkTapTargets(arrows);
    await requests.getByRole('button', { name: 'Next request' }).tap();
    await requests.getByText('2 of 2').waitFor();
    await requests.getByRole('button', { name: 'Previous request' }).tap();
    await requests.getByText('1 of 2').waitFor();
  });
  await atChatSize(codex, 173, 300, async () => {
    await settled(page);
    const red = requests.getByRole('button', { name: 'Red', exact: true });
    await red.scrollIntoViewIfNeeded();
    await checkTapTargets(red);
  });
  await context.close();
  section();
} finally {
  await phone.close();
}
console.log('chat browser test passed');
