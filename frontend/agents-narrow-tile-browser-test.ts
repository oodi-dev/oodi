/** Live panes tiles fit their chrome to narrow terminals. Run with `bun browser-test-stack.ts agents-narrow-tile-browser-test.ts`. */
import assert from 'node:assert/strict';
import type { SessionSnapshot } from './src/generated/protocol';
import type { Locator, Page } from 'playwright';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const backend = process.env.OODI_TEST_BACKEND_URL ?? url;
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

/** Sends one message as another client. */
const sendControl = async (msg: object) => {
  const control = new (WebSocket as any)(`${backend.replace('http', 'ws')}/ws/control`, {
    headers: { Authorization: `Bearer ${token}` },
  }) as WebSocket;
  await new Promise((resolve) => (control.onopen = resolve));
  control.send(JSON.stringify(msg));
  control.close();
};

const expectFocus = async (target: Locator) => {
  assert(await target.evaluate((el) => el === document.activeElement), `expected focus on ${target}`);
};

function agentBounds(row: Element) {
  const list = row.closest<HTMLElement>('[data-agent-list]')!;
  const top = list.getBoundingClientRect().top + list.clientTop;
  const box = row.getBoundingClientRect();
  let outer = 0;
  for (let el = list.parentElement; el; el = el.parentElement) outer += Math.abs(el.scrollTop);
  return {
    above: top - box.top,
    below: box.bottom - top - list.clientHeight,
    height: box.height,
    outer,
    scroll: list.scrollTop,
  };
}

const expectRow = async (page: Page, row: Locator) => {
  await settled(page);
  assert(await row.evaluate((el) => el.hasAttribute('data-selected')));
  const bounds = await row.evaluate(agentBounds);
  assert(bounds.height > 0 && bounds.above <= 0.5 && bounds.below <= 0.5, JSON.stringify(bounds));
  assert.equal(bounds.outer, 0);
  await expectFocus(page.locator('[data-pages-view="live"]'));
};

const scrollToSession = async (page: Page, row: Locator) => {
  await row.hover();
  await page.mouse.wheel(0, -500);
  await waitForAsync(page, () => document.querySelector('[data-agent-list]')?.scrollTop === 0);
  const selector = await page.locator('[data-agent-list]').getByRole('combobox').evaluate(agentBounds);
  assert(selector.height > 0 && selector.above <= 0.5 && selector.below <= 0.5, JSON.stringify(selector));
  assert((await row.evaluate(agentBounds)).below > 0);
};

const openLive = async (page: Page, pane: string, layout: 'full' | 'split' = 'full') => {
  // Leaving Panes freezes the PTY size. Wait for the correct layout and a fitted terminal.
  await settled(page);
  await waitForAsync(
    page,
    async ({ pane, layout }) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const term = useStore.getState().terminals.get(pane);
      const fit = term?.proposeDimensions();
      return (
        fit &&
        term.element.clientWidth > 0 &&
        (layout === 'split' ? term.element.clientWidth < innerWidth / 3 : term.element.clientWidth > innerWidth / 2) &&
        term.element.parentElement?.style.visibility === 'visible' &&
        term.cols === fit.cols &&
        term.rows === fit.rows
      );
    },
    { pane, layout },
  );
  await page.keyboard.press('Control+a');
  await page.keyboard.press('a');
  await page.locator('[data-pages-view]').waitFor();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('l');
  await page.locator('[data-pages-view="live"]:focus').waitFor();
};

// An unsized mirror already has a tile, transparent and outside the packed layout.
const waitForTile = (page: Page, pane: string) =>
  waitForAsync(
    page,
    (pane) =>
      document
        .querySelector(`[data-agent-tile="${pane}"] [data-agent-mirror] :is(.btm-wterm, [data-agent-chat])`)
        ?.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    pane,
  );

/** The tile's chrome: whether its parts fit inside it and what they read. */
const tileGeometry = (page: Page, pane: string) =>
  page.evaluate((pane) => {
    const tile = document.querySelector<HTMLElement>(`[data-agent-tile="${pane}"]`)!;
    const box = tile.getBoundingClientRect();
    const inside = (el: Element) => {
      const r = el.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        r.left >= box.left - 0.5 &&
        r.right <= box.right + 0.5 &&
        r.top >= box.top - 0.5 &&
        r.bottom <= box.bottom + 0.5
      );
    };
    const title = tile.querySelector<HTMLElement>('[data-agent-title]')!;
    const state = tile.querySelector<HTMLElement>('[data-agent-state]');
    const mirror = tile.querySelector<HTMLElement>('[data-agent-mirror]')!.getBoundingClientRect();
    const term = tile
      .querySelector<HTMLElement>('[data-agent-mirror] :is(.btm-wterm, [data-agent-chat])')!
      .getBoundingClientRect();
    const buttons = [...tile.querySelectorAll('[data-page-action], [data-page-actions]')].filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
    return {
      chat: !!tile.querySelector('[data-agent-chat]'),
      width: box.width,
      mirrorTop: tile.querySelector('[data-agent-mirror]')!.getBoundingClientRect().top - box.top,
      // CHROME_H in PagesView.tsx, which packing reserves, less the terminal's inset.
      chrome: tile.clientHeight - tile.querySelector<HTMLElement>('[data-agent-mirror]')!.offsetHeight,
      compact: tile.querySelector('[data-page-actions]') !== null,
      title: title.innerText,
      titleWidth: title.getBoundingClientRect().width,
      // Not truncated: the title's text fits its box.
      titleFull: title.scrollWidth <= title.clientWidth + 1,
      titleInside: inside(title),
      state: state && {
        text: state.innerText,
        // The badge can ellipsize its label without overflowing the wrapper.
        full: [state, ...state.querySelectorAll('*')].every((el) => el.scrollWidth <= el.clientWidth + 1),
        inside: inside(state),
      },
      mirror: {
        w: mirror.width,
        h: mirror.height,
        inside: mirror.left >= box.left && mirror.right <= box.right + 0.5,
        fills: Math.abs(mirror.left - box.left) <= 1 && Math.abs(box.right - mirror.right) <= 1,
      },
      term: {
        w: term.width,
        h: term.height,
        // Gaps to the mirror's edges.
        left: term.left - mirror.left,
        right: mirror.right - term.right,
        top: term.top - mirror.top,
        bottom: mirror.bottom - term.bottom,
      },
      buttons: buttons.map((el) => ({
        name: el.getAttribute('aria-label'),
        inside: inside(el),
        width: el.getBoundingClientRect().width,
        height: el.getBoundingClientRect().height,
      })),
    };
  }, pane);

/** Tile rects within the scrolled-to-top tile area, which must not overlap or start out of reach. */
const expectPacked = async (page: Page, allowScroll = true) => {
  const { area, rects } = await page.locator('[data-agent-tiles]').evaluate((el) => {
    el.scrollTo(0, 0);
    const r = el.getBoundingClientRect();
    return {
      area: { left: r.left, top: r.top, width: el.clientWidth, height: el.clientHeight, scrollHeight: el.scrollHeight },
      rects: [...el.querySelectorAll('[data-agent-tile]')].map(
        (tile) => tile.getBoundingClientRect().toJSON() as DOMRect,
      ),
    };
  });
  const detail = JSON.stringify({ area, rects });
  if (!allowScroll) assert(area.scrollHeight <= area.height, detail);
  for (const [i, a] of rects.entries()) {
    assert(
      a.left >= area.left - 0.5 &&
        a.right <= area.left + area.width + 0.5 &&
        a.top >= area.top - 0.5 &&
        a.bottom <= area.top + area.scrollHeight + 0.5,
      `out of reach: ${detail}`,
    );
    for (const b of rects.slice(i + 1))
      assert(
        a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5,
        `overlap: ${detail}`,
      );
  }
  return area;
};

/** A tile names its pane and keeps its 28 px buttons inside; a compact one shows its state beside one menu. */
const expectReadable = (geometry: Awaited<ReturnType<typeof tileGeometry>>) => {
  const detail = JSON.stringify(geometry);
  assert.equal(geometry.chrome, 60, detail);
  assert.equal(geometry.compact, geometry.width < 400, detail);
  assert(geometry.titleInside && geometry.titleFull && /codex/i.test(geometry.title), `title: ${detail}`);
  const { state, buttons } = geometry;
  if (geometry.compact)
    assert(state?.full && state.inside && /\b(done|idle|working)\b/.test(state.text), `state: ${detail}`);
  assert(
    buttons.length === (geometry.compact ? 1 : geometry.chat ? 4 : 3) &&
      buttons.every((b) => b.inside && b.width >= 28 && b.height >= 28),
    `actions: ${detail}`,
  );
  assert(geometry.mirror.inside, `mirror: ${detail}`);
  // The card ends where its terminal or chat does. Only one up to 240 px may be wider.
  const { left, right, bottom } = geometry.term;
  assert(Math.abs(bottom - 8) <= 1.5, `blank below: ${detail}`);
  if (geometry.width > 240.5) assert(left <= 9.5 && right <= 9.5, `blank beside: ${detail}`);
  else assert(Math.abs(left - right) <= 1.5, `off center: ${detail}`);
};

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });
  const first = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return [...useStore.getState().terminals.keys()][0] as string;
  });

  // A Codex chat in the left of three side-by-side panes.
  const chat = await step('a chat in a tall narrow pane', async () => {
    const created = await page.request.post(`${url}/api/chats`, {
      data: { pane_id: first, agent: 'codex', prompt: 'hello' },
    });
    assert(created.ok(), await created.text());
    const { pane_id } = (await created.json()) as { pane_id: string };
    for (let i = 0; i < 2; i++) {
      const split = await page.request.post(`${url}/api/panes/${pane_id}/split`, {
        data: { direction: 'right', select: false },
      });
      assert(split.ok(), await split.text());
    }
    await page.locator(`[data-chat-pane="${pane_id}"]`).waitFor({ timeout: 20_000 });
    await page.locator(`[data-chat-pane="${pane_id}"]`).getByText('You said: hello').waitFor({ timeout: 20_000 });
    return pane_id;
  });

  const view = page.locator('[data-pages-view]');
  const row = page.locator(`[data-agent-row="${chat}"]`);
  const tile = page.locator(`[data-agent-tile="${chat}"]`);

  // Replay the pane snapshot change made by Continue in the TUI, in either direction.
  const switchMode = await page.evaluateHandle(async (id) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const sessions = (): SessionSnapshot[] => useStore.getState().allSessions;
    const chat = sessions()
      .flatMap((s) => s.windows)
      .flatMap((w) => w.panes)
      .find((p) => p.id === id)!.chat;
    return (asChat: boolean) =>
      useStore.setState({
        allSessions: sessions().map((s) => ({
          ...s,
          windows: s.windows.map((w) => ({
            ...w,
            panes: w.panes.map((p) => (p.id === id ? { ...p, chat: asChat ? chat : null } : p)),
          })),
        })),
      });
  }, chat);
  const transcript = tile.locator('[data-agent-chat]');
  const asTerminal = async () => {
    await switchMode.evaluate((change) => change(false));
    await tile.locator('[data-agent-mirror] .btm-wterm').waitFor();
    await waitForTile(page, chat);
  };
  const asChat = async () => {
    await switchMode.evaluate((change) => change(true));
    await transcript.getByText('You said: hello').waitFor();
    assert.equal(await tile.locator('.btm-wterm').count(), 0);
  };

  await step('Space and resizing keep the selected agent in the list', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openLive(page, chat, 'split');
    await page.setViewportSize({ width: 568, height: 320 });
    await page.keyboard.press('1');
    await expectRow(page, row);
    await page.keyboard.press('Space');
    await waitForTile(page, chat);
    await expectRow(page, row);
    for (const viewport of [
      { width: 375, height: 660 },
      { width: 320, height: 540 },
      { width: 568, height: 320 },
    ]) {
      await page.setViewportSize(viewport);
      await expectRow(page, row);
    }
    for (const key of ['1', 'ArrowDown', 'ArrowLeft']) {
      await scrollToSession(page, row);
      await page.keyboard.press(key);
      await expectRow(page, row);
    }
    await page.keyboard.press('Space');
    await tile.waitFor({ state: 'detached' });
    await page.keyboard.press('i');
    await view.waitFor({ state: 'detached' });
  });

  // Fit in the narrow split before opening Live panes, then shrink only the viewer.
  await step('a tall mirror in short windows keeps a readable title, state and menu', async () => {
    await page.setViewportSize({ width: 900, height: 900 });
    await openLive(page, chat, 'split');
    await page.keyboard.press('1');
    await page.keyboard.press(' ');
    await waitForTile(page, chat);
    await settled(page);
    await asTerminal();
    await settled(page);
    const tall = await tileGeometry(page, chat);
    assert(tall.term.h > tall.term.w * 1.5, `not a tall mirror: ${JSON.stringify(tall)}`);
    const emulator = await tile.locator('[data-agent-mirror] .btm-wterm').elementHandle();
    const aspect = tall.term.w / tall.term.h;
    for (const viewport of [
      { width: 568, height: 320 },
      { width: 320, height: 540 },
    ]) {
      await page.setViewportSize(viewport);
      await settled(page);
      const area = await expectPacked(page);
      const geometry = await tileGeometry(page, chat);
      expectReadable(geometry);
      assert(geometry.width >= Math.min(240, area.width) - 1, JSON.stringify({ geometry, area }));
      assert(await emulator.evaluate((el) => el.isConnected), 'resizing replaced the mirror');
      // The terminal keeps its shape; only the tile around it widens.
      const detail = JSON.stringify({ viewport, tall, geometry });
      const term = geometry.term;
      assert(Math.abs(term.w / term.h - aspect) < 0.02, detail);
      assert(term.w < geometry.width / 2, detail);
      // The mirror fills the tile's width, with the terminal inside its inset.
      assert(geometry.mirror.fills, detail);
      assert(Math.min(term.left, term.right, term.top, term.bottom) >= 7.5, detail);
      // The full available height sets the scale, even when the terminal is only a few pixels wide.
      assert(term.w > 0 && Math.abs(term.h - (geometry.mirror.h - 16)) <= 1, detail);
    }
    await asChat();
    const trigger = tile.getByRole('button', { name: 'Agent actions', exact: true });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.locator('[role="menuitem"]:focus').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).waitFor({ state: 'hidden' });
    await expectFocus(trigger);
    await trigger.click();
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).click();
    await tile.waitFor({ state: 'detached' });
    await expectFocus(view);
    // Leave for the window; the chat refits to the narrow window below.
    await page.keyboard.press('i');
    await view.waitFor({ state: 'detached' });
  });

  await page.setViewportSize({ width: 375, height: 660 });
  await openLive(page, chat);
  await row.waitFor();
  await step('one agent is singular', async () => {
    await view.getByText('1 agent', { exact: true }).waitFor();
  });

  await step('Space shows the selected agent in a narrow tile', async () => {
    await page.keyboard.press('1');
    await page.keyboard.press(' ');
    await waitForTile(page, chat);
    await view.getByText('1 of 1 shown', { exact: true }).waitFor();
    await settled(page);
    const geometry = await tileGeometry(page, chat);
    assert(Math.abs(geometry.term.w / geometry.term.h - 4 / 3) < 0.01);
    assert(Math.min(geometry.term.left, geometry.term.top, geometry.term.right, geometry.term.bottom) >= 7);
    const detail = JSON.stringify(geometry);
    assert.equal(geometry.chrome, 60, detail);
    assert(geometry.compact, `the narrow tile keeps all its actions: ${detail}`);
    assert(geometry.titleInside && geometry.titleWidth >= 40, `no readable title: ${detail}`);
    assert(geometry.title.includes('codex') || geometry.title.length >= 4, `title: ${detail}`);
    assert(
      geometry.buttons.every((b) => b.inside),
      `clipped actions: ${detail}`,
    );
  });

  await step('Space hides it and shows it again', async () => {
    await page.keyboard.press(' ');
    await tile.waitFor({ state: 'detached' });
    await view.getByText('1 agent', { exact: true }).waitFor();
    await page.keyboard.press(' ');
    await tile.waitFor();
  });

  await step('the compact menu reaches its actions', async () => {
    const trigger = tile.getByRole('button', { name: 'Agent actions', exact: true });
    await trigger.click();
    for (const name of ['Open chat', 'Reset agent state', 'Hide live pane', 'Kill agent session'])
      await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).waitFor({ state: 'hidden' });
    await expectFocus(trigger);
  });

  await step('the menu hides the tile', async () => {
    await tile.getByRole('button', { name: 'Agent actions', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).click();
    await tile.waitFor({ state: 'detached' });
    await page.keyboard.press(' ');
    await tile.waitFor();
  });

  await step('i activates the chat', async () => {
    await page.keyboard.press('i');
    await view.waitFor({ state: 'detached' });
    await page.locator(`[data-chat-pane="${chat}"]`).waitFor();
  });

  const own = await step('at desktop size, a wide agent keeps inline actions beside the narrow one', async () => {
    await page.setViewportSize({ width: 1300, height: 900 });
    const created = await page.request.post(`${url}/api/chats`, {
      data: { agent: 'codex', pane_id: chat, window: true },
    });
    assert(created.ok(), await created.text());
    const wide = ((await created.json()) as { pane_id: string }).pane_id;
    await page.locator(`[data-chat-pane="${wide}"]`).waitFor({ timeout: 20_000 });
    await openLive(page, wide);

    await waitForTile(page, chat);
    await view.getByText('1 of 2 shown', { exact: true }).waitFor();
    await view.getByRole('button', { name: 'Show all', exact: true }).click();
    await view.getByText('2 of 2 shown', { exact: true }).waitFor();
    await waitForTile(page, wide);
    await settled(page);
    await asTerminal();
    await settled(page);
    await page.locator(`[data-agent-tile="${wide}"] [data-agent-chat]`).waitFor();
    const narrowTile = await tileGeometry(page, chat);
    const wideTile = await tileGeometry(page, wide);
    const detail = JSON.stringify({ narrowTile, wideTile });
    assert(narrowTile.compact, detail);
    assert(!wideTile.compact && wideTile.width >= 400, detail);
    assert.deepEqual(
      wideTile.buttons.map((b) => b.name),
      ['Open chat', 'Reset agent state', 'Hide live pane', 'Kill agent session'],
      detail,
    );
    for (const t of [narrowTile, wideTile]) assert(t.buttons.every((b) => b.inside) && t.titleInside, detail);
    // Same chrome height, so packing holds for both; side by side, within the area.
    assert(Math.abs(narrowTile.mirrorTop - wideTile.mirrorTop) <= 0.5, detail);
    assert(narrowTile.chrome === 60 && wideTile.chrome === 60, detail);
    await expectPacked(page, false);
    await asChat();
    return wide;
  });

  await step('list navigation follows the agent and respects manual scrolling', async () => {
    const rows = view.locator('[data-agent-row]');
    const second = await rows.nth(1).getAttribute('data-agent-row');
    await page.keyboard.press('2');
    await expectRow(page, rows.nth(1));
    assert.equal((await rows.nth(1).evaluate(agentBounds)).scroll, 0);
    await page.setViewportSize({ width: 568, height: 320 });
    await expectRow(page, rows.nth(1));
    await scrollToSession(page, rows.nth(1));
    await page.keyboard.press('b');
    await page.getByRole('dialog', { name: 'Broadcast prompt' }).waitFor();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 600, height: 340 });
    await settled(page);
    assert.equal((await rows.nth(1).evaluate(agentBounds)).scroll, 0);
    await page.keyboard.press('2');
    await expectRow(page, rows.nth(1));
    await page.keyboard.press('ArrowUp');
    await expectRow(page, rows.first());
    await page.keyboard.press('ArrowDown');
    await expectRow(page, rows.nth(1));
    assert.equal(await view.locator('[data-agent-tile]:has(> [aria-current])').getAttribute('data-agent-tile'), second);
  });

  await step('the other tiles are dimmed, with their controls in reach', async () => {
    await page.setViewportSize({ width: 1300, height: 900 });
    await asTerminal();
    await settled(page);
    /** Each tile's veil, as its opacity. */
    const veils = () =>
      view
        .locator('[data-agent-tile]')
        .evaluateAll((tiles) =>
          Object.fromEntries(
            tiles.map((tile) => {
              const veil = getComputedStyle(tile, '::after');
              return [tile.getAttribute('data-agent-tile'), veil.content === 'none' ? 0 : Number(veil.opacity)];
            }),
          ),
        );
    const order = await view
      .locator('[data-agent-row]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-agent-row')!));
    // A terminal and a chat, each in turn.
    for (const [i, pane] of order.entries()) {
      await page.keyboard.press(String(i + 1));
      await view.locator(`[data-agent-tile="${pane}"] > [aria-current="true"]`).waitFor();
      assert.deepEqual(await veils(), { [pane]: 0, [order[1 - i]]: 0.15 });
      assert.equal(
        await view
          .locator(`[data-agent-tile="${pane}"] > [aria-current]`)
          .evaluate((el) => getComputedStyle(el).borderTopWidth),
        '0px',
      );
    }
    assert.equal(await view.locator('[data-agent-tile] kbd').count(), 0);
    const numbers = view.locator('[data-agent-row] kbd');
    assert.deepEqual(await numbers.allInnerTexts(), ['1', '2']);
    assert.equal(await numbers.first().evaluate((el) => getComputedStyle(el).borderBottomWidth), '0px');

    // Real presses, so a button under the card's own would open the agent instead.
    const other = (pane: string) => order.indexOf(pane === chat ? own : chat) + 1;
    await page.keyboard.press(String(other(chat)));
    await tile.locator(':scope[data-pane-tinted]').waitFor();
    await tile.getByRole('button', { name: 'Agent actions', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Hide live pane/ }).click();
    await tile.waitFor({ state: 'detached' });
    // The selected agent has no tile.
    await page.keyboard.press(String(order.indexOf(chat) + 1));
    await view.locator(`[data-agent-row="${chat}"][data-selected]`).waitFor();
    assert.deepEqual(await veils(), { [own]: 0 });
    await page.keyboard.press(' ');
    await tile.waitFor();
    await view.locator(`[data-agent-tile="${own}"][data-pane-tinted]`).waitFor();
    await view
      .locator(`[data-agent-tile="${own}"]`)
      .getByRole('button', { name: 'Hide live pane', exact: true })
      .click();
    await view.locator(`[data-agent-tile="${own}"]`).waitFor({ state: 'detached' });
    await view.locator(`[data-agent-row="${own}"] [data-agent-eye]`).click();
    await view.locator(`[data-agent-tile="${own}"]`).waitFor();
    await asChat();
    await page.keyboard.press('2');
  });

  await step('mixed widths keep every control inside their tiles in short windows', async () => {
    for (const viewport of [
      { width: 568, height: 320 },
      { width: 320, height: 540 },
      { width: 900, height: 420 },
    ]) {
      await page.setViewportSize(viewport);
      await settled(page);
      await expectPacked(page);
      for (const pane of [chat, own]) {
        await waitForTile(page, pane);
        expectReadable(await tileGeometry(page, pane));
      }
    }
    await page.setViewportSize({ width: 1300, height: 900 });
    await settled(page);
  });

  await step('several agents are plural', async () => {
    await view.getByRole('button', { name: 'Hide all', exact: true }).click();
    await view.getByText('2 agents', { exact: true }).waitFor();
  });

  // A resize that swaps the focused action for the menu, or back, gives the keyboard to the view.
  const ownTile = page.locator(`[data-agent-tile="${own}"]`);
  const trigger = ownTile.getByRole('button', { name: 'Agent actions', exact: true });
  const reset = ownTile.getByRole('button', { name: 'Reset agent state', exact: true });
  const chatItem = page.getByRole('menuitem', { name: /^Open chat/ });
  const narrow = async () => {
    await page.setViewportSize({ width: 375, height: 660 });
    await trigger.waitFor();
  };
  const widen = async () => {
    await page.setViewportSize({ width: 1600, height: 1100 });
    await reset.waitFor();
  };
  const openMenu = async () => {
    await trigger.click();
    await page.locator('[role="menu"]:focus-within').waitFor();
    await page.keyboard.press('ArrowDown');
    await page.locator('[role="menuitem"]:focus').waitFor();
  };
  const escapeThenWiden = async () => {
    await openMenu();
    await page.keyboard.press('Escape');
    await chatItem.waitFor({ state: 'hidden' });
    await expectFocus(trigger);
    await widen();
    await expectFocus(view);
  };
  const toggleWithSpace = async () => {
    await page.keyboard.press(' ');
    await ownTile.waitFor({ state: 'detached' });
    await page.keyboard.press(' ');
    await ownTile.waitFor();
  };

  await step('narrowing leaves an already blurred tile alone', async () => {
    await page.locator(`[data-agent-row="${own}"] [data-agent-eye]`).click();
    await view.getByText('1 of 2 shown', { exact: true }).waitFor();
    await reset.focus();
    await expectFocus(reset);
    await reset.blur();
    await expectFocus(page.locator('body'));
    await narrow();
    await expectFocus(page.locator('body'));
  });

  await step('Escape then widening leaves Space to toggle the selected tile', async () => {
    await escapeThenWiden();
    await toggleWithSpace();
  });

  await step('narrowing removes a focused inline action and keeps Space working', async () => {
    await reset.focus();
    await expectFocus(reset);
    await narrow();
    await expectFocus(view);
    await toggleWithSpace();
  });

  await step('the open menu keeps focus until widening replaces it', async () => {
    await openMenu();
    await expectFocus(chatItem);
    await page.setViewportSize({ width: 390, height: 660 });
    await settled(page);
    await expectFocus(chatItem);
    await widen();
    await chatItem.waitFor({ state: 'detached' });
    await expectFocus(view);
    await toggleWithSpace();
  });

  await step('narrowing behind the broadcast dialog leaves focus in the prompt', async () => {
    await reset.focus();
    await page.keyboard.press('b');
    const broadcast = page.getByRole('dialog', { name: 'Broadcast prompt' });
    const prompt = broadcast.getByRole('textbox', { name: 'Prompt' });
    await broadcast.locator('textarea:focus').waitFor();
    await narrow();
    await expectFocus(prompt);
    await page.keyboard.press('Escape');
    await broadcast.waitFor({ state: 'hidden' });
    await page.locator('[data-pages-view]:focus').waitFor();
  });

  await step('Escape then widening leaves i to open the selected chat', async () => {
    await escapeThenWiden();
    await page.keyboard.press('i');
    await view.waitFor({ state: 'detached' });
    const chat = page.locator(`[data-chat-pane="${own}"]`);
    await chat.locator('[role="combobox"]:focus').waitFor();
    await page.setViewportSize({ width: 375, height: 660 });
    await settled(page);
    await expectFocus(chat.getByRole('combobox', { name: 'Message', exact: true }));
  });

  // Last: resetting an agent drops it from the list.
  await step('another agent leaving keeps a manual scroll', async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('a');
    await view.waitFor();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('l');
    await page.locator('[data-pages-view="live"]:focus').waitFor();
    const rows = view.locator('[data-agent-row]');
    const [other, second] = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-agent-row')));
    // The desktop sidebar scrolls the same way.
    await page.setViewportSize({ width: 1000, height: 260 });
    await page.keyboard.press('2');
    await expectRow(page, rows.nth(1));
    assert(await rows.nth(1).evaluate((el) => !el.closest('#page-live')), 'expected the desktop sidebar');
    await scrollToSession(page, rows.nth(1));
    await page.keyboard.press('2');
    await expectRow(page, rows.nth(1));
    await page.setViewportSize({ width: 568, height: 320 });
    await expectRow(page, rows.nth(1));
    await expectRow(page, rows.nth(1));
    await scrollToSession(page, rows.nth(1));
    // The selection's index changes, not its row.
    await sendControl({ type: 'reset_agent', pane_id: other });
    await view.locator(`[data-agent-row="${other}"]`).waitFor({ state: 'detached' });
    await settled(page);
    const bounds = await rows.first().evaluate(agentBounds);
    assert(bounds.scroll === 0 && bounds.below > 0, JSON.stringify(bounds));
    assert.equal(await rows.first().getAttribute('data-agent-row'), second);
    await page.keyboard.press('1');
    await expectRow(page, rows.first());
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
console.log('Agents narrow tile browser tests passed.');
process.exit(0);
