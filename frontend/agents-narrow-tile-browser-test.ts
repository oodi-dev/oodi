/** Live panes tiles fit their chrome to narrow terminals. Run with `bun browser-test-stack.ts agents-narrow-tile-browser-test.ts`. */
import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

const expectFocus = async (target: Locator) => {
  assert(await target.evaluate((el) => el === document.activeElement), `expected focus on ${target}`);
};

const openLive = async (page: Page, pane: string) => {
  // Leaving Panes freezes the PTY size. Wait for the chat to fill the window and its terminal to fit.
  await waitForAsync(page, async (pane) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const term = useStore.getState().terminals.get(pane);
    const fit = term?.proposeDimensions();
    return (
      fit &&
      term.element.clientWidth > innerWidth / 2 &&
      term.element.parentElement?.style.visibility === 'visible' &&
      term.cols === fit.cols &&
      term.rows === fit.rows
    );
  }, pane);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('a');
  await page.locator('[data-agents-view]').waitFor();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('l');
  await page.locator('[data-agents-view="live"]:focus').waitFor();
};

// An unsized mirror already has a tile, transparent and outside the packed layout.
const waitForTile = (page: Page, pane: string) =>
  waitForAsync(
    page,
    (pane) => document.querySelector(`[data-agent-tile="${pane}"]`)?.checkVisibility({ opacityProperty: true }),
    pane,
  );

/** The tile's chrome: whether its parts fit inside it and what they read. */
const tileGeometry = (page: Page, pane: string) =>
  page.evaluate((pane) => {
    const tile = document.querySelector<HTMLElement>(`[data-agent-tile="${pane}"]`)!;
    const box = tile.getBoundingClientRect();
    const inside = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 0.5;
    };
    const title = tile.querySelector<HTMLElement>('[data-agent-title]')!;
    const buttons = [...tile.querySelectorAll('[data-agent-action], [data-agent-actions]')].filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
    return {
      width: box.width,
      mirrorTop: tile.querySelector('[data-agent-mirror]')!.getBoundingClientRect().top - box.top,
      // CHROME_H in AgentsView.tsx, which packing reserves.
      chrome: tile.clientHeight - tile.querySelector<HTMLElement>('[data-agent-mirror]')!.offsetHeight,
      compact: tile.querySelector('[data-agent-actions]') !== null,
      title: title.innerText,
      titleWidth: title.getBoundingClientRect().width,
      titleInside: inside(title),
      buttons: buttons.map((el) => ({
        name: el.getAttribute('aria-label'),
        inside: inside(el),
      })),
    };
  }, pane);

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
    const created = await page.request.post(`${url}/api/chats`, { data: { pane_id: first, agent: 'codex' } });
    assert(created.ok(), await created.text());
    const { pane_id } = (await created.json()) as { pane_id: string };
    for (let i = 0; i < 2; i++) {
      const split = await page.request.post(`${url}/api/panes/${pane_id}/split`, {
        data: { direction: 'right', select: false },
      });
      assert(split.ok(), await split.text());
    }
    await page.locator(`[data-chat-pane="${pane_id}"]`).waitFor({ timeout: 20_000 });
    return pane_id;
  });

  const view = page.locator('[data-agents-view]');
  const row = page.locator(`[data-agent-row="${chat}"]`);
  const tile = page.locator(`[data-agent-tile="${chat}"]`);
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
    const detail = JSON.stringify(geometry);
    assert.equal(geometry.chrome, 84, detail);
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
    const created = await page.request.post(`${url}/api/chats`, { data: { agent: 'codex', pane_id: chat, window: true } });
    assert(created.ok(), await created.text());
    const wide = ((await created.json()) as { pane_id: string }).pane_id;
    await page.locator(`[data-chat-pane="${wide}"]`).waitFor({ timeout: 20_000 });
    await openLive(page, wide);
    // The mirror outlived the visit to the pane.
    await tile.waitFor();
    await view.getByText('1 of 2 shown', { exact: true }).waitFor();
    await view.getByRole('button', { name: 'Show all', exact: true }).click();
    await view.getByText('2 of 2 shown', { exact: true }).waitFor();
    await waitForTile(page, wide);
    await settled(page);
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
    assert(narrowTile.chrome === 84 && wideTile.chrome === 84, detail);
    const area = await page.locator('[data-agent-tiles]').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    const rects = await page
      .locator('[data-agent-tile]')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    const [a, b] = rects;
    assert(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `tiles overlap: ${JSON.stringify(rects)}`);
    for (const r of rects)
      assert(r.left >= area.left - 0.5 && r.right <= area.right + 0.5 && r.top >= area.top - 0.5 && r.bottom <= area.bottom + 0.5, `outside: ${JSON.stringify({ area, rects })}`);
    return wide;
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
    await page.locator('[data-agents-view]:focus').waitFor();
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

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
console.log('Agents narrow tile browser tests passed.');
process.exit(0);
